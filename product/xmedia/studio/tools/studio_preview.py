"""xmedia Studio 预览注入模块（Player-lite chrome + 资产路径改写）。

从 studio.py 拆出的无状态纯函数层，与服务模式解耦，便于单测与独立复用。
"""

import json
import os
import re
import sys
import urllib.parse

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(TOOLS_DIR)
if TOOLS_DIR not in sys.path:
    sys.path.insert(0, TOOLS_DIR)

from studio_contract import parse_scenes, parse_total  # noqa: E402

MARK_BEGIN = "<!-- xmedia-kit studio:begin -->"
MARK_END = "<!-- xmedia-kit studio:end -->"
# 契约页里 compose 写入的绝对文件系统路径（assets/sfx/*.wav）在
# file:// 烘焙下可用，但 HTTP 预览会把 "/Users/..." 当成 URL 绝对路径而
# 404。服务模式下改写为这个只读映射前缀，契约文件本身保持不变。
ROOT_ASSET_PREFIX = "/__xmedia_root__/"
# 导入的外部素材（不在项目根内）绝对路径映射。只允许 spec 显式登记过的
# 文件，避免本地服务把整块磁盘暴露给预览页。
EXTERNAL_ASSET_PREFIX = "/__xmedia_media__/"


def build_chrome(total_s, scenes, mix_url=""):
    """注入块：注释标记包裹的 chrome DOM + 驱动脚本。

    mix_url 非空（HTTP 预览且混音可用）时改用单条预混音音轨，播放中途
    不再调用任何音轨的 play()；为空则保留契约页的多 <audio> 引擎。

    驱动同时暴露 window.__mcStudioAPI（同源父页直调）与 postMessage 协议
    （mcStudioCommand / mcStudioSeek / mcStudioHighlight），并上报
    mcStudioState（时间、帧号、播放/循环/速率）。`?embed=1` 且处于 iframe
    时隐藏内嵌 chrome、把快捷键转发给父页，由 Studio 服务 UI 统一接管传输条。
    注入模式（单文件浏览器打开）仍使用自带悬浮传输条。
    """
    scenes_json = json.dumps(scenes, ensure_ascii=False)
    mix_literal = json.dumps(mix_url or "")
    return f'''{MARK_BEGIN}
<style>
  #__mc-studio-chrome {{
    position: fixed; bottom: 14px; left: 50%; transform: translateX(-50%);
    height: 44px; padding: 0 14px; border-radius: 22px;
    background: rgba(10, 10, 16, 0.82); backdrop-filter: blur(10px);
    border: 1px solid rgba(255, 255, 255, 0.14); color: #e8e8f0;
    display: flex; align-items: center; gap: 10px;
    font: 13px/1 -apple-system, "Helvetica Neue", sans-serif;
    z-index: 2147483647; user-select: none;
    box-shadow: 0 6px 24px rgba(0, 0, 0, 0.45);
  }}
  #__mc-studio-chrome button {{
    background: rgba(255, 255, 255, 0.08); color: #e8e8f0; border: 0;
    border-radius: 14px; padding: 6px 11px; cursor: pointer; font: inherit;
  }}
  #__mc-studio-chrome button:hover {{ background: rgba(255, 255, 255, 0.16); }}
  #__mc-studio-bar {{ width: 240px; accent-color: #8ba0ff; }}
  #__mc-studio-scenes {{ display: flex; gap: 5px; max-width: 42vw;
    overflow-x: auto; }}
  #__mc-studio-scenes button {{ padding: 5px 9px; font-size: 12px;
    white-space: nowrap; }}
  #__mc-studio-time {{ min-width: 92px; text-align: right;
    font-variant-numeric: tabular-nums; }}
  [data-start] {{ cursor: pointer; }}
  html.mc-studio-embed .scene-lottie-host {{ cursor: grab; touch-action: none; }}
  html.mc-studio-embed .scene-lottie-host.mc-lottie-dragging {{ cursor: grabbing; }}
  html.mc-studio-embed .scene [data-mc-drag-root="true"] {{ cursor: grab; touch-action: none; }}
  html.mc-studio-embed .scene.mc-template-dragging [data-mc-drag-root="true"] {{ cursor: grabbing; }}
  .mc-studio-sel {{ outline: 3px solid #ff5c7a; outline-offset: -3px; }}
  /* Studio 实时预览是真实浏览器，没有 CEF 烘焙侧的原生视频层，
     必须让 .scene-video 可见；烘焙侧不注入本 chrome，不受影响。 */
  html.mc-studio .scene-video {{ visibility: inherit; }}
</style>
<div id="__mc-studio-chrome">
  <button id="__mc-studio-play">▶</button>
  <input id="__mc-studio-bar" type="range" min="0" max="1000" value="0">
  <span id="__mc-studio-time">0.0 / {total_s:.1f}s</span>
  <div id="__mc-studio-scenes">
    <button data-goto="0">⏮</button>
{"".join(f'    <button data-goto="{s["start"]}">{s["label"]}</button>'
         for s in scenes)}
  </div>
</div>
<script>
(function() {{
  if (window.__mcStudio) {{ return; }}
  window.__mcStudio = true;
  // 标记当前为 Studio 实时预览（区别于 CEF 烘焙）：让 .scene-video 可见、
  // 由下面的播放逻辑驱动视频。烘焙侧不注入本脚本，视频保持 visibility:hidden
  // 由 CEF 原生视频层供给画面。
  document.documentElement.classList.add("mc-studio");
  var TOTAL = {total_s};
  var MIX_URL = {mix_literal};   // 单条预混音预览音轨（空 = 多轨引擎）
  var SCENES = {scenes_json};
  var FPS = (function () {{
    var root = document.querySelector('[data-composition-id]');
    var f = root ? parseFloat(root.getAttribute('data-fps')) : NaN;
    return isFinite(f) && f > 0 ? f : 30;
  }})();
  var TOTAL_FR = Math.round(TOTAL * FPS);
  var playing = false, t = 0, raf = 0, last = 0;
  var loop = false, rate = 1;
  // 区间（in/out）：{{a, b, loop}}。rangeArmed 在每次起播时判定——只有从中
  // 途「范围内」起播才在 out 点收住 / 回卷，避免设了选区后整段预览被劫持。
  var RANGE = null, rangeArmed = false;
  // 嵌入 Studio 服务模式：父页自带传输条，内嵌 chrome 让位。
  var EMBED = /[?&]embed=1(?:&|$)/.test(location.search) &&
              window.parent !== window;
  if (EMBED) {{ document.documentElement.classList.add("mc-studio-embed"); }}
  // 重载代际 token：父页每次重载预览都换 URL 的 t=，这里给所有上行
  // 消息附上本次加载的 t=。父页只接受当前代际——重组重载后旧文档的
  // 迟到消息带旧 token 被丢弃，不会抢消费新文档的播放恢复状态。
  // （WebKit 同源导航复用 Window 对象，父页无法靠 window 身份判新旧。）
  var MC_TOKEN = (/[?&]t=(\\d+)/.exec(location.search) || ["", ""])[1];
  function mcPost(data) {{
    if (window.parent === window) {{ return; }}
    data.mcStudioToken = MC_TOKEN;
    try {{ window.parent.postMessage(data, "*"); }} catch (e) {{}}
  }}
  var bar = document.getElementById("__mc-studio-bar");
  var btn = document.getElementById("__mc-studio-play");
  var label = document.getElementById("__mc-studio-time");

  /* ---- 预览音频引擎 --------------------------------------------------
     契约页的 <audio data-start/data-duration/data-volume> 是烘焙侧的
     确定性混音清单，本身不带 autoplay/controls——浏览器里默认完全静音。
     这里把它们当作多轨时间轴素材：播放头进入窗口即按对应偏移起播，
     离开或暂停即停；只在「显式 seek」与「起播」时定位一次。

     关键：播放中绝不逐帧 seek。每次 currentTime 赋值都会让媒体重新
     缓冲、短暂静音，用 rAF 累加的时间去校正音频时钟会形成「落后→
     seek→再缓冲→再落后」的循环，听感就是断断续续。

     播放头由严格单调的 rAF 时钟驱动，正常播放时音频时钟不参与步长：
     直接把 t 覆盖成 audioClock() 会在音轨起播/切换时把游标钉在素材
     起点（新轨缓冲中 currentTime=0）；而把音频时钟当作「这一帧目标」
     做纠偏，则会在音轨起播滞后时连续多帧压低步长，游标明显减速。
     只有偏差超过死区才以极小幅度缓慢收敛。
     只注入预览页，不改写契约文件，烘焙链路不受影响。 */
  // 音画时钟纠偏：正常播放绝不干预步长；只有明显失步才缓慢收敛。
  var SKEW_DEADBAND = 0.18, SKEW_PULL = 0.002;
  var audioPend = false;
  var AUDIOS = [];
  var audioOn = true, masterVol = 1, audioBlocked = false, audioActive = 0;
  // 是否走单条预混音：true 时视频元素必须保持 muted（声音已混进那条音轨），
  // false 时视频元素自己出声，静音与音量也要跟着它走。
  var audioMixed = false;
  (function initAudio() {{
    if (MIX_URL) {{
      audioMixed = true;
      // 单条预混音：所有素材已在服务端按 start/volume 对齐成一条时间轴。
      // 播放中途不再有任何元素首次 play()，Safari 的解码器/输出设备同步
      // 初始化开销全部集中在起播那一帧，不再打断 00:01.37 / 00:03.90
      // 附近的渲染帧。契约页原有的 <audio> 保留给烘焙链路，但不加载、不播放。
      [].forEach.call(document.querySelectorAll("audio"), function (el) {{
        el.preload = "none";
        el.setAttribute("data-mc-audio", "mixed");
      }});
      var mix = document.createElement("audio");
      mix.src = MIX_URL;
      mix.preload = "auto";
      mix.volume = masterVol;
      mix.muted = false;
      mix.playbackRate = 1;
      mix.setAttribute("data-mc-audio", "idle");
      document.body.appendChild(mix);
      AUDIOS.push({{ el: mix, start: 0, dur: TOTAL + 0.5, vol: 1,
                     pending: false, warming: false, warmed: false }});
      return;
    }}
    [].forEach.call(document.querySelectorAll("audio"), function (el) {{
      var st = parseFloat(el.getAttribute("data-start") || "0");
      var du = parseFloat(el.getAttribute("data-duration") || "0");
      var vo = parseFloat(el.getAttribute("data-volume") || "1");
      st = isFinite(st) ? st : 0;
      du = (isFinite(du) && du > 0) ? du : Infinity;
      vo = isFinite(vo) ? vo : 1;
      el.preload = "auto";
      el.volume = Math.max(0, Math.min(1, vo * masterVol));
      el.muted = false;
      el.playbackRate = 1;
      el.setAttribute("data-mc-audio", "idle");
      AUDIOS.push({{ el: el, start: st, dur: du, vol: vo,
                     pending: false, warming: false, warmed: false }});
    }});
    // 多轨引擎（无预混音：注入模式 / ffmpeg 缺失的降级路径）里也要让
    // 视频元素自己出声。契约页把它们写成 muted（画面走原生层/自身解码，
    // 声音本应由服务端混音供给），一旦混音不可用而这里不解锁，导入素材
    // 的工程就完全静音——画面对、一点声音都没有。
    [].forEach.call(document.querySelectorAll("video"), function (v) {{
      if (v.getAttribute("data-has-audio") === "false") {{ return; }}
      v.muted = false;
    }});
  }})();
  // 预热：页面加载后把每条音轨静音起播一次再停回 0，让解码器与音频
  // 输出管线提前初始化。否则播放中途第 2、3 个 SFX（以及各段旁白）首次
  // play() 会同步初始化设备 + 解码 WAV，阻塞主线程数帧，垂直游标就会在
  // 00:01.37 / 00:03.90 前几帧突然变卡。静音自动播放无需用户手势；
  // 被策略拦截时不置 warmed，等首次手势 unlockAudio() 重试。
  function warmAudio() {{
    AUDIOS.forEach(function (a) {{
      if (a.warmed || a.warming) {{ return; }}
      var el = a.el;
      a.warming = true;
      try {{
        el.muted = true;
        var p = el.play();
        var ok = function () {{
          try {{ el.pause(); el.currentTime = 0; }} catch (e) {{}}
          if (playing) {{ el.muted = !audioOn; }}
          a.warming = false; a.warmed = true;
          setAudioAttr(a, "idle");
        }};
        var fail = function () {{
          try {{ el.pause(); el.currentTime = 0; }} catch (e) {{}}
          if (playing) {{ el.muted = !audioOn; }}
          a.warming = false;
        }};
        if (p && p.then) {{ p.then(ok, fail); }} else {{ ok(); }}
        // 兜底：万一 play() 的 Promise 既不 resolve 也不 reject，别让
        // a.warming 永远为 true 而把这条音轨从 syncAudio 里排除掉。
        setTimeout(function () {{ if (a.warming) {{ fail(); }} }}, 800);
      }} catch (e) {{
        if (playing) {{ el.muted = !audioOn; }}
        a.warming = false;
      }}
    }});
  }}
  // 仅预加载元数据，不在页面刚加载未播放时抢播所有音轨，避免 Safari 刷新瞬间漏出声。
  AUDIOS.forEach(function (a) {{ try {{ a.el.muted = true; }} catch (e) {{}} }});
  // 音频参考时钟：取「与当前播放时间最接近」且确实在推进的音轨，换算回
  // 全局时间轴（秒）。无可用轨（静音 / 纯画面段 / 素材间隙 / 起播缓冲）
  // 时返回 -1，此时仍由 rAF 计时。
  //  1) 必须 currentTime > 0.02：刚起播或还在缓冲的轨 currentTime≈0，
  //     早先用 a.start + 0 当主时钟，会把 t 钉在素材起点整整若干帧；
  //  2) 不按 DOM 顺序取「第一条」，而是取最接近 ref 的一条：音轨陆续
  //     启停换源时不会带来时间跳变。
  function audioClock(ref) {{
    var best = -1, bestErr = Infinity;
    for (var i = 0; i < AUDIOS.length; i++) {{
      var a = AUDIOS[i], el = a.el;
      if (a.warming || el.paused || el.ended || el.readyState < 2 ||
          el.currentTime <= 0.02) {{ continue; }}
      var c = a.start + el.currentTime;
      var err = Math.abs(c - ref);
      if (err < bestErr) {{ bestErr = err; best = c; }}
    }}
    return best;
  }}
  function audioState() {{
    return {{ enabled: audioOn, blocked: audioBlocked, volume: masterVol,
      tracks: AUDIOS.length, active: audioActive }};
  }}
  function setAudioAttr(a, s) {{
    if (a.el.getAttribute("data-mc-audio") !== s) {{
      a.el.setAttribute("data-mc-audio", s);
    }}
  }}
  function applyVolumes() {{
    AUDIOS.forEach(function (a) {{
      a.el.muted = !audioOn;
      a.el.volume = Math.max(0, Math.min(1, a.vol * masterVol));
    }});
    // 多轨引擎下视频元素自身就是音源：总静音 / 总音量要同步作用到它，
    // 否则按 M 后画面静了、素材原声还在响。混音模式下它必须保持 muted。
    if (!audioMixed) {{
      [].forEach.call(document.querySelectorAll("video"), function (v) {{
        if (v.getAttribute("data-has-audio") === "false") {{ return; }}
        v.muted = !audioOn;
        v.volume = Math.max(0, Math.min(1, masterVol));
      }});
    }}
  }}
  function syncAudio(sec, isPlaying, forceSeek) {{
    var active = 0;
    var pr = Math.max(0.1, Math.min(4, rate));
    AUDIOS.forEach(function (a) {{
      if (a.warming) {{ return; }}  // 预热中不碰，避免状态互相打架
      var el = a.el, local = sec - a.start;
      var inside = local >= -0.02 && local < a.dur;
      // 每帧重写同一个 playbackRate 也可能触发媒体管线重配，只在变化时写。
      if (el.playbackRate !== pr) {{ el.playbackRate = pr; }}
      if (!audioOn || !isPlaying || !inside) {{
        if (!el.paused) {{ el.pause(); }}
        // 暂停 / 静音 / 窗口外时只在显式 seek 对位，避免暂停态反复缓冲。
        if (inside && forceSeek) {{
          try {{ el.currentTime = Math.max(0, local); }} catch (e) {{}}
        }}
        setAudioAttr(a, audioOn ? "idle" : "muted");
        return;
      }}
      // 短音效播完后，窗口尚未结束的这段时间别再每帧定位：给 paused
      // 媒体反复赋 currentTime 会重新解码/缓冲（边界掉帧），还可能让
      // 同一音效被反复 play()。显式 seek 时走正常路径重新起播。
      if (!forceSeek && el.paused &&
          el.getAttribute("data-mc-audio") === "done") {{ return; }}
      var want = Math.max(0, local);
      // 只在「显式 seek」或「起播」时定位一次。播放中绝不逐帧 seek：
      // 每次 currentTime 赋值都会重新缓冲、短暂静音，用 rAF 时间反复
      // 校正音频时钟会形成「落后→seek→再缓冲→再落后」的循环。
      if (forceSeek || el.paused) {{
        try {{ el.currentTime = want; }} catch (e) {{}}
      }}
      // 素材实长可能短于 data-duration（SFX 常见）：播完后停手，避免
      // 同一音效在窗口内被每帧重新 play() 反复重播。
      el.muted = !audioOn;
      if (!forceSeek && (el.ended ||
          (isFinite(el.duration) && el.duration > 0 &&
           el.currentTime >= el.duration - 0.03))) {{
        if (!el.paused) {{ el.pause(); }}
        setAudioAttr(a, "done");
        return;
      }}
      // 自动播放被拦后停手，等真实用户手势 unlockAudio() 再重试，
      // 避免每帧一次被拒的 play() / 状态风暴。
      if (el.paused && !a.pending && !audioBlocked) {{
        a.pending = true;
        var p = el.play();
        if (p && p.then) {{
          p.then(function () {{ a.pending = false; }},
                 function () {{
                   a.pending = false;
                   audioBlocked = true;
                   setAudioAttr(a, "blocked");
                   report();
                 }});
        }} else {{ a.pending = false; }}
      }}
      if (!el.paused) {{ active++; setAudioAttr(a, "playing"); }}
    }});
    audioActive = active;
  }}
  // 浏览器自动播放策略：首次真实用户手势到达后重试被拦的 play()。
  function unlockAudio() {{
    audioBlocked = false;
    applyVolumes();
    warmAudio();  // 手势后重试被自动播放策略拦下的预热
    if (audioOn && playing) {{ syncAudio(t, true, false); }}
    report();
  }}
  document.addEventListener("pointerdown", unlockAudio, true);
  document.addEventListener("keydown", unlockAudio, true);

  function drive(sec, forceSeek) {{
    // 状态上报放在最前：父页播放头先拿到本帧时间，后面的 GSAP 定位、
    // 场景可见性切换与音轨首次解码都不会推迟这条消息。
    report();
    // 与烘焙 seek 语义同源：注册表 totalTime（秒）+ 毫秒可见性。
    Object.values(window.__timelines || {{}}).forEach(function (tl) {{
      try {{
        if (typeof tl.pause === "function") {{ tl.pause(); }}
        if (typeof tl.totalTime === "function") {{
          tl.totalTime(sec + 1e-3, true);
        }} else if (typeof tl.seek === "function") {{ tl.seek(sec); }}
      }} catch (e) {{}}
    }});
    // GSAP 定位会抑制回调，而 Lottie 只订阅 onUpdate，需显式补当前帧。
    if (typeof window.__mcLottieSeek === "function") {{
      try {{ window.__mcLottieSeek(sec + 1e-3); }} catch (e) {{}}
    }}
    if (typeof window.__mcApplyTimeline === "function") {{
      try {{ window.__mcApplyTimeline(sec * 1000); }} catch (e) {{}}
    }} else if (typeof window.seek === "function") {{
      try {{ window.seek(sec * 1000); }} catch (e) {{}}
    }}
    // 场景窗口可见性（预览与 bake 同源语义）：按 data-start/duration 切
    // 每个 clip 的 visibility——animation="none" 的场景（导入接缝/叠加
    // 轨）没有入场 tween，可见性只能在这里按窗口切换，否则它们从 t=0
    // 就叠在最上层盖住主轨（预览与导出不一致的根因）。
    for (var si = 0; si < SCENES.length; si++) {{
      var scE = document.getElementById(SCENES[si].id);
      if (!scE) {{ continue; }}
      var stS = parseFloat(scE.getAttribute("data-start") || "0");
      var duS = parseFloat(scE.getAttribute("data-duration") || "0");
      scE.style.visibility =
        (sec >= stS - 0.02 && sec <= stS + duS + 0.05) ? "visible" : "hidden";
    }}
    // 视频元素同步到时间轴位置（Studio 实时预览是真实浏览器，需显式
    // play/pause；烘焙侧由 CEF 原生视频层供给画面，不依赖此逻辑）。
    // 播放态只在进入本窗口时 play 一次、离开时 pause——绝不逐帧 seek，
    // 否则每次 currentTime 赋值都会让解码器重新缓冲（同音频的卡顿根因）。
    try {{
      var vids = document.querySelectorAll("video");
      for (var vi = 0; vi < vids.length; vi++) {{
        var v = vids[vi];
        var vs = parseFloat(v.getAttribute("data-start") || "0");
        var vd = parseFloat(v.getAttribute("data-duration") || "0");
        // 源内起点（片段切割产物）：窗口判定用时间轴局部时刻 loc，
        // 取帧用源内时刻 loc + vf——两者不能混，否则 vf>0 的窗口会提前关。
        // 属性单位与 data-start 一致（秒），直接相加即可。
        var vf = parseFloat(v.getAttribute("data-media-start") || "0");
        var loc = sec - vs;
        var at = Math.max(0, loc + vf);
        var inWin = loc >= -0.02 && loc <= vd + 0.05;
        // video 可见性跟随窗口（visibility inherit 语义下父场景
        // hidden 时 video 也该 hidden——强制 visible 会盖住主轨）。
        v.style.visibility = inWin ? "visible" : "hidden";
        if (playing && inWin) {{
          if (v.paused) {{
            if (Math.abs(v.currentTime - at) > 0.05) {{
              try {{ v.currentTime = at; }} catch (e) {{}}
            }}
            var vp = v.play();
            if (vp && vp.catch) {{ vp.catch(function () {{}}); }}
          }}
        }} else {{
          if (!v.paused) {{ try {{ v.pause(); }} catch (e) {{}} }}
          if (inWin) {{  // 暂停态拖拽：定位到对应帧以便预览
            if (Math.abs(v.currentTime - at) > 0.05) {{
              try {{ v.currentTime = at; }} catch (e) {{}}
            }}
          }} else if (Math.abs(v.currentTime - vf) > 0.05) {{
            try {{ v.currentTime = vf; }} catch (e) {{}}  // 离开窗口复位到起点，下次从源内起点播
          }}
        }}
      }}
    }} catch (e) {{}}
    // 音频同步移出 rAF 帧：新音轨首次 play() 会同步初始化解码器与输出
    // 设备。显式 seek 仍同步对位（拖拽 / 暂停态无流畅度要求）。
    if (forceSeek) {{
      syncAudio(sec, playing, true);
    }} else if (!audioPend) {{
      audioPend = true;
      setTimeout(function () {{
        audioPend = false;
        syncAudio(t, playing, false);
      }}, 0);
    }}
    bar.value = TOTAL > 0 ? Math.round(sec / TOTAL * 1000) : 0;
    label.textContent = sec.toFixed(1) + "s · 帧 " +
      Math.min(TOTAL_FR, Math.round(sec * FPS)) + "/" + TOTAL_FR;
  }}
  function report() {{
    if (window.parent === window) {{ return; }}
    mcPost({{
      mcStudioTime: t, total: TOTAL,
      frame: Math.round(t * FPS), frames: TOTAL_FR, fps: FPS,
      playing: playing, loop: loop, rate: rate, audio: audioState(),
      range: RANGE,
      mcStudioState: {{ time: t, frame: Math.round(t * FPS),
        frames: TOTAL_FR, fps: FPS, total: TOTAL,
        playing: playing, loop: loop, rate: rate, audio: audioState(),
        range: RANGE }}
    }});
  }}
  // 播放时钟：t 严格单调，只由 rAF 累加推进，正常播放时完全匀速。
  // 两种曾导致边界卡顿的做法都不再用：
  //  1) 直接 t = clock：新轨缓冲中 currentTime=0，把游标钉在 a.start；
  //  2) 把 clock 当作这一帧的目标做牵引：新 SFX 起播时音频时钟会短暂
  //     滞后，want 恒为负并被压到步长下限，连续多帧只有 60% 速度，
  //     观感就是「第二/第三个音效开始时游标顿一下，之后正常」。
  // 现在只有偏差超过 SKEW_DEADBAND 才以 SKEW_PULL/帧 缓慢收敛，
  // 日常播放（含所有音轨边界）步长恒为 dt*rate。
  function frame(now) {{
    if (!playing) {{ return; }}
    var dt = (now - last) / 1000; last = now;
    if (!(dt > 0)) {{ dt = 0; }}
    dt = Math.min(dt, 0.1);  // 切后台 / 掉帧时不让时间一次跳太多
    var step = dt * rate;
    var clock = audioClock(t), skew = clock - t;
    if (clock >= 0 && Math.abs(skew) > SKEW_DEADBAND &&
        Math.abs(skew) < 0.6) {{
      var pull = Math.max(-SKEW_PULL, Math.min(SKEW_PULL, skew * 0.01));
      step = Math.max(step * 0.75, step + pull);  // 单调下限，绝不倒退
    }}
    t = Math.min(TOTAL, t + step);
    drive(t);
    // 区间优先于整段：仅当本次起播落在选区内才在 out 点收住。
    if (RANGE && rangeArmed && t >= RANGE.b) {{
      if (RANGE.loop) {{
        playing = true; last = now; goto(RANGE.a);
        raf = requestAnimationFrame(frame);
        return;
      }}
      t = RANGE.b;
      playing = false; btn.textContent = "▶";
      if (raf) {{ cancelAnimationFrame(raf); raf = 0; }}
      drive(t, true);
      pauseVideos();
      syncAudio(t, false, false);
      report();
      return;
    }}
    if (t >= TOTAL) {{
      if (loop || window.__mcStudioLoop) {{
        // 回到起点时重新定位音轨：避免上一轮 done 短路让音效不再起播。
        playing = true; last = now; goto(0);
        raf = requestAnimationFrame(frame);
        return;
      }}
      playing = false; btn.textContent = "▶"; report();
      return;
    }}
    raf = requestAnimationFrame(frame);
  }}
  function play() {{
    if (playing) {{ return; }}
    // 起点落在选区内 → 本次播放按区间收束；落在区外 → 正常播到结尾。
    rangeArmed = !!(RANGE && t >= RANGE.a - 0.001 && t < RANGE.b - 0.001);
    if (t >= TOTAL) {{ t = 0; }}
    playing = true; last = performance.now();
    btn.textContent = "⏸";
    drive(t, true);  // 立刻起播音轨，不等下一帧
    raf = requestAnimationFrame(frame);
  }}
  // 暂停时显式停掉正在播放的视频：drive() 里的 play/pause 逻辑只在播放态
  // 或 seek 时运行，rAF 一停视频会自己继续播（用户看到「暂停没生效」）。
  function pauseVideos() {{
    try {{
      var vids = document.querySelectorAll("video");
      for (var i = 0; i < vids.length; i++) {{
        var v = vids[i];
        if (!v.paused) {{ try {{ v.pause(); }} catch (e) {{}} }}
      }}
    }} catch (e) {{}}
  }}
  function pause() {{
    playing = false; btn.textContent = "▶";
    if (raf) {{ cancelAnimationFrame(raf); raf = 0; }}
    pauseVideos();
    syncAudio(t, false, false);
    report();
  }}
  function goto(sec) {{
    t = Math.max(0, Math.min(TOTAL, sec));
    drive(t, true);
  }}
  function step(frames) {{
    pause(); goto(t + frames / FPS);
  }}
  function setLoop(on) {{ loop = !!on; window.__mcStudioLoop = loop; report(); }}
  // 设定 / 清除播放区间。传 null（或无效值）即恢复整段播放。
  function setRange(r) {{
    if (!r || typeof r.a !== "number" || typeof r.b !== "number") {{
      RANGE = null;
    }} else {{
      var ra = Math.max(0, Math.min(TOTAL, r.a));
      var rb = Math.max(0, Math.min(TOTAL, r.b));
      RANGE = (rb - ra > 0.01) ? {{ a: ra, b: rb, loop: !!r.loop }} : null;
    }}
    report();
  }}
  function setRate(r) {{
    rate = Math.max(0.1, Math.min(4, r || 1));
    syncAudio(t, playing, false);
    report();
  }}
  function setMuted(m) {{
    audioOn = !m;
    applyVolumes();
    syncAudio(t, playing, false);
    report();
  }}
  function setVolume(v) {{
    var n = Number(v);
    masterVol = isFinite(n) ? Math.max(0, Math.min(1, n)) : 1;
    applyVolumes();
    report();
  }}
  // 同源父页可直接调用的预览 API（Studio 服务模式）；postMessage 为降级路径。
  window.__mcStudioAPI = {{
    play: play, pause: pause,
    toggle: function () {{ playing ? pause() : play(); }},
    seek: goto, step: step, setLoop: setLoop, setRate: setRate,
    setRange: setRange,
    setMuted: setMuted, setVolume: setVolume,
    enableAudio: unlockAudio, audioState: audioState,
    state: function () {{
      return {{ time: t, total: TOTAL, frame: Math.round(t * FPS),
        frames: TOTAL_FR, fps: FPS, playing: playing, loop: loop,
        rate: rate, audio: audioState(), range: RANGE }};
    }}
  }};
  btn.addEventListener("click", function () {{
    playing ? pause() : play();
  }});
  bar.addEventListener("input", function () {{
    pause(); goto(TOTAL * (parseFloat(bar.value) / 1000));
  }});
  document.getElementById("__mc-studio-scenes")
    .addEventListener("click", function (ev) {{
      var g = ev.target.getAttribute && ev.target.getAttribute("data-goto");
      if (g === null || g === undefined) {{ return; }}
      pause(); goto(parseFloat(g));
    }});
  // Studio 服务的时间轴联动：父页面 postMessage {{mcStudioSeek: 秒}}。
  window.addEventListener("message", function (ev) {{
    var d = ev.data || {{}};
    if (typeof d.mcStudioSeek === "number") {{
      pause(); goto(d.mcStudioSeek);
    }}
    if (d.mcStudioCommand) {{
      var c = d.mcStudioCommand, v = d.mcStudioValue;
      if (c === "play") {{ play(); }}
      else if (c === "pause") {{ pause(); }}
      else if (c === "toggle") {{ playing ? pause() : play(); }}
      else if (c === "step") {{ step(Number(v) || 1); }}
      else if (c === "goto") {{ pause(); goto(Number(v) || 0); }}
      else if (c === "loop") {{ setLoop(v); }}
      else if (c === "range") {{ setRange(v); }}
      else if (c === "rate") {{ setRate(Number(v) || 1); }}
      else if (c === "setMuted") {{ setMuted(!!v); }}
      else if (c === "setVolume") {{ setVolume(v); }}
      else if (c === "enableAudio") {{ unlockAudio(); }}
    }}
    if (typeof d.mcStudioHighlight === "number") {{
      var sc = SCENES[d.mcStudioHighlight];
      var el = sc ? document.getElementById(sc.id) : null;
      if (el) {{
        el.classList.add("mc-studio-sel");
        if (lastSel && lastSel !== el) {{
          lastSel.classList.remove("mc-studio-sel");
        }}
        lastSel = el;
      }}
    }}
  }});
  var lastSel = null;
  var lottieDrag = null, templateDrag = null, suppressClick = false;
  function sceneIndex(scene) {{
    if (!scene) {{ return -1; }}
    for (var i = 0; i < SCENES.length; i++) {{
      if (SCENES[i].id === scene.id) {{ return i; }}
    }}
    return -1;
  }}
  function playbackState() {{
    return {{ playing: playing, loop: loop, rate: rate, muted: !audioOn }};
  }}
  function suppressDragClick() {{
    suppressClick = true;
    setTimeout(function () {{ suppressClick = false; }}, 0);
  }}
  function setLottiePosition(host, x, y) {{
    host.style.setProperty("--lottie-x", (x * 100) + "%");
    host.style.setProperty("--lottie-y", (y * 100) + "%");
    host.setAttribute("data-lottie-x", String(x));
    host.setAttribute("data-lottie-y", String(y));
  }}
  function moveLottie(ev) {{
    if (!lottieDrag || ev.pointerId !== lottieDrag.pointerId) {{ return; }}
    ev.preventDefault();
    var rect = lottieDrag.rect;
    var x = (ev.clientX - lottieDrag.offsetX - rect.left) / rect.width;
    var y = (ev.clientY - lottieDrag.offsetY - rect.top) / rect.height;
    lottieDrag.x = Math.max(0, Math.min(1, x));
    lottieDrag.y = Math.max(0, Math.min(1, y));
    if (Math.abs(ev.clientX - lottieDrag.pointerX) > 2 ||
        Math.abs(ev.clientY - lottieDrag.pointerY) > 2) {{
      lottieDrag.moved = true;
    }}
    setLottiePosition(lottieDrag.host, lottieDrag.x, lottieDrag.y);
  }}
  function finishLottieDrag(ev, commit) {{
    if (!lottieDrag || ev.pointerId !== lottieDrag.pointerId) {{ return; }}
    if (commit) {{ moveLottie(ev); }}
    var drag = lottieDrag;
    lottieDrag = null;
    drag.host.classList.remove("mc-lottie-dragging");
    if (drag.host.hasPointerCapture && drag.host.hasPointerCapture(ev.pointerId)) {{
      drag.host.releasePointerCapture(ev.pointerId);
    }}
    if (!commit) {{
      setLottiePosition(drag.host, drag.startX, drag.startY);
      return;
    }}
    if (drag.moved) {{ suppressDragClick(); }}
    var x = Math.round(drag.x * 10000) / 10000;
    var y = Math.round(drag.y * 10000) / 10000;
    setLottiePosition(drag.host, x, y);
    mcPost({{
      mcStudioLottiePosition: {{ idx: drag.idx, x: x, y: y,
        playback: drag.playback }}
    }});
  }}
  function templateContentNode(scene, target) {{
    var node = target.closest('[data-mc-drag-root="true"]');
    return node && scene.contains(node) ? node : null;
  }}
  function templateNodeVisible(node) {{
    for (var current = node; current && current.nodeType === 1;
         current = current.parentElement) {{
      var style = getComputedStyle(current);
      if (style.display === "none" || style.visibility === "hidden" ||
          style.visibility === "collapse" || parseFloat(style.opacity) <= 0.05) {{
        return false;
      }}
    }}
    var rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }}
  function templateNodeAtPoint(scene, x, y) {{
    if (typeof document.elementsFromPoint === "function") {{
      var hits = document.elementsFromPoint(x, y);
      for (var i = 0; i < hits.length; i++) {{
        var node = templateContentNode(scene, hits[i]);
        if (node && templateNodeVisible(node)) {{ return node; }}
      }}
      return null;
    }}
    var target = document.elementFromPoint(x, y);
    var fallback = target && templateContentNode(scene, target);
    return fallback && templateNodeVisible(fallback) ? fallback : null;
  }}
  function templateOffset(node) {{
    return {{
      x: parseFloat(node.getAttribute("data-mc-offset-x")) || 0,
      y: parseFloat(node.getAttribute("data-mc-offset-y")) || 0
    }};
  }}
  function setTemplatePosition(node, x, y) {{
    node.style.setProperty("--mc-drag-x", x + "px");
    node.style.setProperty("--mc-drag-y", y + "px");
    node.setAttribute("data-mc-offset-x", String(x));
    node.setAttribute("data-mc-offset-y", String(y));
  }}
  function moveTemplate(ev) {{
    if (!templateDrag || ev.pointerId !== templateDrag.pointerId) {{ return; }}
    ev.preventDefault();
    var drag = templateDrag;
    if (Math.abs(ev.clientX - drag.pointerX) > 2 ||
        Math.abs(ev.clientY - drag.pointerY) > 2) {{
      drag.moved = true;
    }}
    drag.x = Math.max(-drag.rect.width, Math.min(drag.rect.width,
        drag.startX + ev.clientX - drag.pointerX));
    drag.y = Math.max(-drag.rect.height, Math.min(drag.rect.height,
        drag.startY + ev.clientY - drag.pointerY));
    setTemplatePosition(drag.node, drag.x, drag.y);
  }}
  function finishTemplateDrag(ev, commit) {{
    if (!templateDrag || ev.pointerId !== templateDrag.pointerId) {{ return; }}
    if (commit) {{ moveTemplate(ev); }}
    var drag = templateDrag;
    templateDrag = null;
    drag.scene.classList.remove("mc-template-dragging");
    if (drag.scene.hasPointerCapture && drag.scene.hasPointerCapture(ev.pointerId)) {{
      drag.scene.releasePointerCapture(ev.pointerId);
    }}
    if (!commit) {{
      setTemplatePosition(drag.node, drag.startX, drag.startY);
      return;
    }}
    if (drag.moved) {{ suppressDragClick(); }}
    var x = Math.round(drag.x * 100) / 100;
    var y = Math.round(drag.y * 100) / 100;
    setTemplatePosition(drag.node, x, y);
    mcPost({{
      mcStudioElementPosition: {{ idx: drag.idx, offsetX: x, offsetY: y,
        key: drag.key || "", playback: drag.playback }}
    }});
  }}
  document.addEventListener("pointerdown", function (ev) {{
    if (!EMBED || ev.button !== 0 || lottieDrag || templateDrag) {{ return; }}
    var host = ev.target.closest(".scene-lottie-host");
    if (host) {{
      var scene = host.closest(".scene");
      var idx = sceneIndex(scene);
      var rect = scene.getBoundingClientRect();
      var hostRect = host.getBoundingClientRect();
      if (idx < 0 || rect.width <= 0 || rect.height <= 0) {{ return; }}
      var playback = playbackState();
      var centerX = hostRect.left + hostRect.width / 2;
      var centerY = hostRect.top + hostRect.height / 2;
      lottieDrag = {{
        pointerId: ev.pointerId, host: host, idx: idx, rect: rect,
        pointerX: ev.clientX, pointerY: ev.clientY, moved: false,
        offsetX: ev.clientX - centerX, offsetY: ev.clientY - centerY,
        x: (centerX - rect.left) / rect.width,
        y: (centerY - rect.top) / rect.height,
        startX: (centerX - rect.left) / rect.width,
        startY: (centerY - rect.top) / rect.height,
        playback: playback
      }};
      host.classList.add("mc-lottie-dragging");
      host.setPointerCapture(ev.pointerId);
      ev.preventDefault();
      mcPost({{ mcStudioSelect: idx }});
      return;
    }}
    var templateScene = ev.target.closest(".scene");
    var templateNode = templateScene && templateNodeAtPoint(
      templateScene, ev.clientX, ev.clientY);
    if (!templateScene ||
        templateScene.getAttribute("data-mc-draggable") !== "true" ||
        !templateNode) {{ return; }}
    var templateIdx = sceneIndex(templateScene);
    var templateRect = templateScene.getBoundingClientRect();
    if (templateIdx < 0 || templateRect.width <= 0 || templateRect.height <= 0) {{ return; }}
    var templatePlayback = playbackState();
    var offset = templateOffset(templateNode);
    templateDrag = {{
      pointerId: ev.pointerId, scene: templateScene, node: templateNode,
      idx: templateIdx, key: templateNode.getAttribute("data-mc-drag-id") || "",
      rect: templateRect, pointerX: ev.clientX, pointerY: ev.clientY,
      moved: false, startX: offset.x, startY: offset.y,
      x: offset.x, y: offset.y, playback: templatePlayback
    }};
    templateScene.classList.add("mc-template-dragging");
    templateScene.setPointerCapture(ev.pointerId);
    ev.preventDefault();
    mcPost({{ mcStudioSelect: templateIdx }});
  }}, true);
  document.addEventListener("pointermove", function (ev) {{
    moveLottie(ev);
    moveTemplate(ev);
  }}, true);
  document.addEventListener("pointerup", function (ev) {{
    finishLottieDrag(ev, true);
    finishTemplateDrag(ev, true);
  }}, true);
  document.addEventListener("pointercancel", function (ev) {{
    finishLottieDrag(ev, false);
    finishTemplateDrag(ev, false);
  }}, true);
  document.addEventListener("lostpointercapture", function (ev) {{
    finishLottieDrag(ev, false);
    finishTemplateDrag(ev, false);
  }}, true);
  // 元素语义类 → spec 字段映射（元素级画布：点哪个元素，编辑器就
  // 定位到哪个字段）。自定义模板元素（data-tpl）按类名近似映射。
  var FIELD_BY_CLASS = [
    ["scene-title", "text"], ["scene-subtitle", "subtitle"],
    ["scene-body", "text"], ["scene-item", "content"],
    ["scene-heading", "text"], ["scene-list-item", "content"],
    ["scene-stat-value", "value"], ["scene-stat-desc", "description"],
    ["scene-quote", "quote"], ["scene-quote-author", "author"],
    ["scene-caption", "narration"]
  ];
  // 预览点选联动：点击场景元素 → 高亮 + 上报父页选中（Remotion 式
  // "预览里点 → 编辑器选中"闭环）；元素级：命中的具体元素类名一并
  // 上报（父页定位 Inspector 对应字段）。
  document.addEventListener("click", function (ev) {{
    var el = ev.target.closest("[data-start]");
    if (!el || el.tagName === "AUDIO") {{ return; }}
    var scene = el.closest(".scene");
    if (!scene) {{ return; }}
    var idx = -1;
    for (var i = 0; i < SCENES.length; i++) {{
      if (SCENES[i].id === scene.id) {{ idx = i; break; }}
    }}
    if (idx < 0) {{ return; }}
    scene.classList.add("mc-studio-sel");
    if (lastSel && lastSel !== scene) {{
      lastSel.classList.remove("mc-studio-sel");
    }}
    lastSel = scene;
    var field = "";
    var hit = ev.target.closest(
      ".scene-title,.scene-subtitle,.scene-body,.scene-item," +
      ".scene-heading,.scene-list-item,.scene-stat-value," +
      ".scene-stat-desc,.scene-quote,.scene-quote-author,.scene-caption");
    if (hit) {{
      for (var j = 0; j < FIELD_BY_CLASS.length; j++) {{
        if (hit.classList.contains(FIELD_BY_CLASS[j][0])) {{
          field = FIELD_BY_CLASS[j][1];
          break;
        }}
      }}
    }}
    mcPost({{ mcStudioSelect: idx, mcStudioField: field }});
  }}, true);
  document.addEventListener("keydown", function (ev) {{
    if (ev.target && (ev.target.isContentEditable ||
        /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target.tagName || ""))) {{
      return;
    }}
    // 嵌入模式：快捷键统一交给父页预览区处理，避免两套逻辑抢焦点。
    if (EMBED) {{
      if (ev.code === "Space" || ev.code.indexOf("Arrow") === 0) {{
        ev.preventDefault();
      }}
      mcPost({{
        mcStudioKey: ev.code, shiftKey: ev.shiftKey,
        metaKey: ev.metaKey, ctrlKey: ev.ctrlKey
      }});
      return;
    }}
    if (ev.code === "Space" && ev.target === document.body) {{
      ev.preventDefault(); playing ? pause() : play();
    }} else if (ev.code === "ArrowLeft" || ev.code === "ArrowRight") {{
      // 帧步进：±1 帧（Shift = ±10 帧）——Remotion 式逐帧编辑。
      ev.preventDefault();
      var frames = (ev.code === "ArrowRight" ? 1 : -1) *
                   (ev.shiftKey ? 10 : 1);
      step(frames);
    }}
  }});
  // 嵌入模式：内嵌传输条让位给父页预览区的统一控制条。
  if (EMBED) {{
    var chrome = document.getElementById("__mc-studio-chrome");
    if (chrome) {{ chrome.style.display = "none"; }}
  }}
  drive(0);
}})();
</script>
{MARK_END}'''


def rewrite_asset_srcs(html, external_files=None):
    """HTTP 预览专用：把绝对文件路径映射为可服务 URL。

    compose 为内置 SFX 写入的是绝对路径（供 file:// 烘焙解析），浏览器
    在 http://127.0.0.1:8120/preview 下会请求 `/Users/.../whoosh.wav`。
    项目根内的文件走 ROOT_ASSET_PREFIX；从外部目录导入的素材只有在
    external_files（spec 显式登记过的 realpath 集合）里才映射到
    EXTERNAL_ASSET_PREFIX。spec 目录下的相对路径、外部 URL、data: 一律
    不动。契约文件内容不变，烘焙语义不受影响。
    """
    base = os.path.realpath(ROOT_DIR)
    external = set(external_files or ())

    def repl(m):
        src = m.group(2)
        if not src.startswith("/") or src.startswith("//"):
            return m.group(0)
        full = os.path.realpath(urllib.parse.unquote(src))
        # 已登记在白名单的外部素材：无论文件此刻是否存在都改写为只读 URL，
        # 避免文件被移动/删除后退化为裸绝对路径（浏览器会当成 URL → 404）。
        if full in external:
            return (m.group(1) + EXTERNAL_ASSET_PREFIX +
                    urllib.parse.quote(full.lstrip("/"), safe="/") + m.group(3))
        if not os.path.isfile(full):
            return m.group(0)
        if full.startswith(base + os.sep):
            rel = os.path.relpath(full, base).replace(os.sep, "/")
            return (m.group(1) + ROOT_ASSET_PREFIX +
                    urllib.parse.quote(rel) + m.group(3))
        return m.group(0)

    return re.sub(r'(<(?:audio|video|source|img)\b[^>]*?\bsrc=")([^"]+)(")',
                  repl, html, flags=re.S)


def inject(html, for_http=False, mix_url="", external_files=None):
    """幂等注入：已存在 chrome 则先剥离旧块再重注入（spec 变更后可重生成）。

    for_http=True 时额外改写契约页的绝对素材路径（仅服务模式需要）。
    mix_url 非空时预览改用单条预混音（仅服务模式，契约文件不变）。
    """
    if MARK_BEGIN in html:
        html = re.sub(re.escape(MARK_BEGIN) + r"[\s\S]*?" + re.escape(MARK_END),
                      "", html)
    if for_http:
        html = rewrite_asset_srcs(html, external_files)
    scenes = parse_scenes(html)
    total = parse_total(html, scenes)
    chrome = build_chrome(total, scenes, mix_url)
    if "</body>" in html:
        return html.replace("</body>", chrome + "\n</body>", 1)
    return html + "\n" + chrome

