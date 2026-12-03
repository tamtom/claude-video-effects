// The user media for the effects: the orbit cards, the words, and the new background.
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { cacheDir, fileKey, FxError, log, run } from './util.mjs'

const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.heic', '.heif', '.avif', '.bmp', '.tif', '.tiff', '.gif'])
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi'])

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

// Each card becomes a small file in the cache: a JPEG (720 px high at most), or
// a 4 s silent 9:16 MP4 at 360 x 640.
const prepareCard = async (file, fps) => {
  const ext = extname(file).toLowerCase()
  const key = await fileKey(file)
  const dir = join(cacheDir, 'media')
  await mkdir(dir, { recursive: true })
  if (IMAGE.has(ext)) {
    const out = join(dir, `${key}.jpg`)
    if (!existsSync(out)) {
      await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-frames:v', '1',
        '-vf', 'scale=-2:min(720\\,ih)', '-q:v', '3', out + '.part.jpg'])
      await rename(out + '.part.jpg', out)
    }
    return { type: 'image', file: out }
  }
  const out = join(dir, `${key}-card.mp4`)
  if (!existsSync(out)) {
    await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-t', '4', '-an',
      '-vf', `scale=360:640:force_original_aspect_ratio=increase,crop=360:640,setsar=1,fps=${fps}`,
      '-c:v', 'libx264', '-crf', '22', '-preset', 'fast', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out + '.part.mp4'])
    await rename(out + '.part.mp4', out)
  }
  return { type: 'video', file: out }
}

// The files of the cards folder, in name order (2 before 10).
export const prepareCards = async (folder, fps) => {
  const dir = resolve(folder)
  const s = await stat(dir).catch(() => null)
  if (!s || !s.isDirectory()) throw new FxError(`The cards folder "${folder}" does not exist.`)
  const names = (await readdir(dir))
    .filter((n) => !n.startsWith('.'))
    .filter((n) => IMAGE.has(extname(n).toLowerCase()) || VIDEO.has(extname(n).toLowerCase()))
    .sort(natural.compare)
  if (!names.length) throw new FxError(`The cards folder "${folder}" has no images or videos.`)
  const cards = []
  for (const n of names.slice(0, 12)) {
    try {
      cards.push(await prepareCard(join(dir, n), fps))
    } catch (e) {
      log(`card ${n}: skipped (${String(e.message).split('\n')[0]})`)
    }
  }
  if (!cards.length) throw new FxError(`ffmpeg cannot read the files in "${folder}".`)
  log(`cards: ${cards.length} from ${dir}`)
  return cards
}

// One word or a short phrase on each line. UTF-8, Arabic works.
export const readWords = async (file) => {
  const text = (await readFile(resolve(file), 'utf8')).replace(/^﻿/, '')
  const words = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 10)
  if (!words.length) throw new FxError(`The words file "${file}" is empty.`)
  return words
}

// The new background: a copy in the cache as a JPEG or PNG that the browser can show.
export const prepareBackground = async (file) => {
  const ext = extname(file).toLowerCase()
  if (VIDEO.has(ext)) throw new FxError('The background must be an image (JPG, PNG, WebP, or HEIC).')
  if (!IMAGE.has(ext)) throw new FxError(`"${basename(file)}" is not an image.`)
  const key = await fileKey(file)
  const out = join(cacheDir, 'media', `${key}-bg.png`)
  await mkdir(join(cacheDir, 'media'), { recursive: true })
  if (!existsSync(out)) {
    await run('ffmpeg', ['-v', 'error', '-y', '-i', file, '-frames:v', '1', '-vf', 'scale=-2:min(2400\\,ih)', out + '.part.png'])
    await rename(out + '.part.png', out)
  }
  return out
}
