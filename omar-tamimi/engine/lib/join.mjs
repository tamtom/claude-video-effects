// Join the parts: the original before the range, the rendered range, and the
// original after the range. The original audio goes in unchanged.
import { rename, rm } from 'node:fs/promises'
import { scaleFilter } from './prep.mjs'
import { log, run } from './util.mjs'

// Audio codecs that an .mp4 file can hold. Other codecs (PCM) are encoded to AAC.
const MP4_AUDIO = new Set(['aac', 'mp3', 'alac', 'ac3', 'eac3', 'opus', 'flac'])

export const joinParts = async ({ video, info, rendered, size, fps, sF, eF, total, output }) => {
  const parts = []
  const filters = [`[0:v]${scaleFilter(size, fps)},split=2[pre][post]`]
  if (sF > 0) {
    filters.push(`[pre]trim=end_frame=${sF},setpts=PTS-STARTPTS[v0]`)
    parts.push('[v0]')
  } else {
    filters.push('[pre]nullsink')
  }
  filters.push(`[1:v]fps=${fps},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v1]`)
  parts.push('[v1]')
  if (eF < total) {
    filters.push(`[post]trim=start_frame=${eF},setpts=PTS-STARTPTS[v2]`)
    parts.push('[v2]')
  } else {
    filters.push('[post]nullsink')
  }
  filters.push(`${parts.join('')}concat=n=${parts.length}:v=1:a=0,format=yuv420p[v]`)
  const audio = info.audio
    ? ['-map', '0:a:0', ...(MP4_AUDIO.has(info.audio.codec) ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '256k'])]
    : []
  const tmp = output + '.part.mp4'
  log('join: the original before and after the range, and the original audio')
  await run('ffmpeg', [
    '-v', 'error', '-y', '-i', video, '-i', rendered,
    '-filter_complex', filters.join(';'),
    '-map', '[v]', ...audio,
    '-c:v', 'libx264', '-crf', '17', '-preset', 'medium', '-pix_fmt', 'yuv420p',
    '-r', String(fps), '-movflags', '+faststart', tmp,
  ])
  await rm(output, { force: true })
  await rename(tmp, output)
}
