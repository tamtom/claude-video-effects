// The head track (head.json) from the alpha of foreground.webm.
// For each frame: the centre, the width, and the height of the head, in video px.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from './util.mjs'

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.floor(s.length / 2)] : 0
}

export const writeHeadTrack = async (dir, { width: W, height: H, fps }) => {
  // A small alpha image is enough for a head: 1/8 of the size.
  const aw = Math.max(8, Math.round(W / 8))
  const ah = Math.max(8, Math.round(H / 8))
  const raw = await run(
    'ffmpeg',
    ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', join(dir, 'foreground.webm'),
      '-vf', `alphaextract,scale=${aw}:${ah}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { capture: true },
  )
  const frameCount = Math.floor(raw.length / (aw * ah))

  const analyse = (f) => {
    const px = raw.subarray(f * aw * ah, (f + 1) * aw * ah)
    const rows = []
    for (let y = 0; y < ah; y++) {
      let n = 0
      let sx = 0
      for (let x = 0; x < aw; x++) {
        if (px[y * aw + x] > 127) {
          n++
          sx += x
        }
      }
      rows.push({ n, cx: n ? sx / n : 0 })
    }
    const minRow = Math.max(2, Math.round(aw * 0.03))
    const top = rows.findIndex((r) => r.n >= minRow)
    if (top < 0) return null
    // The head: from the top of the silhouette to the neck. The neck is the
    // narrowest row below the widest part of the head, before the shoulders.
    const limit = Math.min(ah - 1, top + Math.round(ah * 0.3))
    let headMax = 0
    let headMaxY = top
    for (let y = top; y <= Math.min(limit, top + Math.round(ah * 0.12)); y++) {
      if (rows[y].n > headMax) {
        headMax = rows[y].n
        headMaxY = y
      }
    }
    let neckY = -1
    let neckN = Infinity
    for (let y = headMaxY; y <= limit; y++) {
      if (rows[y].n < neckN) {
        neckN = rows[y].n
        neckY = y
      }
      // The shoulders start when the row is much wider than the head.
      if (rows[y].n > headMax * 1.6) break
    }
    let bottom = neckY
    if (neckY < 0 || neckY - top < 4) bottom = top + Math.round(headMax * 1.3)
    const band = rows.slice(top, bottom + 1).filter((r) => r.n > 0)
    const mass = band.reduce((s, r) => s + r.n, 0)
    const cx = band.reduce((s, r) => s + r.cx * r.n, 0) / Math.max(1, mass)
    const width = median(band.filter((r) => r.n >= headMax * 0.7).map((r) => r.n)) || headMax
    return { cx: cx + 0.5, top, bottom: bottom + 1, width }
  }

  const rawTrack = []
  for (let f = 0; f < frameCount; f++) rawTrack.push(analyse(f))

  // Fill the gaps (no person) with the last good value. Then smooth.
  let lastGood = rawTrack.find(Boolean) ?? { cx: aw / 2, top: ah * 0.1, bottom: ah * 0.25, width: aw * 0.25 }
  const filled = rawTrack.map((r) => (r ? (lastGood = r) : lastGood))
  const smooth = (key, radius) =>
    filled.map((_, i) => {
      let s = 0
      let w = 0
      for (let k = -radius; k <= radius; k++) {
        const j = Math.min(filled.length - 1, Math.max(0, i + k))
        const g = Math.exp(-(k * k) / (2 * (radius / 2) ** 2))
        s += filled[j][key] * g
        w += g
      }
      return s / w
    })
  const r = Math.max(1, Math.round(fps * 0.12))
  const cxs = smooth('cx', r)
  const tops = smooth('top', r)
  const bottoms = smooth('bottom', r * 2)
  const widths = smooth('width', r * 2)
  const scale = W / aw
  const frames = cxs.map((_, i) => {
    const h = (bottoms[i] - tops[i]) * scale
    return {
      x: Math.round(cxs[i] * scale),
      y: Math.round(tops[i] * scale + h / 2),
      w: Math.round(widths[i] * scale),
      h: Math.round(h),
      top: Math.round(tops[i] * scale),
      found: rawTrack[i] !== null,
    }
  })
  await writeFile(join(dir, 'head.json'), JSON.stringify({ version: 1, fps, width: W, height: H, frames }))
  return { frames: frames.length, found: frames.filter((f) => f.found).length }
}

// Correct the head track with the face track (face.json, MediaPipe). The
// silhouette can include a chair behind the head. Then the "neck" row is too
// high and the head is too small. The face track gives the centre and the chin.
// The top of the hair stays from the silhouette, inside a safe band above the forehead.
export const refineHeadTrack = async (dir) => {
  const { readFile, writeFile: write } = await import('node:fs/promises')
  const head = JSON.parse(await readFile(join(dir, 'head.json'), 'utf8'))
  if (head.refined) return 0
  let face
  try {
    face = JSON.parse(await readFile(join(dir, 'face.json'), 'utf8'))
  } catch {
    return 0
  }
  const k = head.width / face.width
  let changed = 0
  head.frames = head.frames.map((h, i) => {
    const f = face.frames[Math.min(i, face.frames.length - 1)]
    if (!f || !f.found) return h
    const fh = f.h * k
    const forehead = f.points.forehead[1] * k
    const chin = f.points.chin[1] * k
    const top = Math.min(Math.max(h.top, forehead - 0.6 * fh), forehead - 0.15 * fh)
    const bottom = chin + 0.05 * fh
    changed++
    return {
      x: Math.round(f.x * k),
      y: Math.round((top + bottom) / 2),
      w: Math.round(f.w * k * 1.25),
      h: Math.round(bottom - top),
      top: Math.round(top),
      found: true,
    }
  })
  head.refined = true
  await write(join(dir, 'head.json'), JSON.stringify(head))
  return changed
}
