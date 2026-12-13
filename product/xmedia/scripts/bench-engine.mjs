#!/usr/bin/env node
// Offline stress & performance benchmark for xmedia-bridge native C++20 pipelines.
// Measures real wall-clock time, throughput (xRT), multi-core CPU usage, peak RSS
// (via /usr/bin/time -l on macOS), and detects whether h264_videotoolbox hardware
// encoding actually opened or fell back to libx264 (e.g. inside a sandbox).
//
// Usage:
//   node product/xmedia/scripts/bench-engine.mjs
//   node product/xmedia/scripts/bench-engine.mjs --hw-only
//   node product/xmedia/scripts/bench-engine.mjs --sw-only
//   node product/xmedia/scripts/bench-engine.mjs --concurrency 4 --max-clip-slots 2

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { cpus, tmpdir, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const defaultBridge = resolve(__dirname, '../engine/build/xmedia-bridge')

const args = process.argv.slice(2)
const hasFlag = (name) => args.includes(name)
const readOpt = (name, fallback) => {
  const idx = args.indexOf(name)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback
}

const BRIDGE = readOpt('--bridge', defaultBridge)
const CONCURRENCY = Math.max(1, Number(readOpt('--concurrency', '4')) || 4)
const MAX_CLIP_SLOTS = readOpt('--max-clip-slots', '')
const hwOnly = hasFlag('--hw-only')
const swOnly = hasFlag('--sw-only')
const run4k = hasFlag('--4k')
const only4k = hasFlag('--4k-only')
const modes = hwOnly ? [false] : swOnly ? [true] : [false, true]

function resolveFfmpeg() {
  for (const bin of [process.env.FFMPEG_BIN, '/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg', 'ffmpeg']) {
    if (!bin) continue
    try {
      execFileSync(bin, ['-version'], { stdio: 'ignore' })
      return bin
    } catch {}
  }
  throw new Error('ffmpeg not found in PATH, /usr/bin, /usr/local/bin, or /opt/homebrew/bin')
}

function hostSummary() {
  if (process.platform === 'darwin') {
    try {
      const brand = execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim()
      const ncpu = execFileSync('sysctl', ['-n', 'hw.ncpu'], { encoding: 'utf8' }).trim()
      const memGB = Math.round(Number(execFileSync('sysctl', ['-n', 'hw.memsize'], { encoding: 'utf8' }).trim()) / (1024 ** 3))
      return `${brand} (${ncpu} cores, ${memGB} GB RAM)`
    } catch {}
  }
  if (process.platform === 'linux') {
    let model = cpus()[0]?.model?.trim() || `${process.platform}/${process.arch}`
    try {
      const cpuinfo = readFileSync('/proc/cpuinfo', 'utf8')
      const m = cpuinfo.match(/^model name\s*:\s*(.+)$/m)
      if (m?.[1]) model = m[1].trim()
    } catch {}
    const ncpu = cpus().length
    const memGB = Math.round(totalmem() / (1024 ** 3))
    let gpuNote = ''
    try {
      const gpu = execFileSync('nvidia-smi', ['--query-gpu=name', '--format=csv,noheader'], { encoding: 'utf8', timeout: 2000 }).trim().split('\n')[0]?.trim()
      if (gpu) gpuNote = `, GPU: ${gpu}`
    } catch {}
    return `${model} (${ncpu} cores, ${memGB} GB RAM${gpuNote})`
  }
  return `${process.platform}/${process.arch}`
}

function parseTimeL(stderr) {
  // macOS `/usr/bin/time -l` format
  const realMac = stderr.match(/([\d.]+)\s+real/)?.[1]
  const userMac = stderr.match(/([\d.]+)\s+user/)?.[1]
  const sysMac = stderr.match(/([\d.]+)\s+sys/)?.[1]
  const rssBytesMac = stderr.match(/(\d+)\s+maximum resident set size/)?.[1]

  // GNU `/usr/bin/time -v` format on Linux
  const userGnu = stderr.match(/User time \(seconds\):\s*([\d.]+)/)?.[1]
  const sysGnu = stderr.match(/System time \(seconds\):\s*([\d.]+)/)?.[1]
  const rssKbGnu = stderr.match(/Maximum resident set size \(kbytes\):\s*(\d+)/)?.[1]

  const vtFailed = /(h264|hevc)_videotoolbox.*cannot create compression session|avcodec_open2 failed for "(h264|hevc)_videotoolbox"/.test(stderr)
  const nvencFailed = /(h264|hevc)_nvenc.*failed|avcodec_open2 failed for "(h264|hevc)_nvenc"/.test(stderr)
  const usedNvenc = /\[(h264|hevc)_nvenc @|using.*(h264|hevc)_nvenc/.test(stderr)
  const usedQsv = /\[(h264|hevc)_qsv @|using.*(h264|hevc)_qsv/.test(stderr)
  const usedVaapi = /\[(h264|hevc)_vaapi @|using.*(h264|hevc)_vaapi/.test(stderr)
  const hevcFallbackH264 = /falling back to 4K H\.264/.test(stderr)
  const usedLibx264 = /\[libx264 @/.test(stderr)
  const usedLibx265 = /\[libx265 @|x265 \[info\]/.test(stderr)
  const peakRssMB = rssBytesMac
    ? Number(rssBytesMac) / (1024 * 1024)
    : rssKbGnu
      ? Number(rssKbGnu) / 1024
      : 0
  return {
    realSec: realMac ? Number(realMac) : 0,
    userSec: userMac ? Number(userMac) : (userGnu ? Number(userGnu) : 0),
    sysSec: sysMac ? Number(sysMac) : (sysGnu ? Number(sysGnu) : 0),
    peakRssMB,
    vtFailed,
    nvencFailed,
    usedNvenc,
    usedQsv,
    usedVaapi,
    hevcFallbackH264,
    usedLibx264,
    usedLibx265,
  }
}

function runScenario({ name, mediaSec, jobs, pollVerb, stopAfterMs = 0, forceSw = false, maxWaitMs = 60000 }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const env = { ...process.env }
    if (forceSw) env.XMEDIA_FORCE_SW_ENCODE = '1'
    else delete env.XMEDIA_FORCE_SW_ENCODE
    if (MAX_CLIP_SLOTS) env.XMEDIA_MAX_CONCURRENT_CLIPS = MAX_CLIP_SLOTS

    const t0 = performance.now()
    const isDarwin = process.platform === 'darwin'
    const hasGnuTime = process.platform === 'linux' && existsSync('/usr/bin/time')
    const child = isDarwin
      ? spawn('/usr/bin/time', ['-l', BRIDGE], { stdio: ['pipe', 'pipe', 'pipe'], env })
      : hasGnuTime
        ? spawn('/usr/bin/time', ['-v', BRIDGE], { stdio: ['pipe', 'pipe', 'pipe'], env })
        : spawn(BRIDGE, [], { stdio: ['pipe', 'pipe', 'pipe'], env })

    let stdout = ''
    let stderr = ''
    const doneMap = new Map()
    let quitting = false
    let settled = false

    const finish = (err) => {
      if (settled) return
      settled = true
      clearInterval(pollTimer)
      if (stopTimer) clearTimeout(stopTimer)
      clearTimeout(killTimer)
      if (err) return rejectPromise(err)
      const wallSec = (performance.now() - t0) / 1000
      const stats = parseTimeL(stderr)
      const okCount = [...doneMap.values()].filter((s) => s.ok).length
      const bytes = jobs.reduce((acc, j) => {
        try { return acc + statSync(j.out).size } catch { return acc }
      }, 0)
      const swName = name.includes('HEVC') ? 'libx265' : 'libx264'
      const defaultHw = process.platform === 'darwin' ? 'VT-hw' : 'HW-auto'
      let encoderNote = forceSw ? `${swName} (forced)` : defaultHw
      if (stats.hevcFallbackH264) encoderNote = 'libx264 (HEVC->H264 fallback)'
      else if (!forceSw && stats.usedNvenc) encoderNote = name.includes('HEVC') ? 'hevc_nvenc' : 'h264_nvenc'
      else if (!forceSw && stats.usedQsv) encoderNote = name.includes('HEVC') ? 'hevc_qsv' : 'h264_qsv'
      else if (!forceSw && stats.usedVaapi) encoderNote = name.includes('HEVC') ? 'hevc_vaapi' : 'h264_vaapi'
      else if (!forceSw && stats.vtFailed) encoderNote = `${swName} (VT fallback)`
      else if (!forceSw && stats.nvencFailed) encoderNote = `${swName} (NVENC fallback)`
      else if (!forceSw && stats.usedLibx265) encoderNote = 'libx265'
      else if (!forceSw && stats.usedLibx264) encoderNote = 'libx264'
      if (name.includes('copy')) encoderNote = 'stream-copy'
      resolvePromise({
        name,
        mode: forceSw ? 'SW' : 'HW-first',
        encoder: encoderNote,
        ok: okCount === jobs.length,
        okCount,
        totalJobs: jobs.length,
        wallSec,
        xRT: wallSec > 0 && mediaSec > 0 ? mediaSec / wallSec : 0,
        cpuPct: wallSec > 0 ? Math.round(((stats.userSec + stats.sysSec) / wallSec) * 100) : 0,
        peakRssMB: stats.peakRssMB,
        outKB: Math.round(bytes / 1024),
        errors: [...doneMap.values()].filter((s) => !s.ok).map((s) => s.error),
      })
    }

    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.stdout.on('data', (d) => {
      stdout += d.toString()
      const lines = stdout.split('\n')
      stdout = lines.pop() ?? ''
      for (const l of lines) {
        if (!l.startsWith('ok\t{')) continue
        try {
          const obj = JSON.parse(l.slice(3))
          if (obj.jobId && obj.done === true && !doneMap.has(obj.jobId)) {
            doneMap.set(obj.jobId, obj)
            if (doneMap.size === jobs.length && !quitting) {
              quitting = true
              try { child.stdin.write('quit\n') } catch {}
              try { child.stdin.end() } catch {}
            }
          }
        } catch {}
      }
    })
    child.on('close', () => finish(null))
    child.on('error', (e) => finish(e))

    for (const j of jobs) child.stdin.write(j.cmd + '\n')
    const pollTimer = setInterval(() => {
      if (quitting) return
      for (const j of jobs) {
        if (!doneMap.has(j.id)) {
          try { child.stdin.write(`${pollVerb}\t${j.id}\n`) } catch {}
        }
      }
    }, 100)

    const stopTimer = stopAfterMs > 0
      ? setTimeout(() => {
          for (const j of jobs) {
            try { child.stdin.write(`publish.stop\t${j.id}\n`) } catch {}
          }
        }, stopAfterMs)
      : null

    const killTimer = setTimeout(() => {
      try { child.kill('SIGKILL') } catch {}
      finish(new Error(`Timeout on ${name}; stderr=${stderr.slice(-400)}`))
    }, maxWaitMs)
  })
}

async function main() {
  const ffmpeg = resolveFfmpeg()
  const workDir = mkdtempSync(join(tmpdir(), 'xmedia-bench-'))
  const src = join(workDir, 'src_1080p.mp4')

  try {
    console.log(`Host:   ${hostSummary()}`)
    console.log(`Bridge: ${BRIDGE}`)
    console.log(`Slots:  ${MAX_CLIP_SLOTS || 'default (2)'} | Concurrent clip burst: ${CONCURRENCY}\n`)

    const results = []

    if (!only4k) {
      execFileSync(
        ffmpeg,
        [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'testsrc2=size=1920x1080:rate=30:duration=4',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
          '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30',
          '-c:a', 'aac', '-ar', '48000', '-ac', '2',
          src,
        ],
        { stdio: 'inherit' },
      )

    for (const forceSw of modes) {
      const out = join(workDir, `clip1080p_${forceSw ? 'sw' : 'hw'}.mp4`)
      results.push(await runScenario({
        name: '1. ClipExport 1080p (4s)',
        mediaSec: 4,
        pollVerb: 'clip.status',
        forceSw,
        jobs: [{ id: 'c1', out, cmd: `clip.export\tc1\t${JSON.stringify([src])}\t${out}\tarchive_1080p\t{}` }],
      }))
    }

    for (const forceSw of modes) {
      const jobs = Array.from({ length: CONCURRENCY }, (_, i) => {
        const out = join(workDir, `conc_${i}_${forceSw ? 'sw' : 'hw'}.mp4`)
        return {
          id: `cc${i}`,
          out,
          cmd: `clip.export\tcc${i}\t${JSON.stringify([src])}\t${out}\tsocial_9x16\t{"durationSec":3.0}`,
        }
      })
      results.push(await runScenario({
        name: `2. ${CONCURRENCY}x Concurrent ClipExport 9:16 (${CONCURRENCY}x3s)`,
        mediaSec: CONCURRENCY * 3,
        pollVerb: 'clip.status',
        forceSw,
        jobs,
      }))
    }

    for (const forceSw of modes) {
      const out = join(workDir, `mix_${forceSw ? 'sw' : 'hw'}.flv`)
      const opts = JSON.stringify({
        multiInput: true,
        extraInputs: [src],
        filterComplex: '[0:v]scale=960:540[v0];[1:v]scale=960:540[v1];[v0][v1]hstack=inputs=2[vout]',
        width: 1920,
        height: 540,
        fps: 30,
        videoBitrate: 4000,
      })
      results.push(await runScenario({
        name: '3. MultiInputComposite 2x1080p+AAC (3s)',
        mediaSec: 3,
        pollVerb: 'publish.status',
        forceSw,
        stopAfterMs: 3000,
        jobs: [{ id: 'm1', out, cmd: `publish.start\tm1\t${src}\t${out}\tflv\tlibx264\taac\t1\t${opts}` }],
      }))
    }

    for (const forceSw of modes) {
      const out = join(workDir, `replay_${forceSw ? 'sw' : 'hw'}.flv`)
      const opts = JSON.stringify({
        replayPlayout: true,
        extraInputs: [src],
        filterComplex:
          '[0:v]scale=1280:720,setsar=1,setpts=(PTS-STARTPTS)/0.5,trim=duration=2.0,setpts=PTS-STARTPTS,fps=30,settb=1/30,format=yuv420p[v0];' +
          '[1:v]scale=1280:720,setsar=1,setpts=(PTS-STARTPTS)/0.5,trim=duration=2.0,setpts=PTS-STARTPTS,fps=30,settb=1/30,format=yuv420p[v1];' +
          '[v0][v1]xfade=transition=fade:duration=0.5:offset=1.5[vout]',
        width: 1280,
        height: 720,
        fps: 30,
        videoBitrate: 4000,
      })
      results.push(await runScenario({
        name: '4. ReplayPlayout 2x1080p->720p xfade (3.5s)',
        mediaSec: 3.5,
        pollVerb: 'publish.status',
        forceSw,
        jobs: [{ id: 'r1', out, cmd: `publish.start\tr1\t${src}\t${out}\tflv\tlibx264\t\t0\t${opts}` }],
      }))
    }

    {
      const out = join(workDir, 'delay.flv')
      results.push(await runScenario({
        name: '5. ProgramDelay 1080p copy (2s buf)',
        mediaSec: 3.2,
        pollVerb: 'publish.status',
        forceSw: false,
        stopAfterMs: 3200,
        jobs: [{ id: 'd1', out, cmd: `publish.start\td1\t${src}\t${out}\tflv\tcopy\tcopy\t1\t{"delaySec":2}` }],
      }))
    }
    }

    if (run4k || only4k) {
      const src4k = join(workDir, 'src_4k.mp4')
      execFileSync(
        ffmpeg,
        [
          '-y', '-v', 'error',
          '-f', 'lavfi', '-i', 'testsrc2=size=3840x2160:rate=30:duration=2',
          '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=2',
          '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-g', '30',
          '-c:a', 'aac', '-ar', '48000', '-ac', '2',
          src4k,
        ],
        { stdio: 'inherit' },
      )

      for (const forceSw of modes) {
        const out = join(workDir, `clip4k_${forceSw ? 'sw' : 'hw'}.mp4`)
        results.push(await runScenario({
          name: '6. ClipExport 4K HEVC (2s)',
          mediaSec: 2,
          pollVerb: 'clip.status',
          forceSw,
          maxWaitMs: 120000,
          jobs: [{ id: 'c4k1', out, cmd: `clip.export\tc4k1\t${JSON.stringify([src4k])}\t${out}\tarchive_4k\t{}` }],
        }))
      }

      for (const forceSw of modes) {
        const jobs = [0, 1].map((i) => {
          const out = join(workDir, `conc4k_${i}_${forceSw ? 'sw' : 'hw'}.mp4`)
          return {
            id: `cc4k${i}`,
            out,
            cmd: `clip.export\tcc4k${i}\t${JSON.stringify([src4k])}\t${out}\tarchive_4k\t{}`,
          }
        })
        results.push(await runScenario({
          name: '7. 2x Concurrent ClipExport 4K HEVC (2x2s)',
          mediaSec: 4,
          pollVerb: 'clip.status',
          forceSw,
          maxWaitMs: 180000,
          jobs,
        }))
      }

      for (const forceSw of modes) {
        const out = join(workDir, `mix4k_${forceSw ? 'sw' : 'hw'}.flv`)
        const opts = JSON.stringify({
          multiInput: true,
          extraInputs: [src4k],
          filterComplex: '[0:v]scale=960:540[v0];[1:v]scale=960:540[v1];[v0][v1]hstack=inputs=2[vout]',
          width: 1920,
          height: 540,
          fps: 30,
          videoBitrate: 6000,
        })
        results.push(await runScenario({
          name: '8. MultiInputComposite 2x4K->1080p+AAC (3s)',
          mediaSec: 3,
          pollVerb: 'publish.status',
          forceSw,
          stopAfterMs: 3000,
          maxWaitMs: 60000,
          jobs: [{ id: 'm4k', out, cmd: `publish.start\tm4k\t${src4k}\t${out}\tflv\tlibx264\taac\t1\t${opts}` }],
        }))
      }
    }

    console.log('| Scenario | Mode | Encoder | Wall (s) | Speed | CPU | Peak RSS | Out (KB) | Status |')
    console.log('| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | :---: |')
    for (const r of results) {
      const st = r.ok ? `${r.okCount}/${r.totalJobs} OK` : `FAIL (${r.errors.join('; ')})`
      console.log(
        `| ${r.name} | ${r.mode} | ${r.encoder} | ${r.wallSec.toFixed(2)} | ${r.xRT.toFixed(1)}x | ${r.cpuPct}% | ${r.peakRssMB.toFixed(1)} MB | ${r.outKB} | ${st} |`,
      )
    }

    if (results.some((r) => !r.ok)) process.exitCode = 1
  } finally {
    rmSync(workDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
