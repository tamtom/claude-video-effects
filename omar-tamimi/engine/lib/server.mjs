// A small local file server for the render. The browser of the render loads
// the prepared files and the media from it. It supports Range requests (video)
// and CORS (the bundle is on another port).
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'

const TYPES = {
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

// mounts: { name: absoluteDir }. A file is at http://127.0.0.1:<port>/<name>/<path>.
export const startServer = (mounts) =>
  new Promise((ok, fail) => {
    const server = createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Headers', 'Range')
      res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges')
      if (req.method === 'OPTIONS') {
        res.writeHead(204)
        res.end()
        return
      }
      try {
        const url = new URL(req.url, 'http://x')
        const parts = decodeURIComponent(url.pathname).split('/').filter(Boolean)
        const root = mounts[parts[0]]
        if (!root) throw Object.assign(new Error('not found'), { status: 404 })
        const file = normalize(join(root, ...parts.slice(1)))
        if (!file.startsWith(normalize(root + sep)) && file !== normalize(root)) {
          throw Object.assign(new Error('forbidden'), { status: 403 })
        }
        const s = await stat(file).catch(() => null)
        if ((!s || !s.isFile()) && extname(file) === '.json') {
          // An optional track file that this effect does not need. The answer
          // "null" means "no file" to the effects, and the browser logs no error.
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end('null')
          return
        }
        if (!s || !s.isFile()) throw Object.assign(new Error('not found'), { status: 404 })
        const type = TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
        res.setHeader('Accept-Ranges', 'bytes')
        res.setHeader('Content-Type', type)
        const range = req.headers.range?.match(/bytes=(\d*)-(\d*)/)
        if (range && (range[1] || range[2])) {
          let start = range[1] ? Number(range[1]) : s.size - Number(range[2])
          let end = range[1] && range[2] ? Number(range[2]) : s.size - 1
          start = Math.max(0, start)
          end = Math.min(s.size - 1, end)
          if (start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${s.size}` })
            res.end()
            return
          }
          res.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${s.size}`, 'Content-Length': end - start + 1 })
          if (req.method === 'HEAD') return res.end()
          createReadStream(file, { start, end }).pipe(res)
        } else {
          res.writeHead(200, { 'Content-Length': s.size })
          if (req.method === 'HEAD') return res.end()
          createReadStream(file).pipe(res)
        }
      } catch (e) {
        res.writeHead(e.status ?? 500)
        res.end(String(e.message))
      }
    })
    server.on('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address()
      ok({
        url: (mount, path = '') => `http://127.0.0.1:${port}/${mount}${path ? '/' + encodeURIComponent(path) : ''}`,
        close: () =>
          new Promise((r) => {
            server.closeAllConnections?.()
            server.close(() => r())
          }),
      })
    })
  })
