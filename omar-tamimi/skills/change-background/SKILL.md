---
name: change-background
description: Replace the room behind the person in a talking-head video with an image. From the given time, a glowing line wipes the room away to the new image, and the person stays in front with a colour match. Use when the user types /change-background, or asks to change, swap, or replace the background or the room.
argument-hint: <video> <time> <image>
---

# /change-background

The arguments: `$ARGUMENTS`

The form: `/change-background <video> <time> <image>`

- `<video>`: the talking-head video. A vertical phone video works best.
- `<time>`: when the new background comes in, for example `0:04`. The new background then stays to the end of the video. Times are `m:ss`, `m:ss.s`, or seconds.
  - A range also works, for example `0:04-0:09`. Then the real room comes back at the end of the range.
- `<image>`: the new background (JPG, PNG, WebP, or HEIC). A vertical image works best.

The user is often not technical. Keep the replies short. Do the work. Do not ask the user to run commands.

## 1. Find the files

1. Get each path from the arguments. A dragged file can arrive in quotes, with `\ ` for a space, or as a `file://` URL. Remove the quotes. Change `\ ` to a space.
2. A relative path is relative to the current folder.
3. If a path does not exist, look for the file name in the current folder, `~/Downloads`, `~/Desktop`, and `~/Movies`. Ask the user only if you cannot find it.
4. If the time or the image is missing, ask one short question.

## 2. Check a still frame first

Run:

```bash
node "$HOME/.claude/skills/change-background/run.mjs" change-background "<video>" <time> "<image>" --still
```

- The first run prepares the range (the person matte and the colours of the room). It can take 1 to 3 minutes for each 10 s of the range. Later runs use the cache.
- A long range (to the end of a long video) takes a long time. Tell the user the time before you start when the range is longer than 30 s.
- The command prints `CHECK <png>`. Read that PNG. It shows 3 frames of the range side by side.
- Check these points:
  - The new image fills the room. The person stays in front of it.
  - The edge of the person is clean. No pieces of the old room show around the hair or the shoulders.
  - Objects in the hands can disappear. Tell the user if this happens.

## 3. Render

Run the same command without `--still`.

- The command prints `OUTPUT <path>`. The output is `<video-name>_change-background.mp4` next to the video.
- The output has the full length of the video. The effect is only in the range. The audio is the original audio.

## 4. Report

Tell the user the output path in one short sentence.

## If the command fails

- `ERROR: the engine … is not installed`, or `"ffmpeg" is not installed`, or `"uv" is not installed`: run the installer, then run the command again.
  - macOS: `bash "$HOME/.claude/skills/effects/omar-tamimi/install.sh"`
  - Windows: `powershell -ExecutionPolicy Bypass -File "$HOME\.claude\skills\effects\omar-tamimi\install.ps1"`
- `No person was found in this range`: tell the user that the effect needs a person in the frame.
- For other errors, show the last lines of the error to the user.
