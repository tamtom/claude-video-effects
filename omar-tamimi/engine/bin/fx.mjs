#!/usr/bin/env node
// The CLI for the 5 commands. Claude Code runs it from the skills in ../../skills/.
//
//   node bin/fx.mjs orbit <video> <start-end> <cards-folder> [words.txt]
//   node bin/fx.mjs text-behind <video> <start-end> "<text>"
//   node bin/fx.mjs lock-in <video> <start-end> [object] [--box x,y,w,h[@time]]…
//   node bin/fx.mjs freeze-frame <video> <start-end> [--name "…"] [--title "…"]
//   node bin/fx.mjs change-background <video> <time | start-end> <image>
//   node bin/fx.mjs frame <video> <time>        one frame as a PNG (for the object box)
//   node bin/fx.mjs setup                       the browser, the models, the bundle
//   node bin/fx.mjs selftest                    a short test. It prints READY.
//
// Options for the 5 effects:
//   --still            render 3 check frames and a contact sheet only (fast)
//   --out <file>       the output file (default: <video-name>_<effect>.mp4 next to the video)
//   --matte <mode>     auto (default), modnet, or mediapipe
//   --lift <n>         orbit, text-behind: move the effect up by n head heights (negative = down)
//   --radius <px>      orbit: the radius of the card ring (default 520 at 1080 wide)
//   --zoom <n>         lock-in: the follow zoom (default 1.3 for the face, 1.35 for an object; 1 = off)
//
// Times: m:ss, m:ss.s, or seconds (0:03, 1:02.5, 4.2). The range end can be "end".
import { existsSync } from 'node:fs'
import { mkdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { joinParts } from '../lib/join.mjs'
import { prepareBackground, prepareCards, readWords } from '../lib/media.mjs'
import { prepareRange, scaleFilter, trackObject } from '../lib/prep.mjs'
import { bundleOnce, renderRange, renderStills } from '../lib/render.mjs'
import { startServer } from '../lib/server.mjs'
import {
  cacheDir, checkRange, engineDir, FxError, hashText, log, outputSize, parseRange, parseTime, probe, run, runPy,
} from '../lib/util.mjs'

const EFFECTS = ['orbit', 'text-behind', 'lock-in', 'freeze-frame', 'change-background']
const VALUE_FLAGS = new Set(['--out', '--matte', '--name', '--title', '--box', '--label', '--lift', '--radius', '--zoom'])

const parseArgs = (argv) => {
  const pos = []
  const flags = { box: [] }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const [k, inline] = a.split(/=(.*)/s)
      const name = k.slice(2)
      const value = VALUE_FLAGS.has(k) ? (inline ?? argv[++i]) : true
      if (value === undefined) throw new FxError(`${k} needs a value.`)
      if (name === 'box') flags.box.push(value)
      else flags[name] = value
    } else pos.push(a)
  }
  return { pos, flags }
}

// A path from a drag and drop: it can have quotes, a file:// prefix, "~", or "\ " for a space.
const resolvePath = (raw, what) => {
  if (!raw) throw new FxError(`Give the ${what}.`)
  let p = String(raw).trim().replace(/^['"]|['"]$/g, '')
  if (p.startsWith('file://')) p = decodeURIComponent(new URL(p).pathname).replace(/^\/([A-Za-z]:)/, '$1')
  if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = join(homedir(), p.slice(1))
  if (!existsSync(p) && p.includes('\\ ')) p = p.replace(/\\ /g, ' ')
  p = resolve(p)
  if (!existsSync(p)) throw new FxError(`The ${what} "${raw}" does not exist.`)
  return p
}

const parseBox = (text, defaultFrame, fps, size) => {
  const m = String(text).match(/^\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:@\s*(.+))?$/)
  if (!m) throw new FxError(`"${text}" is not a box. Use --box x,y,w,h or --box x,y,w,h@time (px of the frame image).`)
  const [x, y, w, h] = m.slice(1, 5).map(Number)
  if (w < 4 || h < 4 || x + w <= 0 || y + h <= 0 || x >= size.width || y >= size.height) {
    throw new FxError(`The box ${text} is not inside the ${size.width}x${size.height} frame.`)
  }
  return { frame: m[5] ? Math.round(parseTime(m[5]) * fps) : defaultFrame, box: [x, y, w, h] }
}

// Three frames of the range for the still check: after the entry, the middle, near the end.
// change-background: the first frame is in the middle of the wipe.
const checkFrames = (n, fps, effect) => {
  const first = Math.round((effect === 'change-background' ? 0.3 : 0.75) * fps)
  return [...new Set([Math.min(n - 1, first), Math.floor(n / 2), Math.floor(n * 0.88)])].sort((a, b) => a - b)
}

const contactSheet = async (files, out) => {
  const inputs = files.flatMap((f) => ['-i', f])
  const scaled = files.map((_, i) => `[${i}:v]scale=540:-2[s${i}]`).join(';')
  const stack = files.length > 1 ? `;${files.map((_, i) => `[s${i}]`).join('')}hstack=inputs=${files.length}[o]` : ''
  await run('ffmpeg', ['-v', 'error', '-y', ...inputs, '-filter_complex', scaled + stack, '-map', files.length > 1 ? '[o]' : '[s0]', out])
}

const num = (flags, name, min, max) => {
  if (flags[name] === undefined) return undefined
  const v = Number(flags[name])
  if (!Number.isFinite(v) || v < min || v > max) throw new FxError(`--${name} must be a number from ${min} to ${max}.`)
  return v
}

const runEffect = async (effect, pos, flags) => {
  const video = resolvePath(pos[0], 'video')
  const info = await probe(video)
  if (info.hdr) log('WARNING: this video is HDR. The output is SDR, and the colours can look flat.')
  const size = outputSize(info)
  const fps = info.fps
  if (!pos[1]) throw new FxError('Give the time range, for example 0:03-0:06.')

  let range
  let wipeOut = true
  if (effect === 'change-background') {
    try {
      range = parseRange(pos[1], info.duration)
    } catch {
      range = checkRange(parseTime(pos[1]), info.duration, info.duration)
    }
    wipeOut = range.end < info.duration - 0.05
  } else {
    range = parseRange(pos[1], info.duration)
  }

  // Check the effect inputs before the slow prep.
  let object = null
  let cardsFolder = null
  let wordsFile = null
  let text = null
  let bgImage = null
  if (effect === 'orbit') {
    cardsFolder = resolvePath(pos[2], 'cards folder')
    if (pos[3]) wordsFile = resolvePath(pos[3], 'words file')
  } else if (effect === 'text-behind') {
    text = pos.slice(2).join(' ').trim()
    if (!text) throw new FxError('Give the text, for example "AI".')
  } else if (effect === 'lock-in') {
    object = pos.slice(2).join(' ').trim() || null
    if (object && !flags.box.length) {
      throw new FxError(
        `To lock on "${object}", give its box.\n` +
          `1. Run: node "${join(engineDir, 'bin', 'fx.mjs')}" frame "${video}" ${pos[1].split(/[-–]/)[0]}\n` +
          '2. Look at the PNG. Find the object.\n' +
          '3. Run this command again with --box x,y,w,h (the px of that PNG: the top-left corner, the width, and the height).',
      )
    }
  } else if (effect === 'change-background') {
    bgImage = resolvePath(pos[2], 'background image')
  }

  const t0 = Date.now()
  const needs = {
    scene: effect === 'change-background',
    personMatte: effect === 'freeze-frame',
  }
  const prep = await prepareRange({ video, info, range, size, fps, needs, matte: flags.matte ?? 'auto' })
  const n = prep.eF - prep.sF
  const media = join(cacheDir, 'media')
  await mkdir(media, { recursive: true })
  const server = await startServer({ clip: prep.dir, media })
  try {
    let fx
    if (effect === 'orbit') {
      const cards = await prepareCards(cardsFolder, fps)
      const words = wordsFile ? await readWords(wordsFile) : []
      fx = {
        type: 'orbit',
        cards: cards.map((c) => ({ type: c.type, src: server.url('media', basename(c.file)) })),
        words: words.map((w, i) => ({ type: 'text', text: w, accent: i === 0 })),
        wordsDelay: Math.min(0.6, (n / fps) * 0.2),
        lift: num(flags, 'lift', -3, 3),
        radius: num(flags, 'radius', 150, 1200),
      }
    } else if (effect === 'text-behind') {
      fx = { type: 'text-behind', text, lift: num(flags, 'lift', -3, 3) }
    } else if (effect === 'lock-in') {
      let track
      if (flags.box.length) {
        const boxes = flags.box.map((b) => parseBox(b, prep.sF, fps, size))
        log('track: the object')
        track = await trackObject(prep, boxes, prep.eF, fps)
      }
      const label = flags.label ?? (object ? (/[A-Za-z]/.test(object) ? object.toUpperCase() : object) : track ? 'OBJECT' : 'FACE')
      fx = { type: 'lock-in', label, track, followDelay: Math.min(0.5, (n / fps) * 0.25), zoom: num(flags, 'zoom', 1, 2.5) }
    } else if (effect === 'freeze-frame') {
      fx = { type: 'freeze-frame', name: flags.name || undefined, title: flags.title || undefined, foreground: prep.personMatte }
    } else {
      const bg = await prepareBackground(bgImage)
      fx = { type: 'change-background', src: server.url('media', basename(bg)), wipeOut }
    }
    const props = {
      clip: server.url('clip'),
      trimBeforeSeconds: (prep.sF - prep.wS) / fps,
      width: size.width,
      height: size.height,
      fps,
      durationInFrames: n,
      effect: fx,
    }
    const name = basename(video, extname(video))
    if (flags.still) {
      const dir = join(cacheDir, 'checks')
      await mkdir(dir, { recursive: true })
      const stamp = hashText(JSON.stringify([video, range, fx.type, Date.now()])).slice(0, 6)
      const frames = checkFrames(n, fps, effect)
      const files = await renderStills(props, frames, join(dir, `${name}_${effect}_${stamp}`))
      const sheet = join(dir, `${name}_${effect}_${stamp}_sheet.png`)
      await contactSheet(files, sheet)
      for (let i = 0; i < files.length; i++) {
        console.log(`STILL ${((prep.sF + frames[i]) / fps).toFixed(2)}s ${files[i]}`)
      }
      console.log(`CHECK ${sheet}`)
      log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
      return
    }
    const output = flags.out ? resolve(flags.out) : join(dirname(video), `${name}_${effect}.mp4`)
    const renders = join(cacheDir, 'renders')
    await mkdir(renders, { recursive: true })
    const rendered = join(renders, `${hashText(output)}.mp4`)
    await renderRange(props, rendered)
    await server.close()
    await joinParts({ video, info, rendered, size, fps, sF: prep.sF, eF: prep.eF, total: prep.total, output })
    await rm(rendered, { force: true })
    const out = await probe(output)
    log(`duration: input ${info.duration.toFixed(2)} s, output ${out.duration.toFixed(2)} s`)
    log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
    console.log(`OUTPUT ${output}`)
  } finally {
    await server.close()
  }
}

// One frame at the render size, for the object box of lock-in.
const frameCommand = async (pos) => {
  const video = resolvePath(pos[0], 'video')
  const info = await probe(video)
  const size = outputSize(info)
  const t = parseTime(pos[1] ?? '0')
  const dir = join(cacheDir, 'frames')
  await mkdir(dir, { recursive: true })
  const out = join(dir, `${basename(video, extname(video))}_${t.toFixed(2)}s.png`)
  await run('ffmpeg', ['-v', 'error', '-y', '-ss', t.toFixed(3), '-i', video, '-frames:v', '1', '-vf', scaleFilter(size, info.fps), out])
  console.log(`FRAME ${out}`)
  console.log(`SIZE ${size.width}x${size.height} (give the box in px of this image: x,y,w,h)`)
}

const setup = async () => {
  const { ensureBrowser } = await import('@remotion/renderer')
  log('setup: the Remotion browser')
  await ensureBrowser()
  log('setup: the MediaPipe models')
  await runPy('models.py', [])
  log('setup: the Python packages (once, about 1 minute)')
  for (const s of ['analyse.py', 'person-matte.py', 'track-object.py', 'matte.py']) await runPy(s, ['--help'], { quiet: true })
  log('setup: the MODNet matte')
  try {
    const vm = await import('@remotion/video-matting')
    const can = await vm.canUseVideoMatting({ model: 'modnet' })
    if (can.supported) {
      await vm.downloadVideoMattingModel({ model: 'modnet' })
      log('setup: MODNet with WebGPU is ready')
    } else {
      log(`setup: MODNet is not available here (${can.detailedReason}). The effects use the MediaPipe matte.`)
    }
  } catch (e) {
    log(`setup: MODNet is not available here (${String(e.message).split('\n')[0]}). The effects use the MediaPipe matte.`)
  }
  log('setup: the effects bundle')
  await bundleOnce()
  log('setup: done')
}

// A short test without a real person: a drawn figure with alpha. It checks
// ffmpeg, the head track, the bundle, the fonts, the VP9 alpha in the browser,
// and the join.
const selftest = async () => {
  const { writeHeadTrack } = await import('../lib/head-track.mjs')
  const dir = join(cacheDir, 'selftest')
  await rm(dir, { recursive: true, force: true })
  await mkdir(dir, { recursive: true })
  const W = 1080
  const H = 1920
  const fps = 30
  log('selftest: make a test clip')
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${W}x${H}:r=${fps}:d=2`,
    '-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8', '-b:v', '2M', join(dir, 'base.webm')])
  const alpha = `if(lt(hypot((X-540)/170\\,(Y-720)/220)\\,1)\\,255\\,if(gt(Y\\,980)*lt(abs(X-540)\\,380)\\,255\\,0))`
  await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=0x8a6a55:s=${W}x${H}:r=${fps}:d=2`,
    '-vf', `format=yuva420p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':a='${alpha}'`,
    '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-auto-alt-ref', '0', '-deadline', 'realtime', '-cpu-used', '8',
    '-b:v', '1M', '-metadata:s:v:0', 'alpha_mode=1', join(dir, 'foreground.webm')])
  const head = await writeHeadTrack(dir, { width: W, height: H, fps })
  if (!head.found) throw new FxError('selftest: the head track found no figure.')
  const server = await startServer({ clip: dir })
  try {
    const props = { clip: server.url('clip'), trimBeforeSeconds: 0.5, width: W, height: H, fps, durationInFrames: 30, effect: { type: 'text-behind', text: 'جاهز AI' } }
    log('selftest: render a still')
    const [png] = await renderStills(props, [20], join(dir, 'still'))
    const s = await stat(png)
    if (s.size < 10000) throw new FxError('selftest: the still is empty.')
    log('selftest: render and join 1 s')
    const src = join(dir, 'source.mp4')
    await run('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `testsrc2=s=${W}x${H}:r=${fps}:d=2`, '-f', 'lavfi', '-i', 'sine=d=2',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src])
    const info = await probe(src)
    const rendered = join(dir, 'range.mp4')
    await renderRange(props, rendered)
    const output = join(dir, 'out.mp4')
    await joinParts({ video: src, info, rendered, size: { width: W, height: H }, fps, sF: 15, eF: 45, total: 60, output })
    const out = await probe(output)
    if (Math.abs(out.duration - info.duration) > 0.1 || !out.audio) throw new FxError('selftest: the joined file has the wrong length or no audio.')
  } finally {
    await server.close()
  }
  console.log('READY')
}

const usage = () => {
  console.log(`Usage:
  fx.mjs orbit <video> <start-end> <cards-folder> [words.txt]
  fx.mjs text-behind <video> <start-end> "<text>"
  fx.mjs lock-in <video> <start-end> [object] [--box x,y,w,h[@time]]
  fx.mjs freeze-frame <video> <start-end> [--name "..."] [--title "..."]
  fx.mjs change-background <video> <time | start-end> <image>
  fx.mjs frame <video> <time>
  fx.mjs setup | selftest
Options: --still (check frames only), --out <file>, --matte auto|modnet|mediapipe,
  --lift <n> (orbit, text-behind), --radius <px> (orbit), --zoom <n> (lock-in)`)
}

const main = async () => {
  const [cmd, ...rest] = process.argv.slice(2)
  const { pos, flags } = parseArgs(rest)
  if (EFFECTS.includes(cmd)) await runEffect(cmd, pos, flags)
  else if (cmd === 'frame') await frameCommand(pos)
  else if (cmd === 'setup') await setup()
  else if (cmd === 'selftest') await selftest()
  else {
    usage()
    process.exitCode = cmd ? 1 : 0
  }
}

main().then(
  () => process.exit(process.exitCode ?? 0),
  (e) => {
    if (e instanceof FxError) console.error(`ERROR: ${e.message}`)
    else console.error(e)
    process.exit(1)
  },
)
