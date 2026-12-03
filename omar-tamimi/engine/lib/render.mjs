// The Remotion part: one bundle (cached), the still checks, and the render of the range.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, rename, rm, stat } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { cacheDir, engineDir, log } from './util.mjs'

// The bundle depends on src/, public/, and the installed packages.
const sourceKey = async () => {
  const h = createHash('sha256')
  const walk = async (p) => {
    const s = await stat(p).catch(() => null)
    if (!s) return
    if (s.isDirectory()) {
      for (const f of (await readdir(p)).sort()) await walk(join(p, f))
    } else {
      h.update(relative(engineDir, p).split('\\').join('/'))
      h.update(await readFile(p))
    }
  }
  await walk(join(engineDir, 'src'))
  await walk(join(engineDir, 'public'))
  await walk(join(engineDir, 'package-lock.json'))
  return h.digest('hex').slice(0, 16)
}

let bundled = null

export const bundleOnce = async () => {
  if (bundled) return bundled
  const out = join(cacheDir, 'bundle', await sourceKey())
  if (existsSync(join(out, 'index.html'))) {
    bundled = out
    return out
  }
  const { bundle } = await import('@remotion/bundler')
  log('bundle: build the effects (once, about 20 s)')
  const tmp = out + '.part'
  await rm(tmp, { recursive: true, force: true })
  await bundle({
    entryPoint: join(engineDir, 'src', 'index.ts'),
    outDir: tmp,
    publicDir: join(engineDir, 'public'),
    enableCaching: true,
  })
  await rm(out, { recursive: true, force: true })
  await rename(tmp, out)
  bundled = out
  return out
}

const logLevel = process.env.FX_DEBUG ? 'verbose' : 'error'
// The first start of the browser on a Mac can be slow (the system checks the new binary).
const timeoutInMilliseconds = 120000

const composition = async (serveUrl, inputProps, puppeteerInstance) => {
  const { selectComposition } = await import('@remotion/renderer')
  return selectComposition({ serveUrl, id: 'Fx', inputProps, logLevel, timeoutInMilliseconds, puppeteerInstance })
}

// Stills at these frames of the range. Returns the PNG paths.
export const renderStills = async (inputProps, frames, outBase) => {
  const { renderStill, openBrowser } = await import('@remotion/renderer')
  const serveUrl = await bundleOnce()
  const browser = await openBrowser('chrome', { logLevel })
  try {
    const comp = await composition(serveUrl, inputProps, browser)
    const files = []
    for (const f of frames) {
      const output = `${outBase}-${String(f).padStart(4, '0')}.png`
      await renderStill({
        composition: comp, serveUrl, inputProps, frame: f, output, imageFormat: 'png',
        logLevel, timeoutInMilliseconds, puppeteerInstance: browser,
      })
      files.push(output)
    }
    return files
  } finally {
    await browser.close({ silent: true })
  }
}

export const renderRange = async (inputProps, output) => {
  const { renderMedia } = await import('@remotion/renderer')
  const serveUrl = await bundleOnce()
  const comp = await composition(serveUrl, inputProps)
  let last = -1
  const t0 = Date.now()
  await renderMedia({
    composition: comp,
    serveUrl,
    inputProps,
    codec: 'h264',
    crf: 14,
    outputLocation: output,
    muted: true,
    imageFormat: 'jpeg',
    jpegQuality: 95,
    logLevel,
    timeoutInMilliseconds,
    onProgress: ({ progress }) => {
      const p = Math.floor(progress * 4)
      if (p > last) {
        last = p
        log(`render ${p * 25}%`)
      }
    },
  })
  log(`render: ${comp.durationInFrames} frames in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
}
