---
name: lock-in
description: Lock corner brackets with tracker numbers onto the face (default) or onto a named object (for example a mic or a phone) in a talking-head video, and make the frame zoom and follow it. Use when the user types /lock-in, or asks to lock on, track, or follow their face or an object.
argument-hint: <video> <start-end> [object]
---

# /lock-in

The arguments: `$ARGUMENTS`

The form: `/lock-in <video> <start-end> [object]`

- `<video>`: the talking-head video. A vertical phone video works best.
- `<start-end>`: the range of the effect, for example `0:03-0:06`. Times are `m:ss`, `m:ss.s`, or seconds.
- `[object]`: optional. The name of an object in the frame, for example `mic`. Without an object, the brackets lock onto the face.

The user is often not technical. Keep the replies short. Do the work. Do not ask the user to run commands.

## 1. Find the file

1. Get the video path from the arguments. A dragged file can arrive in quotes, with `\ ` for a space, or as a `file://` URL. Remove the quotes. Change `\ ` to a space.
2. A relative path is relative to the current folder.
3. If the path does not exist, look for the file name in the current folder, `~/Downloads`, `~/Desktop`, and `~/Movies`. Ask the user only if you cannot find it.
4. If the range is missing, ask one short question: "From which second to which second?"

## 2. Only for an object: find the box

Skip this step for the face.

1. Get the frame at the start of the range:

   ```bash
   node "$HOME/.claude/skills/lock-in/run.mjs" frame "<video>" <start>
   ```

   It prints `FRAME <png>` and `SIZE <width>x<height>`.
2. Read the PNG. Find the object yourself.
3. Give a tight box around the object in px of that PNG: `x,y,w,h` (the top-left corner, the width, and the height). The PNG can show smaller in the chat. Calculate the box for the real size from `SIZE`.
4. Check the box. Crop it and read the crop:

   ```bash
   ffmpeg -v error -y -i "<png>" -vf crop=<w>:<h>:<x>:<y> "<png-folder>/box-check.png"
   ```

   The crop must show the object, with little background. Correct the box and crop again until it is right.
5. If the object is not in the frame at the start, get a frame at a later time. Give that time with the box: `--box x,y,w,h@<time>`.

## 3. Check a still frame first

For the face:

```bash
node "$HOME/.claude/skills/lock-in/run.mjs" lock-in "<video>" <start-end> --still
```

For an object:

```bash
node "$HOME/.claude/skills/lock-in/run.mjs" lock-in "<video>" <start-end> "<object>" --box <x,y,w,h> --still
```

- The first run prepares the range. It can take 1 to 3 minutes. Later runs on the same range use the cache.
- The command prints `CHECK <png>`. Read that PNG. It shows 3 frames of the range side by side.
- Check these points:
  - The brackets sit on the face or on the object in all 3 frames.
  - The frame zooms in and keeps the target in view.
  - The numbers are not cut off.
- If the brackets drift off the object in a frame, get a frame at that time (step 2). Add one more box for that time: `--box x,y,w,h@<time>`. You can give `--box` more than one time.
- If the zoom is too strong, add `--zoom 1.15`. `--zoom 1` turns the follow off.
- Run the check again after a change.

## 4. Render

Run the same command without `--still`. Keep the boxes and the options that you added.

- The command prints `OUTPUT <path>`. The output is `<video-name>_lock-in.mp4` next to the video.
- The output has the full length of the video. The effect is only in the range. The audio is the original audio.

## 5. Report

Tell the user the output path in one short sentence.

## If the command fails

- `ERROR: the engine … is not installed`, or `"ffmpeg" is not installed`, or `"uv" is not installed`: run the installer, then run the command again.
  - macOS: `bash "$HOME/.claude/skills/effects/omar-tamimi/install.sh"`
  - Windows: `powershell -ExecutionPolicy Bypass -File "$HOME\.claude\skills\effects\omar-tamimi\install.ps1"`
- `To lock on "<object>", give its box`: do step 2, then run the command again with `--box`.
- `No person was found in this range`: tell the user that the effect needs a person in the frame.
- For other errors, show the last lines of the error to the user.
