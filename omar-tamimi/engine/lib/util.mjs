// Shared helpers: processes, ffprobe, times, hashes, and the cache folder.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const engineDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const pyDir = join(engineDir, 'py')

// The cache for prepared ranges, cards, and the bundle. Set OMAR_FX_CACHE to move it.
export const cacheDir = resolve(process.env.OMAR_FX_CACHE || join(homedir(), '.cache', 'omar-tamimi-fx'))

export const log = (...a) => console.log('fx:', ...a)

export class FxError extends Error {}

// Run a command. The output goes to the terminal, or to a Buffer with capture.
export const run = (cmd, args, { capture = false, quiet = false, env } = {}) =>
  new Promise((ok, fail) => {
    let p
    try {
      p = spawn(cmd, args, {
        stdio: ['ignore', capture ? 'pipe' : quiet ? 'ignore' : 'inherit', quiet ? 'pipe' : 'inherit'],
        env: env ? { ...process.env, ...env } : process.env,
        windowsHide: true,
      })
    } catch (e) {
      fail(e)
      return
    }
    const out = []
    const err = []
    if (capture) p.stdout.on('data', (c) => out.push(c))
    if (quiet) p.stderr.on('data', (c) => err.push(c))
    p.on('error', (e) =>
      fail(e.code === 'ENOENT' ? new FxError(`"${cmd}" is not installed or not on the PATH. Run the installer again.`) : e),
    )
    p.on('close', (code) => {
      if (code === 0) ok(Buffer.concat(out))
      else fail(new FxError(`${cmd} ${args.slice(0, 3).join(' ')}… failed (exit code ${code}).\n${Buffer.concat(err).toString().slice(-2000)}`))
    })
  })

// uv runs the Python scripts. Each script lists its own packages (PEP 723).
// The env values make MediaPipe and TensorFlow Lite less verbose.
export const runPy = (script, args, { quiet = false } = {}) =>
  run('uv', ['run', '-q', join(pyDir, script), ...args], {
    quiet,
    env: { GLOG_minloglevel: '2', TF_CPP_MIN_LOG_LEVEL: '3', PYTHONWARNINGS: 'ignore' },
  })

// The facts about a video that the CLI needs. width and height are as shown
// (after the rotation of a phone video).
export const probe = async (file) => {
  const out = await run(
    'ffprobe',
    ['-v', 'error', '-show_entries',
      'stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,color_transfer:stream_side_data=rotation:format=duration',
      '-of', 'json', file],
    { capture: true },
  )
  const j = JSON.parse(out.toString())
  const v = j.streams.find((s) => s.codec_type === 'video')
  if (!v) throw new FxError(`${file} has no video stream.`)
  const a = j.streams.find((s) => s.codec_type === 'audio') ?? null
  const rot = Number((v.side_data_list ?? []).find((d) => d.rotation !== undefined)?.rotation ?? 0)
  const swap = Math.abs(rot) % 180 === 90
  const rate = (r) => {
    const [n, d] = String(r ?? '0/1').split('/').map(Number)
    return d ? n / d : n
  }
  let fpsText = v.r_frame_rate
  let fps = rate(fpsText)
  if (!(fps > 1 && fps <= 61)) {
    fpsText = v.avg_frame_rate
    fps = rate(fpsText)
  }
  if (!(fps > 1 && fps <= 61)) {
    fpsText = '30'
    fps = 30
  }
  return {
    width: swap ? v.height : v.width,
    height: swap ? v.width : v.height,
    fps,
    fpsText,
    duration: Number(j.format?.duration ?? 0),
    audio: a ? { codec: a.codec_name } : null,
    hdr: ['arib-std-b67', 'smpte2084'].includes(v.color_transfer),
  }
}

// The render size: the short side is 1080 px at most. Both sides are even.
export const outputSize = (info) => {
  const short = Math.min(info.width, info.height)
  const k = Math.min(1, 1080 / short)
  const even = (x) => Math.max(2, Math.round((x * k) / 2) * 2)
  return { width: even(info.width), height: even(info.height) }
}

// A time: "1:05", "1:05.5", "0:01:05", "65", "65.5", or "65s".
export const parseTime = (text) => {
  const t = String(text).trim().replace(/s$/i, '')
  if (!/^\d+(:\d{1,2})*(\.\d+)?$/.test(t) && !/^\d*\.\d+$/.test(t)) {
    throw new FxError(`"${text}" is not a time. Use m:ss, m:ss.s, or seconds (for example 0:03, 1:02.5, or 4.2).`)
  }
  return t.split(':').reduce((acc, part) => acc * 60 + Number(part), 0)
}

// A range: "<start>-<end>". The end can be "end".
export const parseRange = (text, duration) => {
  const m = String(text).trim().match(/^(.+?)\s*[-–]\s*(.+)$/)
  if (!m) throw new FxError(`"${text}" is not a range. Use <start>-<end>, for example 0:03-0:06.`)
  const start = parseTime(m[1])
  const end = /^end$/i.test(m[2].trim()) ? duration : parseTime(m[2])
  return checkRange(start, end, duration)
}

export const checkRange = (start, end, duration) => {
  if (duration > 0 && start >= duration) {
    throw new FxError(`The start ${start.toFixed(2)} s is after the end of the video (${duration.toFixed(2)} s).`)
  }
  const e = duration > 0 ? Math.min(end, duration) : end
  if (e - start < 0.2) throw new FxError(`The range ${start}–${end} s is too short. Give at least 0.2 s.`)
  return { start, end: e }
}

// A fast key for a large file: the size, plus the first, the middle, and the
// last 4 MB. The full hash of a 4K video takes too long.
export const fileKey = async (file) => {
  const s = await stat(file)
  const h = createHash('sha256')
  h.update(String(s.size))
  const fh = await open(file, 'r')
  try {
    const chunk = 4 * 1024 * 1024
    for (const pos of [0, Math.max(0, Math.floor(s.size / 2) - chunk / 2), Math.max(0, s.size - chunk)]) {
      const buf = Buffer.alloc(Math.min(chunk, s.size))
      await fh.read(buf, 0, buf.length, pos)
      h.update(buf)
    }
  } finally {
    await fh.close()
  }
  return h.digest('hex').slice(0, 16)
}

export const hashText = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16)

export const fmt = (s) => s.toFixed(3)
