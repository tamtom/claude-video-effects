import React from "react";
import {
  Easing,
  interpolate,
  Sequence,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { Camera, ClipState, EffectStatics, ModInfo, useClip, useLayer } from "./LayeredClip";
import { accent } from "./theme";
import { fontNames } from "./theme";
import { StartAt, startToFrames, Time, timeToFrames } from "./time";
import { coverOf, type Point } from "./tracks";


// An object track (py/track-object.py): one box for each frame of the clip, in video px.
export type ObjectTrack = {
  fps: number;
  width: number;
  height: number;
  frames: { x: number; y: number; w: number; h: number; found?: boolean }[];
};

// locked-on: brackets lock on the face, or on an object, with small mono numbers.
// Optionally, the frame follows the target (a smooth zoom that keeps it in place).
export type LockedOnProps = {
  // Lock on this object, not on the face. The label has no score.
  readonly target?: ObjectTrack;
  // Seconds after the start when the follow zoom starts. Default 0.
  readonly followDelay?: number;
  readonly start: StartAt;
  readonly duration: Time;
  // The bracket and number colour. Default: the accent (amber).
  readonly color?: string;
  // The space around the face box. 1 = the box of the landmarks. Default 1.35.
  readonly padding?: number;
  // The length of a bracket arm, as a part of the box side. Default 0.22.
  readonly arm?: number;
  // The line width in px. Default 5.
  readonly stroke?: number;
  // The first line of the label. Default "FACE". The score follows it.
  readonly label?: string;
  // Show the numbers (FACE 0.97 / X 0540 Y 0610). Default true.
  readonly numbers?: boolean;
  // Small "+" marks on the eyes. Default true.
  readonly eyeMarks?: boolean;
  // The frame follows the face. true = zoom 1.3, the face at x 50 %, y 33 %.
  readonly follow?: boolean | { zoom?: number; x?: number; y?: number };
  // Darken the frame outside the face (0 to 1). Default 0.
  readonly vignette?: number;
  // Where the numbers go. Default "auto" (left, right, or above: the first place with space).
  readonly labelSide?: "auto" | "left" | "right" | "above" | "below";
  // The font size of the numbers in px. Default: from the box size (22 to 30).
  readonly numberSize?: number;
};

const LOCK_S = 0.4;
const EASE_S = 0.5;

const resolveFollow = (f: LockedOnProps["follow"]) =>
  !f ? null : { zoom: 1.3, x: 0.5, y: 0.33, ...(f === true ? {} : f) };

// seen: 0 to 1, how much of the near frames have the object (the brackets fade in a gap).
type Subject = { x: number; y: number; w: number; h: number; score: number | null; eyes: Point[]; seen: number };

// The face or the object at a clip frame, in composition px (before the camera move).
const subjectAt = (props: LockedOnProps, state: ClipState, clipFrame: number, fps: number, W: number, H: number): Subject | null => {
  const t = props.target;
  if (t) {
    const f = Math.max(0, Math.min(t.frames.length - 1, (clipFrame / fps + state.trimBeforeSeconds) * t.fps));
    const i = Math.floor(f);
    const j = Math.min(t.frames.length - 1, i + 1);
    const k = f - i;
    const a = t.frames[i];
    const b = t.frames[j];
    const c = coverOf(t.width, t.height, W, H);
    const mix = (p: number, q: number) => p + (q - p) * k;
    let seen = 0;
    for (let d = -4; d <= 4; d++) {
      const fr = t.frames[Math.max(0, Math.min(t.frames.length - 1, i + d))];
      seen += fr.found === false ? 0 : 1 / 9;
    }
    return {
      seen,
      x: mix(a.x, b.x) * c.scale + c.dx,
      y: mix(a.y, b.y) * c.scale + c.dy,
      w: mix(a.w, b.w) * c.scale,
      h: mix(a.h, b.h) * c.scale,
      score: null,
      eyes: [],
    };
  }
  const face = state.faceAtClipFrame(clipFrame);
  if (!face) return null;
  return { x: face.x, y: face.y, w: face.w, h: face.h, score: face.score, eyes: [face.points.leftEye, face.points.rightEye], seen: 1 };
};

const timing = (props: LockedOnProps, info: { fps: number; state: ModInfo["state"] }) => {
  const from = startToFrames(props.start, info.fps, info.state.startContext);
  const len = timeToFrames(props.duration, info.fps);
  return { from, len };
};

// The camera: screen = s × p + t. The face goes to the target point, and the
// frame never shows an empty edge.
const cameraMod = (props: LockedOnProps, info: ModInfo): Camera | null => {
  const follow = resolveFollow(props.follow);
  if (!follow) return null;
  const { from, len } = timing(props, info);
  const delay = Math.round((props.followDelay ?? 0) * info.fps);
  const local = info.frame - from - delay;
  if (local < 0 || local >= len - delay) return null;
  const face = subjectAt(props, info.state, info.state.clipFrame, info.fps, info.width, info.height);
  if (!face) return null;
  const easeF = Math.round(EASE_S * info.fps);
  const ease = Easing.bezier(0.65, 0, 0.35, 1);
  const k = Math.min(
    interpolate(local, [0, easeF], [0, 1], { extrapolateRight: "clamp", easing: ease }),
    interpolate(local, [len - delay - easeF, len - delay], [1, 0], { extrapolateLeft: "clamp", easing: ease }),
  );
  const s = 1 + (follow.zoom - 1) * k;
  const W = info.width;
  const H = info.height;
  // The point that goes to the target: from the face (k = 1) to no move (k = 0).
  const tx = follow.x * W;
  const ty = follow.y * H;
  let x = (tx - s * face.x) * k + (1 - k) * (face.x - s * face.x);
  let y = (ty - s * face.y) * k + (1 - k) * (face.y - s * face.y);
  // No empty edges.
  x = Math.min(0, Math.max(W - s * W, x));
  y = Math.min(0, Math.max(H - s * H, y));
  return { scale: s, x, y };
};

const LockedOnBase: React.FC<LockedOnProps> = (props) => {
  const { fps } = useVideoConfig();
  const { startContext } = useClip();
  return (
    <Sequence
      name="locked-on"
      from={startToFrames(props.start, fps, startContext)}
      durationInFrames={timeToFrames(props.duration, fps)}
      layout="none"
    >
      <LockedOnInner {...props} />
    </Sequence>
  );
};

const pad4 = (v: number) => String(Math.max(0, Math.round(v))).padStart(4, "0");

const LockedOnInner: React.FC<LockedOnProps> = (props) => {
  const {
  color = accent.primary,
  padding = 1.35,
  arm = 0.22,
  stroke = 5,
  label = "FACE",
  numbers = true,
  eyeMarks = true,
  vignette = 0,
  labelSide = "auto",
  numberSize,
  } = props;
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const layer = useLayer();
  const state = useClip();
  const { toScreen, camera, videoScale } = state;
  const face = subjectAt(props, state, state.clipFrame, fps, width, height);
  if (layer !== "hud" || !face) return null;

  // The target in screen px (after the camera move).
  const [sx, sy] = toScreen([face.x, face.y]);
  const s = camera.scale;
  const bw = face.w * padding * s;
  const bh = face.h * padding * s;

  // The lock: the brackets come in large and loose, then snap to the face.
  const lock = spring({ frame, fps, config: { damping: 14, stiffness: 180, mass: 0.7 }, durationInFrames: Math.round(LOCK_S * fps) });
  const exitF = Math.round(0.3 * fps);
  const exit = interpolate(frame, [durationInFrames - exitF, durationInFrames], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const grow = interpolate(lock, [0, 1], [1.7, 1]) * (1 + 0.25 * exit);
  const opacity = Math.min(1, lock * 2) * (1 - exit) * face.seen;
  const w = bw * grow;
  const h = bh * grow;
  const a = Math.min(w, h) * arm;
  // A white flash on the brackets when they lock.
  const flash = interpolate(frame, [Math.round(LOCK_S * fps) - 2, Math.round(LOCK_S * fps) + 4], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const lineColor = flash > 0.01 && lock > 0.9 ? "#FFFFFF" : color;
  const left = sx - w / 2;
  const top = sy - h / 2;
  const corners = [
    `M${left},${top + a} V${top} H${left + a}`,
    `M${left + w - a},${top} H${left + w} V${top + a}`,
    `M${left + w},${top + h - a} V${top + h} H${left + w - a}`,
    `M${left + a},${top + h} H${left} V${top + h - a}`,
  ];

  // The numbers: the real values from the track. The source video px, like a tracker readout.
  const vx = face.x / videoScale;
  const vy = face.y / videoScale;
  const typed = Math.round(interpolate(frame, [Math.round(0.15 * fps), Math.round(0.55 * fps)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  }) * 40);
  const line1 = face.score === null ? label : `${label} ${face.score.toFixed(3)}`;
  const line2 = `X ${pad4(vx)}  Y ${pad4(vy)}`;
  const type = (t: string, offset: number) => t.slice(0, Math.max(0, typed - offset));
  const fontSize = numberSize ?? Math.max(22, Math.min(30, bw * 0.075));
  const mono: React.CSSProperties = {
    fontFamily: `${fontNames.mono}, "SF Mono", ui-monospace, Menlo, monospace`,
    fontWeight: 500,
    fontSize,
    lineHeight: 1.25,
    letterSpacing: "0.04em",
    color,
    whiteSpace: "pre",
    textShadow: "0 1px 2px rgba(0,0,0,0.6)",
    fontVariantNumeric: "tabular-nums",
  };
  // The label sits left of the box, or right of it, or above it: the first place with space.
  const chars = Math.max(line1.length, line2.length);
  const need = fontSize * 0.66 * chars;
  const place =
    labelSide !== "auto"
      ? labelSide
      : left - 16 - 48 >= need
        ? "left"
        : width - 140 - (left + w + 16) >= need
          ? "right"
          : "above";
  const labelPos: React.CSSProperties =
    place === "left"
      ? { top: top + h * 0.02, right: width - left + 16, textAlign: "right" }
      : place === "right"
        ? { top: top + h * 0.02, left: left + w + 16, textAlign: "left" }
        : place === "below"
          ? { top: top + h + 14, left: Math.min(width - 140 - need, Math.max(48, left)), textAlign: "left" }
          : { top: top - fontSize * 2.8, left: Math.max(48, left), textAlign: "left" };

  const eyes = eyeMarks ? face.eyes.map((p) => toScreen(p)) : [];
  const mark = Math.max(10, bw * 0.05);

  return (
    <>
      {vignette > 0 ? (
        <div
          style={{
            position: "absolute",
            inset: 0,
            opacity: opacity * vignette,
            background: `radial-gradient(${Math.round(bw * 1.4)}px ${Math.round(bh * 1.4)}px at ${sx}px ${sy}px, rgba(0,0,0,0) 40%, rgba(0,0,0,0.75) 100%)`,
          }}
        />
      ) : null}
      <svg
        width={width}
        height={height}
        style={{ position: "absolute", inset: 0, opacity, overflow: "visible" }}
      >
        <g
          fill="none"
          stroke={lineColor}
          strokeWidth={stroke}
          strokeLinecap="square"
          style={{ filter: `drop-shadow(0 0 6px ${color}88)` }}
        >
          {corners.map((d, i) => (
            <path key={i} d={d} />
          ))}
        </g>
        {eyes.map(([x, y], i) => (
          <g key={i} stroke={color} strokeWidth={3} opacity={lock}>
            <line x1={x - mark / 2} y1={y} x2={x + mark / 2} y2={y} />
            <line x1={x} y1={y - mark / 2} x2={x} y2={y + mark / 2} />
          </g>
        ))}
      </svg>
      {numbers ? (
        <div
          style={{
            ...mono,
            position: "absolute",
            opacity,
            ...labelPos,
          }}
        >
          {type(line1, 0)}
          {"\n"}
          {type(line2, line1.length)}
        </div>
      ) : null}
    </>
  );
};

export const LockedOn = LockedOnBase as React.FC<LockedOnProps> & EffectStatics<LockedOnProps>;
LockedOn.cameraMod = cameraMod;
