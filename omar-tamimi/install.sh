#!/usr/bin/env bash
# Install the 5 commands by Omar Altamimi for Claude Code on macOS:
# /orbit, /text-behind, /lock-in, /freeze-frame, and /change-background.
#
#   bash ~/.claude/skills/effects/omar-tamimi/install.sh
#
# The script:
#   1. checks Node.js 20.19 or later, ffmpeg, and uv, and installs the missing ones with Homebrew
#   2. installs the engine packages (npm ci)
#   3. downloads the models and the Remotion browser, and builds the effects bundle
#   4. links the 5 skill folders into ~/.claude/skills/
#   5. runs a self-test. The last line is READY.
# You can run it again at any time. It replaces only its own links.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENGINE="$HERE/engine"
SKILLS_DIR="${CLAUDE_SKILLS_DIR:-$HOME/.claude/skills}"
COMMANDS=(orbit text-behind lock-in freeze-frame change-background)

say() { printf 'install: %s\n' "$*"; }
fail() {
  printf 'install: ERROR: %s\n' "$*" >&2
  exit 1
}

[ "$(uname -s)" = "Darwin" ] || fail "This script is for macOS. On Windows, use install.ps1."

find_brew() {
  command -v brew >/dev/null 2>&1 && return 0
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do
    if [ -x "$b" ]; then
      eval "$("$b" shellenv)"
      return 0
    fi
  done
  return 1
}

need_brew() {
  find_brew || fail "Homebrew is not installed. Install it from https://brew.sh, then run this script again."
}

node_ok() {
  command -v node >/dev/null 2>&1 &&
    node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=19)?0:1)'
}

# 1. The tools.
find_brew || true
if ! node_ok; then
  say "install Node.js (Homebrew)"
  need_brew
  brew install node
fi
node_ok || fail "Node.js 20.19 or later is necessary. Open a new terminal and run this script again."
say "node $(node -v)"

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  say "install ffmpeg (Homebrew)"
  need_brew
  brew install ffmpeg
fi
encoders="$(ffmpeg -hide_banner -encoders 2>/dev/null || true)"
case "$encoders" in
  *libvpx-vp9*) ;;
  *) fail "This ffmpeg has no VP9 encoder (libvpx). Run: brew reinstall ffmpeg" ;;
esac
say "$(ffmpeg -version 2>/dev/null | sed -n 1p)"

if ! command -v uv >/dev/null 2>&1; then
  say "install uv"
  if find_brew; then
    brew install uv
  else
    curl -LsSf https://astral.sh/uv/install.sh | sh
    export PATH="$HOME/.local/bin:$PATH"
  fi
fi
command -v uv >/dev/null 2>&1 || fail "uv is not on the PATH. Open a new terminal and run this script again."
say "$(uv --version)"

# 2. The engine packages.
say "install the engine packages (npm ci)"
(cd "$ENGINE" && npm ci --no-audit --no-fund --loglevel=error)

# 3. The models, the browser, and the bundle.
node "$ENGINE/bin/fx.mjs" setup

# 4. The skills.
mkdir -p "$SKILLS_DIR"
for c in "${COMMANDS[@]}"; do
  src="$HERE/skills/$c"
  dst="$SKILLS_DIR/$c"
  if [ -L "$dst" ]; then
    rm "$dst"
  elif [ -e "$dst" ]; then
    backup="$dst.backup-$(date +%Y%m%d-%H%M%S)"
    say "WARNING: $dst exists and is not a link. It moves to $backup"
    mv "$dst" "$backup"
  fi
  ln -s "$src" "$dst"
  say "linked /$c → $src"
done

# 5. The self-test.
node "$ENGINE/bin/fx.mjs" selftest
say "Restart Claude Code. Then type /orbit, /text-behind, /lock-in, /freeze-frame, or /change-background."
