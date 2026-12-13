// ============================================================================
// 全局多皮肤 + 插画壁纸 + 自定义背景图 + 磨砂蒙层系统
// mediabase 宿主与 XMedia Studio 共用同一套 8 款皮肤 ID 与背景参数
// ============================================================================

export type ThemeId =
  | 'daylight'
  | 'warm-sand'
  | 'obsidian'
  | 'pixel-meadow'
  | 'cloud-glass'
  | 'sunset-coast'
  | 'aurora-glass'
  | 'cyber-emerald'

export interface ThemeDef {
  id: ThemeId
  name: string
  desc: string
  mode: 'light' | 'dark'
  glass: boolean
  icon: string
  wallpaper?: string
  previewBg: string
  previewCard: string
  swatches: [string, string, string]
}

export const STORAGE_THEME = 'xmedia:shell:theme:v1'
const STORAGE_CUSTOM_BG = 'xmedia:shell:customBg:v1'
const STORAGE_BG_CFG = 'xmedia:shell:bgCfg:v1'

const svgUri = (svg: string): string =>
  `url("data:image/svg+xml,${encodeURIComponent(svg.replace(/\s+/g, ' ').trim())}")`

// 5 张 100% 原创矢量风景壁纸（离线内置、Retina 清晰、零版权风险）
const WP_PIXEL_MEADOW = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180" preserveAspectRatio="xMidYMid slice" shape-rendering="crispEdges">
  <rect width="320" height="36" fill="#2d9cff"/>
  <rect y="36" width="320" height="32" fill="#49b2ff"/>
  <rect y="68" width="320" height="32" fill="#70c8ff"/>
  <rect y="100" width="320" height="24" fill="#9bdcff"/>
  <g fill="#ffffff">
    <rect x="18" y="14" width="28" height="8"/><rect x="10" y="22" width="52" height="10"/>
    <rect x="4" y="32" width="76" height="12"/><rect x="0" y="44" width="96" height="10"/>
    <rect x="260" y="42" width="20" height="6"/><rect x="252" y="48" width="38" height="8"/><rect x="244" y="56" width="52" height="6"/>
    <rect x="196" y="18" width="4" height="4"/><rect x="200" y="22" width="4" height="4"/><rect x="204" y="18" width="4" height="4"/>
    <rect x="212" y="26" width="4" height="4"/><rect x="216" y="30" width="4" height="4"/><rect x="220" y="26" width="4" height="4"/>
  </g>
  <g fill="#7bc950">
    <rect x="0" y="108" width="320" height="54"/>
    <rect x="14" y="102" width="68" height="8"/><rect x="132" y="104" width="92" height="8"/><rect x="248" y="100" width="72" height="10"/>
  </g>
  <g fill="#64b842">
    <rect x="0" y="120" width="320" height="42"/>
    <rect x="0" y="114" width="112" height="8"/><rect x="194" y="114" width="126" height="8"/>
  </g>
  <g fill="#4ea135">
    <rect x="0" y="136" width="320" height="26"/>
    <rect x="44" y="130" width="120" height="8"/><rect x="218" y="132" width="102" height="8"/>
  </g>
  <g fill="#fff8dc">
    <rect x="42" y="146" width="4" height="4"/><rect x="108" y="138" width="4" height="4"/>
    <rect x="184" y="150" width="4" height="4"/><rect x="268" y="142" width="4" height="4"/>
    <rect x="296" y="152" width="4" height="4"/>
  </g>
  <g fill="#ffd166">
    <rect x="43" y="147" width="2" height="2"/><rect x="109" y="139" width="2" height="2"/>
    <rect x="185" y="151" width="2" height="2"/><rect x="269" y="143" width="2" height="2"/>
  </g>
  <rect y="162" width="320" height="6" fill="#f4e6d4"/>
  <rect y="168" width="320" height="12" fill="#e6d3ba"/>
</svg>`)

const WP_CLOUD_GLASS = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="cg1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#dbeafe"/><stop offset="50%" stop-color="#ede9fe"/><stop offset="100%" stop-color="#cffafe"/>
    </linearGradient>
    <radialGradient id="cg2" cx="20%" cy="18%" r="48%">
      <stop offset="0%" stop-color="#93c5fd" stop-opacity="0.72"/><stop offset="100%" stop-color="#93c5fd" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="cg3" cx="82%" cy="22%" r="46%">
      <stop offset="0%" stop-color="#c4b5fd" stop-opacity="0.65"/><stop offset="100%" stop-color="#c4b5fd" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1440" height="900" fill="url(#cg1)"/>
  <rect width="1440" height="900" fill="url(#cg2)"/>
  <rect width="1440" height="900" fill="url(#cg3)"/>
  <path d="M0 640 Q320 520 680 610 T1440 560 L1440 900 L0 900 Z" fill="#ffffff" fill-opacity="0.46"/>
  <path d="M0 730 Q420 620 880 710 T1440 670 L1440 900 L0 900 Z" fill="#e0f2fe" fill-opacity="0.65"/>
  <circle cx="1140" cy="180" r="96" fill="#ffffff" fill-opacity="0.45"/>
</svg>`)

const WP_SUNSET_COAST = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="sc1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#4c3575"/><stop offset="36%" stop-color="#c86b85"/>
      <stop offset="68%" stop-color="#f6a97a"/><stop offset="100%" stop-color="#fde4b2"/>
    </linearGradient>
    <linearGradient id="sc2" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#3b3363" stop-opacity="0.72"/><stop offset="100%" stop-color="#1e2240" stop-opacity="0.92"/>
    </linearGradient>
  </defs>
  <rect width="1440" height="900" fill="url(#sc1)"/>
  <circle cx="760" cy="485" r="118" fill="#fff3c4" fill-opacity="0.88"/>
  <path d="M0 540 Q260 470 520 525 T1040 510 T1440 540 L1440 900 L0 900 Z" fill="#6b4475" fill-opacity="0.45"/>
  <rect y="560" width="1440" height="340" fill="url(#sc2)"/>
  <ellipse cx="760" cy="610" rx="220" ry="12" fill="#ffd99b" fill-opacity="0.42"/>
  <ellipse cx="760" cy="665" rx="150" ry="8" fill="#ffd99b" fill-opacity="0.28"/>
  <ellipse cx="760" cy="720" rx="90" ry="5" fill="#ffd99b" fill-opacity="0.20"/>
</svg>`)

const WP_AURORA_GLASS = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="ag1" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#070b1a"/><stop offset="55%" stop-color="#111834"/><stop offset="100%" stop-color="#0b1526"/>
    </linearGradient>
    <linearGradient id="ag2" x1="0" y1="0" x2="1" y2="0.4">
      <stop offset="0%" stop-color="#34d399" stop-opacity="0.52"/>
      <stop offset="50%" stop-color="#818cf8" stop-opacity="0.48"/>
      <stop offset="100%" stop-color="#38bdf8" stop-opacity="0.45"/>
    </linearGradient>
  </defs>
  <rect width="1440" height="900" fill="url(#ag1)"/>
  <path d="M-80 280 Q280 90 660 220 T1520 150 L1520 420 Q1060 320 680 430 T-80 460 Z" fill="url(#ag2)" opacity="0.72"/>
  <g fill="#ffffff" opacity="0.65">
    <circle cx="160" cy="90" r="1.6"/><circle cx="340" cy="140" r="1.2"/><circle cx="540" cy="72" r="1.8"/>
    <circle cx="880" cy="110" r="1.5"/><circle cx="1120" cy="84" r="1.4"/><circle cx="1310" cy="150" r="1.7"/>
    <circle cx="240" cy="240" r="1.1"/><circle cx="980" cy="210" r="1.2"/><circle cx="1220" cy="240" r="1.3"/>
  </g>
  <polygon points="0,900 0,630 220,470 430,620 690,430 960,610 1210,480 1440,610 1440,900" fill="#0d152a"/>
  <polygon points="0,900 0,720 310,590 610,730 930,580 1260,720 1440,650 1440,900" fill="#091020"/>
</svg>`)

const WP_CYBER_EMERALD = svgUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice">
  <defs>
    <linearGradient id="ce1" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#04110f"/><stop offset="55%" stop-color="#09211f"/><stop offset="100%" stop-color="#071522"/>
    </linearGradient>
    <radialGradient id="ce2" cx="24%" cy="30%" r="48%">
      <stop offset="0%" stop-color="#10b981" stop-opacity="0.38"/><stop offset="100%" stop-color="#10b981" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="ce3" cx="80%" cy="24%" r="44%">
      <stop offset="0%" stop-color="#06b6d4" stop-opacity="0.32"/><stop offset="100%" stop-color="#06b6d4" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1440" height="900" fill="url(#ce1)"/>
  <rect width="1440" height="900" fill="url(#ce2)"/>
  <rect width="1440" height="900" fill="url(#ce3)"/>
  <g fill="#071817" opacity="0.92">
    <rect x="40" y="480" width="90" height="420"/><rect x="150" y="380" width="110" height="520"/>
    <rect x="290" y="520" width="84" height="380"/><rect x="410" y="420" width="130" height="480"/>
    <rect x="610" y="460" width="100" height="440"/><rect x="760" y="340" width="120" height="560"/>
    <rect x="920" y="450" width="140" height="450"/><rect x="1110" y="390" width="115" height="510"/>
    <rect x="1260" y="490" width="130" height="410"/>
  </g>
  <g fill="#34d399" opacity="0.45">
    <rect x="176" y="410" width="14" height="4"/><rect x="206" y="430" width="22" height="4"/>
    <rect x="442" y="460" width="18" height="4"/><rect x="790" y="380" width="24" height="4"/>
    <rect x="810" y="412" width="18" height="4"/><rect x="1140" y="430" width="20" height="4"/>
  </g>
  <g stroke="#2dd4bf" stroke-opacity="0.16" stroke-width="1.5">
    <line x1="180" y1="60" x2="120" y2="260"/><line x1="520" y1="40" x2="460" y2="250"/>
    <line x1="940" y1="80" x2="880" y2="290"/><line x1="1280" y1="50" x2="1220" y2="240"/>
  </g>
</svg>`)

export const THEMES: readonly ThemeDef[] = [
  {
    id: 'daylight',
    name: '极简日光',
    desc: '冷灰纯色 · 靛蓝主色',
    mode: 'light',
    glass: false,
    icon: '☀️',
    previewBg: 'linear-gradient(135deg, #f3f5f8 0%, #e7edf6 100%)',
    previewCard: '#ffffff',
    swatches: ['#3b6cf5', '#0891b2', '#16a34a'],
  },
  {
    id: 'pixel-meadow',
    name: '晴天牧场',
    desc: '像素插画 · 浅色蒙层',
    mode: 'light',
    glass: true,
    icon: '🌿',
    wallpaper: WP_PIXEL_MEADOW,
    previewBg: WP_PIXEL_MEADOW,
    previewCard: 'rgba(255,255,255,0.78)',
    swatches: ['#2563eb', '#4ea135', '#f59e0b'],
  },
  {
    id: 'cloud-glass',
    name: '晴空琉璃',
    desc: '云海山峦 · 磨砂蒙层',
    mode: 'light',
    glass: true,
    icon: '🫧',
    wallpaper: WP_CLOUD_GLASS,
    previewBg: WP_CLOUD_GLASS,
    previewCard: 'rgba(255,255,255,0.72)',
    swatches: ['#2563eb', '#7c3aed', '#06b6d4'],
  },
  {
    id: 'sunset-coast',
    name: '落日海湾',
    desc: '晚霞海景 · 暖色蒙层',
    mode: 'light',
    glass: true,
    icon: '🌅',
    wallpaper: WP_SUNSET_COAST,
    previewBg: WP_SUNSET_COAST,
    previewCard: 'rgba(255,248,240,0.78)',
    swatches: ['#ea580c', '#db2777', '#7c3aed'],
  },
  {
    id: 'warm-sand',
    name: '暖沙米纸',
    desc: '亚麻护眼 · 琥珀暖色',
    mode: 'light',
    glass: false,
    icon: '🌾',
    previewBg: 'linear-gradient(135deg, #f6f1e9 0%, #ede4d6 100%)',
    previewCard: '#fffcf7',
    swatches: ['#d97706', '#0d9488', '#e11d48'],
  },
  {
    id: 'obsidian',
    name: '曜石暗夜',
    desc: '深海石板 · 专业控台',
    mode: 'dark',
    glass: false,
    icon: '🌙',
    previewBg: 'linear-gradient(135deg, #0d1117 0%, #161c28 100%)',
    previewCard: '#181f2c',
    swatches: ['#638cff', '#22d3ee', '#34d399'],
  },
  {
    id: 'aurora-glass',
    name: '极光雪山',
    desc: '星空极光 · 暗色蒙层',
    mode: 'dark',
    glass: true,
    icon: '🌌',
    wallpaper: WP_AURORA_GLASS,
    previewBg: WP_AURORA_GLASS,
    previewCard: 'rgba(20,26,46,0.68)',
    swatches: ['#818cf8', '#38bdf8', '#f472b6'],
  },
  {
    id: 'cyber-emerald',
    name: '赛博雨夜',
    desc: '霓虹都市 · 翡翠蒙层',
    mode: 'dark',
    glass: true,
    icon: '🌃',
    wallpaper: WP_CYBER_EMERALD,
    previewBg: WP_CYBER_EMERALD,
    previewCard: 'rgba(13,28,25,0.72)',
    swatches: ['#10b981', '#2dd4bf', '#fbbf24'],
  },
] as const

export interface BgConfig {
  scrim: number // 0..80 (percent)
  blur: number  // 0..28 (px)
}

function loadBgCfg(): BgConfig {
  const sp = new URLSearchParams(location.search)
  let saved: Partial<BgConfig> = {}
  try {
    const raw = localStorage.getItem(STORAGE_BG_CFG)
    if (raw) saved = JSON.parse(raw) as Partial<BgConfig>
  } catch { /* ignore */ }
  const scrimParam = sp.get('scrim')
  const blurParam = sp.get('blur')
  const scrim = scrimParam !== null ? Number(scrimParam) : (typeof saved.scrim === 'number' ? saved.scrim : 20)
  const blur = blurParam !== null ? Number(blurParam) : (typeof saved.blur === 'number' ? saved.blur : 18)
  return {
    scrim: Number.isFinite(scrim) ? Math.max(0, Math.min(80, Math.round(scrim))) : 20,
    blur: Number.isFinite(blur) ? Math.max(0, Math.min(28, Math.round(blur))) : 18,
  }
}

function loadCustomBg(): string {
  try { return localStorage.getItem(STORAGE_CUSTOM_BG) || '' } catch { return '' }
}

export function normalizeTheme(raw: string | null | undefined): ThemeId {
  if (!raw) return 'daylight'
  if (raw === 'light') return 'daylight'
  if (raw === 'dark') return 'obsidian'
  const hit = THEMES.find((t) => t.id === raw)
  return hit ? hit.id : 'daylight'
}

export function getThemeDef(id: ThemeId): ThemeDef {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]!
}

let currentTheme: ThemeId = normalizeTheme(
  new URLSearchParams(location.search).get('theme') ?? localStorage.getItem(STORAGE_THEME),
)
let bgCfg: BgConfig = loadBgCfg()
let customBgDataUrl: string = loadCustomBg()

export function getCurrentTheme(): ThemeId {
  return currentTheme
}

export function getBgConfig(): BgConfig {
  return { ...bgCfg }
}

export function applyGlobalTheme(next?: string): ThemeId {
  const id = normalizeTheme(next ?? currentTheme)
  const def = getThemeDef(id)
  currentTheme = id
  const hasCustom = Boolean(customBgDataUrl)
  const useGlass = def.glass || hasCustom
  const wallpaper = hasCustom ? `url("${customBgDataUrl}")` : (def.wallpaper ?? 'none')

  const root = document.documentElement
  root.dataset.theme = id
  root.dataset.mode = def.mode
  root.dataset.glass = useGlass ? '1' : '0'
  root.style.setProperty('--xm-wallpaper', wallpaper)
  root.style.setProperty('--xm-scrim-alpha', String((bgCfg.scrim / 100).toFixed(2)))
  root.style.setProperty('--xm-blur', `${bgCfg.blur}px`)

  try {
    localStorage.setItem(STORAGE_THEME, id)
    localStorage.setItem(STORAGE_BG_CFG, JSON.stringify(bgCfg))
  } catch { /* ignore */ }

  const btn = document.getElementById('theme-toggle')
  if (btn) {
    btn.innerHTML = `<span class="theme-ico" aria-hidden="true">${def.icon}</span><span class="theme-lbl"> ${def.name}</span>`
    btn.title = `当前皮肤：${def.name}${hasCustom ? ' + 自定义背景图' : ''}（点击切换全局皮肤）`
  }
  window.dispatchEvent(new CustomEvent('xmedia:theme-changed', {
    detail: { theme: id, mode: def.mode, glass: useGlass, scrim: bgCfg.scrim, blur: bgCfg.blur },
  }))
  return id
}

function compressImageFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('图片解码失败'))
      img.onload = () => {
        const maxW = 1920
        const scale = Math.min(1, maxW / Math.max(img.width || 1, img.height || 1))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const cv = document.createElement('canvas')
        cv.width = w
        cv.height = h
        const ctx = cv.getContext('2d')
        if (!ctx) { resolve(String(reader.result)); return }
        ctx.drawImage(img, 0, 0, w, h)
        resolve(cv.toDataURL('image/jpeg', 0.84))
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

export function mountThemePicker(triggerBtn: HTMLElement | null): void {
  if (!triggerBtn) return
  let pop: HTMLDivElement | null = null

  const close = (): void => { pop?.classList.remove('open') }

  const syncUI = (): void => {
    if (!pop) return
    pop.querySelectorAll<HTMLButtonElement>('.xm-tp-card').forEach((card) => {
      card.classList.toggle('active', card.dataset.themeId === currentTheme)
    })
    const clearBtn = pop.querySelector<HTMLButtonElement>('.xm-tp-clear-bg')
    if (clearBtn) clearBtn.style.display = customBgDataUrl ? '' : 'none'
    const scrimVal = pop.querySelector<HTMLElement>('.xm-tp-scrim-val')
    if (scrimVal) scrimVal.textContent = `${bgCfg.scrim}%`
    const blurVal = pop.querySelector<HTMLElement>('.xm-tp-blur-val')
    if (blurVal) blurVal.textContent = `${bgCfg.blur}px`
  }

  const ensurePop = (): HTMLDivElement => {
    if (pop) return pop
    pop = document.createElement('div')
    pop.className = 'xm-theme-pop'
    pop.setAttribute('role', 'dialog')
    pop.setAttribute('aria-label', '全局主题与背景')
    pop.innerHTML = `
      <div class="xm-tp-head">
        <div>
          <strong>全局皮肤与背景</strong>
          <span>宿主与 Studio 共用 · 支持插画与自定义壁纸</span>
        </div>
        <button type="button" class="xm-tp-close" aria-label="关闭">✕</button>
      </div>
      <div class="xm-tp-grid">
        ${THEMES.map((t) => `
          <button type="button" class="xm-tp-card" data-theme-id="${t.id}">
            <div class="xm-tp-preview" style="background:${t.previewBg};background-size:cover;background-position:center">
              <span class="xm-tp-mini-card" style="background:${t.previewCard}">
                <i style="background:${t.swatches[0]}"></i>
                <i style="background:${t.swatches[1]}"></i>
                <i style="background:${t.swatches[2]}"></i>
              </span>
              ${t.glass ? '<span class="xm-tp-glass-tag">壁纸蒙层</span>' : ''}
            </div>
            <div class="xm-tp-meta">
              <span class="xm-tp-name">${t.icon} ${t.name}</span>
              <span class="xm-tp-desc">${t.desc}</span>
            </div>
          </button>
        `).join('')}
      </div>
      <div class="xm-tp-bgbar">
        <div class="xm-tp-bg-actions">
          <label class="xm-tp-upload">
            🖼️ 上传自定义背景图
            <input type="file" accept="image/*" hidden>
          </label>
          <button type="button" class="xm-tp-clear-bg" style="display:none">清除壁纸</button>
        </div>
        <div class="xm-tp-sliders">
          <label class="xm-tp-slider-row">
            <span>蒙层浓度</span>
            <input type="range" class="xm-tp-scrim" min="0" max="80" value="${bgCfg.scrim}">
            <em class="xm-tp-scrim-val">${bgCfg.scrim}%</em>
          </label>
          <label class="xm-tp-slider-row">
            <span>毛玻璃模糊</span>
            <input type="range" class="xm-tp-blur" min="0" max="28" value="${bgCfg.blur}">
            <em class="xm-tp-blur-val">${bgCfg.blur}px</em>
          </label>
        </div>
      </div>
    `
    document.body.appendChild(pop)
    pop.querySelector('.xm-tp-close')?.addEventListener('click', close)
    pop.querySelectorAll<HTMLButtonElement>('.xm-tp-card').forEach((card) => {
      card.addEventListener('click', () => {
        const id = card.dataset.themeId
        if (id) { applyGlobalTheme(id); syncUI() }
      })
    })
    const fileInput = pop.querySelector<HTMLInputElement>('.xm-tp-upload input')
    fileInput?.addEventListener('change', async () => {
      const f = fileInput.files?.[0]
      if (!f) return
      try {
        const url = await compressImageFile(f)
        customBgDataUrl = url
        try { localStorage.setItem(STORAGE_CUSTOM_BG, url) } catch { /* 超出配额仅本次会话生效 */ }
        applyGlobalTheme()
        syncUI()
      } catch { /* ignore */ }
      fileInput.value = ''
    })
    pop.querySelector('.xm-tp-clear-bg')?.addEventListener('click', () => {
      customBgDataUrl = ''
      try { localStorage.removeItem(STORAGE_CUSTOM_BG) } catch { /* ignore */ }
      applyGlobalTheme()
      syncUI()
    })
    pop.querySelector<HTMLInputElement>('.xm-tp-scrim')?.addEventListener('input', (e) => {
      bgCfg.scrim = Number((e.target as HTMLInputElement).value) || 0
      applyGlobalTheme()
      syncUI()
    })
    pop.querySelector<HTMLInputElement>('.xm-tp-blur')?.addEventListener('input', (e) => {
      bgCfg.blur = Number((e.target as HTMLInputElement).value) || 0
      applyGlobalTheme()
      syncUI()
    })
    document.addEventListener('pointerdown', (ev) => {
      if (!pop || !pop.classList.contains('open')) return
      const target = ev.target as Node
      if (!pop.contains(target) && !triggerBtn.contains(target)) close()
    })
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') close()
    })
    return pop
  }

  triggerBtn.addEventListener('click', (ev) => {
    ev.stopPropagation()
    const el = ensurePop()
    if (!el.classList.contains('open')) {
      syncUI()
      el.classList.add('open')
    } else {
      close()
    }
  })

  applyGlobalTheme(currentTheme)
}
