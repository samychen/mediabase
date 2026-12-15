"""xmedia Studio AI 增强引擎（品牌蒸馏/成片、分镜视觉质检、参考片语义改编、口播字幕协同、素材智能匹配）。

设计原则：
- 零新增第三方依赖：仅使用 Python 标准库（urllib/json/base64/re/math），复用宿主与 Studio 的共享 OpenAI 兼容 LLM 配置。
- 双层容错：当模型已配置时走 LLM / 多模态视觉推理；当模型未配置、超时或返回异常时自动降级到确定性启发式引擎，并明确标注 mode ("llm" | "heuristic")，绝不阻断创作流程。
- 严格白名单校验：所有写回 spec / brand 的字段均经过字段级清洗，防止模型幻觉污染工程契约。
"""

import base64
import copy
import json
import math
import os
import re
import subprocess
import urllib.error
import urllib.parse
import urllib.request

ALLOWED_ANIMATIONS = {
    "none", "fade_in", "fade_in_up", "slide_in_left", "slide_in_right",
    "zoom_in", "pop_in", "typewriter",
}
ALLOWED_TRANSITIONS = {
    "none", "fade", "wipe", "slide-left", "slide-right", "zoom",
}
ALLOWED_SCENE_TYPES = {
    "title", "text", "list", "stats", "quote", "outro", "html", "lottie",
}
ALLOWED_PATCH_KEYS = {
    "bg", "text_color", "duration", "kicker", "text", "subtitle",
    "narration", "animation", "transition",
}


# ---------------------------------------------------------------------------
# 1. 通用工具：色彩对比度、文本语速、OpenAI 兼容 JSON 调用
# ---------------------------------------------------------------------------

def _norm_hex(value):
    s = str(value or "").strip().lower()
    if re.fullmatch(r"#[0-9a-f]{6}", s):
        return s
    if re.fullmatch(r"#[0-9a-f]{3}", s):
        return "#" + s[1] * 2 + s[2] * 2 + s[3] * 2
    return ""


def _hex_rgb(hx):
    hx = _norm_hex(hx)
    if not hx:
        return None
    return (int(hx[1:3], 16), int(hx[3:5], 16), int(hx[5:7], 16))


def _rel_luminance(hx):
    rgb = _hex_rgb(hx)
    if not rgb:
        return 0.0
    def _lin(c):
        v = c / 255.0
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = (_lin(c) for c in rgb)
    return 0.2126 * r + 0.7152 * g + 0.0722 * b


def contrast_ratio(c1, c2):
    """WCAG 2.1 相对对比度（1.0 ~ 21.0）。"""
    l1 = _rel_luminance(c1)
    l2 = _rel_luminance(c2)
    hi, lo = max(l1, l2), min(l1, l2)
    return round((hi + 0.05) / (lo + 0.05), 2)


def _saturation(hx):
    rgb = _hex_rgb(hx)
    if not rgb:
        return 0
    return max(rgb) - min(rgb)


def pick_readable_ink(bg_hex):
    """给定背景色，返回 WCAG 对比度更高的前景色。"""
    light = "#f8fafc"
    dark = "#0f172a"
    return light if contrast_ratio(bg_hex, light) >= contrast_ratio(bg_hex, dark) else dark


def estimate_speech_seconds(text):
    """估算中英混排口播时长（秒）：中文约 4.2 字/秒，英文约 2.5 词/秒。"""
    s = str(text or "").strip()
    if not s:
        return 0.0
    cjk = len(re.findall(r"[\u4e00-\u9fff]", s))
    en_words = len(re.findall(r"[A-Za-z0-9]+(?:'[A-Za-z]+)?", s))
    pauses = len(re.findall(r"[，。！？；,.!?;]", s)) * 0.14
    return round(max(0.8, cjk / 4.2 + en_words / 2.5 + pauses), 2)


def _extract_json_block(text):
    raw = str(text or "").strip()
    if not raw:
        return None
    m = re.search(r"```(?:json)?\s*([\s\S]*?)```", raw, re.I)
    if m:
        raw = m.group(1).strip()
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        pass
    for opener, closer in (("{", "}"), ("[", "]")):
        i = raw.find(opener)
        j = raw.rfind(closer)
        if i >= 0 and j > i:
            try:
                return json.loads(raw[i:j + 1])
            except json.JSONDecodeError:
                pass
    return None


def _encode_image_data_url(path, max_bytes=450_000):
    if not path or not os.path.isfile(path):
        return ""
    try:
        size = os.path.getsize(path)
        if size <= 0 or size > max_bytes:
            return ""
        ext = os.path.splitext(path)[1].lower()
        mime = {
            ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
            ".png": "image/png", ".webp": "image/webp",
        }.get(ext, "image/jpeg")
        with open(path, "rb") as fh:
            b64 = base64.b64encode(fh.read()).decode("ascii")
        return f"data:{mime};base64,{b64}"
    except OSError:
        return ""


def call_llm_json(llm_cfg, system_prompt, user_text, image_paths=None,
                  timeout=45, temperature=0.35):
    """调用 OpenAI 兼容 /chat/completions 接口并解析 JSON 结果。

    若提供 image_paths 且模型拒绝多模态内容，自动降级为纯文本重试一次。
    """
    if not isinstance(llm_cfg, dict) or not llm_cfg.get("configured"):
        return None, "llm_not_configured"
    ep = str(llm_cfg.get("endpoint") or "").strip().rstrip("/")
    model = str(llm_cfg.get("model") or "").strip()
    key = str(llm_cfg.get("api_key") or "").strip()
    parsed = urllib.parse.urlparse(ep)
    if parsed.scheme not in ("http", "https") or not parsed.netloc or not model:
        return None, "invalid_llm_config"
    url = ep if ep.endswith("/chat/completions") else (ep + "/chat/completions")

    def _post(user_content):
        payload = {
            "model": model,
            "temperature": temperature,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
        }
        headers = {"Content-Type": "application/json"}
        if key:
            headers["Authorization"] = f"Bearer {key}"
        req = urllib.request.Request(
            url, data=json.dumps(payload).encode("utf-8"),
            headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            body = json.loads(resp.read().decode("utf-8", "replace"))
        choices = body.get("choices") or []
        if not choices:
            return None
        content = (choices[0].get("message") or {}).get("content") or ""
        return _extract_json_block(content)

    images = [p for p in (image_paths or []) if p and os.path.isfile(p)][:3]
    if images:
        parts = [{"type": "text", "text": user_text}]
        for p in images:
            data_url = _encode_image_data_url(p)
            if data_url:
                parts.append({"type": "image_url", "image_url": {"url": data_url}})
        if len(parts) > 1:
            try:
                res = _post(parts)
                if res is not None:
                    return res, "llm_vision"
            except Exception:
                pass  # 文本模型不支持 image_url 时自动回落纯文本

    try:
        res = _post(user_text)
        if res is not None:
            return res, "llm"
        return None, "invalid_json"
    except Exception as exc:
        return None, f"llm_error:{exc}"


# ---------------------------------------------------------------------------
# 2. Pillar 1: 品牌套件 AI 蒸馏 + 品牌语义成片策划
# ---------------------------------------------------------------------------

def _heuristic_distill_brand(brand):
    """无 LLM 时的确定性品牌蒸馏：清洗色板角色、推导口吻与规范。"""
    out = copy.deepcopy(brand)
    raw_colors = []
    for item in (brand.get("css_var_colors") or []):
        hx = _norm_hex((item or {}).get("hex"))
        if hx:
            raw_colors.append({
                "hex": hx,
                "role": str((item or {}).get("role") or ""),
                "var": str((item or {}).get("var") or ""),
            })
    for hx in (brand.get("palette") or []):
        nh = _norm_hex(hx)
        if nh and all(c["hex"] != nh for c in raw_colors):
            raw_colors.append({"hex": nh, "role": "", "var": ""})
    for item in (brand.get("all_colors") or []):
        nh = _norm_hex((item or {}).get("hex"))
        if nh and _saturation(nh) >= 24 and all(c["hex"] != nh for c in raw_colors):
            raw_colors.append({"hex": nh, "role": "", "var": ""})

    bg = _norm_hex(brand.get("background")) or "#0f172a"
    ink = _norm_hex(brand.get("text_color")) or pick_readable_ink(bg)
    if contrast_ratio(bg, ink) < 4.5:
        ink = pick_readable_ink(bg)

    assigned = []
    used_roles = set()
    role_order = ["primary", "accent", "secondary"]
    for c in raw_colors:
        if c["hex"] in (bg, ink):
            continue
        role = c["role"] if c["role"] in ("primary", "secondary", "accent") else ""
        if not role or role in used_roles:
            role = next((r for r in role_order if r not in used_roles), "surface")
        used_roles.add(role)
        assigned.append({"hex": c["hex"], "role": role, "var": c.get("var", "")})
        if len(assigned) >= 6:
            break

    assigned.append({"hex": bg, "role": "background", "var": "--brand-bg"})
    assigned.append({"hex": ink, "role": "ink", "var": "--brand-ink"})

    pri = [c["hex"] for c in assigned if c["role"] in ("primary", "accent", "secondary")]
    out["colors"] = assigned
    out["background"] = bg
    out["text_color"] = ink
    if pri:
        out["palette"] = pri[:4]

    summary = brand.get("site_summary") or {}
    name = str(brand.get("logo_text") or brand.get("name") or "Brand").strip()
    hero = str(summary.get("hero_title") or name).strip()
    sub = str(summary.get("hero_subtitle") or summary.get("description") or brand.get("description") or "").strip()
    bullets = [str(b).strip() for b in (summary.get("bullets") or []) if str(b).strip()]

    v = dict(brand.get("voice") or {}) if isinstance(brand.get("voice"), dict) else {}
    v.setdefault("tone", "专业清晰、克制有节奏、突出核心价值")
    if not v.get("tagline"):
        v["tagline"] = (sub or hero)[:120]
    if not v.get("positioning"):
        v["positioning"] = f"{name}：{(sub or hero)[:100]}"
    if not v.get("say"):
        v["say"] = [b[:80] for b in bullets[:4]] or [hero[:80]]
    if not v.get("never_say"):
        v["never_say"] = ["夸大绝对化承诺（如100%第一/绝对最好）", "堆砌无数据支撑的空洞形容词"]
    out["voice"] = v

    rules = dict(brand.get("rules") or {}) if isinstance(brand.get("rules"), dict) else {}
    dos = list(rules.get("dos") or [])
    donts = list(rules.get("donts") or [])
    if not dos:
        dos = [
            f"优先使用品牌主色 {pri[0] if pri else bg} 作为标题强调与 CTA 焦点",
            f"正文与背景保持 WCAG >= 4.5 对比度（背景 {bg} / 文字 {ink}）",
            "首屏 3 秒内展示核心价值主张，片尾保留清晰访问指引",
        ]
    if not donts:
        donts = [
            "避免在同一场景堆叠超过 2 种高饱和度强调色",
            "避免在真实产品截图上覆盖过密小字导致可读性下降",
        ]
    out["rules"] = {"dos": dos[:10], "donts": donts[:10]}
    out["rules_txt"] = out["rules"]["dos"] + out["rules"]["donts"]
    if not out.get("description") and sub:
        out["description"] = sub[:400]
    return out


def distill_brand_kit(brand, brand_dir, llm_cfg=None):
    """对已扫描的品牌套件执行 AI 语义与视觉蒸馏，返回更新后的 brand 与摘要。"""
    base = _heuristic_distill_brand(brand)
    if not (isinstance(llm_cfg, dict) and llm_cfg.get("configured")):
        return base, {"mode": "heuristic", "reason": "llm_not_configured"}

    ctx_excerpts = []
    for cf in (brand.get("context_files") or [])[:4]:
        ex = str((cf or {}).get("excerpt") or "").strip()
        if ex:
            ctx_excerpts.append(f"- {cf.get('name', 'doc')}: {ex}")

    shot_paths = []
    sh = str(brand.get("screenshot") or "").strip()
    if sh and brand_dir:
        full = sh if os.path.isabs(sh) else os.path.join(brand_dir, sh)
        if os.path.isfile(full):
            shot_paths.append(full)

    system_prompt = (
        "你是资深品牌视觉总监。请根据网页抓取的原始品牌数据、参考文档和截图，"
        "蒸馏出一份可直接用于视频创作的精炼 Brand Kit JSON。\n"
        "只返回 JSON 对象，字段如下：\n"
        "{\n"
        '  "description": "一句话品牌简介(<=120字)",\n'
        '  "background": "#rrggbb",\n'
        '  "text_color": "#rrggbb",\n'
        '  "colors": [{"hex":"#rrggbb","role":"primary|secondary|accent|background|ink","var":""}],\n'
        '  "voice": {\n'
        '    "tone": "品牌语调",\n'
        '    "tagline": "一句核心 Slogan",\n'
        '    "positioning": "品牌定位",\n'
        '    "say": ["推荐表达1","推荐表达2"],\n'
        '    "never_say": ["禁用词/避免表达1"]\n'
        '  },\n'
        '  "rules": {"dos": ["视觉/文案规范"], "donts": ["禁忌"]}\n'
        "}\n"
        "注意：过滤广告红点/无关噪音色，确保 background 与 text_color 对比度 >= 4.5。"
    )
    user_payload = {
        "name": brand.get("name"),
        "source_url": brand.get("source_url"),
        "site_summary": brand.get("site_summary"),
        "fonts": brand.get("fonts"),
        "palette": brand.get("palette"),
        "css_var_colors": (brand.get("css_var_colors") or [])[:12],
        "all_colors": (brand.get("all_colors") or [])[:12],
        "existing_voice": brand.get("voice"),
        "context_docs": ctx_excerpts,
    }
    parsed, mode = call_llm_json(
        llm_cfg, system_prompt,
        json.dumps(user_payload, ensure_ascii=False),
        image_paths=shot_paths,
    )
    if not isinstance(parsed, dict):
        return base, {"mode": "heuristic", "reason": mode}

    out = copy.deepcopy(base)
    if parsed.get("description"):
        out["description"] = str(parsed["description"]).strip()[:600]
    bg = _norm_hex(parsed.get("background"))
    ink = _norm_hex(parsed.get("text_color"))
    if bg:
        out["background"] = bg
    if ink:
        out["text_color"] = ink
    if contrast_ratio(out["background"], out["text_color"]) < 4.5:
        out["text_color"] = pick_readable_ink(out["background"])

    if isinstance(parsed.get("colors"), list):
        clean_cols = []
        for item in parsed["colors"][:12]:
            if not isinstance(item, dict):
                continue
            hx = _norm_hex(item.get("hex"))
            if not hx:
                continue
            role = str(item.get("role") or "").strip()[:24]
            clean_cols.append({
                "hex": hx,
                "role": role,
                "var": str(item.get("var") or "").strip()[:48],
            })
        if clean_cols:
            out["colors"] = clean_cols
            pri = [c["hex"] for c in clean_cols if c["role"] in ("primary", "accent", "secondary")]
            rest = [c["hex"] for c in clean_cols if c["hex"] not in pri and c["role"] not in ("background", "ink")]
            if pri or rest:
                out["palette"] = (pri + rest)[:4]

    if isinstance(parsed.get("voice"), dict):
        nv = parsed["voice"]
        v = dict(out.get("voice") or {})
        for k in ("tone", "tagline", "positioning"):
            if nv.get(k):
                v[k] = str(nv[k]).strip()[:260]
        for k in ("say", "never_say"):
            if isinstance(nv.get(k), list):
                vals = [str(x).strip()[:140] for x in nv[k] if str(x).strip()][:12]
                if vals:
                    v[k] = vals
        out["voice"] = v

    if isinstance(parsed.get("rules"), dict):
        dos = [str(x).strip()[:180] for x in (parsed["rules"].get("dos") or []) if str(x).strip()][:12]
        donts = [str(x).strip()[:180] for x in (parsed["rules"].get("donts") or []) if str(x).strip()][:12]
        if dos or donts:
            out["rules"] = {"dos": dos or out["rules"]["dos"], "donts": donts or out["rules"]["donts"]}
            out["rules_txt"] = out["rules"]["dos"] + out["rules"]["donts"]

    return out, {"mode": mode}


def _sanitize_scene(raw, default_bg, default_ink):
    if not isinstance(raw, dict):
        return None
    stype = str(raw.get("type") or "text").strip().lower()
    if stype not in ALLOWED_SCENE_TYPES:
        stype = "text"
    bg = _norm_hex(raw.get("bg")) or default_bg
    ink = _norm_hex(raw.get("text_color")) or default_ink
    if contrast_ratio(bg, ink) < 4.5:
        ink = pick_readable_ink(bg)
    anim = str(raw.get("animation") or "fade_in_up").strip()
    if anim not in ALLOWED_ANIMATIONS:
        anim = "fade_in_up"
    trans = str(raw.get("transition") or "fade").strip()
    if trans not in ALLOWED_TRANSITIONS:
        trans = "fade"
    try:
        dur = max(1.8, min(12.0, float(raw.get("duration") or 3.5)))
    except (TypeError, ValueError):
        dur = 3.5

    sc = {
        "type": stype,
        "duration": round(dur, 2),
        "bg": bg,
        "text_color": ink,
        "animation": anim,
        "transition": trans,
    }
    if raw.get("kicker"):
        sc["kicker"] = str(raw["kicker"]).strip()[:40]
    if raw.get("text"):
        sc["text"] = str(raw["text"]).strip()[:80]
    if raw.get("subtitle"):
        sc["subtitle"] = str(raw["subtitle"]).strip()[:120]
    if raw.get("narration"):
        sc["narration"] = str(raw["narration"]).strip()[:240]
    if stype == "list" and isinstance(raw.get("items"), list):
        items = [str(x).strip()[:60] for x in raw["items"] if str(x).strip()][:5]
        if items:
            sc["items"] = items
    if stype == "stats":
        sc["value"] = str(raw.get("value") or "3×").strip()[:20]
        sc["description"] = str(raw.get("description") or sc.get("subtitle") or "效率显著提升").strip()[:70]
    if isinstance(raw.get("content"), list):
        clean_c = [{"text": str(c.get("text") or "").strip()[:90]}
                   for c in raw["content"] if isinstance(c, dict) and str(c.get("text") or "").strip()][:3]
        if clean_c:
            sc["content"] = clean_c
    if isinstance(raw.get("image"), dict) and raw["image"].get("src"):
        sc["image"] = {
            "src": str(raw["image"]["src"]),
            "mode": str(raw["image"].get("mode") or "backdrop"),
        }
    return sc


def plan_brand_video(brand, fmt="16:9", topic="", surface_rels=None, llm_cfg=None):
    """基于品牌套件（voice/rules/palette/surfaces）由 LLM 策划完整分镜脚本。

    返回 (scenes_list_or_None, meta_dict)。返回 None 时调用方回退确定性模板。
    """
    if not (isinstance(llm_cfg, dict) and llm_cfg.get("configured")):
        return None, {"mode": "heuristic", "reason": "llm_not_configured"}

    pal = brand.get("palette") or ["#1a1a2e", "#16213e", "#0f3460"]
    bg_c = _norm_hex(brand.get("background")) or _norm_hex(pal[0]) or "#0f172a"
    ink_c = _norm_hex(brand.get("text_color")) or pick_readable_ink(bg_c)
    surfaces = list(surface_rels or [])

    system_prompt = (
        "你是资深商业短视频导演。请根据给定的 Brand Kit（含品牌口吻 voice、规则 rules、"
        "主色板 palette、官网摘要与可用产品截图），策划一条 5~6 个场景、节奏紧凑的宣传片分镜。\n"
        "严格遵循 voice.tone、优先融入 voice.say、绝对禁止出现 voice.never_say。\n"
        "只返回 JSON 对象：{\"scenes\": [...]}\n"
        "每个 scene 允许字段：type(title|list|text|stats|outro), kicker, text, subtitle, "
        "items(仅list), value/description(仅stats), narration(中文口播稿，长度与duration匹配), "
        "duration(2.5~6.0), bg(#rrggbb), text_color(#rrggbb), animation, transition, "
        "surface_index(可选整数，引用提供的产品截图索引)。"
    )
    user_payload = {
        "brand_name": brand.get("logo_text") or brand.get("name"),
        "format": fmt,
        "topic": topic or "品牌/产品核心发布宣传片",
        "description": brand.get("description"),
        "site_summary": brand.get("site_summary"),
        "voice": brand.get("voice"),
        "rules": brand.get("rules"),
        "palette": pal,
        "background": bg_c,
        "text_color": ink_c,
        "surfaces": [{"index": i, "label": lbl} for i, (_, lbl) in enumerate(surfaces)],
    }
    parsed, mode = call_llm_json(
        llm_cfg, system_prompt, json.dumps(user_payload, ensure_ascii=False))
    if not isinstance(parsed, dict) or not isinstance(parsed.get("scenes"), list):
        return None, {"mode": "heuristic", "reason": mode}

    scenes = []
    for raw in parsed["scenes"][:8]:
        sc = _sanitize_scene(raw, bg_c, ink_c)
        if not sc:
            continue
        sidx = raw.get("surface_index")
        if isinstance(sidx, int) and 0 <= sidx < len(surfaces):
            sc["image"] = {"src": surfaces[sidx][0], "mode": "backdrop"}
        scenes.append(sc)

    if len(scenes) < 3:
        return None, {"mode": "heuristic", "reason": "too_few_scenes"}
    return scenes, {"mode": mode}


# ---------------------------------------------------------------------------
# 3. Pillar 2: 分镜视觉质检闭环（Visual QA + 自动修稿补丁）
# ---------------------------------------------------------------------------

def visual_qa_storyboard(spec, frames_dir=None, llm_cfg=None):
    """对当前 spec 与分镜真实帧做视觉与可读性质检，产出 issues 与可一键应用的 patches。"""
    scenes = list((spec or {}).get("scenes") or [])
    default_bg = _norm_hex((spec or {}).get("background")) or "#0f172a"
    issues = []
    patches = []

    # 1) 确定性视觉与排版质检（零依赖，始终执行）
    for idx, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        bg = _norm_hex(sc.get("bg")) or default_bg
        ink = _norm_hex(sc.get("text_color")) or "#ffffff"
        cr = contrast_ratio(bg, ink)
        if cr < 4.5:
            better_ink = pick_readable_ink(bg)
            issues.append({
                "scene_index": idx,
                "severity": "high",
                "category": "contrast",
                "message": f"第 {idx + 1} 镜文字与背景对比度仅 {cr}:1（低于 WCAG 4.5:1），可读性不足",
                "suggestion": f"将文字色调整为 {better_ink}（对比度 {contrast_ratio(bg, better_ink)}:1）",
            })
            patches.append({"scene_index": idx, "updates": {"text_color": better_ink}})

        title = str(sc.get("text") or "").strip()
        if len(title) > 42:
            issues.append({
                "scene_index": idx,
                "severity": "medium",
                "category": "overflow",
                "message": f"第 {idx + 1} 镜主标题过长（{len(title)} 字），易换行遮挡画面",
                "suggestion": "精简到 24 字以内，多余信息移至副标题或口播",
            })

        sub = str(sc.get("subtitle") or "").strip()
        if len(sub) > 90:
            issues.append({
                "scene_index": idx,
                "severity": "low",
                "category": "density",
                "message": f"第 {idx + 1} 镜副标题过长（{len(sub)} 字），观众单镜来不及读完",
                "suggestion": "精简到 45 字以内",
            })

        dur = float(sc.get("duration") or 3.0)
        narr = str(sc.get("narration") or "").strip()
        if narr:
            est = estimate_speech_seconds(narr)
            if est > dur + 0.6:
                new_dur = round(min(12.0, est + 0.3), 2)
                issues.append({
                    "scene_index": idx,
                    "severity": "high",
                    "category": "pacing",
                    "message": f"第 {idx + 1} 镜口播预计需 {est}s，但当前时长仅 {dur}s，声音会被截断",
                    "suggestion": f"将时长拉长至 {new_dur}s 或精简口播字数",
                })
                patches.append({"scene_index": idx, "updates": {"duration": new_dur}})
        elif dur < 1.8:
            issues.append({
                "scene_index": idx,
                "severity": "low",
                "category": "pacing",
                "message": f"第 {idx + 1} 镜时长仅 {dur}s，画面停留偏短",
                "suggestion": "建议至少保留 2.2s 以便阅读",
            })

    # 2) 多模态视觉评审（配置了 LLM 且存在分镜帧时追加审美与遮挡评审）
    frame_paths = []
    if frames_dir and os.path.isdir(frames_dir):
        for i in range(min(len(scenes), 3)):
            jpg = os.path.join(frames_dir, f"s{i}.jpg")
            if os.path.isfile(jpg):
                frame_paths.append(jpg)

    mode = "heuristic"
    if isinstance(llm_cfg, dict) and llm_cfg.get("configured") and scenes:
        sys_p = (
            "你是视频视觉质检总监。请结合分镜 spec 与附带渲染帧，找出最关键的视觉、排版、留白或节奏问题，"
            "并给出可直接应用的保守修改补丁。\n"
            "只返回 JSON：{\"issues\":[{\"scene_index\":0,\"severity\":\"high|medium|low\","
            "\"category\":\"layout|contrast|pacing|copy\",\"message\":\"...\",\"suggestion\":\"...\"}],"
            "\"patches\":[{\"scene_index\":0,\"updates\":{\"bg\":\"#...\",\"text_color\":\"#...\","
            "\"duration\":3.5,\"text\":\"...\",\"subtitle\":\"...\"}}]}"
        )
        brief = [
            {
                "index": i, "type": s.get("type"), "text": s.get("text"),
                "subtitle": s.get("subtitle"), "bg": s.get("bg"),
                "text_color": s.get("text_color"), "duration": s.get("duration"),
                "has_image": bool(s.get("image") or s.get("video")),
            }
            for i, s in enumerate(scenes[:12]) if isinstance(s, dict)
        ]
        parsed, m = call_llm_json(
            llm_cfg, sys_p, json.dumps({"scenes": brief}, ensure_ascii=False),
            image_paths=frame_paths,
        )
        if isinstance(parsed, dict):
            mode = m
            for item in (parsed.get("issues") or [])[:8]:
                if isinstance(item, dict) and item.get("message"):
                    issues.append({
                        "scene_index": int(item.get("scene_index") or 0),
                        "severity": str(item.get("severity") or "medium"),
                        "category": str(item.get("category") or "visual"),
                        "message": str(item["message"])[:200],
                        "suggestion": str(item.get("suggestion") or "")[:200],
                    })
            for pt in (parsed.get("patches") or [])[:8]:
                if isinstance(pt, dict) and isinstance(pt.get("updates"), dict):
                    sidx = pt.get("scene_index")
                    if isinstance(sidx, int) and 0 <= sidx < len(scenes):
                        clean_u = {
                            k: v for k, v in pt["updates"].items()
                            if k in ALLOWED_PATCH_KEYS
                        }
                        if clean_u:
                            patches.append({"scene_index": sidx, "updates": clean_u})

    # 合并同一 scene_index 的 patch
    merged = {}
    for pt in patches:
        idx = pt["scene_index"]
        merged.setdefault(idx, {}).update(pt["updates"])
    merged_patches = [{"scene_index": k, "updates": v} for k, v in sorted(merged.items())]

    score = max(40, 100 - sum(
        15 if i["severity"] == "high" else (8 if i["severity"] == "medium" else 3)
        for i in issues
    ))
    return {
        "ok": True,
        "mode": mode,
        "frames_inspected": len(frame_paths),
        "score": score,
        "issues": issues,
        "patches": merged_patches,
    }


def apply_visual_qa_patches(spec, patches):
    """把质检补丁安全合并到 spec 副本中（只写白名单字段）。"""
    out = copy.deepcopy(spec or {})
    scenes = out.get("scenes") or []
    applied = 0
    for pt in (patches or []):
        if not isinstance(pt, dict) or not isinstance(pt.get("updates"), dict):
            continue
        idx = pt.get("scene_index")
        if not (isinstance(idx, int) and 0 <= idx < len(scenes) and isinstance(scenes[idx], dict)):
            continue
        for k, v in pt["updates"].items():
            if k not in ALLOWED_PATCH_KEYS:
                continue
            if k in ("bg", "text_color"):
                nh = _norm_hex(v)
                if nh:
                    scenes[idx][k] = nh
                    applied += 1
            elif k == "duration":
                try:
                    scenes[idx][k] = round(max(1.2, min(15.0, float(v))), 2)
                    applied += 1
                except (TypeError, ValueError):
                    pass
            elif k == "animation" and str(v) in ALLOWED_ANIMATIONS:
                scenes[idx][k] = str(v)
                applied += 1
            elif k == "transition" and str(v) in ALLOWED_TRANSITIONS:
                scenes[idx][k] = str(v)
                applied += 1
            elif k in ("kicker", "text", "subtitle", "narration"):
                scenes[idx][k] = str(v).strip()[:240]
                applied += 1
    return out, applied


# ---------------------------------------------------------------------------
# 4. Pillar 3: 参考视频镜头语义改编（保留原片节奏，重写全片内容）
# ---------------------------------------------------------------------------

def enhance_reference_spec(spec, report, topic="", llm_cfg=None):
    """保留 reference.run 切出的精确镜头时长与节奏，按新主题重写全部分镜内容。"""
    out = copy.deepcopy(spec or {})
    scenes = out.get("scenes") or []
    if not scenes:
        return out, {"mode": "heuristic", "rewritten": 0}

    clean_topic = str(topic or "").strip() or "核心产品与故事亮点"
    if isinstance(llm_cfg, dict) and llm_cfg.get("configured"):
        sys_p = (
            "你是参考视频拆解与二创编剧。给定参考视频的镜头节奏骨架（每镜 duration 必须严格保持不变）"
            "和目标主题，请为每个镜头写出贴合节奏的 kicker、text、subtitle、narration、animation、transition。\n"
            "只返回 JSON：{\"scenes\":[{\"index\":0,\"kicker\":\"...\",\"text\":\"...\","
            "\"subtitle\":\"...\",\"narration\":\"...\",\"animation\":\"fade_in_up\",\"transition\":\"fade\"}]}"
        )
        skeleton = [
            {
                "index": i,
                "type": s.get("type"),
                "duration": s.get("duration"),
                "orig_text": s.get("text"),
                "orig_narration": s.get("narration"),
            }
            for i, s in enumerate(scenes) if isinstance(s, dict)
        ]
        parsed, mode = call_llm_json(
            llm_cfg, sys_p,
            json.dumps({"topic": clean_topic, "report": report or {}, "skeleton": skeleton}, ensure_ascii=False),
        )
        if isinstance(parsed, dict) and isinstance(parsed.get("scenes"), list):
            rewritten = 0
            for item in parsed["scenes"]:
                if not isinstance(item, dict):
                    continue
                idx = item.get("index")
                if not (isinstance(idx, int) and 0 <= idx < len(scenes)):
                    continue
                sc = scenes[idx]
                for k in ("kicker", "text", "subtitle", "narration"):
                    if item.get(k):
                        sc[k] = str(item[k]).strip()[:200]
                if item.get("animation") in ALLOWED_ANIMATIONS:
                    sc["animation"] = item["animation"]
                if item.get("transition") in ALLOWED_TRANSITIONS:
                    sc["transition"] = item["transition"]
                rewritten += 1
            if rewritten > 0:
                return out, {"mode": mode, "rewritten": rewritten}

    # 确定性兜底：按起承转合把主题自然分布到所有镜头，保留精确时长
    total = len(scenes)
    arc_labels = ["HOOK", "PAIN POINT", "SOLUTION", "PROOF", "CTA"]
    rewritten = 0
    for i, sc in enumerate(scenes):
        if not isinstance(sc, dict):
            continue
        tag = arc_labels[min(len(arc_labels) - 1, int(i * len(arc_labels) / max(1, total)))]
        sc.setdefault("kicker", tag)
        if i == 0:
            sc["text"] = clean_topic
            sc.setdefault("subtitle", "同节奏参考结构二创")
            rewritten += 1
        elif i == total - 1:
            sc["text"] = f"立即体验 · {clean_topic}"
            rewritten += 1
        elif not sc.get("narration"):
            sc["text"] = f"{clean_topic} · 亮点 {i}"
            rewritten += 1
    return out, {"mode": "heuristic", "rewritten": rewritten}


# ---------------------------------------------------------------------------
# 5. Pillar 4: 字幕润色断句 + 口播与目标时长协同
# ---------------------------------------------------------------------------

_FILLER_RE = re.compile(r"^(?:嗯+|呃+|啊+|就是说|然后呢|那个)[，,\s]*")


def _split_long_segment(seg, max_chars=18):
    txt = _FILLER_RE.sub("", str(seg.get("text") or "").strip()).strip()
    start = float(seg.get("start") or 0.0)
    end = float(seg.get("end") or (start + 2.0))
    if not txt:
        return []
    if len(txt) <= max_chars:
        return [{"start": round(start, 3), "end": round(end, 3), "text": txt}]
    # 按标点或中点等时切分
    parts = [p.strip() for p in re.split(r"[，。！？；,;]\s*", txt) if p.strip()]
    if len(parts) <= 1:
        mid = len(txt) // 2
        parts = [txt[:mid].strip(), txt[mid:].strip()]
    total_len = max(1, sum(len(p) for p in parts))
    dur = max(0.4, end - start)
    cursor = start
    res = []
    for i, p in enumerate(parts):
        piece_dur = dur * (len(p) / total_len)
        seg_end = end if i == len(parts) - 1 else round(cursor + piece_dur, 3)
        res.append({"start": round(cursor, 3), "end": seg_end, "text": p})
        cursor = seg_end
    return res


def polish_captions(segments, llm_cfg=None, max_chars=18):
    """对 ASR 字幕做智能断句、口语顺滑与重点词高亮（highlights）。"""
    clean_in = [s for s in (segments or []) if isinstance(s, dict) and str(s.get("text") or "").strip()]
    if not clean_in:
        return {"segments": [], "highlights": [], "mode": "heuristic"}

    if isinstance(llm_cfg, dict) and llm_cfg.get("configured"):
        sys_p = (
            "你是专业视频字幕编辑。请清理口头禅（嗯/呃/那个）、修正明显同音错字，并将过长字幕按语义断句"
            f"（每条建议 <= {max_chars} 字），保持时间轴连续准确，同时挑出 3~6 个值得高亮的关键词。\n"
            '只返回 JSON：{"segments":[{"start":0.0,"end":2.5,"text":"..."}],"highlights":["关键词"]}'
        )
        parsed, mode = call_llm_json(
            llm_cfg, sys_p, json.dumps({"segments": clean_in[:80]}, ensure_ascii=False))
        if isinstance(parsed, dict) and isinstance(parsed.get("segments"), list):
            out_segs = []
            for s in parsed["segments"]:
                if not isinstance(s, dict) or not str(s.get("text") or "").strip():
                    continue
                try:
                    st = round(float(s["start"]), 3)
                    ed = round(float(s["end"]), 3)
                except (KeyError, TypeError, ValueError):
                    continue
                if ed > st:
                    out_segs.append({"start": st, "end": ed, "text": str(s["text"]).strip()[:80]})
            if out_segs:
                hl = [str(w).strip()[:24] for w in (parsed.get("highlights") or []) if str(w).strip()][:8]
                return {"segments": out_segs, "highlights": hl, "mode": mode}

    out_segs = []
    for seg in clean_in:
        out_segs.extend(_split_long_segment(seg, max_chars=max_chars))
    # 简单关键词提取：挑出出现的高频名词/数字短语
    joined = " ".join(s["text"] for s in out_segs)
    hl = list(dict.fromkeys(re.findall(r"[A-Za-z0-9][A-Za-z0-9.\-+%]{1,16}|[\u4e00-\u9fff]{2,5}", joined)))[:6]
    return {"segments": out_segs, "highlights": hl, "mode": "heuristic"}


def sync_narration_to_duration(spec, target_seconds=None, llm_cfg=None):
    """按目标总时长协调每镜口播字数与场景时长，消除音画错位。"""
    out = copy.deepcopy(spec or {})
    scenes = out.get("scenes") or []
    if not scenes:
        return out, {"mode": "heuristic", "total_duration": 0.0}

    target = float(target_seconds) if target_seconds and float(target_seconds) > 0 else None
    mode = "heuristic"

    if target and isinstance(llm_cfg, dict) and llm_cfg.get("configured"):
        sys_p = (
            "你是短视频口播导演。请按目标总时长（中文约 4.2 字/秒）改写每个场景的 narration 口播稿，"
            "并给出匹配语速的 duration（秒），使总时长接近目标值且节奏自然。\n"
            '只返回 JSON：{"scenes":[{"index":0,"narration":"...","duration":3.5}]}'
        )
        brief = [
            {
                "index": i, "text": s.get("text"), "subtitle": s.get("subtitle"),
                "narration": s.get("narration"), "duration": s.get("duration"),
            }
            for i, s in enumerate(scenes) if isinstance(s, dict)
        ]
        parsed, m = call_llm_json(
            llm_cfg, sys_p,
            json.dumps({"target_seconds": target, "scenes": brief}, ensure_ascii=False),
        )
        if isinstance(parsed, dict) and isinstance(parsed.get("scenes"), list):
            mode = m
            for item in parsed["scenes"]:
                if not isinstance(item, dict):
                    continue
                idx = item.get("index")
                if not (isinstance(idx, int) and 0 <= idx < len(scenes)):
                    continue
                if item.get("narration"):
                    scenes[idx]["narration"] = str(item["narration"]).strip()[:240]
                if item.get("duration"):
                    try:
                        scenes[idx]["duration"] = round(max(1.5, min(15.0, float(item["duration"]))), 2)
                    except (TypeError, ValueError):
                        pass

    # 无论是否经过 LLM，统一保证 duration 覆盖口播语速，若指定 target 则按比例收敛
    for sc in scenes:
        if not isinstance(sc, dict):
            continue
        narr = str(sc.get("narration") or "").strip()
        cur_d = float(sc.get("duration") or 3.0)
        if narr:
            est = estimate_speech_seconds(narr)
            sc["duration"] = round(max(1.8, est + 0.35), 2)
        else:
            sc["duration"] = round(max(1.8, cur_d), 2)

    total = sum(float(s.get("duration") or 3.0) for s in scenes if isinstance(s, dict))
    if target and total > 0 and abs(total - target) > 0.6:
        scale = target / total
        for sc in scenes:
            if isinstance(sc, dict):
                sc["duration"] = round(max(1.5, float(sc["duration"]) * scale), 2)
        total = sum(float(s.get("duration") or 3.0) for s in scenes if isinstance(s, dict))

    return out, {"mode": mode, "total_duration": round(total, 2)}


# ---------------------------------------------------------------------------
# 6. Pillar 5: 本地素材智能打标与分镜粗剪匹配
# ---------------------------------------------------------------------------

_VIDEO_EXTS = {".mp4", ".mov", ".webm", ".mkv", ".m4v"}
_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}
_AUDIO_EXTS = {".mp3", ".wav", ".m4a", ".aac", ".ogg"}


def _probe_media_item(root_dir, rel_path):
    ext = os.path.splitext(rel_path)[1].lower()
    kind = ("video" if ext in _VIDEO_EXTS else
            "image" if ext in _IMAGE_EXTS else
            "audio" if ext in _AUDIO_EXTS else "other")
    tokens = [t.lower() for t in re.findall(r"[A-Za-z0-9]+|[\u4e00-\u9fff]{2,}", os.path.basename(rel_path))]
    info = {"path": rel_path, "kind": kind, "tags": list(dict.fromkeys(tokens))[:8], "duration": None}
    if kind in ("video", "audio") and root_dir:
        full = os.path.join(root_dir, rel_path)
        if os.path.isfile(full):
            try:
                p = subprocess.run(
                    ["ffprobe", "-v", "error", "-show_entries", "format=duration",
                     "-of", "csv=p=0", full],
                    capture_output=True, text=True, timeout=5)
                if p.returncode == 0 and p.stdout.strip():
                    info["duration"] = round(float(p.stdout.strip()), 2)
            except Exception:
                pass
    return info


def match_media_to_scenes(spec, media_files, root_dir="", llm_cfg=None):
    """给本地素材打标并自动匹配到无素材分镜，返回推荐映射与更新后的 spec。"""
    out = copy.deepcopy(spec or {})
    scenes = out.get("scenes") or []
    catalog = [_probe_media_item(root_dir, rel) for rel in (media_files or [])[:40]]
    visual_assets = [a for a in catalog if a["kind"] in ("video", "image")]
    if not scenes or not visual_assets:
        return out, {"mode": "heuristic", "catalog": catalog, "assignments": []}

    assignments = []
    mode = "heuristic"

    if isinstance(llm_cfg, dict) and llm_cfg.get("configured"):
        sys_p = (
            "你是粗剪剪辑师。根据素材清单（文件名/类型/标签/时长）与分镜列表，"
            "为尚无素材的分镜挑出最契合的视频或图片素材。\n"
            '只返回 JSON：{"assignments":[{"scene_index":0,"path":"...","reason":"..."}]}'
        )
        sc_brief = [
            {
                "index": i, "type": s.get("type"), "text": s.get("text"),
                "subtitle": s.get("subtitle"), "duration": s.get("duration"),
                "has_media": bool(s.get("video") or s.get("image")),
            }
            for i, s in enumerate(scenes) if isinstance(s, dict)
        ]
        parsed, m = call_llm_json(
            llm_cfg, sys_p,
            json.dumps({"scenes": sc_brief, "assets": visual_assets}, ensure_ascii=False),
        )
        valid_paths = {a["path"]: a for a in visual_assets}
        if isinstance(parsed, dict) and isinstance(parsed.get("assignments"), list):
            mode = m
            for item in parsed["assignments"]:
                if not isinstance(item, dict):
                    continue
                idx = item.get("scene_index")
                p = str(item.get("path") or "")
                if isinstance(idx, int) and 0 <= idx < len(scenes) and p in valid_paths:
                    assignments.append({
                        "scene_index": idx,
                        "path": p,
                        "kind": valid_paths[p]["kind"],
                        "reason": str(item.get("reason") or "AI 语义匹配")[:100],
                    })

    if not assignments:
        used = set()
        for i, sc in enumerate(scenes):
            if not isinstance(sc, dict) or sc.get("video") or sc.get("image"):
                continue
            sc_text = f"{sc.get('kicker', '')} {sc.get('text', '')} {sc.get('subtitle', '')}".lower()
            best = None
            for asset in visual_assets:
                if asset["path"] in used:
                    continue
                overlap = sum(1 for t in asset["tags"] if t and t in sc_text)
                score = overlap * 3 + (1 if asset["kind"] == "video" else 0)
                if best is None or score > best[0]:
                    best = (score, asset)
            if best:
                _, asset = best
                used.add(asset["path"])
                assignments.append({
                    "scene_index": i,
                    "path": asset["path"],
                    "kind": asset["kind"],
                    "reason": "关键词与类型匹配" if best[0] > 1 else "按顺序分配可用素材",
                })

    for a in assignments:
        sc = scenes[a["scene_index"]]
        if a["kind"] == "video":
            sc["video"] = a["path"]
        else:
            sc["image"] = {"src": a["path"], "mode": "backdrop"}

    return out, {"mode": mode, "catalog": catalog, "assignments": assignments}
