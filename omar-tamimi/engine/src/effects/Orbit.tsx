import { Video } from "@remotion/media";
import React from "react";
import {
  Easing,
  Img,
  interpolate,
  Sequence,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { useClip, useHeadState, useLayer } from "./LayeredClip";
import {
  accent,
  accentGlow,
  bezier,
  latinDisplay,
  mixedTextParts,
  motion,
  palette,
  radii,
  textStyleFor,
} from "./theme";
import { StartAt, startToFrames, Time, timeToFrames } from "./time";

// A path in public/, or an http URL.
export type OrbitItem =
  | { type: "video"; src: string; trimBeforeSeconds?: number }
  | { type: "image"; src: string }
  | { type: "text"; text: string; accent?: boolean };

export type OrbitProps = {
  readonly items: OrbitItem[];
  readonly start: StartAt;
  readonly duration: Time;
  // "cards": vertical Reel cards. "words": the text items float as bare words.
  readonly variant?: "cards" | "words";
  // The number of items on the ring. The items repeat to fill it. Default: items.length.
  readonly count?: number;
  // The radius of the ring in px.
  readonly radius?: number;
  // Degrees for each second. A negative value turns the other way.
  readonly speed?: number;
  // The tilt of the ring in degrees. The far side goes up and behind the
  // person. The near side goes down and in front of the person.
  // Default: 22 for cards, 12 for words.
  readonly tilt?: number;
  // The angle of the first item in degrees. 90 is the front centre.
  readonly startAngle?: number;
  // The centre of the ring: head centre + anchorY × head height.
  // Default: 0.8 for cards (the upper chest), 0.2 for words (the chin).
  readonly anchorY?: number;
  // The card width in px at the side of the ring. Cards are 9:16. Default 210.
  readonly cardWidth?: number;
  // Cards only: the white stroke around each card, like a printed card. Default 6 px. 0 = no stroke.
  readonly strokeWidth?: number;
  readonly strokeColor?: string;
  // The font size in px for the "words" variant.
  readonly wordSize?: number;
  // The ring follows the head. If false, it stays at the first head position.
  readonly followHead?: boolean;
  // Cards only: the scale of a card at the front and at the back of
  // the ring. Default 1.12 and 0.62. The near cards stay small, so the body stays visible.
  readonly nearScale?: number;
  readonly farScale?: number;
  // Cards only: the blur in px of the card at the back. Default 3.
  readonly farBlur?: number;
  // Cards only: each card sits a little higher or lower on the ring, so the
  // cards float as a cloud. A fraction of the radius. Default 0.16. 0 = a flat ring.
  readonly heightSpread?: number;
};

export const Orbit: React.FC<OrbitProps> = (props) => {
  const { fps } = useVideoConfig();
  const { startContext } = useClip();
  return (
    <Sequence
      name={`orbit (${props.variant ?? "cards"})`}
      from={startToFrames(props.start, fps, startContext)}
      durationInFrames={timeToFrames(props.duration, fps)}
      layout="none"
    >
      <OrbitInner {...props} />
    </Sequence>
  );
};

const PERSPECTIVE = 1500;
// Near the sides of the ring an item draws in both layers and the front copy
// fades in. Then an item does not "pop" in front of the person.
const BAND = 0.22;

const smoothstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const resolveSrc = (src: string) =>
  /^(https?:|blob:|data:)/.test(src) ? src : staticFile(src);

type Placed = {
  key: number;
  item: OrbitItem;
  x: number;
  y: number;
  depth: number; // -1 (far) to 1 (near)
  scale: number;
  cos: number;
  opacity: number;
  wobble: number;
};

// A fixed number from -1 to 1 for each card index.
const hash = (i: number) => {
  const x = Math.sin(i * 12.9898 + 4.1414) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
};

const OrbitInner: React.FC<OrbitProps> = ({
  items,
  variant = "cards",
  count,
  radius = 520,
  speed,
  tilt,
  startAngle = 90,
  anchorY,
  cardWidth = 210,
  strokeWidth = 6,
  strokeColor = "#FFFFFF",
  wordSize = 92,
  followHead = true,
  nearScale = 1.12,
  farScale = 0.62,
  farBlur = 3,
  heightSpread = 0.16,
}) => {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const layer = useLayer();
  const { head, clipFrame, headAtClipFrame } = useHeadState();
  const cards = variant === "cards";
  // Cards drift slowly. Words turn faster.
  const degPerSecond = speed ?? (cards ? 16 : 28);
  const n = Math.max(1, count ?? items.length);
  const ay = anchorY ?? (variant === "cards" ? 0.8 : 0.2);
  const tiltDeg = tilt ?? (variant === "cards" ? 22 : 12);

  // followHead=false: the ring stays where the head was on the first frame.
  const ringHead = followHead ? head : headAtClipFrame(clipFrame - frame);
  const cx = ringHead.x;
  const cy = ringHead.y + ay * ringHead.h;

  const tiltRad = (tiltDeg * Math.PI) / 180;
  const stagger = Math.max(1, Math.round((0.35 * fps) / n));
  const exitFrames = Math.round(0.45 * fps);
  const exit = interpolate(
    frame,
    [durationInFrames - exitFrames, durationInFrames],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: Easing.bezier(...bezier("accelerate")),
    },
  );

  const placed: Placed[] = [];
  for (let i = 0; i < n; i++) {
    const enter = spring({
      frame: frame - i * stagger,
      fps,
      config: motion.springs.cardIn,
      durationInFrames: Math.round(0.8 * fps),
    });
    if (enter <= 0.001) continue;
    // The items swirl in: they start on a smaller ring, a little behind their place.
    const angle =
      ((startAngle + (360 / n) * i + (degPerSecond * frame) / fps - (1 - enter) * 70) *
        Math.PI) /
      180;
    // The ring starts at 0.8 of its radius, so a card does not cross the face on its way in.
    const r = radius * (0.8 + 0.2 * enter) * (1 + 0.5 * exit);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const d = r * sin;
    const depthScale = cards
      ? farScale + (nearScale - farScale) * ((sin + 1) / 2)
      : PERSPECTIVE / (PERSPECTIVE - d);
    const lift = cards ? hash(i) * heightSpread * radius : 0;
    placed.push({
      key: i,
      item: items[i % items.length],
      x: cx + r * cos,
      y: cy + d * Math.sin(tiltRad) + lift,
      depth: sin,
      scale: depthScale * (0.6 + 0.4 * enter),
      cos,
      opacity: Math.min(1, enter * 1.6) * (1 - exit),
      wobble: Math.sin((frame / fps) * 1.3 + i * 1.7),
    });
  }

  if (layer !== "behind" && layer !== "front") return null;
  const visible = placed
    .map((p) => {
      if (layer === "behind") return p.depth < BAND ? { p, o: 1 } : null;
      if (p.depth <= -BAND) return null;
      return { p, o: smoothstep(-BAND, BAND, p.depth) };
    })
    .filter((v): v is { p: Placed; o: number } => v !== null)
    .sort((a, b) => a.p.depth - b.p.depth);

  return (
    <>
      {visible.map(({ p, o }) =>
        variant === "cards" ? (
          <OrbitCard
            key={p.key}
            p={p}
            layerOpacity={o}
            width={cardWidth}
            maxBlur={farBlur}
            stroke={strokeWidth}
            strokeColor={strokeColor}
          />
        ) : (
          <OrbitWord key={p.key} p={p} layerOpacity={o} size={wordSize} />
        ),
      )}
    </>
  );
};

// Items on the far side are a little darker and softer, for depth.
const depthFilter = (depth: number, maxBlur = 1.6) => {
  const b = interpolate(depth, [-1, 0], [0.7, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const blur = interpolate(depth, [-1, -0.1], [maxBlur, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return `brightness(${b.toFixed(3)})${blur > 0.05 ? ` blur(${blur.toFixed(2)}px)` : ""}`;
};

const OrbitCard: React.FC<{
  p: Placed;
  layerOpacity: number;
  width: number;
  maxBlur: number;
  stroke: number;
  strokeColor: string;
}> = ({ p, layerOpacity, width, maxBlur, stroke, strokeColor }) => {
  const { fps } = useVideoConfig();
  const height = (width * 16) / 9;
  const { item } = p;
  return (
    <div
      style={{
        position: "absolute",
        left: p.x - width / 2,
        top: p.y - height / 2,
        width,
        height,
        scale: String(p.scale),
        transform: `perspective(1200px) rotateY(${(-p.cos * 24).toFixed(2)}deg) rotateZ(${(p.wobble * 3).toFixed(2)}deg)`,
        opacity: p.opacity * layerOpacity,
        filter: depthFilter(p.depth, maxBlur),
        borderRadius: radii.md,
        overflow: "hidden",
        backgroundColor: palette.surface1,
        // The white stroke is a border, so the media sits inside it like a printed card.
        border: stroke > 0 ? `${stroke}px solid ${strokeColor}` : undefined,
        boxSizing: "border-box",
        boxShadow: "0 24px 50px -14px rgba(0,0,0,0.6), 0 8px 18px rgba(0,0,0,0.28)",
      }}
    >
      {item.type === "video" ? (
        <Video
          src={resolveSrc(item.src)}
          muted
          loop
          trimBefore={
            item.trimBeforeSeconds ? Math.round(item.trimBeforeSeconds * fps) : undefined
          }
          objectFit="cover"
          style={{ width: "100%", height: "100%" }}
          showInTimeline={false}
        />
      ) : item.type === "image" ? (
        <Img
          src={resolveSrc(item.src)}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : (
        <TextCardFace text={item.text} accentColor={item.accent ?? false} width={width} />
      )}
    </div>
  );
};

const TextCardFace: React.FC<{ text: string; accentColor: boolean; width: number }> = ({
  text,
  accentColor,
  width,
}) => {
  const t = textStyleFor(text);
  return (
    <div
      dir={t.dir}
      lang={t.lang}
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        textAlign: "center",
        padding: width * 0.1,
        boxSizing: "border-box",
        background: `linear-gradient(180deg, ${palette.surface2}, ${palette.obsidian})`,
        color: accentColor ? accent.primary : palette.ink,
        fontSize: width * 0.2,
        lineHeight: 1.15,
        textShadow: accentColor ? accentGlow : undefined,
        borderTop: `6px solid ${accent.primary}`,
        ...t.style,
      }}
    >
      <div>
        <MixedText text={text} />
      </div>
    </div>
  );
};

// Latin words inside Arabic text use Inter in <bdi>. «الـ» stays with the next word.
const MixedText: React.FC<{ text: string }> = ({ text }) => {
  const parts = mixedTextParts(text);
  const out: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    const node = (k: number, part = p) =>
      part.latin ? (
        <bdi key={k} style={{ ...latinDisplay, marginInline: "0.08em" }}>
          {part.text}
        </bdi>
      ) : (
        <span key={k}>{part.text}</span>
      );
    if (p.glue && i + 1 < parts.length) {
      out.push(
        <span key={i} style={{ whiteSpace: "nowrap" }}>
          {node(0)}
          {node(1, parts[i + 1])}
        </span>,
        " ",
      );
      i++;
    } else {
      out.push(node(i), " ");
    }
  }
  return <>{out}</>;
};

const OrbitWord: React.FC<{ p: Placed; layerOpacity: number; size: number }> = ({
  p,
  layerOpacity,
  size,
}) => {
  if (p.item.type !== "text") return null;
  const t = textStyleFor(p.item.text);
  const accentColor = p.item.accent ?? false;
  return (
    <div
      dir={t.dir}
      lang={t.lang}
      style={{
        position: "absolute",
        left: p.x,
        top: p.y,
        translate: "-50% -50%",
        scale: String(p.scale),
        transform: `perspective(900px) rotateY(${(-p.cos * 55).toFixed(2)}deg)`,
        opacity: p.opacity * layerOpacity,
        filter: depthFilter(p.depth),
        whiteSpace: "nowrap",
        fontSize: size,
        lineHeight: 1,
        color: accentColor ? accent.primary : palette.ink,
        textShadow: accentColor
          ? accentGlow
          : "0 3px 0 rgba(0,0,0,0.35), 0 10px 30px rgba(0,0,0,0.45)",
        ...t.style,
      }}
    >
      {p.item.text}
    </div>
  );
};
