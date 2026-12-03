#!/usr/bin/env node
// Starts the engine CLI (omar-tamimi/engine/bin/fx.mjs).
// The installer links this skill folder into ~/.claude/skills/. Node gives the
// real path of this file, so the engine is two folders up. When the installer
// copies the folder (Windows without links), it writes engine-path.txt here.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(realpathSync(fileURLToPath(import.meta.url)))
const note = join(here, 'engine-path.txt')
const engine = existsSync(note) ? readFileSync(note, 'utf8').trim() : join(here, '..', '..', 'engine')
const cli = join(engine, 'bin', 'fx.mjs')
if (!existsSync(join(engine, 'node_modules'))) {
  console.error(`ERROR: the engine at ${engine} is not installed. Run the installer (omar-tamimi/install.sh or install.ps1).`)
  process.exit(1)
}
const r = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(r.status ?? 1)
