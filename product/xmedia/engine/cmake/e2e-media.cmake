# Real-media end-to-end verification for xmedia-bridge native C++20 runners.
# Runs offline in ~2 seconds using a synthetic FFmpeg lavfi MP4 clip and
# exercises:
#   1. AudioExtractRunner (16 kHz mono s16le WAV extraction)
#   2. ReplayPlayoutRunner (2-clip 0.5x slow-motion + xfade dissolve -> FLV)
#   3. MultiInputCompositeRunner (2-input hstack + AAC audio -> FLV)
#   4. ProgramDelayRunner (1-second continuous packet delay -> FLV)

cmake_policy(SET CMP0054 NEW)

set(_ffmpeg_bin "${FFMPEG_BIN}")
if(NOT _ffmpeg_bin OR NOT EXISTS "${_ffmpeg_bin}")
  unset(_ffmpeg_bin)
  unset(_ffmpeg_bin CACHE)
  find_program(_ffmpeg_bin ffmpeg HINTS /opt/homebrew/bin /usr/local/bin)
endif()

set(_node_bin "${NODE_BIN}")
if(NOT _node_bin OR NOT EXISTS "${_node_bin}")
  unset(_node_bin)
  unset(_node_bin CACHE)
  find_program(_node_bin node HINTS /opt/homebrew/bin /usr/local/bin)
endif()

if(NOT _ffmpeg_bin OR NOT EXISTS "${_ffmpeg_bin}")
  message(STATUS "Skipping real-media E2E: ffmpeg not found")
  return()
endif()
if(NOT _node_bin OR NOT EXISTS "${_node_bin}")
  message(STATUS "Skipping real-media E2E: node not found")
  return()
endif()

set(work_dir "${CMAKE_CURRENT_BINARY_DIR}/e2e-media-tmp")
file(REMOVE_RECURSE "${work_dir}")
file(MAKE_DIRECTORY "${work_dir}")

set(sample_mp4 "${work_dir}/sample.mp4")
# Synthesize 44.1 kHz mono AAC input so AudioExtract (16 kHz mono WAV) and
# MultiInputComposite (48 kHz stereo AAC via AVAudioFifo) both exercise real
# sample-rate + channel-layout resampling.
execute_process(
    COMMAND "${_ffmpeg_bin}" -y -v error
            -f lavfi -i "testsrc2=size=320x180:rate=30:duration=1.5"
            -f lavfi -i "sine=frequency=440:sample_rate=44100:duration=1.5"
            -c:v libx264 -preset ultrafast -pix_fmt yuv420p -g 15
            -c:a aac -ar 44100 -ac 1
            "${sample_mp4}"
    RESULT_VARIABLE gen_res
    ERROR_VARIABLE gen_err)
if(NOT gen_res EQUAL 0 OR NOT EXISTS "${sample_mp4}")
  message(FATAL_ERROR "Failed to synthesize test MP4 (${gen_res}): ${gen_err}")
endif()

set(runner_js "${work_dir}/run-e2e.mjs")
file(WRITE "${runner_js}" [=[
import { spawn } from 'node:child_process'
import { statSync, readFileSync } from 'node:fs'

const [bridgeBin, sampleMp4, workDir] = process.argv.slice(2)

function runBridgeJob(jobId, startLine, maxWaitMs, stopAfterMs = 0) {
  return new Promise((resolve, reject) => {
    const child = spawn(bridgeBin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let finished = false
    let pollTimer = null
    let stopTimer = null
    let killTimer = null

    const done = (err, status) => {
      if (finished) return
      finished = true
      if (pollTimer) clearInterval(pollTimer)
      if (stopTimer) clearTimeout(stopTimer)
      if (killTimer) clearTimeout(killTimer)
      try { child.stdin.write('quit\n') } catch {}
      setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        if (err) reject(err)
        else resolve({ status, stderr })
      }, 100)
    }

    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.stdout.on('data', (d) => {
      stdout += d.toString()
      const lines = stdout.trim().split('\n')
      for (const l of lines) {
        if (!l.startsWith('ok\t{')) continue
        try {
          const obj = JSON.parse(l.slice(3))
          if (obj.jobId === jobId && obj.done === true) {
            done(null, obj)
            return
          }
        } catch {}
      }
    })
    child.on('error', (e) => done(e))

    child.stdin.write(startLine + '\n')
    pollTimer = setInterval(() => {
      try { child.stdin.write(`publish.status\t${jobId}\n`) } catch {}
    }, 150)

    if (stopAfterMs > 0) {
      stopTimer = setTimeout(() => {
        try { child.stdin.write(`publish.stop\t${jobId}\n`) } catch {}
      }, stopAfterMs)
    }

    killTimer = setTimeout(() => {
      done(new Error(`Timeout waiting for ${jobId}; stderr=${stderr.slice(-400)}`))
    }, maxWaitMs)
  })
}

async function main() {
  // 1. AudioExtractRunner (WAV 16kHz mono)
  const wavOut = `${workDir}/asr.wav`
  const wavOpts = JSON.stringify({ audioExtract: true, audioSampleRate: 16000, audioChannels: 1, pcmStream: false })
  const rWav = await runBridgeJob(
    'e2e-wav',
    `publish.start\te2e-wav\t${sampleMp4}\t${wavOut}\twav\tnone\tpcm_s16le\t0\t${wavOpts}`,
    5000,
  )
  if (!rWav.status.ok) throw new Error(`AudioExtractRunner failed: ${rWav.status.error}`)
  const wavBuf = readFileSync(wavOut)
  if (wavBuf.subarray(0, 4).toString('ascii') !== 'RIFF' || wavBuf.subarray(8, 12).toString('ascii') !== 'WAVE') {
    throw new Error('AudioExtractRunner output is not a valid RIFF/WAVE file')
  }
  const sr = wavBuf.readUInt32LE(24)
  const ch = wavBuf.readUInt16LE(22)
  const dataLen = wavBuf.readUInt32LE(40)
  if (sr !== 16000 || ch !== 1 || dataLen < 40000) {
    throw new Error(`Unexpected WAV format: sr=${sr} ch=${ch} dataLen=${dataLen}`)
  }

  // 2. ReplayPlayoutRunner (2-clip 0.5x slow-mo + xfade dissolve -> FLV)
  const replayOut = `${workDir}/replay.flv`
  const replayOpts = JSON.stringify({
    replayPlayout: true,
    extraInputs: [sampleMp4],
    filterComplex:
      '[0:v]scale=320:180,setsar=1,setpts=(PTS-STARTPTS)/0.5,trim=duration=1.2,setpts=PTS-STARTPTS,fps=30,settb=1/30,format=yuv420p[v0];' +
      '[1:v]scale=320:180,setsar=1,setpts=PTS-STARTPTS,trim=duration=1.2,setpts=PTS-STARTPTS,fps=30,settb=1/30,format=yuv420p[v1];' +
      '[v0][v1]xfade=transition=fade:duration=0.4:offset=0.8[vout]',
    width: 320,
    height: 180,
    fps: 30,
    videoBitrate: 800,
  })
  const rReplay = await runBridgeJob(
    'e2e-replay',
    `publish.start\te2e-replay\t${sampleMp4}\t${replayOut}\tflv\tlibx264\t\t0\t${replayOpts}`,
    8000,
  )
  if (!rReplay.status.ok) throw new Error(`ReplayPlayoutRunner failed: ${rReplay.status.error}`)
  const replayBytes = statSync(replayOut).size
  if (replayBytes < 4096) throw new Error(`ReplayPlayoutRunner FLV too small: ${replayBytes}`)

  // 3. MultiInputCompositeRunner (2-input hstack + AAC audio -> FLV)
  const mixOut = `${workDir}/mix.flv`
  const mixOpts = JSON.stringify({
    multiInput: true,
    extraInputs: [sampleMp4],
    filterComplex: '[0:v]scale=160:90[v0];[1:v]scale=160:90[v1];[v0][v1]hstack=inputs=2[vout]',
    width: 320,
    height: 90,
    fps: 25,
    videoBitrate: 600,
  })
  const rMix = await runBridgeJob(
    'e2e-mix',
    `publish.start\te2e-mix\t${sampleMp4}\t${mixOut}\tflv\tlibx264\taac\t1\t${mixOpts}`,
    5000,
    900,
  )
  if (!rMix.status.ok) throw new Error(`MultiInputCompositeRunner failed: ${rMix.status.error}`)
  const mixBytes = statSync(mixOut).size
  if (mixBytes < 2048) throw new Error(`MultiInputCompositeRunner FLV too small: ${mixBytes}`)
  // Verify FLV header flags byte (offset 4) has both video (0x01) and audio (0x04) bits set.
  const mixHdr = readFileSync(mixOut).subarray(0, 9)
  if (mixHdr.subarray(0, 3).toString('ascii') !== 'FLV' || (mixHdr[4] & 0x05) !== 0x05) {
    throw new Error(`MultiInputCompositeRunner FLV missing video+audio flags: 0x${mixHdr[4]?.toString(16)}`)
  }

  // 4. ProgramDelayRunner (1s delay -> FLV)
  const delayOut = `${workDir}/delay.flv`
  const delayOpts = JSON.stringify({ delaySec: 1 })
  const rDelay = await runBridgeJob(
    'e2e-delay',
    `publish.start\te2e-delay\t${sampleMp4}\t${delayOut}\tflv\tcopy\tcopy\t1\t${delayOpts}`,
    6000,
    1800,
  )
  if (!rDelay.status.ok) throw new Error(`ProgramDelayRunner failed: ${rDelay.status.error}`)
  const delayBytes = statSync(delayOut).size
  if (delayBytes < 2048) throw new Error(`ProgramDelayRunner FLV too small: ${delayBytes}`)

  // 5. ClipExport (archive_1080p hardware-first H.264 transcode -> MP4)
  const clipOut = `${workDir}/clip_1080p.mp4`
  const rClip = await new Promise((resolve, reject) => {
    const child = spawn(bridgeBin, [], { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    let finished = false
    let pollTimer = null
    let killTimer = null
    const done = (err, status) => {
      if (finished) return
      finished = true
      if (pollTimer) clearInterval(pollTimer)
      if (killTimer) clearTimeout(killTimer)
      try { child.stdin.write('quit\n') } catch {}
      setTimeout(() => {
        try { child.kill('SIGKILL') } catch {}
        if (err) reject(err)
        else resolve({ status, stderr })
      }, 100)
    }
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.stdout.on('data', (d) => {
      stdout += d.toString()
      for (const l of stdout.trim().split('\n')) {
        if (!l.startsWith('ok\t{')) continue
        try {
          const obj = JSON.parse(l.slice(3))
          if (obj.jobId === 'e2e-clip' && obj.done === true) {
            done(null, obj)
            return
          }
        } catch {}
      }
    })
    child.on('error', (e) => done(e))
    child.stdin.write(
      `clip.export\te2e-clip\t${JSON.stringify([sampleMp4])}\t${clipOut}\tarchive_1080p\t{"durationSec":1.0}\n`,
    )
    pollTimer = setInterval(() => {
      try { child.stdin.write('clip.status\te2e-clip\n') } catch {}
    }, 150)
    killTimer = setTimeout(() => {
      done(new Error(`Timeout waiting for e2e-clip; stderr=${stderr.slice(-400)}`))
    }, 10000)
  })
  if (!rClip.status.ok) throw new Error(`ClipExport failed: ${rClip.status.error}`)
  const clipBytes = statSync(clipOut).size
  if (clipBytes < 4096) throw new Error(`ClipExport MP4 too small: ${clipBytes}`)
  const clipHdr = readFileSync(clipOut).subarray(4, 8).toString('ascii')
  if (clipHdr !== 'ftyp') throw new Error(`ClipExport output missing MP4 ftyp box: ${clipHdr}`)

  console.log(
    `E2E-MEDIA OK: wav=${wavBuf.length}B (16kHz/1ch) | replay=${replayBytes}B | mix=${mixBytes}B | delay=${delayBytes}B | clip1080p=${clipBytes}B`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
]=])

execute_process(
    COMMAND "${_node_bin}" "${runner_js}" "${BRIDGE_BIN}" "${sample_mp4}" "${work_dir}"
    RESULT_VARIABLE e2e_res
    OUTPUT_VARIABLE e2e_out
    ERROR_VARIABLE e2e_err)

file(REMOVE_RECURSE "${work_dir}")

if(NOT e2e_res EQUAL 0)
  message(FATAL_ERROR "xmedia-bridge real-media E2E failed (${e2e_res}):\nstdout: ${e2e_out}\nstderr: ${e2e_err}")
endif()

message(STATUS "${e2e_out}")
