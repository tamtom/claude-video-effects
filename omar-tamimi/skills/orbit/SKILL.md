---
name: orbit
description: Make images and video clips from a folder circle the person's head in a talking-head video, behind the head at the top and in front at the bottom, with an optional second ring of words (Arabic works). Use when the user types /orbit, or asks for cards, clips, or words that circle or orbit their head.
argument-hint: <video> <start-end> <cards-folder> [words.txt]
---

# /orbit

The arguments: `$ARGUMENTS`

The form: `/orbit <video> <start-end> <cards-folder> [words.txt]`

- `<video>`: the talking-head video. A vertical phone video works best.
- `<start-end>`: the range of the effect, for example `0:02-0:05`. Times are `m:ss`, `m:ss.s`, or seconds.
- `<cards-folder>`: a folder with images (JPG, PNG, WebP, HEIC) and videos (MP4, MOV). The CLI uses the first 12 files in name order.
- `[words.txt]`: optional. One word or a short phrase on each line. The first word gets the accent colour. Arabic works.

The user is often not technical. Keep the replies short. Do the work. Do not ask the user to run commands.

## 1. Find the files

1. Get each path from the arguments. A dragged file can arrive in quotes, with `\ ` for a space, or as a `file://` URL. Remove the quotes. Change `\ ` to a space.
2. A relative path is relative to the current folder.
3. If a path does not exist, look for the file name in the current folder, `~/Downloads`, `~/Desktop`, and `~/Movies`. Ask the user only if you cannot find it.
4. If the range is missing, ask one short question: "From which second to which second?"
5. Put each path in double quotes in the commands below.

## 2. Check a still frame first

Run:

```bash
node "$HOME/.claude/skills/orbit/run.mjs" orbit "<video>" <start-end> "<cards-folder>" "<words.txt>" --still
```

Leave out `"<words.txt>"` when the user gave no words file.

- The first run prepares the range (the person matte and the head track). It can take 1 to 3 minutes. Later runs on the same range use the cache.
- The command prints `CHECK <png>`. Read that PNG. It shows 3 frames of the range side by side.
- Check these points:
  - The cards circle the head. At the top they go behind the head. At the bottom they come in front of the body.
  - No card covers the face.
  - No card is cut off at the top of the frame.
- If the ring is too high or too low, add `--lift <n>`. `--lift 0.3` moves the ring up by 0.3 head heights. `--lift -0.3` moves it down.
- If the ring is too wide or too narrow, add `--radius <px>` (the default is 520 for a 1080 px wide video).
- Run the check again after a change.

## 3. Render

Run the same command without `--still`. Keep the options that you added.

- The command prints `OUTPUT <path>`. The output is `<video-name>_orbit.mp4` next to the video.
- The output has the full length of the video. The effect is only in the range. The audio is the original audio.

## 4. Report

Tell the user the output path in one short sentence.

## If the command fails

- `ERROR: the engine … is not installed`, or `"ffmpeg" is not installed`, or `"uv" is not installed`: run the installer, then run the command again.
  - macOS: `bash "$HOME/.claude/skills/effects/omar-tamimi/install.sh"`
  - Windows: `powershell -ExecutionPolicy Bypass -File "$HOME\.claude\skills\effects\omar-tamimi\install.ps1"`
- `No person was found in this range`: tell the user that the effect needs a person in the frame.
- For other errors, show the last lines of the error to the user.
