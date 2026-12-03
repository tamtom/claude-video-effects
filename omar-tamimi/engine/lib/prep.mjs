// Prepare one range of a video for the effects: only the range plus a handle
// of 1 s on each side. The result is cached for each input file.
//
// The files in the prepared folder:
//   cut.mp4                  the range with the handles, at the render size (deleted after the matte)
//   base.webm                the original frames (VP9)
//   foreground.webm          the person only, with alpha (VP9 + alpha)
//   head.json                the head track, from the alpha, corrected with the face track (lib/head-track.mjs)
//   face.json                the face track (py/analyse.py, MediaPipe)
//   scene.json               the mean colour of the room and of the person (change-background)
//   foreground-person-<n>.webm  frame n without objects that touch the person (freeze-frame)
//   object-<key>.json        an object track (lock-in on an object)
//   prep.json                the window, written last (the folder is complete)
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { refineHeadTrack, writeHeadTrack } from './head-track.mjs'
import { cacheDir, fileKey, fmt, FxError, hashText, log, run, runPy } from './util.mjs'

const HANDLE_S = 1
// Change this when the prepared files change. Old folders are then not used.
const PREP_VERSION = 2
const TRACK_VERSION = 2

export const scaleFilter = (size, fps) =>
  `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${size.width}:${size.height},setsar=1,fps=${fps}`

// The frames of the range and of the window (the range with the handles).
export const frameWindow = (range, info, fps) => {
  const total = Math.max(1, Math.floor(info.duration * fps + 1e-6))
  const sF = Math.max(0, Math.min(total - 1, Math.round(range.start * fps)))
  const eF = Math.max(sF + 1, Math.min(total, Math.round(range.end * fps)))
  const h = Math.round(HANDLE_S * fps)
  return { total, sF, eF, wS: Math.max(0, sF - h), wE: Math.min(total, eF + h) }
}

const findCached = async (root, tag, sF, eF) => {
  if (!existsSync(root)) return null
  for (const name of await readdir(root)) {
    const m = name.match(/^(\d+)-(\d+)@(.+)$/)
    if (!m || m[3] !== tag) continue
    const a = Number(m[1])
    const b = Number(m[2])
    if (a <= sF && b >= eF && existsSync(join(root, name, 'prep.json'))) {
      return { dir: join(root, name), wS: a, wE: b }
    }
  }
  return null
}

// The person matte with MODNet (@remotion/video-matting, WebGPU through ONNX Runtime).
const modnetMatte = async (cut, dir) => {
  const vm = await import('@remotion/video-matting')
  const { registerMediabunnyServer } = await import('@mediabunny/server')
  registerMediabunnyServer()
  const model = 'modnet'
  const can = await vm.canUseVideoMatting({ model })
  if (!can.supported) {
    log(`MODNet is not available here (${can.detailedReason}). The CLI uses the MediaPipe matte.`)
    return false
  }
  await vm.downloadVideoMattingModel({ model })
  const t0 = Date.now()
  let last = -1
  const result = await vm.separateVideoLayers({
    src: cut,
    model,
    audio: 'base',
    videoBitrate: 'very-high',
    onProgress: (p) => {
      if (p.stage !== 'processing') return
      const pct = Math.floor(p.progress * 100)
      if (pct >= last + 25) {
        last = pct
        log(`matte ${pct}%`)
      }
    },
  })
  await writeFile(join(dir, 'base.webm'), Buffer.from(await (await result.base.getBlob()).arrayBuffer()))
  await writeFile(join(dir, 'foreground.webm'), Buffer.from(await (await result.foreground.getBlob()).arrayBuffer()))
  log(`matte: ${result.processedFrames} frames in ${((Date.now() - t0) / 1000).toFixed(1)} s (MODNet)`)
  await result[Symbol.asyncDispose]?.()
  await vm.disposeVideoMattingModel({ model })
  return true
}

const mediapipeMatte = async (cut, dir) => {
  const t0 = Date.now()
  await runPy('matte.py', [cut, dir])
  log(`matte: ${((Date.now() - t0) / 1000).toFixed(1)} s (MediaPipe)`)
}

// needs: { scene, personMatte }
export const prepareRange = async ({ video, info, range, size, fps, needs = {}, matte = 'auto' }) => {
  const win = frameWindow(range, info, fps)
  const key = await fileKey(video)
  const root = join(cacheDir, 'prep', key)
  const tag = `${size.width}x${size.height}@${fps.toFixed(3)}@v${PREP_VERSION}`
  let found = await findCached(root, tag, win.sF, win.eF)
  let dir
  if (found) {
    dir = found.dir
    log(`prep: cached (${found.dir})`)
  } else {
    const name = `${win.wS}-${win.wE}@${tag}`
    dir = join(root, name)
    await rm(dir, { recursive: true, force: true })
    await mkdir(dir, { recursive: true })
    const cut = join(dir, 'cut.mp4')
    log(`prep: cut ${fmt(win.wS / fps)}–${fmt(win.wE / fps)} s at ${size.width}x${size.height}`)
    await run('ffmpeg', [
      '-v', 'error', '-y', '-ss', fmt(win.wS / fps), '-i', video,
      '-frames:v', String(win.wE - win.wS), '-an',
      '-vf', scaleFilter(size, fps),
      '-c:v', 'libx264', '-crf', '12', '-preset', 'fast', '-pix_fmt', 'yuv420p', cut,
    ])
    let done = false
    if (matte !== 'mediapipe') {
      try {
        done = await modnetMatte(cut, dir)
      } catch (e) {
        if (matte === 'modnet') throw e
        log(`MODNet failed (${String(e.message ?? e).split('\n')[0]}). The CLI uses the MediaPipe matte.`)
      }
    }
    if (!done) await mediapipeMatte(cut, dir)
    await rm(cut, { force: true })
    const head = await writeHeadTrack(dir, { width: size.width, height: size.height, fps })
    log(`head track: the person is in ${head.found} of ${head.frames} frames`)
    if (head.found === 0) {
      throw new FxError('No person was found in this range. These effects need a person in the frame.')
    }
    // The face track makes the head track exact (all effects use the head).
    await runPy('analyse.py', [dir, '--only', 'face'])
    const fixed = await refineHeadTrack(dir)
    log(`head track: the face track corrects ${fixed} of ${head.frames} frames`)
    await writeFile(join(dir, 'prep.json'), JSON.stringify({ version: PREP_VERSION, video, wS: win.wS, wE: win.wE, fps, ...size }, null, 2))
    found = { dir, wS: win.wS, wE: win.wE }
  }
  if (needs.scene && !existsSync(join(dir, 'scene.json'))) {
    await runPy('analyse.py', [dir, '--only', 'scene'])
  }
  let personMatte
  if (needs.personMatte) {
    // The freeze shows one frame only: the first frame of the range.
    const n = win.sF - found.wS
    personMatte = `foreground-person-${n}.webm`
    if (!existsSync(join(dir, personMatte))) {
      log('prep: the person-only matte of the frozen frame')
      await runPy('person-matte.py', [dir, '--out', personMatte, '--frame', String(n)])
    }
  }
  return { dir, ...win, wS: found.wS, wE: found.wE, personMatte }
}

// Track an object from one or more seed boxes. boxes: [{ frame, box: [x, y, w, h] }]
// (frames of the video, render px). The file name depends on the seeds.
export const trackObject = async (prep, boxes, untilFrame, fps) => {
  const seeds = boxes.map((b) => ({ ...b, frame: Math.max(prep.wS, Math.min(prep.wE - 1, b.frame)) }))
  // Change TRACK_VERSION when py/track-object.py changes.
  const name = `object-${hashText(JSON.stringify({ v: TRACK_VERSION, seeds }))}.json`
  const file = join(prep.dir, name)
  if (existsSync(file)) return name
  const args = [join(prep.dir, 'base.webm')]
  for (const s of seeds) args.push('--seed', fmt((s.frame - prep.wS) / fps), '--box', s.box.map((v) => Math.round(v)).join(','))
  args.push('--until', fmt((Math.min(prep.wE, untilFrame) - prep.wS) / fps + 0.2), '--out', file + '.part')
  await runPy('track-object.py', args)
  await rename(file + '.part', file)
  return name
}

export const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'))
