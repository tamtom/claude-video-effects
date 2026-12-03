import { Video } from "@remotion/media";
import React, { useEffect, useState } from "react";
import {
  AbsoluteFill,
  Easing,
  Img,
  interpolate,
  Sequence,
  staticFile,
  useDelayRender,
} from "remotion";
import { accent } from "./theme";
import { StartAt, StartContext, startToFrames, Time, timeToFrames } from "./time";
import type { SceneFile } from "./tracks";

// change-background: the room changes to an image or a video. The person stays
// in front of it. Give it to <LayeredClip background={…}>.
export type BackgroundSpec = {
  // An image or a video in public/ (or an http URL).
  readonly src: string;
  // Default: from the file extension.
  readonly type?: "image" | "video";
  // When the new room comes in. Default 0 (from the first frame).
  readonly start?: StartAt;
  // How long it stays. Default: to the end of the clip. At the end, the same
  // transition plays in reverse and the real room comes back.
  readonly duration?: Time;
  // "wipe" (a line moves across, with an amber glow), "dissolve", or "cut".
  readonly transition?: "wipe" | "dissolve" | "cut";
  // Seconds. Default 0.6.
  readonly transitionDuration?: number;
  // The direction of the wipe. Default "up" (from the bottom to the top).
  readonly direction?: "up" | "down" | "left" | "right";
  // 0 to 1. How much the colour and the light of the person move toward the
  // new room. Default 0.6. 0 = no change.
  readonly match?: number;
  // The mean colour of the new room. Images: found automatically. Videos: give it here,
  // or there is no colour match.
  readonly matchColor?: string;
  // 0 to 1. The colour of the new room bleeds into the edges of the person. Default 0.5.
  readonly lightWrap?: number;
  // A slow push-in of the new room (1 = none). Default 1.06 over the duration.
  readonly pushIn?: number;
  readonly trimBeforeSeconds?: number;
};

const resolveSrc = (src: string) =>
  /^(https?:|blob:|data:)/.test(src) ? src : staticFile(src);

const isVideo = (b: BackgroundSpec) =>
  b.type ? b.type === "video" : /\.(mp4|webm|mov|m4v)$/i.test(b.src);

const hexToRgb = (hex: string): [number, number, number] => {
  const h = hex.replace("#", "");
  const v = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  return [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16)) as [number, number, number];
};

const rgbToHex = (c: number[]) =>
  "#" + c.map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("");

// The mean colour of each image background. The render waits for it.
export const useBackgroundColors = (specs: BackgroundSpec[]) => {
  const key = specs.map((b) => `${b.src}|${b.matchColor ?? ""}`).join(",");
  const [colors, setColors] = useState<Record<string, string>>({});
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() =>
    specs.some((b) => !b.matchColor && !isVideo(b))
      ? delayRender("Reading the background colours")
      : null,
  );
  useEffect(() => {
    if (handle === null) return;
    const todo = specs.filter((b) => !b.matchColor && !isVideo(b));
    Promise.all(
      todo.map(
        (b) =>
          new Promise<[string, string]>((ok, fail) => {
            const img = new Image();
            img.crossOrigin = "anonymous";
            img.onload = () => {
              const c = document.createElement("canvas");
              c.width = 24;
              c.height = 24;
              const ctx = c.getContext("2d");
              if (!ctx) return fail(new Error("No 2D canvas"));
              ctx.drawImage(img, 0, 0, 24, 24);
              const d = ctx.getImageData(0, 0, 24, 24).data;
              const sum = [0, 0, 0];
              for (let i = 0; i < d.length; i += 4) {
                sum[0] += d[i];
                sum[1] += d[i + 1];
                sum[2] += d[i + 2];
              }
              ok([b.src, rgbToHex(sum.map((s) => s / (d.length / 4)))]);
            };
            img.onerror = () => fail(new Error(`Cannot load the background ${b.src}`));
            img.src = resolveSrc(b.src);
          }),
      ),
    )
      .then((pairs) => {
        setColors(Object.fromEntries(pairs));
        continueRender(handle);
      })
      .catch((err) => cancelRender(err));
    // The key holds the list of sources.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, handle, continueRender, cancelRender]);
  return colors;
};

type Timing = { from: number; to: number; tf: number };

const timingOf = (b: BackgroundSpec, fps: number, total: number, ctx: StartContext): Timing => {
  const from = startToFrames(b.start ?? 0, fps, ctx);
  const to = b.duration === undefined ? Infinity : from + timeToFrames(b.duration, fps);
  const tf = b.transition === "cut" ? 0 : Math.max(1, Math.round((b.transitionDuration ?? 0.6) * fps));
  return { from, to: Math.min(to, total + tf + 1), tf };
};

// 0 = the real room, 1 = the new room. It rises at the start and falls at the end.
const progressOf = (t: Timing, frame: number) => {
  if (frame < t.from) return 0;
  if (t.tf === 0) return frame < t.to ? 1 : 0;
  const ease = Easing.bezier(0.65, 0, 0.35, 1);
  const inP = interpolate(frame, [t.from, t.from + t.tf], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: ease,
  });
  const outP =
    t.to === Infinity
      ? 1
      : interpolate(frame, [t.to - t.tf, t.to], [1, 0], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
          easing: ease,
        });
  return Math.min(inP, outP);
};

export type BackgroundState = {
  spec: BackgroundSpec;
  timing: Timing;
  progress: number;
};

export const backgroundStates = (
  specs: BackgroundSpec[],
  frame: number,
  fps: number,
  total: number,
  ctx: StartContext,
): BackgroundState[] =>
  specs.map((spec) => {
    const timing = timingOf(spec, fps, total, ctx);
    return { spec, timing, progress: progressOf(timing, frame) };
  });

// The colour and light match of the person, from the visible backgrounds.
export type PersonMatch = {
  // Per-channel gains (1 = no change).
  gains: [number, number, number];
  // The colour for the light wrap, and its strength (0 to 1).
  wrapColor: string;
  wrap: number;
};

export const personMatch = (
  states: BackgroundState[],
  colors: Record<string, string>,
  scene: SceneFile | null,
): PersonMatch | null => {
  // The top-most visible background with a known colour.
  const top = [...states].reverse().find((s) => s.progress > 0.001);
  if (!top || !scene) return null;
  const hex = top.spec.matchColor ?? colors[top.spec.src];
  if (!hex) return null;
  const t = hexToRgb(hex);
  const r = scene.roomRgb;
  const lum = (c: number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2] + 8;
  const lt = lum(t);
  const lr = lum(r);
  // Brightness: half of the difference in light, in a safe range.
  const bright = Math.max(0.8, Math.min(1.3, Math.sqrt(lt / lr)));
  const amount = (top.spec.match ?? 0.6) * top.progress;
  const gains = [0, 1, 2].map((i) => {
    const chroma = (t[i] + 8) / lt / ((r[i] + 8) / lr);
    const g = bright * Math.max(0.75, Math.min(1.3, Math.sqrt(chroma)));
    return 1 + (g - 1) * amount;
  }) as [number, number, number];
  return { gains, wrapColor: hex, wrap: (top.spec.lightWrap ?? 0.5) * top.progress };
};

// The SVG filter for the person: a harder alpha curve (the faint halo of the
// matte goes away), the colour gains, and the light wrap (the colour of the
// room on the inner edge). A 1 px feMorphology erode looked the same, but it
// made the render 4 times slower.
export const PersonMatchFilter: React.FC<{ id: string; match: PersonMatch; scale: number }> = ({
  id,
  match,
  scale,
}) => {
  const [r, g, b] = match.gains;
  const wrapPx = 14 * scale;
  return (
    <svg width={0} height={0} style={{ position: "absolute" }} aria-hidden>
      <defs>
        <filter id={id} x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feComponentTransfer in="SourceGraphic" result="tight">
            <feFuncA type="linear" slope={1.35} intercept={-0.3} />
          </feComponentTransfer>
          <feColorMatrix
            in="tight"
            type="matrix"
            values={`${r} 0 0 0 0  0 ${g} 0 0 0  0 0 ${b} 0 0  0 0 0 1 0`}
            result="graded"
          />
          <feGaussianBlur in="tight" stdDeviation={wrapPx} result="soft" />
          <feComposite in="tight" in2="soft" operator="arithmetic" k1={-1} k2={1} k3={0} k4={0} result="rim" />
          <feFlood floodColor={match.wrapColor} floodOpacity={Math.min(1, match.wrap * 1.4)} />
          <feComposite in2="rim" operator="in" result="wrap" />
          <feMerge>
            <feMergeNode in="graded" />
            <feMergeNode in="wrap" />
          </feMerge>
        </filter>
      </defs>
    </svg>
  );
};

// The new rooms, over the original frame and under everything else.
export const BackgroundLayers: React.FC<{
  states: BackgroundState[];
  frame: number;
  fps: number;
  width: number;
  height: number;
}> = ({ states, frame, fps, width, height }) => {
  return (
    <>
      {states.map(({ spec, timing, progress }, i) => {
        if (progress <= 0.0001) return null;
        const transition = spec.transition ?? "wipe";
        const dir = spec.direction ?? "up";
        const p = progress;
        let clipPath: string | undefined;
        let opacity = 1;
        let line: React.CSSProperties | null = null;
        if (transition === "dissolve") {
          opacity = p;
        } else if (transition === "wipe" && p < 1) {
          const cut = (1 - p) * 100;
          clipPath =
            dir === "up"
              ? `inset(${cut}% 0 0 0)`
              : dir === "down"
                ? `inset(0 0 ${cut}% 0)`
                : dir === "left"
                  ? `inset(0 0 0 ${cut}%)`
                  : `inset(0 ${cut}% 0 0)`;
          const edge = dir === "up" || dir === "down" ? height : width;
          const pos = dir === "up" || dir === "left" ? (1 - p) * edge : p * edge;
          const glow = `0 0 24px 6px ${accent.primary}, 0 0 80px 20px ${accent.glow}88`;
          line =
            dir === "up" || dir === "down"
              ? { left: 0, right: 0, top: pos - 2, height: 4, boxShadow: glow }
              : { top: 0, bottom: 0, left: pos - 2, width: 4, boxShadow: glow };
        }
        const local = frame - timing.from;
        const span = timing.to === Infinity ? 10 * fps : timing.to - timing.from;
        const push = interpolate(local, [0, span], [1, spec.pushIn ?? 1.06], {
          extrapolateLeft: "clamp",
          extrapolateRight: "clamp",
        });
        const media: React.CSSProperties = {
          width: "100%",
          height: "100%",
          objectFit: "cover",
          scale: String(push),
        };
        return (
          <React.Fragment key={i}>
            <AbsoluteFill style={{ clipPath, opacity, overflow: "hidden" }}>
              {isVideo(spec) ? (
                <Sequence from={timing.from} layout="none" showInTimeline={false}>
                <Video
                  src={resolveSrc(spec.src)}
                  muted
                  loop
                  trimBefore={
                    spec.trimBeforeSeconds ? Math.round(spec.trimBeforeSeconds * fps) : undefined
                  }
                  objectFit="cover"
                  style={media}
                  showInTimeline={false}
                />
                </Sequence>
              ) : (
                <Img src={resolveSrc(spec.src)} style={media} />
              )}
            </AbsoluteFill>
            {line ? (
              <div style={{ position: "absolute", background: "#FFF7E6", ...line }} />
            ) : null}
          </React.Fragment>
        );
      })}
    </>
  );
};
