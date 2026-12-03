---
name: freeze-frame
description: Freeze the frame of a talking-head video. The room goes black and white, the person stays in colour inside a thin white outline, and an optional name tag pops onto the chest while the sound plays on. Use when the user types /freeze-frame, or asks for a freeze frame, a sticker cut-out, or a name tag intro.
argument-hint: <video> <start-end> [--name "..." --title "..."]
---

# /freeze-frame

The arguments: `$ARGUMENTS`

The form: `/freeze-frame <video> <start-end> [--name "..." --title "..."]`

- `<video>`: the talking-head video. A vertical phone video works best.
- `<start-end>`: the range of the freeze, for example `0:02-0:05`. Times are `m:ss`, `m:ss.s`, or seconds. The picture freezes at the start. The sound plays on.
- `--name "..."`: optional. The name on the tag. Arabic and English work.
- `--title "..."`: optional. A short line under the name, for example `AI creator`.

The user is often not technical. Keep the replies short. Do the work. Do not ask the user to run commands.

## 1. Find the file

1. Get the video path from the arguments. A dragged file can arrive in quotes, with `\ ` for a space, or as a `file://` URL. Remove the quotes. Change `\ ` to a space.
2. A relative path is relative to the current folder.
3. If the path does not exist, look for the file name in the current folder, `~/Downloads`, `~/Desktop`, and `~/Movies`. Ask the user only if you cannot find it.
4. If the range is missing, ask one short question: "From which second to which second?"
5. Keep the name and the title exactly as the user wrote them.

## 2. Check a still frame first

Run:

```bash
node "$HOME/.claude/skills/freeze-frame/run.mjs" freeze-frame "<video>" <start-end> --name "<name>" --title "<title>" --still
```

Leave out `--name` and `--title` when the user gave none.

- The first run prepares the range (the person matte, the face track, and a person-only matte). It can take 2 to 4 minutes. Later runs on the same range use the cache.
- The command prints `CHECK <png>`. Read that PNG. It shows 3 frames of the range side by side.
- Check these points:
  - The room is black and white. The person is in colour.
  - A thin white line goes around the person. No white area shows in the room (for example on a chair).
  - The name tag is on the chest. It does not cover the face. It is not cut off.
- If the freeze starts in a bad moment (eyes closed, a blur), move the start by 0.2 to 0.5 s and check again.

## 3. Render

Run the same command without `--still`.

- The command prints `OUTPUT <path>`. The output is `<video-name>_freeze-frame.mp4` next to the video.
- The output has the full length of the video. The effect is only in the range. The audio is the original audio, and it plays on during the freeze.

## 4. Report

Tell the user the output path in one short sentence.

## If the command fails

- `ERROR: the engine … is not installed`, or `"ffmpeg" is not installed`, or `"uv" is not installed`: run the installer, then run the command again.
  - macOS: `bash "$HOME/.claude/skills/effects/omar-tamimi/install.sh"`
  - Windows: `powershell -ExecutionPolicy Bypass -File "$HOME\.claude\skills\effects\omar-tamimi\install.ps1"`
- `No person was found in this range`: tell the user that the effect needs a person in the frame.
- For other errors, show the last lines of the error to the user.
