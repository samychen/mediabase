"""xmedia Studio 项目生命周期 Mixin（项目增删改、导出历史、导入撤销/重做、孤儿资产 GC）。

从 studio.py 拆出，供 StudioServer 继承复用。
"""

import copy
import json
import os
import re
import shutil
import sys
import threading
import time

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

from studio_contract import parse_scenes, parse_total  # noqa: E402


class ProjectLifecycleMixin:
    def _projects_root(self):
        """Home 模式的项目根：每个项目 = <root>/<名>/（spec.json +
        contract.html + chat.jsonl…）。"""
        return os.path.expanduser(os.environ.get(
            "XMEDIA_STUDIO_PROJECTS", "~/.xmedia/projects"))


    def _projects_list(self):
        root = self._projects_root()
        out = []
        if not os.path.isdir(root):
            return out
        for name in sorted(os.listdir(root)):
            spec_file = os.path.join(root, name, "spec.json")
            if not os.path.isfile(spec_file):
                continue
            try:
                spec = json.load(open(spec_file, encoding="utf-8"))
            except (OSError, json.JSONDecodeError, ValueError):
                continue
            sb = spec.get("storyboard") or {}
            first = (spec.get("scenes") or [{}])[0]
            out.append({"name": name,
                        "arc": sb.get("arc", ""),
                        "message": (sb.get("message")
                                    or first.get("text", ""))[:60],
                        "scenes": len(spec.get("scenes") or []),
                        # 封面回退：首场景背景色 + 标题，供前端渲染 CSS 封面
                        "bg": first.get("bg") or "#0f1117",
                        "title": (first.get("text") or first.get("title")
                                  or sb.get("message") or name)[:40],
                        "updated": time.strftime(
                            "%Y-%m-%d %H:%M",
                            time.localtime(os.path.getmtime(spec_file)))})
        return out


    # ---- Export History (导出历史) ----
    # 扫描项目目录下的导出产物（命名格式：<项目名> <YYYY-MM-DD HH.MM>.<ext>）
    # 返回元数据供前端列表展示：文件名、大小、时长、格式、分辨率、创建时间
    def _export_history_list(self, body):
        """获取项目的导出历史列表。
        支持分页：page (1-based), page_size (默认 20)
        支持可选 project 参数（默认当前打开项目，Home 模式下需显式传）"""
        project = str(body.get("project") or "").strip()
        page = max(1, int(body.get("page") or 1))
        page_size = max(1, min(100, int(body.get("page_size") or 20)))

        # 确定项目目录
        if project:
            proj_dir = os.path.join(self._projects_root(), project)
        elif self.spec_dir:
            proj_dir = self.spec_dir
        else:
            raise RuntimeError("未指定项目，且当前无打开项目")

        if not os.path.isdir(proj_dir):
            return {"items": [], "total": 0, "page": page, "page_size": page_size}

        # 扫描导出文件：项目根目录下的 <name> <YYYY-MM-DD HH.MM>.<ext>
        # 也兼容旧命名：spec <...>.<ext>
        items = []
        name_prefix = os.path.basename(proj_dir)
        export_pattern = re.compile(
            rf"^{re.escape(name_prefix)}\s+\d{{4}}-\d{{2}}-\d{{2}}\s+\d{{2}}\.\d{{2}}\.(mp4|webm|mov)$",
            re.IGNORECASE)
        legacy_pattern = re.compile(
            r"^spec\s+\d{4}-\d{2}-\d{2}\s+\d{2}\.\d{2}\.(mp4|webm|mov)$",
            re.IGNORECASE)

        for fname in os.listdir(proj_dir):
            fpath = os.path.join(proj_dir, fname)
            if not os.path.isfile(fpath):
                continue
            if not (export_pattern.match(fname) or legacy_pattern.match(fname)):
                continue
            try:
                stat = os.stat(fpath)
                # 尝试用 ffprobe 获取时长/分辨率（可选，失败不报错）
                duration = None
                width = None
                height = None
                try:
                    import subprocess
                    probe = subprocess.run([
                        "ffprobe", "-v", "error",
                        "-select_streams", "v:0",
                        "-show_entries", "stream=width,height,duration",
                        "-of", "csv=p=0", fpath
                    ], capture_output=True, text=True, timeout=3)
                    if probe.returncode == 0 and probe.stdout.strip():
                        parts = probe.stdout.strip().split(",")
                        if len(parts) >= 3:
                            width = int(parts[0]) if parts[0] else None
                            height = int(parts[1]) if parts[1] else None
                            duration = float(parts[2]) if parts[2] else None
                except Exception:
                    pass

                # 导出历史下载按钮走 /__xmedia_media__/<realpath>（见
                # studio_ui.html 的 exp-download），该路由只放行 external_files
                # 白名单里的文件。导出产物是项目自己的文件，逐个登记进白名单
                # （精确到文件级，不放宽目录），否则下载拿到的是 404 文本。
                self.external_files.add(os.path.realpath(fpath))
                items.append({
                    "filename": fname,
                    "path": fpath,
                    "size": stat.st_size,
                    "created": time.strftime("%Y-%m-%d %H:%M:%S",
                                             time.localtime(stat.st_mtime)),
                    "created_ts": stat.st_mtime,
                    "duration": duration,
                    "width": width,
                    "height": height,
                    "format": fname.split(".")[-1].lower(),
                })
            except OSError:
                continue

        # 按创建时间倒序（最新在前）
        items.sort(key=lambda x: x["created_ts"], reverse=True)

        total = len(items)
        start = (page - 1) * page_size
        end = start + page_size
        return {
            "items": items[start:end],
            "total": total,
            "page": page,
            "page_size": page_size,
        }


    def _export_history_delete(self, body):
        """删除导出文件。
        body: { "project": "...", "filename": "..." }"""
        project = str(body.get("project") or "").strip()
        filename = str(body.get("filename") or "").strip()

        if not filename:
            raise RuntimeError("缺少 filename")

        # 安全性：只允许删除项目目录下的导出文件
        if project:
            proj_dir = os.path.join(self._projects_root(), project)
        elif self.spec_dir:
            proj_dir = self.spec_dir
        else:
            raise RuntimeError("未指定项目，且当前无打开项目")

        if not os.path.isdir(proj_dir):
            raise RuntimeError("项目不存在")

        # 防止路径遍历
        filename = os.path.basename(filename)
        fpath = os.path.join(proj_dir, filename)
        fpath_real = os.path.realpath(fpath)
        proj_dir_real = os.path.realpath(proj_dir)

        if not fpath_real.startswith(proj_dir_real + os.sep) and fpath_real != proj_dir_real:
            raise RuntimeError("非法文件路径")

        if not os.path.isfile(fpath_real):
            raise RuntimeError("文件不存在")

        # 校验是导出文件（防止误删 spec.json 等关键文件）
        name_prefix = os.path.basename(proj_dir)
        export_pattern = re.compile(
            rf"^{re.escape(name_prefix)}\s+\d{{4}}-\d{{2}}-\d{{2}}\s+\d{{2}}\.\d{{2}}\.(mp4|webm|mov)$",
            re.IGNORECASE)
        legacy_pattern = re.compile(
            r"^spec\s+\d{4}-\d{2}-\d{2}\s+\d{2}\.\d{2}\.(mp4|webm|mov)$",
            re.IGNORECASE)
        if not (export_pattern.match(filename) or legacy_pattern.match(filename)):
            raise RuntimeError("只能删除导出产物文件")

        os.remove(fpath_real)
        return {"ok": True, "filename": filename}


    def _project_rename(self, body):
        """项目重命名（HF 顶栏的铅笔行内编辑）：目录改名 + 返回新 url。
        服务实例状态由前端跳转新 url 时的 open_project 重建，无需原地
        重绑——但当前打开的就是该项目时，先解绑避免父页残留引用。"""
        import shutil
        name = str(body.get("name") or "").strip()
        new_name = str(body.get("new_name") or "").strip()
        if not re.fullmatch(r"[\w\-]+", new_name or ""):
            raise RuntimeError("项目名只能是字母/数字/下划线/连字符")
        if name == new_name:
            return {"ok": True, "name": new_name,
                    "url": "/project/" + new_name}
        root = self._projects_root()
        d_old = os.path.join(root, name)
        d_new = os.path.join(root, new_name)
        if not os.path.isdir(d_old):
            raise RuntimeError(f"项目 {name} 不存在")
        if os.path.isdir(d_new):
            raise RuntimeError(f"项目 {new_name} 已存在")
        os.rename(d_old, d_new)
        # 打开中的项目被改名：解绑契约/spec 引用（前端随即跳新地址）。
        if self.spec_path and \
                os.path.dirname(os.path.abspath(self.spec_path)) == \
                os.path.abspath(d_old):
            self.contract_path = os.path.join(d_new, "contract.html")
            self.spec_path = os.path.join(d_new, "spec.json")
            self.spec_dir = d_new
        return {"ok": True, "name": new_name,
                "url": "/project/" + new_name}


    def _project_delete(self, body):
        """项目删除（HF 管理能力）：整目录 rmtree。当前打开的项目
        被删时解绑引用（前端随即跳 Home）。"""
        import shutil
        name = str(body.get("name") or "").strip()
        if not re.fullmatch(r"[\w\-]+", name or ""):
            raise RuntimeError("项目名不合法")
        d = os.path.realpath(os.path.join(self._projects_root(), name))
        root = os.path.realpath(self._projects_root())
        if not d.startswith(root + os.sep) or not os.path.isdir(d):
            raise RuntimeError(f"项目 {name} 不存在")
        with self._lock:
            if self.spec_path and os.path.realpath(
                    os.path.dirname(self.spec_path)) == d:
                # 打开中的项目：解绑（前端跳 Home 重建上下文）
                self.contract_path = None
                self.spec_path = None
                self.spec_dir = None
                self.current_spec = {}
                self.current_html = ""
            # 编辑器/缩略图线程可能在删目录的同时写入（用户点删除时页面
            # 仍在轮询 thumbs/sb-frames）。先容忍竞争，再校验是否真的删掉，
            # 失败给明确原因——此前 rmtree 抛错会直接断连（前端静默失败）。
            try:
                shutil.rmtree(d)
            except OSError:
                shutil.rmtree(d, ignore_errors=True)
            if os.path.isdir(d):
                raise RuntimeError(
                    f"项目 {name} 删除失败（目录仍存在，可能被其他进程占用）")
        return {"ok": True, "name": name}


    def open_project(self, name):
        """Home → 编辑视图：重绑到项目目录的契约页/spec（单用户本地
        服务，直接重绑实例状态可接受）。"""
        d = os.path.join(self._projects_root(), name)
        html = os.path.join(d, "contract.html")
        spec = os.path.join(d, "spec.json")
        if not (re.fullmatch(r"[\w\-]+", name or "")
                and os.path.isfile(html) and os.path.isfile(spec)):
            raise RuntimeError(f"项目 {name} 不存在")
        with self._lock:
            self.contract_path = html
            self.spec_path = spec
            self.spec_dir = d
            with open(html, "r", encoding="utf-8") as f:
                self.current_html = f.read()
            self.current_spec = self._load_spec()
            self._register_spec_paths(self.current_spec)
            if self._needs_recompose():
                try:
                    self._compose()
                except Exception:
                    pass
            self._mix_key = None


    def _project_create(self, body):
        """一句话新建项目：Arc 叙事计划 → 骨架 spec → 契约页 → 可编辑。"""
        import storyboard
        import compose
        import validate
        name = str(body.get("name") or "").strip()
        arc = str(body.get("arc") or "launch")
        message = str(body.get("message") or "").strip()
        blank = bool(body.get("blank"))
        if not name:
            # Home 表单承诺「项目名（可选，默认自动）」：自动名 = Arc +
            # 时间戳（正则合法 + 可读），冲突追加序号。
            prefix = "video" if blank else arc
            name = f"{prefix}-{time.strftime('%m%d-%H%M%S')}"
            root = self._projects_root()
            k = 2
            while os.path.isdir(os.path.join(root, name)):
                name = f"{name}-{k}"
                k += 1
        if not re.fullmatch(r"[\w\-]+", name):
            raise RuntimeError("项目名只能是字母/数字/下划线/连字符")
        if not blank and arc not in storyboard.ARCS:
            raise RuntimeError(f"未知 Arc「{arc}」")
        if not blank and not message:
            raise RuntimeError("缺 message（一句话论点）")
        d = os.path.join(self._projects_root(), name)
        if os.path.isdir(d):
            raise RuntimeError(f"项目 {name} 已存在")
        os.makedirs(d, exist_ok=True)
        if blank:
            # 编辑器内「新建视频」：空白工程 + 一个标题占位镜，不跑向导
            spec = {
                "schema_version": "1.0",
                "composition": {"id": name,
                                "format": str(body.get("format") or "16:9"),
                                "fps": int(body.get("fps") or 30)},
                "sfx": {"enabled": True},
                "transitions": {"type": "fade", "duration": 0.45},
                "scenes": [{
                    "type": "title", "kicker": "NEW PROJECT",
                    "text": "新视频",
                    "subtitle": "在左侧对话或属性面板开始编辑",
                    "duration": 3, "bg": "#0f1117",
                    "animation": "fade_in_up", "transition": "fade"}],
            }
        else:
            spec = storyboard.build(
                arc, message, audience=str(body.get("audience") or ""),
                mood=str(body.get("mood") or ""),
                fmt=str(body.get("format") or "9:16"),
                fps=int(body.get("fps") or 30),
                voice=str(body.get("voice") or "Tingting"))
            spec["composition"]["id"] = name
        # 品牌 kit 注入（HF brand kits 语义）：Make Something 向导显式
        # 选 kit > workspace default pin > 无品牌保持 Arc 默认色板。
        brand_name = "" if blank else str(body.get("brand") or "").strip()
        if not brand_name:
            try:
                broot = os.path.expanduser(os.environ.get(
                    "XMEDIA_BRAND_DIR", "~/.xmedia/brands"))
                pin = os.path.join(broot, ".default")
                if os.path.isfile(pin):
                    brand_name = open(pin, encoding="utf-8").read().strip()
            except OSError:
                brand_name = ""
        if brand_name:
            try:
                broot = os.path.expanduser(os.environ.get(
                    "XMEDIA_BRAND_DIR", "~/.xmedia/brands"))
                bfile = os.path.join(broot, brand_name + ".json")
                if os.path.isfile(bfile):
                    brand = json.load(open(bfile, encoding="utf-8"))
                    sys.path.insert(0, TOOLS_DIR)
                    import agent
                    spec, _ = agent.apply_brand(spec, brand)
            except (OSError, json.JSONDecodeError, ValueError):
                pass
        spec_file = os.path.join(d, "spec.json")
        with open(spec_file, "w", encoding="utf-8") as f:
            json.dump(spec, f, ensure_ascii=False, indent=1)
            f.write("\n")
        # 手动绑定（open_project 要求契约页已生成，而这里正是要生成它）
        with self._lock:
            self.contract_path = os.path.join(d, "contract.html")
            self.spec_path = spec_file
            self.spec_dir = d
            self.current_spec = spec
            self._register_spec_paths(spec)
            self._compose()   # 写项目目录的 contract.html
            findings, errors, _, _ = validate.validate(self.current_html)
        # 首剪的听觉维度（HF first-cut 产出"能看能听"的一条）：旁白
        # 后台生成——用户跳进编辑器时分镜已就绪，TTS 完成后刷新即见。
        # 线程失败静默（无 say/音色环境 TTS 失败是常态）。空白工程不跑。
        if not blank:
            threading.Thread(target=self._safe_tts, args=(spec_file,),
                             daemon=True).start()
        return {"name": name, "url": "/project/" + name,
                "scenes": len(spec.get("scenes") or []),
                "errors": errors}


    def _project_path(self):
        return os.path.join(self._spec_root(), "project.json")


    def _load_runs(self):
        try:
            with open(self._project_path(), encoding="utf-8") as f:
                data = json.load(f)
            if isinstance(data, dict) and isinstance(data.get("runs"), list):
                return data["runs"]
        except (OSError, json.JSONDecodeError, ValueError):
            pass
        return []


    def _save_runs(self, runs):
        data = {"name": os.path.splitext(os.path.basename(
                    self.spec_path or "project"))[0],
                "updated": time.strftime("%Y-%m-%dT%H:%M:%S"),
                "runs": runs}
        try:
            with open(self._project_path(), "w", encoding="utf-8") as f:
                json.dump(data, f, ensure_ascii=False)
        except OSError:
            pass


    def _record_run(self, message="", backend="rule"):
        """spec 变更前记录快照（run 栈）：{ts, message, backend,
        spec_before}。持久化到 <spec 根>/project.json，上限 20 轮。"""
        runs = self._load_runs()
        runs.append({"ts": time.strftime("%Y-%m-%dT%H:%M:%S"),
                     "message": str(message)[:200],
                     "backend": backend,
                     "spec_before": self.current_spec})
        del runs[:-self.PROJECT_RUNS_MAX]
        self._save_runs(runs)


    def _undo_run(self, idx):
        """撤销第 idx 轮（0-based）：恢复该轮之前的状态，丢弃该轮及之后
        的所有轮（时间线一致性）。"""
        runs = self._load_runs()
        if not runs:
            raise RuntimeError("当前没有可撤销的历史记录")
        if idx is None or not (0 <= idx < len(runs)):
            idx = len(runs) - 1
        run = runs[idx]
        spec_before = run.get("spec_before")
        if not isinstance(spec_before, dict) or not spec_before.get("scenes"):
            raise RuntimeError(f"run {idx} 没有可恢复的快照")
        runs = runs[:idx]
        self._save_runs(runs)
        self._restore_trash(run.get("gc_batch"))  # 只恢复这轮清理的资源
        return self._apply_spec(spec_before, record=False)


    def _run_import(self, opts):
        import importer
        raw = str(opts.get("dir") or "").strip()
        # 容忍从 Finder / 终端粘贴时带上的引号
        if len(raw) >= 2 and raw[0] == raw[-1] and raw[0] in "\"'“”‘’":
            raw = raw[1:-1].strip()
        src = os.path.expanduser(raw)
        # 相对路径按 spec 目录解析，避免受服务进程 CWD 影响（与缩略图同源）。
        if src and not os.path.isabs(src):
            cand = os.path.join(self._spec_root(), src)
            if os.path.exists(cand):
                src = cand
        if not src:
            raise RuntimeError(
                "请提供素材路径，例如「导入 ~/Downloads/2026-11-15」或"
                "「导入 ~/Movies/kpl.mp4」，也可以点「导入素材」按钮选择。")
        if not os.path.exists(src):
            raise RuntimeError(
                f"路径不存在：{src}，请检查拼写，或改用「导入素材」按钮选择"
                f"文件 / 目录")
        if not os.path.isfile(src) and not os.path.isdir(src):
            raise RuntimeError(f"既不是文件也不是目录：{src}")
        captions = os.path.expanduser(str(opts.get("captions") or ""))
        spec, notes = importer.build_spec(
            src, self._spec_root(),
            fmt=opts.get("format") or "16:9",
            fps=int(opts.get("fps") or 30),
            asr=bool(opts.get("asr")),
            captions_file=captions,
            endcard=bool(opts.get("endcard")),
            brand=opts.get("brand") or "xmedia-kit",
            tagline=opts.get("tagline") or "",
            bg=opts.get("bg") or "#000000",
            sfx=bool(opts.get("sfx")),
            provider=opts.get("provider") or "auto")
        # 记住「上次导入位置」：单文件时记它所在目录，方便下次复用。
        self.last_import_dir = (os.path.dirname(src)
                                if os.path.isfile(src) else src)
        # 合并策略：默认「替换」——时间轴只留本次导入的素材，避免上一次
        # 导入的内容残留在新素材前面；只有显式 append=true（或旧参数
        # replace=false）才追加到末尾。
        do_append = bool(opts.get("append")) or opts.get("replace") is False
        if do_append:
            dup = self._duplicate_note(spec)
            if dup:
                notes.append(dup)
            merged = self._append_import(spec)
        else:
            merged = self._replace_import(spec)
        # 导入前快照，供「撤销导入」回滚（替换是破坏性的，必须留后路）。
        import copy
        prev = copy.deepcopy(self.current_spec) if self.current_spec else None
        composed = self._apply_spec(merged)
        if prev and (prev.get("scenes") or []):
            self._undo_spec = prev
            self._undo_label = "{} 场景 · {:.2f}s".format(
                len(prev.get("scenes") or []),
                sum(float(s.get("duration") or 0)
                    for s in prev.get("scenes") or []))
        else:
            self._undo_spec = None
            self._undo_label = ""
        # 新导入会覆盖上一次的撤销/重做链，重做栈随之清空。
        self._redo_spec = None
        self._redo_label = ""
        if not do_append:
            notes.append("已替换时间轴（仅保留本次导入）；勾选「追加到当前"
                         "时间轴」可保留原有内容")
        return {"dir": src, "notes": notes,
                "single_file": os.path.isfile(src),
                "mode": "append" if do_append else "replace",
                "can_undo": bool(self._undo_spec),
                "composed": composed,
                "spec": self.current_spec}


    def _duplicate_note(self, new_spec):
        """导入的素材与现有场景同文件时返回提示文案，否则空串。"""
        try:
            existing = set()
            for sc in (self.current_spec or {}).get("scenes") or []:
                v = sc.get("video")
                if isinstance(v, str) and v:
                    p = v if os.path.isabs(v) else os.path.join(
                        self._spec_root(), v)
                    existing.add(os.path.realpath(p))
            for sc in new_spec.get("scenes") or []:
                v = sc.get("video")
                if not isinstance(v, str) or not v:
                    continue
                p = v if os.path.isabs(v) else os.path.join(
                    self._spec_root(), v)
                if os.path.realpath(p) in existing:
                    return ("提示：该素材已在时间轴上，本次为追加；若要只保留"
                            "本次导入，取消勾选「追加到当前时间轴」。")
        except Exception:
            pass
        return ""


    def _append_import(self, new_spec):
        """非破坏性导入：把导入的场景追加到当前时间轴末尾，保留当前
        的 composition / 背景 / 转场 / SFX 等全局设置；导入的全局字幕段
        按当前总时长偏移后并入。当前无内容时直接采用导入结果。"""
        import copy
        import asr
        base = copy.deepcopy(self.current_spec or {})
        if not (base.get("scenes")):
            return new_spec
        base.setdefault("scenes", [])
        cur_total = 0.0
        if self.current_html:
            try:
                cur_total = parse_total(self.current_html,
                                        parse_scenes(self.current_html))
            except Exception:
                cur_total = 0.0
        caps = new_spec.get("captions")
        if isinstance(caps, dict) and caps.get("segments"):
            shifted = []
            for seg in caps["segments"]:
                s = dict(seg)
                s["start"] = round((s.get("start") or 0) + cur_total, 3)
                s["end"] = round((s.get("end") or 0) + cur_total, 3)
                shifted.append(s)
            existing = base.get("captions", {}) or {}
            merged_segs = list(existing.get("segments", [])) + shifted
            base["captions"] = {"enabled": True,
                                "segments": asr.normalize_segments(merged_segs)}
        base["scenes"].extend(new_spec.get("scenes", []))
        return base


    def _replace_import(self, new_spec):
        """破坏性导入：整条时间轴换成本次素材（默认行为）。

        只保留导入 spec 自身的 composition / 背景 / 转场 / SFX，避免上一
        次导入的画面、字幕、BGM 残留到新素材前面。"""
        import copy
        spec = copy.deepcopy(new_spec or {})
        spec.setdefault("schema_version", "1.0")
        spec.setdefault("scenes", [])
        return spec


    def _undo_import(self):
        """把时间轴回滚到最近一次导入前的状态；被丢弃的状态压入重做栈。"""
        if not self._undo_spec:
            raise RuntimeError("没有可撤销的导入")
        spec = self._undo_spec
        label = self._undo_label
        # 撤销前的当前状态存入重做栈，供一键还原。
        discarded = copy.deepcopy(self.current_spec) if self.current_spec else None
        discarded_label = "{} 场景 · {:.2f}s".format(
            len((discarded or {}).get("scenes") or []),
            sum(float(s.get("duration") or 0)
                for s in (discarded or {}).get("scenes") or []))
        self._undo_spec = None
        self._undo_label = ""
        self._redo_spec = discarded
        self._redo_label = discarded_label
        composed = self._apply_spec(spec)
        return {"restored": label,
                "restored_scenes": len((spec.get("scenes") or [])),
                "restored_duration": round(sum(
                    float(s.get("duration") or 0)
                    for s in (spec.get("scenes") or [])), 2),
                "can_redo": bool(self._redo_spec),
                "redo_label": self._redo_label,
                "composed": composed,
                "spec": self.current_spec}


    def _redo_import(self):
        """重做：恢复刚刚被撤销丢弃的导入后状态。"""
        if not self._redo_spec:
            raise RuntimeError("没有可重做的导入")
        spec = self._redo_spec
        label = self._redo_label
        self._redo_spec = None
        self._redo_label = ""
        # 重做后的状态重新可撤销（回到导入前）。
        self._undo_spec = copy.deepcopy(self.current_spec) if self.current_spec else None
        self._undo_label = label
        composed = self._apply_spec(spec)
        return {"restored": label,
                "restored_scenes": len((spec.get("scenes") or [])),
                "restored_duration": round(sum(
                    float(s.get("duration") or 0)
                    for s in (spec.get("scenes") or [])), 2),
                "can_undo": bool(self._undo_spec),
                "undo_label": self._undo_label,
                "composed": composed,
                "spec": self.current_spec}


    def _trash_root(self):
        root = self.spec_dir
        return os.path.join(root, ".trash") if root else None


    def _gc_orphan_assets(self, include_exports=False):
        """清理 spec 不再引用的生成资源，返回 {moved, batch}。
        include_exports=True（时间轴已清空）时一并清理旧导出与素材库。"""
        root = self.spec_dir
        if not root or not os.path.isdir(root) or self.current_spec is None:
            return {"moved": [], "batch": None}
        spec_text = json.dumps(self.current_spec, ensure_ascii=False)
        candidates = []
        scan_dirs = ["voice"]
        if include_exports:
            scan_dirs += ["assets", "imported"]
        for sub in scan_dirs:
            base = os.path.join(root, sub)
            if not os.path.isdir(base):
                continue
            for cur, dirs, files in os.walk(base):
                dirs[:] = [d for d in dirs if not d.startswith(".")]
                for fn in files:
                    if not fn.startswith("."):
                        candidates.append(
                            os.path.relpath(os.path.join(cur, fn), root))
        if include_exports:
            for fn in sorted(os.listdir(root)):
                p = os.path.join(root, fn)
                if (os.path.isfile(p) and not fn.startswith(".") and
                        (self._GEN_EXPORT_RE.match(fn) or
                         fn in self._GEN_ROOT_FILES)):
                    candidates.append(fn)
        batch = time.strftime("%Y%m%d-%H%M%S")
        dest_root = os.path.join(self._trash_root(), batch)
        n = 1
        while os.path.exists(dest_root):   # 同一秒内多次清理不能合并批次
            batch = time.strftime("%Y%m%d-%H%M%S") + f"-{n}"
            dest_root = os.path.join(self._trash_root(), batch)
            n += 1
        moved = []
        for rel in candidates:
            if rel in spec_text or os.path.basename(rel) in spec_text:
                continue
            src = os.path.join(root, rel)
            dest = os.path.join(dest_root, rel)
            try:
                os.makedirs(os.path.dirname(dest), exist_ok=True)
                shutil.move(src, dest)
                moved.append(rel)
            except OSError:
                continue
        if moved:
            try:
                with open(os.path.join(dest_root, "manifest.json"),
                          "w", encoding="utf-8") as f:
                    json.dump({"ts": batch, "files": moved}, f,
                              ensure_ascii=False)
            except OSError:
                pass
        return {"moved": moved, "batch": batch if moved else None}


    def _restore_trash(self, batch):
        """撤销时把 .trash 中指定批次搬回原位（不覆盖现有文件）。"""
        trash = self._trash_root()
        root = self.spec_dir
        if not batch or not trash or not root or not os.path.isdir(trash):
            return 0
        restored = 0
        bdir = os.path.join(trash, batch)
        if os.path.isdir(bdir):
            for cur, dirs, files in os.walk(bdir):
                dirs[:] = [d for d in dirs if not d.startswith(".")]
                for fn in files:
                    if cur == bdir and fn == "manifest.json":
                        continue
                    src = os.path.join(cur, fn)
                    dest = os.path.join(root, os.path.relpath(src, bdir))
                    if os.path.exists(dest):
                        continue
                    try:
                        os.makedirs(os.path.dirname(dest) or root,
                                    exist_ok=True)
                        shutil.move(src, dest)
                        restored += 1
                    except OSError:
                        continue
            shutil.rmtree(bdir, ignore_errors=True)
        return restored


    def _set_run_gc_batch(self, batch):
        """把本次清理批次记到刚压入的 run 上，撤销时只回滚这一批。"""
        if not batch:
            return
        runs = self._load_runs()
        if not runs:
            return
        runs[-1]["gc_batch"] = batch
        self._save_runs(runs)

