# 5 video effect commands for Claude Code, by Omar Altamimi

These are 5 slash commands for Claude Code. Each command adds one effect to a talking-head video:

| Command | What happens |
|---|---|
| `/orbit <video> <start-end> <cards-folder> [words.txt]` | Images and clips from the folder circle your head. They go behind the head at the top and in front at the bottom. An optional second ring shows the words from `words.txt`. |
| `/text-behind <video> <start-end> "<text>"` | A huge word rises from behind your head. Your head covers the bottom of the letters. |
| `/lock-in <video> <start-end> [object]` | Corner brackets lock onto your face, or onto an object (for example `mic`). The frame zooms and follows it. |
| `/freeze-frame <video> <start-end> [--name "…" --title "…"]` | The frame freezes. The room goes black and white. You stay in colour inside a thin white outline. A name tag pops onto your chest. |
| `/change-background <video> <time> <image>` | From `<time>`, a glowing line wipes the room away to your image. You stay in front of it. |

Arabic text works in all commands (for example `/text-behind reel.mp4 0:08-0:10 "كلود كود"`).

Times are `m:ss`, `m:ss.s`, or seconds: `0:03`, `1:02.5`, or `4.2`.

The output is `<video-name>_<effect>.mp4` next to your video. It has the full length of your video. The effect is only in the range. The audio is your original audio. A 4K video comes out at 1080 px on the short side.

## Install on macOS

1. Open the Terminal app.
2. Get the repo (the effects pack by Vibha Ramprakash and these 5 commands):

   ```bash
   git clone https://github.com/tamtom/claude-video-effects ~/.claude/skills/effects
   ```

3. Run the installer:

   ```bash
   bash ~/.claude/skills/effects/omar-tamimi/install.sh
   ```

   The installer installs Node.js, ffmpeg, and uv with Homebrew if they are missing. Then it downloads the models and a browser for the render. The first install takes about 3 to 5 minutes. The last line is `READY`.
4. Restart Claude Code.

You now have Vibha's `/effects` and the 5 commands above.

If you have no Homebrew, install it from [brew.sh](https://brew.sh) first.

## Install on Windows (not tested yet)

1. Open PowerShell.
2. Get the repo:

   ```powershell
   git clone https://github.com/tamtom/claude-video-effects "$HOME\.claude\skills\effects"
   ```

3. Run the installer:

   ```powershell
   powershell -ExecutionPolicy Bypass -File "$HOME\.claude\skills\effects\omar-tamimi\install.ps1"
   ```

   The installer installs Node.js LTS, ffmpeg, and uv with winget if they are missing. It links the 5 skill folders with directory junctions. If a junction is not possible, it copies the folders. The last line is `READY`.
4. Restart Claude Code.

Warning: the Windows installer and the Windows paths are not tested yet. Please report problems.

## Use

1. Open Claude Code.
2. Drag your video into the chat, or give its path.
3. Type a command, for example:

   ```text
   /orbit reel.mp4 0:02-0:05 cards/ words.txt
   /text-behind reel.mp4 0:08-0:09 "كلود كود"
   /lock-in reel.mp4 0:12-0:15
   /lock-in reel.mp4 0:12-0:15 mic
   /freeze-frame reel.mp4 0:20-0:23 --name "Omar Altamimi" --title "AI creator"
   /change-background reel.mp4 0:25 office.png
   ```

Claude Code first renders 3 check frames and looks at them. Then it renders the full video and gives you the path.

For an object in `/lock-in`, Claude Code takes the frame at the start of the range, finds the object in the image, and gives its box to the tracker.

## How it works

The skills call one Node CLI: `engine/bin/fx.mjs`.

1. **Prep (only the range, plus 1 s on each side).** ffmpeg cuts the range at the render size. A person matte separates you from the room: MODNet through `@remotion/video-matting` (WebGPU). If WebGPU is not available, a MediaPipe matte (selfie multiclass and a guided filter) is the fallback. Then the CLI makes the head track from the matte. Some effects need more:
   - `/lock-in` on the face and `/freeze-frame`: a face track (MediaPipe Face Landmarker).
   - `/lock-in` on an object: an OpenCV CSRT tracker from the box.
   - `/freeze-frame`: a person-only matte of the frozen frame (without a chair that touches you).
   - `/change-background`: the mean colours of the room and of the person, for the colour match.
2. **Render.** Remotion renders only the range with the effect. The bundle is built once and cached.
3. **Join.** ffmpeg joins the original part before the range, the rendered range, and the original part after the range. The original audio goes in unchanged.

The prep is cached for each input file (a key from the file content). A second run on the same range takes seconds. The cache is in `~/.cache/omar-tamimi-fx` (set `OMAR_FX_CACHE` to move it). You can delete it at any time.

## The CLI

You can run the CLI without Claude Code:

```bash
node engine/bin/fx.mjs text-behind reel.mp4 0:08-0:10 "كلود كود" --still   # 3 check frames only
node engine/bin/fx.mjs text-behind reel.mp4 0:08-0:10 "كلود كود"           # the full render
node engine/bin/fx.mjs frame reel.mp4 0:12                                   # one frame as a PNG
node engine/bin/fx.mjs lock-in reel.mp4 0:12-0:15 mic --box 255,1015,170,140
```

Options:

| Option | Effect |
|---|---|
| `--still` | Render 3 check frames and a contact sheet only. |
| `--out <file>` | Write the output to this file. |
| `--lift <n>` | `/orbit`, `/text-behind`: move the effect up by `n` head heights. A negative value moves it down. |
| `--radius <px>` | `/orbit`: the radius of the card ring (520 at 1080 px wide). |
| `--zoom <n>` | `/lock-in`: the follow zoom (1.3 for the face, 1.35 for an object). `1` turns the follow off. |
| `--box x,y,w,h[@time]` | `/lock-in`: the object box in px of the `frame` PNG. Give more than one box for an object that moves fast. |
| `--matte <mode>` | `auto` (default), `modnet`, or `mediapipe`. |

## Folder layout

```text
omar-tamimi/
  LICENSE            MIT, Omar Altamimi
  install.sh         the macOS installer
  install.ps1        the Windows installer
  skills/<command>/  SKILL.md and run.mjs for each of the 5 commands
  engine/
    bin/fx.mjs       the CLI
    lib/             prep, head track, media, render, join, local file server
    py/              the Python steps (run with uv): mattes, face track, object tracker, models
    src/             the Remotion effects (React)
    public/fonts/    Readex Pro, Inter, Azeret Mono (with their OFL files)
```

## Known limits

- The effects need one person in the frame. Two people or no person give a bad result.
- The effects are made for vertical 1080 x 1920 video. Other aspect ratios work, but the layout is not tuned for them.
- An HDR video comes out as SDR without tone mapping. The colours can look flat.
- `/change-background` has no clean plate of the room. Objects in your hands can disappear into the new background.
- `/lock-in` on an object needs a box from Claude Code. A fast object or an object that leaves the frame needs more boxes.
- The first prep of a range takes about 30 s to 3 minutes. A long range (for example `/change-background` to the end of a long video) takes longer.
- The Windows installer is not tested yet.

## Credits

The effects pack in the rest of this repo (`/effects`, 56 effects) is by [Vibha Ramprakash (@vibha.in.progress)](https://instagram.com/vibha.in.progress). These 5 commands are separate code by Omar Altamimi.
