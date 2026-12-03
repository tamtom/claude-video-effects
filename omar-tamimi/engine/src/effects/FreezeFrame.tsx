import React from "react";
import {
  AbsoluteFill,
  interpolate,
  Sequence,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { EffectStatics, ModInfo, PersonMod, useClip, useLayer } from "./LayeredClip";
import { accent, palette, radii, textStyleFor } from "./theme";
import { fontNames } from "./theme";
import { StartAt, startToFrames, Time, timeToFrames } from "./time";
import { pathOf } from "./tracks";


// freeze-frame:
// 1. The frame freezes and the whole picture washes out to pale grey (WASH_S).
// 2. The room stays frozen in black and white, darker. The person comes back in
//    full colour inside a thin white outline, in the same place (no tilt).
// 3. A name tag pops in on the chest: an orange box with the name and a small
//    dark label under it. The sound plays on.
export type FreezeFrameProps = {
  readonly start: StartAt;
  readonly duration: Time;
  // The name tag. No name = no tag.
  readonly name?: string;
  // A short line under the name (mono, upper case for Latin).
  readonly title?: string;
  // Seconds after the start when the name tag pops in. Default: right after the wash.
  readonly tagDelay?: number;
  // How far below the chin the tag sits, as a part of the face width. Default 0.3.
  readonly tagDrop?: number;
  // The font size of the title in px. Default 22 (Latin) or 26 (Arabic).
  readonly titleSize?: number;
  // The lowest top of the tag in px. Default 1200 (inside the content box of tokens.json).
  readonly tagMaxY?: number;
  // The white outline in px. Default 8.
  readonly outlineWidth?: number;
  // "matte" (default): the line follows the matte alpha. "path": a filled
  // sticker shape from outline.json behind the person (wider, but it shows
  // white in gaps where the outline and the matte differ, for example a chair).
  readonly outlineFrom?: "matte" | "path";
  readonly outlineColor?: string;
  // An optional sticker pop. Default 1 and 0 degrees (the reference does not move).
  readonly scale?: number;
  readonly tilt?: number;
  // 0 to 1. The room goes black and white and darker. Default 1.
  readonly dim?: number;
  // A white flash when the frame freezes. Default true.
  readonly flash?: boolean;
  // The side of the name tag. Default "auto" (the side with more space).
  readonly tagSide?: "auto" | "left" | "right";
};

const OUT_S = 0.22;
// The pale grey wash at the start, then the person fades back to colour.
const WASH_S = 0.35;
const WASH_FADE_S = 0.2;

// 1 during the wash, then 0.
const washAt = (local: number, fps: number) =>
  interpolate(local, [0, Math.round(WASH_S * fps), Math.round((WASH_S + WASH_FADE_S) * fps)], [1, 1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

const timing = (props: FreezeFrameProps, fps: number, info: ModInfo["state"]) => ({
  from: startToFrames(props.start, fps, info.startContext),
  len: timeToFrames(props.duration, fps),
});

// The pop of the sticker: 0 → 1 at the start, 1 → 0 at the end.
const popAt = (local: number, len: number, fps: number) => {
  const inP = spring({ frame: local, fps, config: { damping: 11, stiffness: 160, mass: 0.6 } });
  const outF = Math.round(OUT_S * fps);
  const outP = interpolate(local, [len - outF, len], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return inP * outP;
};

const personMod = (props: FreezeFrameProps, info: ModInfo): PersonMod | null => {
  const { from, len } = timing(props, info.fps, info.state);
  const local = info.frame - from;
  if (local < 0 || local >= len) return null;
  const pop = popAt(local, len, info.fps);
  // The picture is frozen: use the head of the frozen frame.
  const head = info.state.headAtClipFrame(from);
  const w = washAt(local, info.fps);
  const filters: string[] = [];
  if (w > 0.001) {
    filters.push(`grayscale(${w.toFixed(3)}) brightness(${(1 + 0.2 * w).toFixed(3)}) contrast(${(1 - 0.25 * w).toFixed(3)})`);
  }
  if ((props.outlineFrom ?? "matte") === "matte") {
    // A white line that follows the matte alpha exactly: 4 hard drop shadows.
    const ow = (props.outlineWidth ?? 8) * info.state.videoScale * Math.min(1, pop * 1.4);
    const c = props.outlineColor ?? "#FFFFFF";
    if (ow > 0.05) {
      const o = ow.toFixed(2);
      filters.push(
        `drop-shadow(${o}px 0 0 ${c}) drop-shadow(-${o}px 0 0 ${c}) drop-shadow(0 ${o}px 0 ${c}) drop-shadow(0 -${o}px 0 ${c})`,
      );
    }
  }
  return {
    freezeAt: from,
    style: {
      ...stickerTransform(props, pop, head),
      filter: filters.length ? filters.join(" ") : undefined,
    },
  };
};

// The pop: a small scale and tilt around the chest. The person and the white
// sticker shape use the same transform.
const stickerTransform = (
  props: FreezeFrameProps,
  pop: number,
  head: { x: number; y: number; h: number },
): React.CSSProperties => {
  const s = 1 + ((props.scale ?? 1) - 1) * pop;
  const r = (props.tilt ?? 0) * pop;
  return {
    transformOrigin: `${head.x}px ${head.y + head.h * 2}px`,
    transform: `scale(${s.toFixed(4)}) rotate(${r.toFixed(2)}deg)`,
  };
};

const FreezeFrameBase: React.FC<FreezeFrameProps> = (props) => {
  const { fps } = useVideoConfig();
  const { startContext } = useClip();
  return (
    <Sequence
      name="freeze-frame"
      from={startToFrames(props.start, fps, startContext)}
      durationInFrames={timeToFrames(props.duration, fps)}
      layout="none"
    >
      <FreezeFrameInner {...props} />
    </Sequence>
  );
};

const FreezeFrameInner: React.FC<FreezeFrameProps> = (props) => {
  const {
    name,
    title,
    outlineWidth = 8,
    outlineColor = "#FFFFFF",
    dim = 1,
    flash = true,
    tagSide = "auto",
    tagDelay = WASH_S + 0.05,
    tagDrop = 0.3,
    titleSize,
    tagMaxY = 1200,
  } = props;
  const frame = useCurrentFrame();
  const { fps, durationInFrames, width, height } = useVideoConfig();
  const layer = useLayer();
  const state = useClip();
  const { from } = timing(props, fps, state);
  const pop = popAt(frame, durationInFrames, fps);
  const wash = washAt(frame, fps);

  if (layer === "room") {
    // Black and white. Pale during the wash, then darker.
    const bright = 1 + 0.2 * wash - 0.45 * dim * pop * (1 - wash);
    return (
      <AbsoluteFill
        style={{
          backdropFilter: `grayscale(${(dim * pop).toFixed(3)}) brightness(${bright.toFixed(3)}) contrast(${(1 - 0.25 * wash).toFixed(3)})`,
        }}
      />
    );
  }

  if (layer === "behind" && props.outlineFrom === "path") {
    // The white sticker: the outline of the frozen frame, filled, with a wide
    // round stroke. It sits right behind the person, so the white shows only
    // around the body. (An SVG dilate filter gives the same look, but it is
    // about 8 s a frame.)
    const head = state.headAtClipFrame(from);
    const pts = state.outlineAtClipFrame(from);
    if (!pts) return null;
    const ow = outlineWidth * state.videoScale * Math.min(1, pop * 1.4);
    return (
      <svg
        width={width}
        height={height}
        style={{
          position: "absolute",
          inset: 0,
          overflow: "visible",
          ...stickerTransform(props, pop, head),
          filter: `drop-shadow(0 ${(4 * pop).toFixed(1)}px ${(10 * pop).toFixed(1)}px rgba(0,0,0,${(0.35 * pop).toFixed(2)}))`,
        }}
      >
        <path
          d={pathOf(pts)}
          fill={outlineColor}
          stroke={outlineColor}
          strokeWidth={ow * 2}
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (layer !== "hud") return null;

  const nodes: React.ReactNode[] = [];
  if (flash) {
    const f = interpolate(frame, [0, 5], [0.85, 0], { extrapolateRight: "clamp" });
    if (f > 0) nodes.push(<AbsoluteFill key="flash" style={{ backgroundColor: "#FFFFFF", opacity: f }} />);
  }
  if (wash > 0.001) {
    // A light white haze over the whole frame during the wash.
    nodes.push(<AbsoluteFill key="wash" style={{ backgroundColor: "#FFFFFF", opacity: 0.28 * wash }} />);
  }
  if (name) {
    // The tag sits on the chest, beside the centre line, after the wash.
    // Use the face track (chin) when the clip has one. The head track comes from
    // the silhouette, and a raised arm moves it.
    const head = state.headAtClipFrame(from);
    const face = state.faceAtClipFrame(from);
    const [hx, chinY] = face
      ? state.toScreen([face.x, face.points.chin[1]])
      : state.toScreen([head.x, head.y + head.h * 0.5]);
    const hw = (face ? face.w : head.w) * state.camera.scale;
    const side = tagSide === "auto" ? (hx < width / 2 ? "right" : "left") : tagSide;
    const enter = spring({
      frame: frame - Math.round(tagDelay * fps),
      fps,
      config: { damping: 12, stiffness: 180, mass: 0.6 },
    });
    const t = textStyleFor(name);
    const tt = title ? textStyleFor(title) : null;
    // On the upper chest, a little below the chin and to one side.
    const y = Math.min(tagMaxY, Math.max(184, chinY + hw * tagDrop));
    const cx = Math.min(width - 140 - 170, Math.max(140 + 170, side === "right" ? hx + hw * 0.6 : hx - hw * 0.6));
    nodes.push(
      <div
        key="tag"
        style={{
          position: "absolute",
          top: y,
          left: cx,
          translate: "-50% 0",
          scale: String(0.6 + 0.4 * enter),
          opacity: Math.min(1, enter * 1.5) * pop,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 8,
        }}
      >
        <div
          dir={t.dir}
          lang={t.lang}
          style={{
            ...t.style,
            color: "#FFFFFF",
            fontSize: 58,
            lineHeight: 1.15,
            padding: "10px 26px 12px",
            borderRadius: radii.md,
            background: accent.glow,
            boxShadow: "0 14px 30px -10px rgba(0,0,0,0.6)",
            whiteSpace: "nowrap",
          }}
        >
          {name}
        </div>
        {title && tt ? (
          <div
            dir={tt.dir}
            lang={tt.lang}
            style={{
              ...(tt.dir === "rtl"
                ? { ...tt.style, fontWeight: 500, fontSize: titleSize ?? 26 }
                : {
                    fontFamily: `${fontNames.mono}, ui-monospace, monospace`,
                    fontWeight: 500,
                    fontSize: titleSize ?? 22,
                    letterSpacing: "0.1em",
                    textTransform: "uppercase" as const,
                  }),
              color: palette.ink,
              padding: "4px 12px",
              borderRadius: 6,
              background: "rgba(17,17,20,0.9)",
              whiteSpace: "nowrap",
            }}
          >
            {title}
          </div>
        ) : null}
      </div>,
    );
  }
  return <>{nodes}</>;
};

export const FreezeFrame = FreezeFrameBase as React.FC<FreezeFrameProps> & EffectStatics<FreezeFrameProps>;
FreezeFrame.personMod = personMod;
