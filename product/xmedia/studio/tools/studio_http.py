"""xmedia Studio HTTP 路由与静态/媒体服务层（make_handler + studio_ui）。

从 studio.py 拆出，将 HTTP 传输与路由分发从 StudioServer 业务编排中解耦。
"""

import base64
import copy
import hashlib
import json
import mimetypes
import os
import re
import subprocess
import sys
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

from studio_contract import (  # noqa: E402
    PREVIEW_MIX_URL, parse_audio_tracks, parse_scenes, parse_total)
from studio_home import home_html  # noqa: E402
from studio_media import THUMB_EXTS, THUMBS_PREFIX  # noqa: E402
from studio_preview import (  # noqa: E402
    EXTERNAL_ASSET_PREFIX, ROOT_ASSET_PREFIX, inject)

AUDIO_EXTS = {".wav", ".mp3", ".m4a", ".aac"}
# importer 支持的实拍素材类型：导入 ~/Downloads/*.mkv 之类的素材后，
# 预览页也要能经 HTTP 取到（否则 <video src="/Users/..."> 直接 404）。
IMPORT_MEDIA_EXTS = ({".mp4", ".mov", ".mkv", ".avi", ".webm", ".m4v"} |
                     {".flac", ".ogg"} | {".srt", ".vtt"})
FILE_EXTS = AUDIO_EXTS | IMPORT_MEDIA_EXTS | {
    ".txt", ".json", ".html", ".png", ".jpg", ".jpeg", ".webp", ".svg",
    ".js", ".css"}
BUILTIN_LOTTIE_TEMPLATE = {
    "name": "lottie-pulse",
    "description": "内置 Lottie 动效：脉冲光环与呼吸核心",
    "slots": ["src", "speed", "loop"],
    "preview_html": (
        '<div class="tpl-lottie-pulse">'
        '<svg viewBox="0 0 512 512" aria-hidden="true">'
        '<defs><radialGradient id="lottie-glow">'
        '<stop offset="0" stop-color="#ff6ba8" stop-opacity=".55"/>'
        '<stop offset="1" stop-color="#ff6ba8" stop-opacity="0"/>'
        '</radialGradient></defs>'
        '<circle cx="256" cy="256" r="210" fill="url(#lottie-glow)"/>'
        '<circle class="lottie-ring" cx="256" cy="256" r="126" '
        'fill="none" stroke="#ff6ba8" stroke-width="26"/>'
        '<circle class="lottie-core" cx="256" cy="256" r="62" '
        'fill="#ff6ba8"/>'
        '</svg><strong>Lottie 动效</strong>'
        '<span>脉冲 · 循环 · 本地 JSON</span></div>'),
    "preview_css": (
        '.tpl-lottie-pulse{height:100%;display:flex;flex-direction:column;'
        'align-items:center;justify-content:center;gap:18px;'
        'background:radial-gradient(circle at 50% 42%,#321b35 0%,'
        '#11131a 58%,#0b0c12 100%);color:#fff;font-family:Inter,'
        "'PingFang SC',sans-serif;}"
        '.tpl-lottie-pulse svg{width:36%;height:60%;overflow:visible;}'
        '.tpl-lottie-pulse strong{font-size:52px;letter-spacing:-.03em;}'
        '.tpl-lottie-pulse span{font-size:25px;color:#c7a6bd;'
        'letter-spacing:.08em;text-transform:uppercase;}'
        '.lottie-ring,.lottie-core{transform-box:fill-box;'
        'transform-origin:center;animation:lottie-pulse 1.2s '
        'ease-in-out infinite alternate;}'
        '.lottie-core{animation-delay:-.35s;}'
        '@keyframes lottie-pulse{from{transform:scale(.82);opacity:.58;}'
        'to{transform:scale(1.08);opacity:1;}}'),
}
# 视频缩略图（从源视频抽帧）缓存目录与只读服务前缀。仅允许 spec 登记过
# 或项目 / spec 目录内的视频，绝不暴露任意磁盘路径。
# 浏览器上传走内存，超大素材请用「本机目录路径」零拷贝导入。
MAX_UPLOAD_BYTES = 512 * 1024 * 1024

# Studio UI：独立文件按请求读取——UI 改动刷新浏览器即生效
# （无需重启服务，工程级开发闭环）。
STUDIO_UI_PATH = os.path.join(TOOLS_DIR, "studio_ui.html")

# ffmpeg/ffprobe 子进程的环境净化：托管运行时（及部分 IDE）会注入
# LD_LIBRARY_PATH 指向自带库，与系统 ffmpeg 的插件依赖
# （rubberband/zimg 等的 GLIBCXX 版本）冲突——实测抽帧/波形全数失败。
# 统一剥掉该变量再 spawn（THUMB/waveform/bake 探测共用）。
# 1x1 透明占位 PNG：Home 预览图（arc-preview/project-thumb）缺失时
# 返回它而非 404——前端有色块兜底，但浏览器对 <img> 的 404 一定会刷
# console 红字；透明图让兜底色块透出来，console 保持干净。
_TRANSPARENT_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR4nGNg"
    "YGBgAAAABQABh6FO1AAAAABJRU5ErkJggg==")

_OPENCODE_HTTP_BASE = "https" + "://opencode.ai/inference/v1"
_DEEPSEEK_HTTP_BASE = "https" + "://api.deepseek.com/chat/completions"
_OPENCODE_FALLBACK = [
    {"id": "hy4-flash-free", "name": "Hy4 flash", "vendor": "hunyuan", "baseUrl": _OPENCODE_HTTP_BASE},
    {"id": "deepseek-v4.1-flash-free", "name": "DeepSeek-V4.1-Flash", "vendor": "opencode", "baseUrl": _OPENCODE_HTTP_BASE},
    {"id": "big-pickle", "name": "Big Pickle", "vendor": "opencode", "baseUrl": _OPENCODE_HTTP_BASE},
    {"id": "minimax-m2.5-free", "name": "MiniMax-M2.5", "vendor": "opencode", "baseUrl": _OPENCODE_HTTP_BASE},
    {"id": "mimo-v2.6-flash-free", "name": "MiMo-V2.6-Flash", "vendor": "opencode", "baseUrl": _OPENCODE_HTTP_BASE},
    {"id": "nemotron-3-super-free", "name": "Nemotron-3-Super", "vendor": "opencode", "baseUrl": _OPENCODE_HTTP_BASE},
    {"id": "gpt-5-nano", "name": "GPT-5-Nano", "vendor": "opencode", "baseUrl": _OPENCODE_HTTP_BASE},
]
_DEEPSEEK_PRESETS = [
    {"id": "deepseek-v4-flash", "name": "deepseek-v4-flash (V4 · 快速经济 · 推荐)", "baseUrl": _DEEPSEEK_HTTP_BASE},
    {"id": "deepseek-v4-pro", "name": "deepseek-v4-pro (V4 · 旗舰 · 最强推理)", "baseUrl": _DEEPSEEK_HTTP_BASE},
    {"id": "deepseek-chat", "name": "deepseek-chat (V3 旧接口 · A/B 对比用)", "baseUrl": _DEEPSEEK_HTTP_BASE},
    {"id": "deepseek-reasoner", "name": "deepseek-reasoner (V3 旧接口 · 深度推理)", "baseUrl": _DEEPSEEK_HTTP_BASE},
]


def _normalize_studio_ep(raw_url):
    u = str(raw_url or "").strip().rstrip("/")
    if not u:
        return ""
    low = u.lower()
    if low == "cli://opencode":
        return _OPENCODE_HTTP_BASE
    if low.startswith("cli://"):
        return ""
    return u


def _scan_local_workbuddy_models():
    out, seen = [], set()
    for rel in (".workbuddy-ai/models.json", ".workbuddy/models.json", ".codebuddy/models.json"):
        fp = os.path.expanduser(os.path.join("~", rel))
        if not os.path.isfile(fp):
            continue
        try:
            parsed = json.load(open(fp, encoding="utf-8"))
        except Exception:
            continue
        items = []
        if isinstance(parsed, list):
            items = parsed
        elif isinstance(parsed, dict):
            for k in ("models", "availableModels", "customModels"):
                if isinstance(parsed.get(k), list):
                    items.extend(parsed[k])
        for rec in items:
            if not isinstance(rec, dict):
                continue
            mid = str(rec.get("id") or rec.get("model") or rec.get("modelId") or rec.get("name") or "").strip()
            if not mid or mid.lower() in seen:
                continue
            ep = _normalize_studio_ep(rec.get("url") or rec.get("baseUrl") or rec.get("baseURL") or "")
            if not ep:
                continue
            seen.add(mid.lower())
            out.append({
                "id": mid,
                "name": str(rec.get("name") or rec.get("displayName") or rec.get("title") or mid).strip() or mid,
                "vendor": str(rec.get("vendor") or rec.get("provider") or "").strip(),
                "baseUrl": ep,
            })
    return out


def _load_model_catalog():
    """Load the same scanned model catalog as Xmedia Host Copilot (~/.xmedia/model-catalog.json),
    falling back to local WorkBuddy models.json + OpenCode free presets."""
    oc_list, wb_list = [], []
    oc_seen, wb_seen = set(), set()
    cat_path = os.path.expanduser("~/.xmedia/model-catalog.json")
    if os.path.isfile(cat_path):
        try:
            cat = json.load(open(cat_path, encoding="utf-8"))
            for m in (cat.get("opencode") or []):
                if not isinstance(m, dict):
                    continue
                mid = str(m.get("id") or "").strip()
                if not mid or mid.lower() in oc_seen:
                    continue
                oc_seen.add(mid.lower())
                ep = _normalize_studio_ep(m.get("baseUrl")) or _OPENCODE_HTTP_BASE
                oc_list.append({
                    "id": mid,
                    "name": str(m.get("name") or mid).strip() or mid,
                    "vendor": str(m.get("vendor") or "").strip(),
                    "baseUrl": ep,
                })
            for m in (cat.get("workbuddy") or []):
                if not isinstance(m, dict):
                    continue
                mid = str(m.get("id") or "").strip()
                ep = _normalize_studio_ep(m.get("baseUrl"))
                if not mid or not ep or mid.lower() in wb_seen:
                    continue
                wb_seen.add(mid.lower())
                wb_list.append({
                    "id": mid,
                    "name": str(m.get("name") or mid).strip() or mid,
                    "vendor": str(m.get("vendor") or "").strip(),
                    "baseUrl": ep,
                })
        except Exception:
            pass
    if not wb_list:
        wb_list = _scan_local_workbuddy_models()
    if not oc_list:
        oc_list = list(_OPENCODE_FALLBACK)
    return {"opencode": oc_list, "workbuddy": wb_list, "deepseek": list(_DEEPSEEK_PRESETS)}


def studio_ui():
    """构建版本角标（右下 build <hash6>）：内容寻址——页面渲染的角标
    直接暴露浏览器加载的是哪个构建，判定「旧页面 vs bug」一锤定音。"""
    try:
        with open(STUDIO_UI_PATH, "r", encoding="utf-8") as f:
            html = f.read()
    except OSError:
        return "<html><body><p>studio_ui.html 缺失</p></body></html>"
    tag = hashlib.md5(html.encode("utf-8")).hexdigest()[:6]
    # 关键帧编辑器：独立分片经注入点加载，不改 studio_ui.html 产物，
    # 也不动 build-order.json 的行号契约（详见 tools/web/src/timeline/keyframes.js）。
    try:
        with open(os.path.join(TOOLS_DIR, "web", "src", "styles",
                               "keyframes.css"), "r", encoding="utf-8") as f:
            kf_css = f.read()
        with open(os.path.join(TOOLS_DIR, "web", "src", "timeline",
                               "keyframes.js"), "r", encoding="utf-8") as f:
            kf_js = f.read()
        kf_inject = ("<style>" + kf_css + "</style>" +
                     "<script>" + kf_js + "</script>")
    except OSError:
        kf_inject = ""
    return html.replace(
        "</body>",
        kf_inject +
        '<div id="build-tag">构建 ' + tag + '</div>'
        '<script>(function(){'
        'if(location.search.indexOf("diag=1")>=0){'
        'history.replaceState(null,"",location.pathname);}})();</script></body>')


def make_handler(server_ref):
    class Handler(BaseHTTPRequestHandler):
        def _send(self, code, body, ctype="application/json; charset=utf-8"):
            data = body.encode("utf-8") if isinstance(body, str) else body
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _json(self, obj, code=200):
            self._send(code, json.dumps(obj, ensure_ascii=False))

        def log_message(self, *args):
            pass

        def _do_get_impl(self):
            path = urllib.parse.urlparse(self.path).path
            srv = server_ref
            if path == "/":
                # Home 模式（--home 启动）= 项目管理页（稳定启动器）；
                # 直接指定契约页启动 = 编辑视图（旧行为兼容）。
                # 已有项目时根路径直接进最近编辑的项目，不再停在项目管理页
                # （管理/向导仍可从 /home 或左栏「项目」面板进入）。
                if srv.home_mode or not srv.contract_path:
                    projects = srv._projects_list()
                    if srv.home_mode and projects:
                        latest = max(projects,
                                     key=lambda p: p.get("updated") or "")
                        self.send_response(302)
                        self.send_header(
                            "Location", "/project/" +
                            urllib.parse.quote(latest["name"]))
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                    else:
                        self._send(200, home_html(projects),
                                   "text/html; charset=utf-8")
                else:
                    self._send(200, studio_ui(), "text/html; charset=utf-8")
            elif path == "/home":
                # 双模式通用的项目列表页：编辑器顶栏「‹ Home」的落点——
                # contract 模式下 "/" 是编辑器本身，面包屑需要独立路由。
                self._send(200, home_html(srv._projects_list()),
                           "text/html; charset=utf-8")
            elif path.startswith("/project/"):
                name = urllib.parse.unquote(
                    path[len("/project/"):]).strip("/")
                try:
                    srv.open_project(name)
                except RuntimeError as e:
                    self._send(404, str(e), "text/plain")
                    return
                self._send(200, studio_ui(), "text/html; charset=utf-8")
            elif path == "/api/templates":
                import compose
                registry = compose.load_custom_templates(
                    srv._spec_root())
                items = []
                for d in sorted(registry.values(),
                                key=lambda x: x.get("name", "")):
                    sample = dict(d.get("defaults") or {})
                    for s in (d.get("slots") or []):
                        sample.setdefault(s, s.replace("_", " ").title())
                    inner, css = compose.render_custom_template(d, sample, 0)
                    items.append({
                        "name": d.get("name", ""),
                        "description": d.get("description", ""),
                        "slots": d.get("slots", []),
                        "preview_html": inner,
                        "preview_css": css,
                    })
                items.insert(0, dict(BUILTIN_LOTTIE_TEMPLATE))
                self._json({"templates": items})
            elif path == "/api/digital-human/catalog":
                self._json(srv._digital_human_catalog())
            elif path.startswith("/api/digital-human/avatar/"):
                avatar_id = urllib.parse.unquote(
                    path[len("/api/digital-human/avatar/"):])
                data, ctype = srv._digital_human_avatar(avatar_id)
                self._send(200, data, ctype)
            elif path.startswith("/api/digital-human/jobs/"):
                job_id = urllib.parse.unquote(
                    path[len("/api/digital-human/jobs/"):])
                self._json(srv._digital_human_status(int(job_id)))
            elif path == "/api/brands":
                self._json(srv._brands_list())
            elif path.startswith("/api/brand-shot/"):
                # 品牌网页截图 / 多区域 product_surfaces
                nm = urllib.parse.unquote(path[len("/api/brand-shot/"):])
                if not re.fullmatch(r"[\w.\-]+", nm or ""):
                    self._send(404, "not found", "text/plain")
                    return
                q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                broot = os.path.realpath(srv._brands_dir())
                shots_root = os.path.realpath(os.path.join(broot, "shots"))
                req_file = (q.get("file") or [""])[0].strip()
                if req_file:
                    target = os.path.realpath(os.path.join(broot, req_file))
                    if not (target.startswith(shots_root + os.sep) and os.path.isfile(target)):
                        self._send(404, "not found", "text/plain")
                        return
                else:
                    target = os.path.join(shots_root, nm + "-home.jpg")
                    if not os.path.isfile(target):
                        jpath = os.path.join(broot, nm + ".json")
                        if os.path.isfile(jpath):
                            try:
                                sh = str(json.load(open(jpath, encoding="utf-8")).get("screenshot") or "")
                                if sh:
                                    cand = os.path.realpath(os.path.join(broot, sh))
                                    if cand.startswith(shots_root + os.sep):
                                        target = cand
                            except Exception:
                                pass
                if not os.path.isfile(target):
                    self._send(404, "not found", "text/plain")
                    return
                ext = os.path.splitext(target)[1].lower()
                ctype = {".png": "image/png", ".webp": "image/webp"}.get(ext, "image/jpeg")
                with open(target, "rb") as fh:
                    self._send(200, fh.read(), ctype)
            elif path.startswith("/api/brand-file/"):
                nm = urllib.parse.unquote(path[len("/api/brand-file/"):])
                q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                rel = (q.get("path") or [""])[0].strip()
                raw_mode = (q.get("raw") or [""])[0] == "1"
                broot, _stem = srv._resolve_brand_stem(nm)
                fp = os.path.realpath(os.path.join(broot, rel))
                if not (rel and fp.startswith(broot + os.sep) and os.path.isfile(fp)):
                    self._send(404, "not found", "text/plain")
                    return
                ext = os.path.splitext(fp)[1].lower()
                if raw_mode:
                    mime = {
                        ".woff2": "font/woff2", ".woff": "font/woff",
                        ".ttf": "font/ttf", ".otf": "font/otf",
                        ".mp3": "audio/mpeg", ".wav": "audio/wav",
                        ".m4a": "audio/mp4", ".aac": "audio/aac",
                        ".ogg": "audio/ogg", ".pdf": "application/pdf",
                    }.get(ext, "application/octet-stream")
                    with open(fp, "rb") as fh:
                        self._send(200, fh.read(), mime)
                    return
                txt_src = fp + ".txt" if (ext == ".pdf" and os.path.isfile(fp + ".txt")) else fp
                with open(txt_src, "r", encoding="utf-8", errors="replace") as fh:
                    self._json({"ok": True, "path": rel, "text": fh.read(40_000)})
            elif path.startswith("/api/brand-logo/"):
                self._serve_brand_logo(path[len("/api/brand-logo/"):])
            elif path.startswith("/api/project-thumb/"):
                # Home 项目卡缩略图（HF Home 卡片的项目截图同款）：
                # 分镜帧产物（__thumbs__/sb/）直读，无则 404（前端
                # 色块兜底）。s1 优先（首镜中点可能抽到入场半透明态）。
                nm = path[len("/api/project-thumb/"):]
                if not re.fullmatch(r"[\w\-]+", nm or ""):
                    self._send(404, "not found", "text/plain")
                    return
                for f in ("s1.jpg", "s0.jpg"):
                    jpg = os.path.join(srv._projects_root(), nm,
                                       "__thumbs__", "sb", f)
                    if os.path.isfile(jpg):
                        with open(jpg, "rb") as fh:
                            self._send(200, fh.read(), "image/jpeg")
                        return
                # 无分镜帧产物（html_bake 未跑）→ 透明占位，前端色块兜底
                self._send(200, _TRANSPARENT_PNG, "image/png")
            elif path.startswith("/api/arc-preview/"):
                arc = path[len("/api/arc-preview/"):]
                if not re.fullmatch(r"[\w\-]+", arc or ""):
                    self._send(404, "not found", "text/plain")
                    return
                jpg = os.path.expanduser(
                    f"~/.xmedia/arc-previews/{arc}.jpg")
                if not os.path.isfile(jpg):
                    # 无预览产物 → 透明占位（Arc 卡自带渐变条兜底）
                    self._send(200, _TRANSPARENT_PNG, "image/png")
                    return
                with open(jpg, "rb") as f:
                    self._send(200, f.read(), "image/jpeg")
            elif path == "/api/agent/chat/status":
                q = urllib.parse.parse_qs(urllib.parse.urlparse(
                    self.path).query)
                self._json(srv._agent_chat_status(
                    int((q.get("id") or ["0"])[0])))
            elif path == "/api/agent/chat/active":
                self._json(srv._active_agent_job())
            elif path == "/api/agent/history":
                self._json({"history": srv._chat_history_tail(limit=40)})
            elif path == "/api/agent/config":
                cfg = srv._effective_llm_config()
                self._json({"endpoint": cfg["endpoint"],
                            "model": cfg["model"],
                            "configured": cfg["configured"],
                            "catalog": _load_model_catalog()})
            elif path == "/api/projects":
                self._json({"projects": srv._projects_list()})
            elif path == "/api/state":
                import validate
                with srv._lock:
                    cur_html = srv.current_html
                    cur_spec = copy.deepcopy(srv.current_spec)
                    cur_spec_path = srv.spec_path
                    ref_video = srv.ref_video
                    last_import_dir = srv.last_import_dir
                    spec_root = srv._spec_root()
                    runs = srv._load_runs()
                    can_undo = bool(srv._undo_spec)
                    undo_label = srv._undo_label
                    can_redo = bool(srv._redo_spec)
                    redo_label = srv._redo_label
                findings, errors, _, _ = validate.validate(
                    cur_html, spec=cur_spec)
                scenes = parse_scenes(cur_html)
                audios = parse_audio_tracks(cur_html)
                total = parse_total(cur_html, scenes)
                w, h = srv._dims(cur_spec or {})
                llm_cfg = srv._effective_llm_config()
                presets = []
                try:
                    import compose
                    for k, v in sorted(compose._design_presets().items()):
                        c = v.get("colors") or {}
                        presets.append({
                            "name": k,
                            "description": v.get("description", ""),
                            "bg": c.get("bg_primary", ""),
                            "ink": c.get("text_primary", ""),
                            "accent": c.get("accent", ""),
                        })
                except Exception:
                    pass
                media_files = srv._scan_media_files(spec_root)
                project_files = srv._scan_project_files(spec_root)
                self._json({"spec": cur_spec,
                            "spec_path": cur_spec_path,
                            "duration": total, "scenes": scenes,
                            "audios": audios,
                            "width": w, "height": h,
                            "errors": errors,
                            "presets": presets,
                            "media_files": media_files,
                            "project_files": project_files,
                            "agent": {"llm": llm_cfg["configured"],
                                      "llm_model": llm_cfg["model"],
                                      "llm_endpoint": llm_cfg["endpoint"],
                                      "mcp": True,
                                      "cli": srv._agent_probe()["cli"]},
                            "ref_video": (EXTERNAL_ASSET_PREFIX +
                                          ref_video)
                                          if ref_video else None,
                            "runs": [{"idx": i, "ts": r.get("ts", ""),
                                      "message": r.get("message", ""),
                                      "backend": r.get("backend", "")}
                                     for i, r in enumerate(runs)],
                            "import": {
                                "last_dir": last_import_dir,
                                "spec_dir": spec_root,
                                "upload_max_mb":
                                    MAX_UPLOAD_BYTES // (1024 * 1024),
                                "can_undo": can_undo,
                                "undo_label": undo_label,
                                "can_redo": can_redo,
                                "redo_label": redo_label},
                            "findings": [{"level": lv, "message": msg}
                                         for lv, msg in findings]})
            elif path == "/api/import/cloud/status":
                self._json(srv._cloud_status())
            elif path == PREVIEW_MIX_URL:
                self._serve_mix()
            elif path == "/preview":
                with srv._lock:
                    mix_url = PREVIEW_MIX_URL if srv.preview_mix() else ""
                    cur_html = srv.current_html
                    ext_files = set(srv.external_files)
                self._send(200, inject(cur_html, for_http=True,
                                       mix_url=mix_url,
                                       external_files=ext_files),
                           "text/html; charset=utf-8")
            elif path == "/api/job/current":
                # 进行中的导出任务（expOpen 恢复进度显示用）：
                # job 还在跑 → {job: id}；无/已结束 → {job: None}。
                with srv._lock:
                    j = srv.job
                    if j and j.get("proc") and j["proc"].poll() is None:
                        self._json({"job": j["id"], "out": j.get("out", "")})
                    else:
                        self._json({"job": None})
            elif path == "/api/job":
                q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                try:
                    self._json(srv._job_status(int(q["id"][0])))
                except (RuntimeError, KeyError, ValueError) as e:
                    self._json({"error": str(e)}, 400)
            elif path == "/api/export/history":
                q = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
                # 构造类似 POST body 的参数对象
                body = {
                    "project": (q.get("project") or [""])[0],
                    "page": int((q.get("page") or ["1"])[0]),
                    "page_size": int((q.get("page_size") or ["20"])[0]),
                }
                self._json(srv._export_history_list(body))
            elif path == "/api/sb-frames":
                self._json(srv._sb_frames())
            elif path.startswith("/api/sb-frame/"):
                self._serve_sb_frame(
                    path[len("/api/sb-frame/"):])
            elif path == "/api/thumbs":
                q = urllib.parse.parse_qs(urllib.parse.urlparse(
                    self.path).query)
                raw = (q.get("path") or [""])[0]
                try:
                    n = max(1, min(24, int((q.get("n") or ["8"])[0])))
                    w = max(16, min(480, int((q.get("w") or ["120"])[0])))
                    h = max(16, min(480, int((q.get("h") or ["68"])[0])))
                    s0 = max(0.0, float((q.get("s") or ["0"])[0] or 0))
                    d0 = max(0.0, float((q.get("d") or ["0"])[0] or 0))
                    frames = srv.build_thumbs(raw, n=n, w=w, h=h,
                                              start=s0, dur=d0)
                    self._json({"ok": True, "frames": frames,
                                "count": len(frames)})
                except Exception as e:
                    self._json({"ok": False, "error": str(e), "frames": []}, 400)
            elif path == "/api/waveform":
                # 真实音频峰值（时间轴波形）。没有音轨返回 ok:true 且
                # peaks:null——这是"这条素材没声音"，不是错误，前端据此
                # 回退到示意波形并标注。
                q = urllib.parse.parse_qs(urllib.parse.urlparse(
                    self.path).query)
                raw = (q.get("path") or [""])[0]
                try:
                    n = max(8, min(400, int((q.get("n") or ["48"])[0])))
                    s0 = max(0.0, float((q.get("s") or ["0"])[0] or 0))
                    d0 = max(0.0, float((q.get("d") or ["0"])[0] or 0))
                    peaks = srv.build_waveform(raw, n=n, start=s0, dur=d0)
                    self._json({"ok": True, "peaks": peaks,
                                "count": len(peaks) if peaks else 0})
                except Exception as e:
                    self._json({"ok": False, "error": str(e), "peaks": None},
                               400)
            elif path.startswith(THUMBS_PREFIX):
                self._serve_thumb(path)
            else:
                self._serve_asset(path)

        def do_GET(self):
            """异常兜底：GET handler 抛错（如 html_bake 缺失的 sb-frames）
            回 400 JSON，而不是杀连接让前端静默失败——与 do_POST 的错误
            语义一致。若响应头已发出（流式路由已开始写），二次兜底只记
            不抛（连接此时只能关闭）。"""
            try:
                self._do_get_impl()
            except (RuntimeError, ValueError, OSError, KeyError) as e:
                try:
                    self._json({"error": str(e)}, 400)
                except Exception:
                    pass
            except Exception as e:
                # 同 do_POST：宿主注入 shim 的自定义异常也要回 JSON，
                # 避免连接断开让前端静默失败。
                try:
                    self._json({"error": "操作失败：" + str(e)}, 400)
                except Exception:
                    pass

        def do_POST(self):
            path = urllib.parse.urlparse(self.path).path
            srv = server_ref
            try:
                length = int(self.headers.get("Content-Length", 0))
            except ValueError:
                self._json({"error": "无效 Content-Length"}, 400)
                return
            if length < 0:
                self._json({"error": "无效 Content-Length"}, 400)
                return
            # 文件选择器走 multipart，不是 JSON——先于 JSON 解析单独处理。
            if path == "/api/import/upload":
                if length > MAX_UPLOAD_BYTES:
                    self._json({"error": "上传超过 512MB，请改用「本机目录路径」"
                                         "方式导入（零拷贝）"}, 400)
                    return
                try:
                    self._json(srv._save_uploads(
                        self.headers.get("Content-Type", ""),
                        self.rfile.read(length)))
                except (RuntimeError, OSError, ValueError) as e:
                    self._json({"error": str(e)}, 400)
                return
            if length > 10 * 1024 * 1024:
                self._json({"error": "请求体过大"}, 400)
                return
            try:
                body = json.loads(self.rfile.read(length) or b"{}")
            except json.JSONDecodeError as e:
                self._json({"error": f"JSON 解析失败：{e}"}, 400)
                return
            try:
                if path == "/api/recompose":
                    with srv._lock:
                        prev = srv.current_spec or {}
                        prev_scenes = len(prev.get("scenes") or [])
                        new_spec = body["spec"]
                        new_scenes = len((new_spec or {}).get("scenes") or [])
                        if new_scenes < prev_scenes:
                            # 删场景可撤销：先压快照，再写新 spec
                            srv._record_run("删除场景", "studio")
                        srv.current_spec = new_spec
                        srv._write_spec(new_spec)
                        result = srv._compose()
                        if new_scenes < prev_scenes:
                            result["gc"] = srv._gc_orphan_assets(
                                include_exports=(new_scenes == 0))
                            srv._set_run_gc_batch(
                                (result.get("gc") or {}).get("batch"))
                        self._json(result)
                elif path == "/api/reference/video":
                    self._json(srv._set_ref_video(
                        str(body.get("path") or "")))
                elif path == "/api/reference/video/clear":
                    srv.ref_video = None
                    self._json({"cleared": True})
                elif path == "/api/project/create":
                    self._json(srv._project_create(body))
                elif path == "/api/project/rename":
                    self._json(srv._project_rename(body))
                elif path == "/api/project/delete":
                    self._json(srv._project_delete(body))
                elif path == "/api/brand/delete":
                    self._json(srv._brand_delete(body))
                elif path == "/api/annotation/add":
                    import agent
                    strokes = body.get("strokes") or []
                    if not isinstance(strokes, list) or not strokes:
                        raise ValueError("strokes 必须是非空数组")
                    with srv._lock:
                        if not isinstance(srv.current_spec, dict):
                            raise RuntimeError("未绑定 spec 文件")
                        spec = srv.current_spec
                        spec["annotations"] = (spec.get("annotations") or []) + \
                            [s for s in strokes if isinstance(s, dict) and
                             isinstance(s.get("points"), list) and
                             len(s["points"]) >= 2]
                        agent.validate_spec(spec, srv._spec_root())
                        srv._write_spec(spec)
                        srv._compose()
                        self._json({"ok": True,
                                    "count": len(spec["annotations"])})
                elif path == "/api/annotation/clear":
                    import agent
                    with srv._lock:
                        if not isinstance(srv.current_spec, dict):
                            raise RuntimeError("未绑定 spec 文件")
                        spec = srv.current_spec
                        spec["annotations"] = []
                        agent.validate_spec(spec, srv._spec_root())
                        srv._write_spec(spec)
                        srv._compose()
                    self._json({"ok": True})
                elif path == "/api/reveal":
                    # 在 Finder 中定位导出产物（本地产品实用项）。
                    # realpath 前缀校验项目根（防 open -R 任意路径）。
                    import shutil
                    target = str(body.get("path") or "")
                    real = os.path.realpath(target)
                    root_real = os.path.realpath(srv._projects_root())
                    if not real.startswith(root_real + os.sep):
                        raise RuntimeError("路径不在项目目录内")
                    if not os.path.isfile(real):
                        raise RuntimeError("文件不存在")
                    subprocess.run(["open", "-R", real], timeout=15,
                                   check=False)
                    self._json({"ok": True})
                elif path == "/api/spec-save":
                    # 轻量 spec 保存（Comment/标注类元数据）：写回不重组
                    # ——评论不进契约页，重组是浪费。
                    import validate
                    srv.current_spec = body["spec"]
                    srv._write_spec(srv.current_spec)
                    findings, errors, _, _ = validate.validate(
                        srv.current_html, spec=srv.current_spec)
                    self._json({"ok": True, "errors": errors})
                elif path == "/api/tts":
                    srv.current_spec = body["spec"]
                    srv._write_spec(srv.current_spec)
                    proc = subprocess.run(
                        [sys.executable, os.path.join(TOOLS_DIR, "tts.py"),
                         srv.spec_path, "-o", srv.spec_path],
                        capture_output=True, text=True, timeout=600)
                    if proc.returncode != 0:
                        raise RuntimeError(proc.stderr[-400:] or "TTS 失败")
                    srv.current_spec = srv._load_spec()
                    generated = re.search(r"生成 (\d+)", proc.stdout)
                    self._json({"spec": srv.current_spec,
                                "generated": int(generated.group(1)) if
                                generated else 0})
                elif path == "/api/bake":
                    if srv.current_spec is None:
                        raise RuntimeError("未绑定 spec")
                    self._json({"job": srv._start_bake({
                        "quality": body.get("quality"),
                        "fmt": body.get("fmt"),
                        "fps": body.get("fps")})})
                elif path == "/api/bake/cancel":
                    self._json(srv._cancel_bake())
                elif path == "/api/project/undo":
                    self._json({"composed": srv._undo_run(
                        int(body.get("run", -1)))})
                elif path == "/api/export/history":
                    self._json(srv._export_history_list(body))
                elif path == "/api/export/history/delete":
                    self._json(srv._export_history_delete(body))
                elif path == "/api/assets/gc":
                    with srv._lock:
                        self._json(srv._gc_orphan_assets(
                            include_exports=bool(body.get("include_exports"))))
                elif path == "/api/asr":
                    import asr
                    media = os.path.expanduser(str(
                        body.get("path") or body.get("media") or ""))
                    if not media:
                        raise RuntimeError("缺少 path（音视频素材或 SRT 路径）")
                    res = asr.transcribe(
                        media, provider=body.get("provider") or "auto",
                        srt_path=body.get("srt") or None)
                    if body.get("apply"):
                        spec = copy.deepcopy(srv.current_spec or {})
                        spec.setdefault("captions", {})["enabled"] = True
                        spec["captions"]["segments"] = res["segments"]
                        res["composed"] = srv._apply_spec(spec)
                    self._json(res)
                elif path == "/api/import":
                    self._json(srv._run_import(body))
                elif path == "/api/web-scene":
                    self._json(srv._import_web_scene(body))
                elif path == "/api/import/undo":
                    self._json(srv._undo_import())
                elif path == "/api/import/redo":
                    self._json(srv._redo_import())
                elif path == "/api/import/cloud":
                    self._json(srv._import_cloud(body))
                elif path == "/api/digital-human/upload":
                    self._json(srv._digital_human_upload(body))
                elif path == "/api/digital-human/jobs":
                    self._json(srv._start_digital_human(body))
                elif path == "/api/digital-human/jobs/insert":
                    raw_id = body.get("id")
                    self._json(srv._insert_digital_human(
                        int(raw_id) if raw_id is not None else -1,
                        body.get("after_index")))
                elif path == "/api/brand/scan":
                    self._json(srv._brand_scan_api(body))
                elif path == "/api/brand/default":
                    self._json(srv._brand_default(body))
                elif path == "/api/brand/update":
                    self._json(srv._brand_update(body))
                elif path == "/api/brand/create-video":
                    self._json(srv._brand_create_video(body))
                elif path == "/api/brand/visibility":
                    self._json(srv._brand_visibility(body))
                elif path == "/api/brand/link-project":
                    self._json(srv._brand_link_project(body))
                elif path == "/api/brand/versions":
                    self._json(srv._brand_list_versions_api(body))
                elif path == "/api/brand/restore-version":
                    self._json(srv._brand_restore_version_api(body))
                elif path == "/api/brand/distill":
                    self._json(srv._brand_distill(body))
                elif path == "/api/ai/visual-qa":
                    self._json(srv._ai_visual_qa(body))
                elif path == "/api/ai/visual-qa/apply":
                    self._json(srv._ai_visual_qa_apply(body))
                elif path == "/api/ai/polish-captions":
                    self._json(srv._ai_polish_captions(body))
                elif path == "/api/ai/sync-narration":
                    self._json(srv._ai_sync_narration(body))
                elif path == "/api/ai/match-media":
                    self._json(srv._ai_match_media(body))
                elif path == "/api/agent":
                    ctx = body.get("context") if isinstance(
                        body.get("context"), dict) else None
                    self._json(srv._run_agent(
                        str(body.get("message") or ""), context=ctx))
                elif path == "/api/agent/chat":
                    ctx = body.get("context") if isinstance(
                        body.get("context"), dict) else None
                    self._json(srv._start_agent_chat(
                        str(body.get("message") or ""), context=ctx))
                elif path == "/api/agent/chat/cancel":
                    self._json(srv._cancel_agent_chat(
                        int(body.get("id") or 0)))
                elif path == "/api/agent/history/clear":
                    self._json(srv._clear_chat_history())
                elif path == "/api/agent/config":
                    ep = str(body.get("endpoint") or "").strip()
                    if ep and not ep.lower().startswith(("http://", "https://")):
                        raise ValueError("LLM 接口地址须以 http:// 或 https:// 开头")
                    api_key = str(body.get("api_key") or "").strip()
                    with srv._lock:
                        old = dict(srv._llm_config or {})
                        old_ep = str(old.get("endpoint") or "").strip()
                        old_host = urllib.parse.urlparse(old_ep).netloc.lower()
                        new_host = urllib.parse.urlparse(ep).netloc.lower()
                        is_keyless_oc = ("opencode.ai/inference" in ep.lower() or
                                         "opencode.ai/zen" in ep.lower())
                        keep_old_key = (not is_keyless_oc and
                                        bool(old_host) and old_host == new_host)
                        # Key 留空 = 仅在同一服务商内保留现有 Key；切换服务商或切到
                        # OpenCode 免费端点时清空旧 Key，避免把旧密钥错发导致 401。
                        srv._llm_config = {
                            "endpoint": ep,
                            "api_key": api_key or (str(old.get("api_key") or "") if keep_old_key else ""),
                            "model": str(body.get("model") or "").strip(),
                        }
                    # 持久化到用户目录（600 权限，仓库外），重启自动恢复
                    try:
                        cfg_path = os.path.expanduser("~/.xmedia/llm.json")
                        os.makedirs(os.path.dirname(cfg_path), exist_ok=True)
                        if ep:
                            with open(cfg_path, "w", encoding="utf-8") as f:
                                json.dump(srv._llm_config, f, ensure_ascii=False)
                            os.chmod(cfg_path, 0o600)
                        elif os.path.isfile(cfg_path):
                            os.remove(cfg_path)   # 清空配置 = 清除持久化
                    except OSError:
                        pass
                    cfg = srv._effective_llm_config()
                    self._json({"ok": True, "configured": cfg["configured"],
                                "endpoint": cfg["endpoint"],
                                "model": cfg["model"]})
                else:
                    self._json({"error": "unknown endpoint"}, 404)
            except (RuntimeError, ValueError, OSError, KeyError) as e:
                self._json({"error": str(e)}, 400)
            except Exception as e:
                # 兜底：任何非预期异常（含宿主注入的删除/文件系统 shim
                # 抛出的自定义异常）都回 JSON 错误，绝不把连接直接断开。
                # 否则前端 api() 的 r.json() 拿到空响应 → 静默失败，
                # 表现为「点了删除/添加没反应」却无任何提示。堆栈打到
                # stderr（宿主 debug 日志可见），否则只剩一句 str(e)。
                traceback.print_exc()
                self._json({"error": "操作失败：" + str(e)}, 400)

        def _serve_mix(self):
            """单条预览混音：支持 Range，Safari 的 audio seek 依赖 206。"""
            data = server_ref.preview_mix()
            if not data:
                self._send(404, "preview mix unavailable", "text/plain")
                return
            status, chunk, content_range = 200, data, None
            rng = self.headers.get("Range", "")
            if rng.startswith("bytes="):
                m = re.match(r"(\d*)-(\d*)", rng[6:].split(",")[0].strip())
                if m:
                    start = int(m.group(1)) if m.group(1) else 0
                    end = int(m.group(2)) if m.group(2) else len(data) - 1
                    end = min(end, len(data) - 1)
                    if start <= end and start < len(data):
                        chunk = data[start:end + 1]
                        status = 206
                        content_range = f"bytes {start}-{end}/{len(data)}"
            self.send_response(status)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(chunk)))
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "no-store")
            if content_range:
                self.send_header("Content-Range", content_range)
            self.end_headers()
            try:
                self.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError):
                pass

        def _serve_sb_frame(self, idx):
            srv = server_ref
            idx_s = re.fullmatch(r"\d+", idx or "")
            if not idx_s:
                self._send(404, "not found", "text/plain")
                return
            jpg = os.path.join(srv._thumbs_dir(), "sb",
                                  f"s{idx}.jpg")
            if not os.path.isfile(jpg):
                self._send(404, "not found", "text/plain")
                return
            with open(jpg, "rb") as f:
                self._send(200, f.read(), "image/jpeg")

        def _serve_brand_logo(self, name):
            """品牌 logo 图片（详情页预览）。仅认 kit 名（防路径穿越），
            实际文件从 brand JSON 的 logo_image 解析且必须仍在品牌目录内。"""
            if not re.fullmatch(r"[\w\-]+", name or ""):
                self._send(404, "not found", "text/plain")
                return
            d = os.path.realpath(os.path.expanduser(os.environ.get(
                "XMEDIA_BRAND_DIR", "~/.xmedia/brands")))
            try:
                brand = json.load(open(os.path.join(d, name + ".json"),
                                       encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                self._send(404, "not found", "text/plain")
                return
            li = brand.get("logo_image") or ""
            if not li or li.startswith(("http://", "https://")):
                self._send(404, "no local logo", "text/plain")
                return
            img = os.path.realpath(os.path.join(d, li))
            if not img.startswith(d + os.sep) or not os.path.isfile(img):
                self._send(404, "not found", "text/plain")
                return
            ctype = "image/png" if img.endswith(".png") else (
                "image/jpeg" if img.endswith((".jpg", ".jpeg")) else (
                "image/svg+xml" if img.endswith(".svg") else (
                "image/webp" if img.endswith(".webp") else
                "application/octet-stream")))
            with open(img, "rb") as fh:
                self._send(200, fh.read(), ctype)

        def _serve_thumb(self, path):
            srv = server_ref
            rel = urllib.parse.unquote(path.lstrip("/"))
            # THUMBS_PREFIX 已带尾部斜杠；rel 形如 <hsh>/<i>.jpg
            rel = rel[len(THUMBS_PREFIX.lstrip("/")):]
            parts = rel.split("/")
            if len(parts) != 2:
                self._send(404, "not found", "text/plain")
                return
            hsh, fname = parts
            if not re.fullmatch(r"[0-9a-f]{16}", hsh) or \
               not re.fullmatch(r"\d+\.(jpg|png)", fname):
                self._send(404, "not found", "text/plain")
                return
            full = os.path.realpath(
                os.path.join(srv._thumbs_dir(), hsh, fname))
            base = os.path.realpath(srv._thumbs_dir())
            if full != os.path.join(base, hsh, fname) or \
               not full.startswith(base + os.sep) or not os.path.isfile(full):
                self._send(404, "not found", "text/plain")
                return
            with open(full, "rb") as f:
                self._send(200, f.read(), THUMB_EXTS.get(
                    os.path.splitext(full)[1].lower(), "image/jpeg"))

        def _serve_asset(self, path):
            srv = server_ref
            rel = urllib.parse.unquote(path.lstrip("/"))
            ext = os.path.splitext(rel)[1].lower()
            if ext not in FILE_EXTS:
                self._send(404, "not found", "text/plain")
                return
            media_prefix = EXTERNAL_ASSET_PREFIX.lstrip("/")
            root_prefix = ROOT_ASSET_PREFIX.lstrip("/")
            if rel.startswith(media_prefix):
                # 外部导入素材：只允许 spec 显式登记过的文件（精确到文件级）。
                full = os.path.realpath("/" + rel[len(media_prefix):])
                if full not in srv.external_files:
                    self._send(404, "not found", "text/plain")
                    return
            else:
                # 项目根只读映射 / spec 目录相对路径。
                base = (os.path.realpath(ROOT_DIR)
                        if rel.startswith(root_prefix) else
                        os.path.realpath(srv.spec_dir))
                if rel.startswith(root_prefix):
                    rel = rel[len(root_prefix):]
                full = os.path.realpath(os.path.join(base, rel))
                if not (full == base or full.startswith(base + os.sep)):
                    self._send(404, "not found", "text/plain")
                    return
            if not os.path.isfile(full):
                self._send(404, "not found", "text/plain")
                return
            ctype = ("audio/wav" if ext == ".wav" else
                     "audio/mpeg" if ext == ".mp3" else
                     "audio/mp4" if ext in (".m4a", ".aac") else
                     "audio/flac" if ext == ".flac" else
                     "audio/ogg" if ext == ".ogg" else
                     "video/mp4" if ext in (".mp4", ".m4v") else
                     "video/webm" if ext == ".webm" else
                     "video/quicktime" if ext == ".mov" else
                     "video/x-matroska" if ext == ".mkv" else
                     "video/x-msvideo" if ext == ".avi" else
                     "image/png" if ext == ".png" else
                     "image/jpeg" if ext in (".jpg", ".jpeg") else
                     "image/webp" if ext == ".webp" else
                     "image/svg+xml" if ext == ".svg" else
                     "text/css; charset=utf-8" if ext == ".css" else
                     "text/javascript; charset=utf-8" if ext == ".js" else
                     "text/html; charset=utf-8" if ext == ".html" else
                     "application/json" if ext == ".json" else
                     "text/plain; charset=utf-8")
            # video/audio 的 seek 依赖 Range/206（mp4 的 moov 常在尾部，
            # 无 Range 时 Chromium 无法定位 seek 点——Safari audio 同款
            # 约束，参照 _serve_mix）；无 Range 头保持全量 200（旧行为）。
            rng = self.headers.get("Range", "")
            if rng.startswith("bytes="):
                m = re.match(r"(\d*)-(\d*)", rng[6:].split(",")[0].strip())
                if m:
                    total = os.path.getsize(full)
                    start = int(m.group(1)) if m.group(1) else 0
                    end = (int(m.group(2)) if m.group(2)
                           else min(total - 1, start + 1024 * 1024 - 1))
                    end = min(end, total - 1)
                    if start <= end and start < total:
                        with open(full, "rb") as f:
                            f.seek(start)
                            chunk = f.read(end - start + 1)
                        self.send_response(206)
                        self.send_header("Content-Type", ctype)
                        self.send_header("Content-Length", str(len(chunk)))
                        self.send_header("Accept-Ranges", "bytes")
                        self.send_header(
                            "Content-Range", f"bytes {start}-{end}/{total}")
                        self.end_headers()
                        try:
                            self.wfile.write(chunk)
                        except (BrokenPipeError, ConnectionResetError):
                            pass
                        return
            with open(full, "rb") as f:
                self._send(200, f.read(), ctype)

    return Handler
