"""xmedia Studio Home 页渲染模块（Make Something 向导 + 项目卡片网格）。

独立小页面（不进 web 构建），从 studio.py 拆出以降低主服务文件体积。
"""

import os
import sys

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)


def home_html(projects):
    """Home 页（项目管理）：Make Something 三步向导 + 项目卡片网格。

    引导式创建流「What do you want to make? → A bit about you →
    合成首剪」形态：类型宫格选叙事 Arc → 一句话 brief（受众/语气可选）
    → 品牌 kit 可选 → /api/project/create 一键建项目跳编辑器。
    独立小页面（不进 web 构建），风格对齐 studio tokens。"""
    cards = "".join(
        f'<a class="pj" href="/project/{p["name"]}">'
        f'<div class="pj-thumb"><img src="/api/project-thumb/{p["name"]}"'
        f' alt="" onerror="this.classList.add(\'miss\')"></div>'
        f'<div class="pj-name">{p["name"]}</div>'
        f'<div class="pj-meta">{p["scenes"]} 场景'
        + (f' · {p["arc"]}' if p["arc"] else "")
        + f' · {p["updated"]}</div>'
        f'<div class="pj-msg">{p["message"]}</div></a>'
        for p in projects)
    # 类型宫格（HF survey 的 grid-cols-4 形态）：Arc 清单 → 卡片。
    # tile = 真实渲染帧（/api/arc-preview，后台线程生成；未就绪时
    # onerror 藏图显渐变色条兜底）——HF survey tiles 的本地对应物。
    arc_cards = "".join(
        f'<button type="button" class="mk-arc" data-arc="{a["id"]}">'
        f'<span class="mk-arc-tile">'
        f'<img src="/api/arc-preview/{a["id"]}" alt="" '
        f'onerror="this.classList.add(\'miss\')">'
        f'<span class="mk-arc-strip s-{i % 5}"></span>'
        f'</span>'
        f'<b>{a["label"].split("（")[0]}</b>'
        f'<i>{a["label"].split("（")[1].rstrip("）") if "（" in a["label"] else ""}</i>'
        f'</button>'
        for i, a in enumerate(__import__("storyboard").arcs()))
    # 品牌 kit 下拉由前端 fetch /api/brands 动态填充（default pin 标记）
    return f"""<!doctype html>
<html lang="zh"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>xmedia Studio — 项目</title>
<style>
:root {{ --bg:#0b0b11; --panel:#14141c; --panel2:#1b1b25; --line:#282838;
        --line2:#37374a; --ink:#e9e9f2; --dim:#8b8ba0; --acc:#6d8bff;
        --acc2:#8b6dff; --ok:#3ecf8e; }}
* {{ box-sizing: border-box }}
body {{ margin:0; background:var(--bg); color:var(--ink);
       font:14px/1.5 -apple-system,BlinkMacSystemFont,Segoe UI,sans-serif }}
.wrap {{ max-width: 860px; margin: 0 auto; padding: 40px 20px }}
h1 {{ font-size: 22px; margin: 0 0 4px }}
.sub {{ color: var(--dim); font-size: 12.5px; margin-bottom: 30px }}
/* ---- Make Something 向导（HF first-cut 形态）---- */
.mk {{ background: var(--panel); border: 1px solid var(--line2);
      border-radius: 14px; padding: 20px; margin-bottom: 34px }}
.mk-step {{ font-size: 11.5px; color: var(--dim); letter-spacing: .04em;
      margin-bottom: 10px }}
.mk-grid {{ display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px }}
.mk-arc {{ display: flex; flex-direction: column; gap: 6px;
      background: var(--panel2); border: 1px solid var(--line);
      border-radius: 12px; padding: 12px 10px; cursor: pointer;
      color: var(--ink); text-align: left; font: inherit;
      transition: border-color .12s, transform .12s }}
.mk-arc:hover {{ border-color: var(--dim) }}
.mk-arc.sel {{ border-color: var(--acc);
      box-shadow: 0 0 0 1px var(--acc) }}
.mk-arc:active {{ transform: scale(.98) }}
.mk-arc b {{ font-size: 13px }}
.mk-arc i {{ font-style: normal; font-size: 10.5px; color: var(--dim);
      line-height: 1.4 }}
.mk-arc-tile {{ display: block; position: relative; height: 64px;
      border-radius: 8px; overflow: hidden; background: var(--panel2) }}
.mk-arc-tile img {{ position: absolute; inset: 0; width: 100%;
      height: 100%; object-fit: cover; z-index: 2 }}
.mk-arc-tile img.miss {{ display: none }}
.mk-arc-strip {{ display: flex; height: 100%; min-height: 22px;
      border-radius: 5px; overflow: hidden }}
.mk-arc-strip::before {{ content: ""; flex: 2 }}
.mk-arc-strip::after {{ content: ""; flex: 1 }}
.s-0 {{ background: linear-gradient(90deg, #ffcc00, #00a3ff) }}
.s-1 {{ background: linear-gradient(90deg, #e84b5f, #6d8bff) }}
.s-2 {{ background: linear-gradient(90deg, #3ecf8e, #1a6dff) }}
.s-3 {{ background: linear-gradient(90deg, #8b6dff, #ff661a) }}
.s-4 {{ background: linear-gradient(90deg, #fa9600, #3ecf8e) }}
.mk-fields {{ display: flex; flex-direction: column; gap: 10px;
      margin-top: 14px }}
.mk-fields textarea {{ width: 100%; min-height: 64px; background: var(--panel2);
      color: var(--ink); border: 1px solid var(--line);
      border-radius: 8px; padding: 10px 12px; font: inherit;
      resize: vertical; outline: none }}
.mk-fields textarea:focus {{ border-color: var(--acc) }}
.mk-row {{ display: flex; gap: 10px; flex-wrap: wrap }}
.mk-row select, .mk-row input {{ background: var(--panel2); color: var(--ink);
      border: 1px solid var(--line); border-radius: 8px;
      padding: 8px 10px; font: inherit; outline: none; flex: 1;
      min-width: 140px }}
.mk-go {{ margin-top: 14px; background: linear-gradient(135deg,var(--acc),
      var(--acc2)); border: 0; color: #0d1122; font-weight: 700;
      border-radius: 10px; padding: 11px 26px; font-size: 14px;
      cursor: pointer }}
.mk-go:disabled {{ opacity: .6; cursor: default }}
#msg {{ margin-top: 12px; font-size: 12.5px; color: var(--dim);
        white-space: pre-wrap }}
.guide {{ background: var(--panel); border: 1px solid var(--line);
         border-radius: 12px; padding: 14px 18px; margin-bottom: 34px;
         display: flex; flex-direction: column; gap: 8px }}
.g-step {{ font-size: 12.5px; color: var(--dim) }}
.g-step b {{ display: inline-grid; place-items: center; width: 20px;
            height: 20px; border-radius: 50%; background: var(--acc);
            color: #0d1122; font-size: 11px; margin-right: 8px }}
.pjs {{ display: grid; grid-template-columns: repeat(auto-fill, minmax(240px,1fr));
        gap: 14px }}
.pj {{ display: block; background: var(--panel); border: 1px solid var(--line2);
       border-radius: 12px; padding: 10px 14px; text-decoration: none;
       color: var(--ink); transition: border-color .12s }}
.pj-thumb {{ margin: -2px -6px 10px; border-radius: 9px; overflow: hidden;
       background: linear-gradient(135deg, #16213e, #0f3460); min-height: 96px; }}
.pj-thumb img {{ display: block; width: 100%; height: 110px;
       object-fit: cover; }}
.pj-thumb img.miss {{ display: none; }}
.pj:hover {{ border-color: var(--acc) }}
.pj-name {{ font-weight: 600; font-size: 14px }}
.pj-meta {{ font-size: 11px; color: var(--dim); margin: 6px 0 }}
.pj-msg {{ font-size: 12px; color: var(--dim); overflow: hidden;
           text-overflow: ellipsis; white-space: nowrap }}
.empty {{ color: var(--dim); font-size: 13px }}
</style></head><body><div class="wrap">
<h1>xmedia Studio</h1>
<div class="sub">做个东西 → 分镜审阅 → 导出 MP4（全部本地、确定性管线）</div>
<div class="mk">
  <div class="mk-step" id="mk-step-label">第 1/3 步 · 你想做什么？</div>
  <div class="mk-grid" role="group" aria-label="你想做什么？">{arc_cards}</div>
  <div class="mk-fields" id="mk-fields" style="display:none">
    <div class="mk-step">第 2/3 步 · 这条片子讲述什么</div>
    <textarea id="message" placeholder="一句话说你要做什么视频，例如：把切片发布从半天缩短到一分钟「切片工作流」"></textarea>
    <div class="mk-row">
      <input id="audience" placeholder="受众（可选）">
      <input id="mood" placeholder="音乐/能量（可选）">
    </div>
    <div class="mk-step" style="margin-top:8px">第 3/3 步 · 品牌（可选）</div>
    <div class="mk-row">
      <select id="brand"><option value="">不用品牌（默认色板）</option></select>
      <input id="name" placeholder="项目名（可选，默认自动）" style="flex:1">
    </div>
    <button class="go mk-go" id="create">合成首剪</button>
  </div>
  <div id="msg"></div>
</div>
<div class="guide">
  <div class="g-step"><b>1</b> 选一个叙事类型 → 一句话创意简报 →「合成首剪」（5 个商业叙事类型）</div>
  <div class="g-step"><b>2</b> 编辑页左栏「对话」说一句话改内容 · 预览区「分镜」全局逐镜审阅真实帧</div>
  <div class="g-step"><b>3</b> 顶栏「导出 MP4」选画质/格式/帧率出片（全部本地、确定性管线）</div>
</div>
<h2 style="font-size:15px">项目</h2>
<div class="pjs">{cards or '<div class="empty">还没有项目——上面选个类型开做</div>'}</div>
</div>
<script>
(function () {{
  var arc = null;
  var grid = document.querySelector(".mk-grid");
  var fields = document.getElementById("mk-fields");
  var label = document.getElementById("mk-step-label");
  grid.addEventListener("click", function (ev) {{
    var btn = ev.target.closest(".mk-arc");
    if (!btn) return;
    arc = btn.dataset.arc;
    grid.querySelectorAll(".mk-arc").forEach(function (b) {{
      b.classList.toggle("sel", b === btn);
    }});
    fields.style.display = "flex";
    label.textContent = "已选「" + btn.querySelector("b").textContent +
                        "」· 第 2/3 步：这条片子讲述什么";
    /* sentence 引导（HF 把挑选合成一句话的本地对应）：按 Arc 换
       完整例句作 placeholder——用户改句子而不是从空白填表 */
    document.getElementById("message").placeholder = {{
      "launch": "给{{受众}}的一条 20 秒发布片：{{钩子}}「{{一句话主张}}」→ 三点证明 → 立即开始",
      "problem-solution": "{{受众}}还在被{{旧流程}}拖慢？我们把它从{{耗时}}缩到{{结果}}",
      "listicle": "换掉{{旧方案}}的三个理由：{{理由一}} · {{理由二}} · {{理由三}}",
      "explainer": "一分钟讲清{{主题}}：它是什么 → 为什么重要 → 怎么用",
      "comparison": "还在用{{旧方案}}？{{新方案}}在{{关键指标}}上快{{N}}倍"
    }}[arc] || "一句话说你要做什么视频";
    document.getElementById("message").focus();
  }});
  /* ?new=1（编辑器「＋ New video」入口）：直接聚焦向导 */
  if (location.search.indexOf("new=1") >= 0) {{
    document.querySelector(".mk").scrollIntoView({{ behavior: "smooth" }});
    document.getElementById("message").focus();
  }}
  /* 品牌 kits 注入（/api/brands 同源数据，default pin 标记） */
  fetch("/api/brands").then(function (r) {{ return r.json(); }}).then(function (r) {{
    var sel = document.getElementById("brand");
    (r.brands || []).forEach(function (b) {{
      var o = document.createElement("option");
      o.value = b.name;
      o.textContent = b.name + (b._default ? "（默认）" : "");
      sel.appendChild(o);
    }});
  }}).catch(function () {{}});
  document.getElementById("create").onclick = function () {{
    if (!arc) {{ document.getElementById("msg").textContent = "先选一个类型"; return; }}
    var body = {{ message: document.getElementById("message").value,
                 arc: arc,
                 audience: document.getElementById("audience").value,
                 mood: document.getElementById("mood").value,
                 name: document.getElementById("name").value,
                 brand: document.getElementById("brand").value }};
    if (!body.message.trim()) {{
      document.getElementById("msg").textContent = "说一句话你要做什么";
      document.getElementById("message").focus();
      return;
    }}
    var btn = this, msg = document.getElementById("msg");
    btn.disabled = true;
    msg.textContent = "合成中…（叙事骨架 → 占位文案 → 契约页）";
    fetch("/api/project/create", {{ method: "POST",
      headers: {{ "Content-Type": "application/json" }},
      body: JSON.stringify(body) }})
      .then(function (r) {{ return r.json(); }})
      .then(function (r) {{
        if (r.error) {{
          msg.textContent = "失败：" + r.error;
          btn.disabled = false;
          return;
        }}
        location.href = r.url + "?fresh=1";
      }})
      .catch(function (e) {{
        msg.textContent = "失败：" + e.message;
        btn.disabled = false;
      }});
  }};
}})();
</script></body></html>"""
