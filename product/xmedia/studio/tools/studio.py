#!/usr/bin/env python3
# xmedia Studio：契约 HTML 的预览与编排（Player-lite + 本地服务）。
#
# 两种模式：
#   1. 注入模式（默认）：studio.py <contract.html> [-o studio.html]
#      向契约页注入传输条（播放/拖动/场景跳转）+ 驱动脚本，浏览器打开
#      即预览。单文件自包含；契约页语义不变；幂等可原地更新。
#   2. 服务模式：studio.py <contract.html> --serve [--spec spec.json]
#      [--port 8120]——本地 HTTP 服务 + 浏览器 UI（对位 Remotion Studio
#      的核心闭环：spec 编辑器热重组、TTS 一键、场景时间轴、一键烘焙，
#      参数从 spec 自动推导）。仅绑定 127.0.0.1。
#
# 驱动与烘焙 seek 语义同源：__timelines totalTime（秒制）+
# __mcApplyTimeline（毫秒可见性）。注入的 chrome DOM 不携带
# data-start/duration——避免被可见性切换与 validate 误伤。幂等：
# 重复注入剥离旧 chrome 再重注。

import argparse
import traceback
import copy
import base64
import hashlib
import shutil
import glob
import json
import mimetypes
import os
import re
import shlex
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)

sys.path.insert(0, TOOLS_DIR)

# 契约页解析拆到 studio_contract.py（只读、只吐数据结构）。这里重新导出，
# 既有调用点（parse_scenes / parse_audio_tracks / parse_total /
# build_preview_mix / PREVIEW_MIX_URL）保持原样，测试与外部脚本也不用改。
from studio_contract import (  # noqa: E402,F401
    PREVIEW_MIX_URL, build_preview_mix, parse_audio_tracks, parse_total,
    parse_scenes)


# 预览注入（Player-lite chrome / 资产改写）与 Home 页拆到
# studio_preview.py、studio_home.py。这里重新导出，既有调用点与测试
# 保持零破坏兼容。
from studio_preview import (  # noqa: E402,F401
    EXTERNAL_ASSET_PREFIX, MARK_BEGIN, MARK_END, ROOT_ASSET_PREFIX,
    build_chrome, inject, rewrite_asset_srcs)
from studio_home import home_html  # noqa: E402,F401
from studio_media import (  # noqa: E402,F401
    MediaAssetMixin, THUMB_EXTS, THUMBS_PREFIX, _ff_env)
from studio_brand import BrandKitMixin  # noqa: E402
from studio_agent_chat import AgentChatMixin  # noqa: E402
from studio_projects import ProjectLifecycleMixin  # noqa: E402
from studio_http import (  # noqa: E402,F401
    AUDIO_EXTS, BUILTIN_LOTTIE_TEMPLATE, FILE_EXTS, IMPORT_MEDIA_EXTS,
    MAX_UPLOAD_BYTES, STUDIO_UI_PATH, _TRANSPARENT_PNG, make_handler,
    studio_ui)

# ---------------------------------------------------------------------------
# 服务模式（xmedia Studio：本地服务 + 浏览器 UI）
# ---------------------------------------------------------------------------


# 服务内所有 html_bake 的全局串行锁：并发 bake 的 CEF 实例会互相拖死
# （实测 Arc 预览线程与分镜烘焙并发时整片纯黑）。
_BAKE_LOCK = threading.Lock()


class StudioServer(MediaAssetMixin, BrandKitMixin,
                   AgentChatMixin, ProjectLifecycleMixin):
    """本地 Studio 服务：预览、重组、TTS、烘焙。仅绑定 127.0.0.1。"""

    def __init__(self, contract_path, spec_path, port, no_sfx=False,
                 home=False):
        # contract_path 为 None = Home 模式（项目管理页起步，点开项目时
        # 经 open_project 重绑）。
        # home=True（--home 启动）：`/` 永远是项目管理页（稳定启动器，
        # 保持 Home 项目管理语义）；项目编辑只在 /project/<name>。
        self.home_mode = home
        self.contract_path = (os.path.abspath(contract_path)
                              if contract_path else None)
        self.spec_path = os.path.abspath(spec_path) if spec_path else None
        self.spec_dir = (os.path.dirname(self.contract_path)
                         if self.contract_path else ".")
        self.port = port
        self.no_sfx = no_sfx
        self._lock = threading.RLock()
        self.job = None
        self.job_seq = 0
        self.agent_jobs = {}       # agent chat job 表（id → 状态）
        self.agent_chat_seq = 0
        self.digital_human_jobs = {}
        self.digital_human_seq = 0
        self._llm_config = {}      # 运行期 OpenAI 兼容 API 配置（仅存内存）
        self.current_html = ""
        if self.contract_path:
            with open(self.contract_path, "r", encoding="utf-8") as f:
                self.current_html = f.read()
        self.current_spec = self._load_spec()
        self._mix_key = None
        self._mix_bytes = None
        # spec 引用的外部素材（导入 / Agent 写入）→ HTTP 预览只读白名单。
        self.external_files = set()
        self.ref_video = None   # 双屏同钟对照的参考视频（realpath）
        self.last_import_dir = ""
        # 导入前的 spec 快照（仅留最近一次），供「撤销导入」回滚。
        self._undo_spec = None
        self._undo_label = ""
        # 撤销后保留被丢弃的快照，供「重做导入」一键还原（第二练习）。
        self._redo_spec = None
        self._redo_label = ""
        if self.current_spec:
            self._register_spec_paths(self.current_spec)
            if self._needs_recompose():
                try:
                    self._compose()
                except Exception:
                    pass

    def _needs_recompose(self):
        if not (self.contract_path and self.spec_path and self.current_spec):
            return False
        if not os.path.isfile(self.contract_path):
            return True
        try:
            html_mtime = os.path.getmtime(self.contract_path)
            compose_path = os.path.join(TOOLS_DIR, "compose.py")
            if os.path.isfile(compose_path) and os.path.getmtime(compose_path) > html_mtime:
                return True
            if os.path.isfile(self.spec_path) and os.path.getmtime(self.spec_path) > html_mtime:
                return True
        except OSError:
            return False
        return False

    def preview_mix(self):
        """按当前契约页内容缓存单条预览混音；重组后自动失效重算。"""
        key = hashlib.sha1(self.current_html.encode("utf-8")).hexdigest()
        if key == self._mix_key:
            return self._mix_bytes
        scenes = parse_scenes(self.current_html)
        total = parse_total(self.current_html, scenes)
        self._mix_bytes = build_preview_mix(
            self.contract_path, self.current_html, total)
        self._mix_key = key
        return self._mix_bytes

    def _load_spec(self):
        if not self.spec_path or not os.path.isfile(self.spec_path):
            return None
        with open(self.spec_path, "r", encoding="utf-8") as f:
            return json.load(f)

    def _write_spec(self, spec):
        if not self.spec_path:
            raise RuntimeError("未绑定 spec 文件（--serve 时加 --spec <path>）")
        with open(self.spec_path, "w", encoding="utf-8") as f:
            json.dump(spec, f, ensure_ascii=False, indent=2)
        self.current_spec = spec
        # 所有写回 spec 的路径（重组 / Agent / 导入 / TTS）统一登记素材，
        # 预览页才能把外部绝对路径映射到只读 URL。
        self._register_spec_paths(spec)

    def _register_spec_paths(self, spec):
        """把 spec 引用的外部素材登记为预览可读，白名单精确到文件级。"""
        root = os.path.realpath(self._spec_root())
        project = os.path.realpath(ROOT_DIR)
        candidates = []
        for sc in (spec.get("scenes") or []):
            if not isinstance(sc, dict):
                continue
            for key in ("video", "narration", "image", "poster", "audio"):
                val = sc.get(key)
                if isinstance(val, str):
                    candidates.append(val)
                elif isinstance(val, dict) and isinstance(val.get("src"), str):
                    candidates.append(val["src"])
        audio = spec.get("audio")
        if isinstance(audio, dict) and isinstance(audio.get("src"), str):
            candidates.append(audio["src"])
        for p in candidates:
            full = p if os.path.isabs(p) else os.path.join(root, p)
            full = os.path.realpath(urllib.parse.unquote(full))
            if not os.path.isfile(full):
                continue
            if full.startswith(project + os.sep):
                continue  # 项目根内走 ROOT_ASSET_PREFIX，无需额外登记
            # spec 可能在项目外（/tmp 等），此时连相对素材目录里的绝对
            # 路径也要登记，否则预览页会把 /tmp/... 当成 URL 路径而 404。
            self.external_files.add(full)


    def _save_uploads(self, ctype, body):
        """multipart/form-data → spec_dir/imported/<批次>/，返回可导入目录。

        浏览器文件选择器拿不到本机绝对路径，所以把选中的素材复制到 spec
        目录内（烘焙 / 预览都能读到）。超大素材请用「本机目录路径」方式，
        那条链路零拷贝、不占内存。
        """
        import importer
        m = re.search(r'boundary=(?:"([^"]+)"|([^;\s]+))', ctype or "")
        if not m:
            raise RuntimeError("上传缺少 multipart boundary")
        boundary = (m.group(1) or m.group(2)).strip().encode("utf-8")
        allowed = (set(importer.VIDEO_EXTS) | set(importer.AUDIO_EXTS) |
                   {".srt", ".vtt", ".json"})
        base = os.path.join(self._spec_root(), "imported")
        os.makedirs(base, exist_ok=True)
        out_dir = tempfile.mkdtemp(
            prefix=time.strftime("%Y%m%d-%H%M%S") + "-", dir=base)
        files, total = [], 0
        for part in body.split(b"--" + boundary):
            if not part or part.startswith(b"--"):
                continue
            if part.startswith(b"\r\n"):
                part = part[2:]
            head, sep, data = part.partition(b"\r\n\r\n")
            if not sep or not data:
                continue
            if data.endswith(b"\r\n"):
                data = data[:-2]
            fn = re.search(rb'filename="([^"]*)"', head)
            if not fn:
                continue
            name = os.path.basename(fn.group(1).decode(
                "utf-8", "replace").replace("\\", "/"))
            if not name or name.startswith("."):
                continue
            if os.path.splitext(name)[1].lower() not in allowed:
                continue
            dest = os.path.join(out_dir, name)
            stem, ext = os.path.splitext(name)
            n = 1
            while os.path.exists(dest):
                dest = os.path.join(out_dir, f"{stem}-{n}{ext}")
                n += 1
            with open(dest, "wb") as f:
                f.write(data)
            files.append({"name": os.path.basename(dest), "size": len(data)})
            total += len(data)
        if not files:
            try:
                os.rmdir(out_dir)
            except OSError:
                pass
            raise RuntimeError("没有可导入的音视频 / 字幕文件")
        return {"dir": out_dir, "files": files, "count": len(files),
                "bytes": total}

    def _compose(self):
        """当前 spec → 契约 HTML（进程内复用 compose），写回契约文件。"""
        with self._lock:
            import compose
            import validate
            spec = self.current_spec
            if spec is None:
                raise RuntimeError("未绑定 spec")
            self._materialize_lottie_assets(spec)
            sha = hashlib.sha256(json.dumps(
                spec, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
            compose._spec_dir = os.path.dirname(self.spec_path) or "."
            compose._gsap_src = compose._load_gsap()
            html = compose.compose(spec, spec_sha=sha, no_sfx=self.no_sfx)
            findings, errors, warnings, infos = validate.validate(html)
            with open(self.contract_path, "w", encoding="utf-8") as f:
                f.write(html)
            self.current_html = html
            scenes = parse_scenes(html)
            total = parse_total(html, scenes)
            return {
                "ok": errors == 0,
                "errors": errors,
                "duration": total,
                "scenes": scenes,
                "sha": sha[:16],
                "findings": [{"level": lv, "message": msg} for lv, msg in findings],
            }

    def _dims(self, spec):
        import compose
        comp = spec.get("composition", {})
        fmt = comp.get("format")
        if fmt in compose.FORMAT_PRESETS:
            return compose.FORMAT_PRESETS[fmt]
        return (int(comp.get("width", 1080)), int(comp.get("height", 1920)))

    @staticmethod
    def _ensure_playwright_core():
        """Playwright 回退导出：定位 playwright-core 并写入子进程环境变量。

        产品层（mediabase）vendored 的 studio/tools 没有自己的 node_modules，
        pw_bake.mjs 依赖的 playwright-core 随 xmedia-kit 的 tools/web 安装。
        这里按优先级探测：显式 env → 产品层 web/node_modules → 同机 kit 的
        tools/web/node_modules。找不到时返回 False（脚本自身会给出清晰错误）。
        """
        if os.environ.get("XMEDIA_PLAYWRIGHT_CORE"):
            return True
        cands = [os.path.join(TOOLS_DIR, "web", "node_modules", "playwright-core")]
        # 同机开发：mediabase 与 xmedia-kit 常并列在同一父目录下。
        # 逐级向上找 <parent>/xmedia-kit/tools/web/node_modules/playwright-core。
        p = TOOLS_DIR
        for _ in range(8):
            p = os.path.dirname(p)
            if p == os.path.dirname(p):
                break
            cands.append(os.path.join(
                p, "xmedia-kit", "tools", "web",
                "node_modules", "playwright-core"))
        for c in cands:
            if os.path.isfile(os.path.join(c, "index.js")):
                os.environ["XMEDIA_PLAYWRIGHT_CORE"] = c
                return True
        return False

    @staticmethod
    def _playwright_bake_cmd(url, out, total, fps, w, h):
        pw_bake = os.path.join(TOOLS_DIR, "pw_bake.mjs")
        node_bin = shutil.which("node")
        StudioServer._ensure_playwright_core()
        if not (node_bin and os.path.isfile(pw_bake)):
            raise RuntimeError(
                "找不到 Playwright 导出脚本或 node（请安装 node 与 Playwright 浏览器）")
        return [
            node_bin, pw_bake,
            "--url", url, "--out", out,
            "--seconds", f"{total:.2f}", "--fps", str(fps),
            "--width", str(w), "--height", str(h),
        ]

    def _start_bake(self, opts=None):
        opts = opts or {}
        with self._lock:
            if self.job and self.job["proc"].poll() is None:
                raise RuntimeError(
                    "上一次导出还在进行中——导出面板已恢复进度显示，"
                    "请等它完成后再点渲染")
            import compose
            spec = self.current_spec or {}
            w, h = self._dims(spec)
            fps = int(opts.get("fps") or spec.get("composition", {}).get("fps", 30))
            fps = min(max(fps, 12), 60)
            # 质量档：540p/720p/1080p/项目尺寸——按画幅比例等比缩放（偶数对齐，
            # 编码器要求）；非法值回退项目尺寸。
            quality = str(opts.get("quality") or "project")
            targets = {"540p": 540, "720p": 720, "1080p": 1080}
            if quality in targets:
                short = min(w, h)
                if short > 0:
                    scale = targets[quality] / short
                    w = max(2, int(w * scale) // 2 * 2)
                    h = max(2, int(h * scale) // 2 * 2)
            fmt = str(opts.get("fmt") or "mp4").lower()
            if fmt not in ("mp4", "webm", "mov"):
                fmt = "mp4"
            total = parse_total(self.current_html, parse_scenes(self.current_html))
            stem = self.spec_path and os.path.splitext(
                os.path.basename(self.spec_path))[0].replace(".narrated", "") or "out"
            # 产物默认命名：<项目> <日期 时间>.<ext>
            stamp = time.strftime("%Y-%m-%d %H.%M")
            out = os.path.join(os.path.dirname(self.contract_path),
                               f"{stem} {stamp}.{fmt}")
            url = "file://" + urllib.parse.quote(self.contract_path)
            if total <= 0:
                raise RuntimeError("视频总时长为 0s，请至少保留 1 个场景后再导出")
            import xmedia
            bake_args = (url, out, total, fps, w, h)
            bake = xmedia.bake_bin()
            # 网页场景（iframe）CEF 烘焙不会等 iframe 加载、也拦 file:// 子目录
            # 资源，导出会是空白；含 iframe 时强制走 Playwright（已等待加载）。
            has_iframe = (
                any(bool(re.search(r"<\s*iframe\b", str(sc.get("html") or ""), re.I))
                    for sc in (spec.get("scenes") or []) if isinstance(sc, dict))
                or bool(re.search(r"<\s*iframe\b", self.current_html or "", re.I))
            )
            if bake and not has_iframe:
                cmd = [
                    bake,
                    "--url", url, "--out", out,
                    "--seconds", f"{total:.2f}", "--fps", str(fps),
                    "--width", str(w), "--height", str(h), "--clock", "seek", "--paint-wait", "1500",
                ]
            else:
                cmd = self._playwright_bake_cmd(*bake_args)
            proc = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                                    stderr=subprocess.STDOUT, text=True)
            # 产物路径登记进只读白名单：导出历史的下载按钮走
            # /__xmedia_media__/<realpath>，必须命中白名单才能下载到视频
            # （否则返回 404 文本，浏览器存下来就是"无法播放的文件"）。
            # 启动时即登记（此时文件尚未生成也无妨，路由会再校验 isfile）。
            self.external_files.add(os.path.realpath(out))
            self.job = {"id": self.job_seq, "proc": proc, "out": out,
                        "start": time.time(), "tail": "", "bake_args": bake_args,
                        "fallback": False, "output_read": False}
            self.job_seq += 1
            return self.job["id"]

    def _set_ref_video(self, path):
        """双屏同钟对照的参考视频：登记进外部素材白名单（预览页可直接
        以 /__xmedia_media__/<realpath> 访问）。"""
        full = os.path.realpath(os.path.expanduser(path))
        if not os.path.isfile(full):
            raise RuntimeError(f"参考视频不存在：{path}")
        self.external_files.add(full)
        self.ref_video = full
        return {"url": EXTERNAL_ASSET_PREFIX + full, "path": full}

    def _run_reference(self, args):
        """参考视频（HF reference-video 本地弱化版）：reference 切镜头
        → 同节奏 spec 骨架 → 主题文案填充 → 标准写回/重组链。对照表与
        逐镜审阅走 Storyboard（连拍网格 + 改这镜定位链）。"""
        import reference
        video = os.path.expanduser(str(args.get("video") or ""))
        if not os.path.isfile(video):
            raise RuntimeError(f"参考视频不存在：{video}")
        topic = str(args.get("topic") or "")
        try:
            spec_path, report = reference.run(
                video, do_asr=True, name=None)
        except (RuntimeError, subprocess.TimeoutExpired) as e:
            raise RuntimeError(str(e))
        with open(spec_path, encoding="utf-8") as f:
            spec = json.load(f)
        import studio_ai
        spec, ai_meta = studio_ai.enhance_reference_spec(
            spec, report, topic=topic, llm_cfg=self._effective_llm_config())
        notes = [f"参考分析：{report.get('shots')} 镜 / "
                 f"{report.get('duration')}s → 同节奏骨架（改编模式：{ai_meta.get('mode')}，重写 {ai_meta.get('rewritten')} 镜）",
                 f"对照表：{report.get('shots_json')}"
                 "（“分镜”逐镜审阅可看连拍帧）"]
        if report.get("captions"):
            notes.append("ASR 字幕已挂全局 captions（可在“台词”页签逐词修改）")
        out = self._apply_spec(spec)
        return {"notes": notes, "spec": out.get("spec", spec),
                "composed": out.get("composed"), "ai_meta": ai_meta}

    # ---- AI 增强闭环（视觉质检、字幕润色、口播时长协同、素材自动粗剪）----
    def _ai_visual_qa(self, body=None):
        import studio_ai
        if not isinstance(self.current_spec, dict):
            raise RuntimeError("未绑定 spec 文件")
        frames_dir = os.path.join(self._thumbs_dir(), "sb")
        return studio_ai.visual_qa_storyboard(
            self.current_spec, frames_dir=frames_dir,
            llm_cfg=self._effective_llm_config())

    def _ai_visual_qa_apply(self, body=None):
        import studio_ai
        body = body or {}
        if not isinstance(self.current_spec, dict):
            raise RuntimeError("未绑定 spec 文件")
        patches = body.get("patches")
        if patches is None:
            qa = self._ai_visual_qa()
            patches = qa.get("patches") or []
        patched, applied = studio_ai.apply_visual_qa_patches(
            self.current_spec, patches)
        if applied == 0:
            return {"ok": True, "applied": 0, "spec": self.current_spec}
        composed = self._apply_spec(patched)
        return {"ok": True, "applied": applied, "composed": composed,
                "spec": self.current_spec}

    def _ai_polish_captions(self, body=None):
        import studio_ai
        body = body or {}
        if not isinstance(self.current_spec, dict):
            raise RuntimeError("未绑定 spec 文件")
        spec = copy.deepcopy(self.current_spec)
        segs = ((spec.get("captions") or {}).get("segments") or
                body.get("segments") or [])
        max_chars = int(body.get("max_chars") or 18)
        res = studio_ai.polish_captions(
            segs, llm_cfg=self._effective_llm_config(), max_chars=max_chars)
        if body.get("apply", True) and res.get("segments"):
            spec.setdefault("captions", {})["enabled"] = True
            spec["captions"]["segments"] = res["segments"]
            if res.get("highlights"):
                spec["captions"]["highlights"] = res["highlights"]
            res["composed"] = self._apply_spec(spec)
            res["spec"] = self.current_spec
        res["ok"] = True
        return res

    def _ai_sync_narration(self, body=None):
        import studio_ai
        body = body or {}
        if not isinstance(self.current_spec, dict):
            raise RuntimeError("未绑定 spec 文件")
        target = body.get("target_seconds")
        synced, meta = studio_ai.sync_narration_to_duration(
            self.current_spec, target_seconds=target,
            llm_cfg=self._effective_llm_config())
        out = {"ok": True, "meta": meta, "spec": synced}
        if body.get("apply", True):
            out["composed"] = self._apply_spec(synced)
            out["spec"] = self.current_spec
        return out

    def _ai_match_media(self, body=None):
        import studio_ai
        body = body or {}
        if not isinstance(self.current_spec, dict):
            raise RuntimeError("未绑定 spec 文件")
        root = self._spec_root()
        media_files = self._scan_media_files(root)
        matched, meta = studio_ai.match_media_to_scenes(
            self.current_spec, media_files, root_dir=root,
            llm_cfg=self._effective_llm_config())
        out = {"ok": True, "meta": meta, "spec": matched}
        if body.get("apply", False) and meta.get("assignments"):
            out["composed"] = self._apply_spec(matched)
            out["spec"] = self.current_spec
        return out

    def _sb_frames(self):
        """Storyboard 逐镜真实帧：低分辨率全段一次烘焙（fps=1）→ 按
        场景中点抽帧。缓存 = <thumbs>/sb/（契约页 mtime 失效）。

        html_bake 未构建时返回 200 + 空帧（对齐 /api/waveform 的"没有
        音轨返回 ok:true 且 peaks:null"先例——这是"本环境渲染不出帧"，
        不是错误；前端分镜卡有色块+文案兜底。返回 400 会让每次打开分镜
        都刷一屏 console 红字。"""
        import xmedia
        bake = xmedia.bake_bin()
        if not bake:
            return {"ok": True, "frames": [], "note":
                    "html_bake 未构建——分镜真实帧不可用，先用色块兜底"
                    "（cmake --build build --target html_bake）"}
        cache = os.path.join(self._thumbs_dir(), "sb")
        os.makedirs(cache, exist_ok=True)
        marker = os.path.join(cache, "done.json")
        html_mtime = os.path.getmtime(self.contract_path)
        if os.path.exists(marker):
            try:
                data = json.load(open(marker, encoding="utf-8"))
                if data.get("html_mtime") == html_mtime:
                    return data
            except (OSError, json.JSONDecodeError, ValueError):
                pass
        spec = self.current_spec or {}
        w, h = self._dims(spec)
        scale = 480.0 / max(1, max(w, h))
        bw = max(2, int(w * scale) // 2 * 2)
        bh = max(2, int(h * scale) // 2 * 2)
        total = parse_total(self.current_html, parse_scenes(self.current_html))
        sb_mp4 = os.path.join(cache, "sb.mp4")
        url = "file://" + urllib.parse.quote(self.contract_path)
        with _BAKE_LOCK:
            proc = subprocess.run(
                [bake, "--url", url, "--out", sb_mp4,
                 "--seconds", f"{total:.2f}", "--fps", "1",
                 "--width", str(bw), "--height", str(bh), "--clock", "seek", "--paint-wait", "1500"],
                capture_output=True, text=True, timeout=900)
        if proc.returncode != 0:
            raise RuntimeError((proc.stderr or proc.stdout or "")[-300:])
        urls = []
        for i, meta in enumerate(parse_scenes(self.current_html)):
            mid = (meta.get("start") or 0) + (meta.get("dur") or 3) / 2
            jpg = os.path.join(cache, f"s{i}.jpg")
            p2 = subprocess.run(
                ["ffmpeg", "-y", "-ss", f"{mid:.2f}", "-i", sb_mp4,
                 "-frames:v", "1", jpg], capture_output=True, timeout=60)
            urls.append(f"/api/sb-frame/{i}" if p2.returncode == 0 else None)
        data = {"html_mtime": html_mtime, "urls": urls, "w": bw, "h": bh}
        with open(marker, "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False)
        return data

    # 每个 Arc 的示例 brief（真帧 tile 的内容——占位文案按它填充，
    # 展示的是「这个类型做出来长什么样」）
    ARC_PREVIEW_MESSAGE = {
        "launch": "给团队的新工作流发布片「一次搞定」",
        "problem-solution": "切片发布从半天缩短到一分钟",
        "listicle": "三个理由换掉手工剪辑",
        "explainer": "我们的视频管线是怎么工作的",
        "comparison": "手工剪辑对比确定性合成",
    }

    def _ensure_arc_previews(self):
        """Arc 示例真帧（Home「做个东西」宫格的真实画面墙，参考
        first-cut 的 survey tiles）。两级来源：
        1) 复用现有项目已验证的分镜帧（thumbs/sb/s*.jpg——分镜管线
           长期稳定，零烘焙成本）；
        2) 缺失的 Arc 用示例 spec 现烘（全局 bake 锁串行——并发
           html_bake 会互相拖死，实测整片纯黑）。
        单 Arc 失败静默（前端色条兜底）。"""
        import storyboard
        import compose
        import xmedia as _xm
        out_dir = os.path.expanduser("~/.xmedia/arc-previews")
        os.makedirs(out_dir, exist_ok=True)
        # 1) 现有项目分镜帧直接复用（按项目的 Arc 归属）
        try:
            projects = self._projects_list()
        except Exception:
            projects = []
        for p in projects:
            arc = p.get("arc") or ""
            jpg = os.path.join(out_dir, arc + ".jpg")
            if not arc or os.path.exists(jpg) or \
                    arc not in storyboard.ARCS:
                continue
            d = os.path.join(self._projects_root(), p["name"])
            for cand in ("thumbs/sb/s1.jpg", "thumbs/sb/s0.jpg"):
                src = os.path.join(d, cand)
                if os.path.isfile(src) and os.path.getsize(src) > 3000:
                    try:
                        shutil.copyfile(src, jpg)
                        break
                    except OSError:
                        pass
        # 2) 缺失的 Arc 现烘（串行）
        bake = _xm.bake_bin()
        if not bake:
            return
        for arc in storyboard.ARCS:
            jpg = os.path.join(out_dir, arc + ".jpg")
            if os.path.exists(jpg):
                continue
            try:
                with _BAKE_LOCK:
                    self._bake_arc_preview(bake, arc, out_dir)
            except Exception:
                continue  # 预览帧是增强不是依赖，失败保持色条兜底

    def _bake_arc_preview(self, bake, arc, out_dir):
        """单 Arc 示例 spec → compose → bake → 抽帧（调用方持锁）。"""
        import storyboard
        import compose
        d = os.path.join(out_dir, "work", arc)
        os.makedirs(d, exist_ok=True)
        spec = storyboard.build(
            arc, self.ARC_PREVIEW_MESSAGE.get(arc, "示例视频"))
        with open(os.path.join(d, "spec.json"), "w", encoding="utf-8") as f:
            json.dump(spec, f, ensure_ascii=False, indent=1)
        html_path = os.path.join(d, "contract.html")
        html = compose.compose(spec)
        with open(html_path, "w", encoding="utf-8") as f:
            f.write(html)
        w, h = self._dims(spec)
        scale = 480.0 / max(1, max(w, h))
        bw = max(2, int(w * scale) // 2 * 2)
        bh = max(2, int(h * scale) // 2 * 2)
        scenes = parse_scenes(html)
        total = parse_total(html, scenes)
        if not scenes or total <= 0:
            return
        mp4 = os.path.join(d, "sb.mp4")
        proc = subprocess.run(
            [bake, "--url", "file://" + urllib.parse.quote(html_path),
             "--out", mp4, "--seconds", f"{total:.2f}", "--fps", "1",
             "--width", str(bw), "--height", str(bh),
             "--clock", "seek", "--paint-wait", "1500"],
            capture_output=True, text=True, timeout=900)
        if proc.returncode != 0:
            return
        jpg = os.path.join(out_dir, arc + ".jpg")
        # 全片逐帧采样 + 字节选优：页面加载延迟让内容整体后移且幅度
        # 不定（实测 2.5-3.5s），timeline 播完后契约页清场——固定候选
        # 点不可靠，直接每 0.5s 采一遍（fps=1 的 mp4 帧少，12 帧 ≈ 4s），
        # 取字节最大的帧（内容帧 3-11KB vs 空态 ~1-2KB）。跳过头部
        # 3s（GSAP 未就绪的纯背景区）。
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", mp4], capture_output=True, text=True,
            timeout=60)
        try:
            dur = float(probe.stdout.strip())
        except (ValueError, OSError):
            dur = total
        best = None
        k = 3.0
        while k < dur - 0.3:
            # 每个候选点独立文件名——共用一个路径会让 os.replace 拿到
            # 最后一次 ffmpeg 的输出（末尾清场空帧）而非字节最大的帧
            # （此前"间歇出纯色 tile"的真凶）。
            cand = os.path.join(d, f"pick-{int(k * 10):03d}.jpg")
            p3 = subprocess.run(
                ["ffmpeg", "-y", "-ss", f"{k:.2f}", "-i", mp4,
                 "-frames:v", "1", cand], capture_output=True, timeout=60)
            k += 0.5
            if p3.returncode != 0 or not os.path.exists(cand):
                continue
            sz = os.path.getsize(cand)
            if best is None or sz > best[0]:
                best = (sz, cand)
        if best and best[0] > 3000:
            os.replace(best[1], jpg)
        for f in os.listdir(d):
            if f.startswith("pick-"):
                try:
                    os.remove(os.path.join(d, f))
                except OSError:
                    pass


    def _safe_tts(self, expected_spec_path=None):
        try:
            self._run_tts(expected_spec_path=expected_spec_path)
        except Exception:
            pass

    def _cancel_bake(self):
        """终止进行中的导出（Export 面板的取消渲染）。"""
        with self._lock:
            if not self.job or self.job["proc"].poll() is not None:
                raise RuntimeError("无进行中的导出任务")
            self.job["cancelled"] = True
            self.job["proc"].terminate()
            return {"cancelled": True}

    def _job_status(self, job_id):
        with self._lock:
            if not self.job or self.job["id"] != job_id:
                raise RuntimeError("无此任务")
            proc = self.job["proc"]
            running = proc.poll() is None
            if not running and not self.job["output_read"]:
                output = proc.stdout.read().strip()
                self.job["rc"] = proc.returncode
                self.job["output_read"] = True
                self.job["tail"] = (self.job["tail"] + "\n" + output).strip()[-800:]
                if (self.job["rc"] != 0 and not self.job.get("cancelled")
                        and not self.job["fallback"]):
                    try:
                        fallback_cmd = self._playwright_bake_cmd(*self.job["bake_args"])
                        self.job["proc"] = subprocess.Popen(
                            fallback_cmd, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True)
                    except (OSError, RuntimeError) as exc:
                        self.job["tail"] = (
                            self.job["tail"] + "\nPlaywright 回退失败：" + str(exc))[-800:]
                    else:
                        self.job["fallback"] = True
                        self.job["rc"] = -1
                        self.job["output_read"] = False
                        running = True
                m = re.search(r"html_bake: (\S+\.mp4)", self.job["tail"])
                if m:
                    self.job["out"] = m.group(1)
                # 导出产物登记进只读白名单：即使跳过导出历史页，下载链接
                # （/__xmedia_media__/<realpath>）也能直接取到文件。
                if self.job.get("out") and os.path.isfile(self.job["out"]):
                    self.external_files.add(os.path.realpath(self.job["out"]))
            return {"running": running, "rc": self.job.get("rc", -1),
                    "cancelled": bool(self.job.get("cancelled")),
                    "fallback": bool(self.job["fallback"]),
                    "out": self.job["out"],
                    "elapsed": time.time() - self.job["start"],
                    "tail": self.job["tail"]}

    # ---- Agent / ASR / 素材导入（对位 Remotion「Make videos agentically」）----
    def _spec_root(self):
        return os.path.dirname(self.spec_path) if self.spec_path else self.spec_dir

    def _materialize_lottie_assets(self, spec):
        project_root = os.path.realpath(self._spec_root())
        builtin_root = os.path.realpath(os.path.join(ROOT_DIR, "assets", "lottie"))
        for scene in (spec.get("scenes") or []):
            if not isinstance(scene, dict) or scene.get("type") != "lottie":
                continue
            src = scene.get("src")
            if not isinstance(src, str) or os.path.isabs(src):
                continue
            normalized = src.replace("\\", "/")
            if not normalized.startswith("assets/lottie/"):
                continue
            dest = os.path.realpath(os.path.join(project_root, normalized))
            builtin = os.path.realpath(os.path.join(ROOT_DIR, normalized))
            if not dest.startswith(project_root + os.sep):
                continue
            if not builtin.startswith(builtin_root + os.sep):
                continue
            if os.path.isfile(dest) or not os.path.isfile(builtin):
                continue
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            shutil.copyfile(builtin, dest)

    def _apply_spec(self, spec, record=True):
        """外部（Agent / import / LLM）产出的 spec 统一走校验 → 写回 → 重组。
        撤销回放不记新快照（否则撤销栈会被撤销操作自身污染）。"""
        import agent
        agent.validate_spec(spec, self._spec_root())
        if record:
            self._record_run()
        self._write_spec(spec)
        return self._compose()

    def _import_web_scene(self, body):
        """导入网页为 html 场景：本地 html 文件（data URL，存 assets/web/）
        或外部网址（iframe src）。iframe 内可跑 JS、可加载整站。"""
        if self.current_spec is None:
            raise RuntimeError("未绑定 spec 文件")
        import html as _html
        import urllib.parse
        root = self._spec_root()
        url = str(body.get("url") or "").strip()
        src = ""
        if body.get("data"):
            raw = str(body["data"])
            name = os.path.basename(str(body.get("name") or "web.html"))
            if not name.lower().endswith((".html", ".htm")):
                name += ".html"
            m = re.match(r"data:([^;,]*)(;base64)?,(.*)$", raw, re.S)
            if not m:
                raise RuntimeError("无效的 html 文件数据")
            data = (base64.b64decode(m.group(3)) if m.group(2)
                    else urllib.parse.unquote_to_bytes(m.group(3)))
            d = os.path.join(root, "assets", "web")
            os.makedirs(d, exist_ok=True)
            safe = re.sub(r"[^\w.\-]", "_", name) or "web.html"
            with open(os.path.join(d, safe), "wb") as fh:
                fh.write(data)
            src = "assets/web/" + safe
        elif url:
            if not re.match(r"^https?://", url, re.I):
                raise RuntimeError("网址需以 http:// 或 https:// 开头")
            src = url
        else:
            raise RuntimeError("请填写网址或选择本地 html 文件")
        try:
            dur = float(body.get("duration") or 6)
        except (TypeError, ValueError):
            dur = 6.0
        dur = max(0.5, dur)
        iframe = ('<iframe src="%s" style="width:100%%;height:100%%;border:0;'
                  'display:block;background:#000"></iframe>'
                  % _html.escape(src, quote=True))
        spec = copy.deepcopy(self.current_spec)
        scenes = spec.setdefault("scenes", [])
        scenes.append({"type": "html", "html": iframe, "css": "",
                       "duration": dur, "bg": body.get("bg") or "#000000",
                       "animation": "none", "transition": "none"})
        composed = self._apply_spec(spec)
        return {"scene_index": len(scenes) - 1, "src": src,
                "composed": composed, "spec": self.current_spec}

    def _digital_human_catalog(self):
        import digital_human
        return digital_human.catalog(self._spec_root())

    def _digital_human_upload(self, body):
        import digital_human
        return digital_human.save_avatar(
            self._spec_root(), body.get("name"), body.get("data"))

    def _digital_human_avatar(self, avatar_id):
        import digital_human
        root = self._spec_root()
        avatar = next((a for a in digital_human.list_avatars(root)
                       if a["id"] == avatar_id), None)
        if avatar is None:
            raise RuntimeError("未知人物素材")
        if avatar.get("file"):
            full = digital_human.avatar_file(root, avatar_id)
            ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
            with open(full, "rb") as fh:
                return fh.read(), ctype
        label = avatar["name"].replace("Presenter ", "P")
        svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 320">'
               '<rect width="320" height="320" rx="28" fill="#172033"/>'
               f'<circle cx="160" cy="120" r="58" fill="{avatar["color"]}"/>'
               f'<path d="M52 320v-52a108 108 0 0 1 216 0v52" fill="{avatar["color"]}"/>'
               f'<text x="160" y="300" text-anchor="middle" fill="white" '
               f'font-family="sans-serif" font-size="30">{label}</text></svg>')
        return svg, "image/svg+xml"

    def _start_digital_human(self, body):
        import digital_human
        if self.current_spec is None:
            raise RuntimeError("未绑定 spec 文件")
        root = os.path.realpath(self._spec_root())
        opts = digital_human.normalize_options(body.get("options"), root)
        with self._lock:
            job_id = self.digital_human_seq
            self.digital_human_seq += 1
            job = {"id": job_id, "options": opts, "project": root,
                   "spec_path": self.spec_path, "running": True, "done": False,
                   "progress": 0, "stage": "等待生成", "error": None,
                   "inserted": False, "scene_index": None, "cached": False,
                   "auto_insert": bool(body.get("auto_insert", True)),
                   "start": time.time()}
            self.digital_human_jobs[job_id] = job
        threading.Thread(target=self._digital_human_thread, args=(job,),
                         daemon=True).start()
        return {"id": job_id, **self._digital_human_status(job_id)}

    def _digital_human_thread(self, job):
        import digital_human
        root = job["project"]
        try:
            def progress(value, stage):
                with self._lock:
                    job["progress"] = value
                    job["stage"] = stage
            opts, rel, duration, cached = digital_human.generate(
                job["options"], root, progress)
            full = os.path.realpath(os.path.join(root, rel))
            with self._lock:
                job.update({"output": rel, "duration": duration,
                            "cached": cached})
                self.external_files.add(full)
            if job["auto_insert"]:
                self._insert_digital_human(job["id"])
        except Exception as exc:
            with self._lock:
                job["error"] = str(exc)
                job["stage"] = "生成失败"
        finally:
            with self._lock:
                job["running"] = False
                job["done"] = True

    def _digital_human_status(self, job_id):
        with self._lock:
            job = self.digital_human_jobs.get(job_id)
            if job is None:
                raise RuntimeError("无此数字人任务")
            result = {k: v for k, v in job.items() if k != "spec_path"}
            result["elapsed"] = round(time.time() - job["start"], 2)
            if job.get("output"):
                full = os.path.realpath(os.path.join(job["project"], job["output"]))
                result["preview_url"] = EXTERNAL_ASSET_PREFIX + full
            return result

    def _insert_digital_human(self, job_id, after_index=None):
        import agent
        with self._lock:
            job = self.digital_human_jobs.get(job_id)
            if job is None or not job.get("output"):
                raise RuntimeError("数字人尚未生成完成")
            if job.get("inserted"):
                return {"scene_index": job["scene_index"], "inserted": False}
            if (not self.spec_path or
                    os.path.realpath(self._spec_root()) != job["project"]):
                raise RuntimeError("项目已切换，请返回原项目插入数字人")
            spec = copy.deepcopy(self.current_spec)
            scenes = spec.get("scenes") or []
            if after_index is None:
                pos = len(scenes)
            else:
                after_index = int(after_index)
                if not 0 <= after_index < len(scenes):
                    raise ValueError("插入位置无效")
                pos = after_index + 1
            opts = job["options"]
            scene = {"type": "html", "html": "", "css": "", "bg": "#000000",
                     "duration": job["duration"], "animation": "none",
                     "transition": "none", "video": job["output"],
                     "digital_human": {**opts, "job_id": job_id,
                                       "output": job["output"]}}
            if pos:
                anchor = scenes[pos - 1]
                if "start" in anchor or int(anchor.get("track") or 0) > 0:
                    parsed = parse_scenes(self.current_html) or []
                    # HTML 与 spec 可能不同步（解析结果更短），越界时回退 None
                    meta = parsed[pos - 1] if 0 <= pos - 1 < len(parsed) else None
                    end = (float(meta.get("start", 0)) if meta else 0) + \
                        float(anchor.get("duration") or job["duration"])
                    scene["track"] = int(anchor.get("track") or 0)
                    scene["start"] = round(end, 3)
            scenes.insert(pos, scene)
            spec["scenes"] = scenes
            agent.validate_spec(spec, self._spec_root())
            self._record_run("插入 AI 数字人")
            self._write_spec(spec)
            composed = self._compose()
            if not composed.get("ok"):
                raise RuntimeError("数字人已写入，但契约校验未通过")
            job["inserted"] = True
            job["scene_index"] = pos
            return {"scene_index": pos, "inserted": True,
                    "duration": job["duration"]}

    PROJECT_RUNS_MAX = 20


    def _run_tts(self, expected_spec_path=None):
        with self._lock:
            spec_path = self.spec_path
            if spec_path is None:
                raise RuntimeError("未绑定 spec 文件")
            if expected_spec_path and spec_path != expected_spec_path:
                return {"generated": "", "spec": self.current_spec}
        proc = subprocess.run(
            [sys.executable, os.path.join(TOOLS_DIR, "tts.py"),
             spec_path, "-o", spec_path],
            capture_output=True, text=True, timeout=600)
        if proc.returncode != 0:
            raise RuntimeError(proc.stderr[-400:] or "TTS 失败")
        with self._lock:
            if expected_spec_path and self.spec_path != expected_spec_path:
                return {"generated": "", "spec": self.current_spec}
            self.current_spec = self._load_spec()
            # 旁白字幕依赖 narration——重组契约页把字幕 DOM 带进去
            # （不重组的话预览/导出里字幕永远不出现，用户观感"TTS 没用"）。
            self._compose()
            return {"generated": proc.stdout.strip()[-200:],
                    "spec": self.current_spec}


    # ---- 云存储预留接口（第二练习）----
    # 设计目标：给"云端素材"留一个稳定的契约与配置入口，默认零配置、零外部
    # 依赖；目前内置一种 kind=web 的公共链接来源，复用 _import_web_scene。
    # 凭据只从环境变量读取，状态接口绝不回传 secret。
    CLOUD_KINDS = ("web", "s3", "oss")

    def _cloud_config(self):
        """读取云来源配置：XMEDIA_CLOUD_SOURCES 指向 JSON 文件，缺席则空列表。"""
        raw = os.environ.get("XMEDIA_CLOUD_SOURCES", "").strip()
        if not raw:
            return []
        path = os.path.expanduser(raw)
        try:
            with open(path, "r", encoding="utf-8") as f:
                data = json.load(f)
        except (OSError, ValueError) as e:
            raise RuntimeError(f"云来源配置读取失败：{path}（{e}）")
        if not isinstance(data, list):
            raise RuntimeError("云来源配置应为 JSON 数组")
        return [s for s in data if isinstance(s, dict)]

    def _cloud_status(self):
        """云来源状态（不含任何凭据），供前端决定是否显示入口。"""
        sources = []
        try:
            cfg = self._cloud_config()
        except RuntimeError as e:
            return {"configured": False, "sources": [], "error": str(e)}
        for s in cfg:
            sid = str(s.get("id") or "").strip()
            kind = str(s.get("kind") or "web").strip()
            token_env = str(s.get("token_env") or "").strip()
            sources.append({
                "id": sid,
                "name": str(s.get("name") or sid),
                "kind": kind if kind in self.CLOUD_KINDS else "web",
                # web 公共链接无需凭据；s3/oss 需 token_env 指定的环境变量已设置。
                "configured": (kind == "web") or bool(
                    token_env and os.environ.get(token_env)),
                "hint": str(s.get("hint") or ""),
            })
        return {"configured": bool(sources),
                "kinds": list(self.CLOUD_KINDS),
                "env_key": "XMEDIA_CLOUD_SOURCES",
                "sources": sources}

    @staticmethod
    def _assert_public_url(url):
        """SSRF 边界：只放 http(s) 公网地址，拒绝 localhost / 内网 / 裸 IP 非标准端口。"""
        import ipaddress
        import socket
        u = urllib.parse.urlparse(url)
        if u.scheme not in ("http", "https") or not u.netloc:
            raise RuntimeError("云来源 URL 必须是 http(s) 地址")
        host = (u.hostname or "").lower()
        if not host:
            raise RuntimeError("云来源 URL 缺少主机名")
        if host in ("localhost", "127.0.0.1", "::1") or host.endswith(".local"):
            raise RuntimeError("云来源不允许指向本机地址")
        try:
            addr = ipaddress.ip_address(host)
            if addr.is_private or addr.is_loopback or addr.is_link_local:
                raise RuntimeError("云来源不允许指向内网 / 回环地址")
        except ValueError:
            pass  # 域名，继续做 DNS 解析校验
        try:
            for info in socket.getaddrinfo(host, None):
                ip = ipaddress.ip_address(info[4][0])
                if ip.is_private or ip.is_loopback or ip.is_link_local:
                    raise RuntimeError(f"云来源域名解析到内网地址，已拒绝：{host}")
        except socket.gaierror:
            raise RuntimeError(f"云来源域名无法解析：{host}")

    def _import_cloud(self, opts):
        """云导入预留：kind=web 的来源按公共链接走 _import_web_scene；
        s3/oss 返回明确提示（尚未实现适配器），不静默失败。"""
        opts = opts or {}
        sid = str(opts.get("source") or "").strip()
        url = str(opts.get("url") or "").strip()
        if not url:
            raise RuntimeError("请提供云端素材 URL")
        self._assert_public_url(url)
        cfg = {str(s.get("id")): s for s in self._cloud_config()}
        if sid and sid not in cfg:
            raise RuntimeError(f"未知的云来源：{sid}（可用：{', '.join(cfg) or '无'}）")
        src = cfg.get(sid) or ({"kind": "web"} if not sid else None)
        if not src:
            raise RuntimeError("云来源未配置")
        kind = str(src.get("kind") or "web")
        if kind in ("s3", "oss"):
            raise RuntimeError(f"{kind.upper()} 适配器尚未实现；请在 "
                               "XMEDIA_CLOUD_SOURCES 配置 kind=web 的公共链接来源")
        duration = opts.get("duration")
        try:
            duration = float(duration) if duration else 6.0
        except (TypeError, ValueError):
            duration = 6.0
        res = self._import_web_scene({"url": url, "duration": duration,
                                      "name": str(opts.get("name") or "")})
        res["source"] = sid or "inline-web"
        res["kind"] = "web"
        return res

    def _run_asr(self, opts=None):
        """对当前 spec 里每个 video 场景跑 ASR，按累计起点合成全局字幕段。"""
        import asr
        opts = opts or {}
        spec = copy.deepcopy(self.current_spec or {})
        cursor, segs, notes = 0.0, [], []
        for idx, sc in enumerate(spec.get("scenes") or []):
            try:
                dur = float(sc.get("duration", 3))
            except (TypeError, ValueError):
                dur = 3.0
            video = sc.get("video")
            if video:
                path = (video if os.path.isabs(video) else
                        os.path.join(self._spec_root(), video))
                try:
                    res = asr.transcribe_with_fallback(
                        path, provider=opts.get("provider") or "auto",
                        srt_path=opts.get("srt") or None)
                    for seg in res["segments"]:
                        segs.append({"start": round(cursor + seg["start"], 3),
                                     "end": round(cursor + seg["end"], 3),
                                     "text": seg["text"]})
                    notes.append(f"scene-{idx}: {len(res['segments'])} 段"
                                 f"（{res['provider']}）")
                except Exception as e:
                    notes.append(f"scene-{idx} 跳过：{e}")
            cursor += dur
        if not segs:
            # 把每个场景的失败原因带回给前端，而不是只给一句笼统的报错
            detail = "；".join(notes)[-400:] if notes else "当前时间轴没有视频素材"
            hint = ""
            if "未安装" in detail or "没有可用的 ASR" in detail:
                hint = "。可执行 pip install faster-whisper，或给素材配同名 .srt"
            return {"ok": False, "notes": notes,
                    "error": f"没有产出字幕段：{detail}{hint}"}
        spec.setdefault("captions", {})["enabled"] = True
        spec["captions"]["segments"] = asr.normalize_segments(
            segs, cursor + 3.0)
        return {"ok": True, "segments": len(spec["captions"]["segments"]),
                "notes": notes, "composed": self._apply_spec(spec),
                "spec": self.current_spec}


    def _scan_media_files(self, root_dir, extra_exts=None):
        """扫描项目目录下可用本地图片/音视频相对路径（排除缓存）。"""
        out = []
        if not root_dir or not os.path.isdir(root_dir):
            return out
        exts = {".jpg", ".jpeg", ".png", ".webp", ".svg", ".gif",
                ".mp4", ".mov", ".webm", ".mp3", ".wav", ".m4a"}
        if extra_exts:
            exts = exts | set(extra_exts)
        base_depth = root_dir.rstrip(os.sep).count(os.sep)
        for cur, dirs, files in os.walk(root_dir):
            dirs[:] = sorted(d for d in dirs if not d.startswith(".")
                             and d not in ("__thumbs__", "node_modules"))
            if cur.count(os.sep) - base_depth > 2:
                dirs[:] = []
                continue
            for fn in sorted(files):
                if fn.startswith("."):
                    continue
                is_lottie = False
                if os.path.splitext(fn)[1].lower() == ".json":
                    try:
                        with open(os.path.join(cur, fn), "r", encoding="utf-8") as f:
                            data = json.load(f)
                        is_lottie = (isinstance(data, dict) and
                                     isinstance(data.get("layers"), list) and
                                     "fr" in data)
                    except (OSError, json.JSONDecodeError):
                        pass
                if os.path.splitext(fn)[1].lower() in exts or is_lottie:
                    rel = os.path.relpath(os.path.join(cur, fn), root_dir)
                    out.append(rel)
                    if len(out) >= 80:
                        return out
        return out

    def _scan_project_files(self, root_dir):
        """扫描项目目录下所有工程文件与媒体资产（含 json/html/md/jsonl 等）。"""
        return self._scan_media_files(
            root_dir,
            extra_exts={".json", ".html", ".md", ".txt", ".jsonl", ".css", ".js", ".srt", ".vtt"},
        )

    # 生成资源清理：删场景后把不再被 spec 引用的 TTS 缓存移到
    # <项目>/.trash/<批次>/；时间轴清空时连旧导出与素材库（assets/、
    # imported/）一起清。不直接删盘——撤销或手工都能找回。
    _GEN_EXPORT_RE = re.compile(
        r"^spec .+\.(?:mp4|webm|mov|html_elements\.json)$")
    _GEN_ROOT_FILES = ("spec.voice.m4a", "spec.script.txt", "spec.narrated.json")


    AGENT_CHAT_TIMEOUT_S = 900
    AGENT_HISTORY_ROUNDS = 5


def serve(contract_path, spec_path, port, no_sfx, home=False):
    contract_path = os.path.abspath(contract_path) if contract_path else None
    if contract_path is None:
        # Home 模式：项目管理页起步，open_project 在点开项目时重绑。
        srv = StudioServer(None, None, port, no_sfx, home=True)
    else:
        spec_dir = os.path.dirname(contract_path) or "."
    if spec_path is None and contract_path is not None:
        # 契约页生成器注释携带 spec 文件名（compose 写入）——自动发现
        m = re.search(r'spec:([^|]+)\|', _read_head(contract_path))
        if m:
            candidate = os.path.join(os.path.dirname(contract_path),
                                     m.group(1).strip())
            if os.path.isfile(candidate):
                spec_path = candidate
    if contract_path is None:
        # Home 模式：上面那段自动发现跳过，spec 维持 None。
        srv = StudioServer(None, None, port, no_sfx, home=True)
        # Arc 示例真帧后台生成（Home 宫格的"画面墙"，几秒后就位；
        # 已缓存则跳过）。
        threading.Thread(target=srv._ensure_arc_previews,
                         daemon=True).start()
    else:
        srv = StudioServer(contract_path, spec_path, port, no_sfx)

    class PassThrough(ThreadingHTTPServer):
        daemon_threads = True
        allow_reuse_address = True

    # Docker 部署需绑定 0.0.0.0，开发环境默认 127.0.0.1
    bind_host = os.environ.get("XMEDIA_STUDIO_BIND_HOST", "127.0.0.1")
    httpd = PassThrough((bind_host, port), make_handler(srv))
    port = httpd.server_address[1]
    display_host = "localhost" if bind_host == "127.0.0.1" else bind_host
    if contract_path:
        print(f"xmedia Studio: http://{display_host}:{port}  "
              f"(contract: {os.path.basename(contract_path)}, "
              f"spec: {srv.spec_path or '未绑定——只读预览'})  Ctrl+C 退出")
    else:
        print(f"xmedia Studio (Home): http://{display_host}:{port}  "
              "Ctrl+C 退出")

    def _request_shutdown(*_args):
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    if hasattr(signal, "SIGTERM"):
        try:
            signal.signal(signal.SIGTERM, _request_shutdown)
        except ValueError:
            pass

    parent_raw = os.environ.get("XMEDIA_STUDIO_PARENT_PID", "").strip()
    if parent_raw.isdigit():
        parent_pid = int(parent_raw)
        def _watch_parent():
            while True:
                time.sleep(2.0)
                if os.getppid() != parent_pid:
                    httpd.shutdown()
                    return
        threading.Thread(target=_watch_parent, daemon=True).start()

    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nxmedia Studio: 已退出")
    finally:
        httpd.server_close()
    return 0


def _read_head(path, limit=4096):
    with open(path, "r", encoding="utf-8", errors="replace") as f:
        return f.read(limit)


def main():
    parser = argparse.ArgumentParser(
        description="xmedia Studio：契约 HTML 预览注入 / 本地 Studio 服务")
    parser.add_argument("html", nargs="?", default=None,
                        help="契约 HTML（compose 产出或过校验的手写页）；"
                             "--home 模式可省略")
    parser.add_argument("-o", "--output", default=None,
                        help="注入模式：输出 studio HTML（默认 <stem>.studio.html）")
    parser.add_argument("--serve", action="store_true",
                        help="启动本地 Studio 服务（浏览器 UI：编辑 spec → "
                             "热重组 → TTS → 导出）")
    parser.add_argument("--home", action="store_true",
                        help="Home 模式：项目管理页起步（一句话新建项目 → "
                             "叙事 Arc 骨架 → 进编辑）；项目存 "
                             "~/.xmedia/projects/")
    parser.add_argument("--spec", default=None,
                        help="服务模式：绑定的 spec JSON 路径（缺省从契约页"
                             "生成器注释自动发现；无则只读预览）")
    parser.add_argument("--port", type=int, default=8120)
    parser.add_argument("--no-sfx", action="store_true",
                        help="服务模式：重组时关闭 SFX")
    args = parser.parse_args()

    if args.serve:
        if args.home:
            if args.html:
                print("xmedia: --home 与契约页互斥（项目页直接给路径）",
                      file=sys.stderr)
                return 2
            sys.exit(serve(None, None, args.port, args.no_sfx, home=True))
        if not args.html:
            parser.error("缺少契约 HTML（或用 --home 进项目管理模式）")
        sys.exit(serve(args.html, args.spec, args.port, args.no_sfx))

    src = os.path.abspath(args.html)
    with open(src, "r", encoding="utf-8") as f:
        html = f.read()
    already_studio = MARK_BEGIN in html
    if args.output:
        out = os.path.abspath(args.output)
    elif already_studio:
        out = src  # 对 studio 页重复运行 = 原地更新，不生成套娃文件名
    else:
        stem, ext = os.path.splitext(src)
        out = f"{stem}.studio{ext or '.html'}"

    scenes = parse_scenes(html)
    if not scenes:
        print("studio: 页面无 data-start/data-duration 场景——"
              "不是契约 HTML？先跑 compose.py 或 validate.py",
              file=sys.stderr)
        sys.exit(1)

    with open(out, "w", encoding="utf-8") as f:
        f.write(inject(html))
    print(f"studio: {out} — {len(scenes)} 场景 / "
          f"{parse_total(html, scenes):.1f}s，浏览器打开即预览")


if __name__ == "__main__":
    main()
