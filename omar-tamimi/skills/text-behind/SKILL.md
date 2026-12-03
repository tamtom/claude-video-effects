---
name: text-behind
description: Make a huge word rise from behind the person's head in a talking-head video. The head covers the bottom of the letters. Arabic and English work (for example "كلود كود"). Use when the user types /text-behind, or asks for a big word or title behind them.
argument-hint: <video> <start-end> "<text>"
---

# /text-behind

The arguments: `$ARGUMENTS`

The form: `/text-behind <video> <start-end> "<text>"`

- `<video>`: the talking-head video. A vertical phone video works best.
- `<start-end>`: the range of the effect, for example `0:08-0:10`. Times are `m:ss`, `m:ss.s`, or seconds.
- `"<text>"`: one huge word or two short words. Arabic and English work. Keep the text exactly as the user wrote it.

The user is often not technical. Keep the replies short. Do the work. Do not ask the user to run commands.

## 1. Find the file

1. Get the video path from the arguments. A dragged file can arrive in quotes, with `\ ` for a space, or as a `file://` URL. Remove the quotes. Change `\ ` to a space.
2. A relative path is relative to the current folder.
3. If the path does not exist, look for the file name in the current folder, `~/Downloads`, `~/Desktop`, and `~/Movies`. Ask the user only if you cannot find it.
4. If the range or the text is missing, ask one short question.

## 2. Check a still frame first

Run:

```bash
node "$HOME/.claude/skills/text-behind/run.mjs" text-behind "<video>" <start-end> "<text>" --still
```

- The first run prepares the range (the person matte and the head track). It can take 1 to 3 minutes. Later runs on the same range use the cache.
- The command prints `CHECK <png>`. Read that PNG. It shows 3 frames of the range side by side.
- Check these points:
  - The text is behind the person. The head covers the bottom part of the letters.
  - The text is still easy to read. The head must not cover more than about one third of the letter height.
  - The text is not cut off at the top or at the sides.
- If the head covers too much of the text, add `--lift 0.2` (the text moves up by 0.2 head heights). If the text floats above the head, add `--lift -0.15`.
- Run the check again after a change.

## 3. Render

Run the same command without `--still`. Keep the options that you added.

- The command prints `OUTPUT <path>`. The output is `<video-name>_text-behind.mp4` next to the video.
- The output has the full length of the video. The effect is only in the range. The audio is the original audio.

## 4. Report

Tell the user the output path in one short sentence.

## If the command fails

- `ERROR: the engine … is not installed`, or `"ffmpeg" is not installed`, or `"uv" is not installed`: run the installer, then run the command again.
  - macOS: `bash "$HOME/.claude/skills/effects/omar-tamimi/install.sh"`
  - Windows: `powershell -ExecutionPolicy Bypass -File "$HOME\.claude\skills\effects\omar-tamimi\install.ps1"`
- `No person was found in this range`: tell the user that the effect needs a person in the frame.
- For other errors, show the last lines of the error to the user.
