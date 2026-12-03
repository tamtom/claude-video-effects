import { fitText } from "@remotion/layout-utils";
import React from "react";
import {
  Easing,
  interpolate,
  Sequence,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { Layer, useClip, useHead, useLayer } from "./LayeredClip";
import { accent, accentGlow, bezier, canvas, motion, palette, textStyleFor } from "./theme";
import { StartAt, startToFrames, Time, timeToFrames } from "./time";
import { useFontsReady } from "./use-fonts-ready";

export type TextBehindEntry = "rise" | "pop" | "wipe";

export type TextBehindProps = {
  // One huge word or number. Arabic and English both work.
  readonly text: string;
  readonly start: StartAt;
  readonly duration: Time;
  // "behind" (default) puts the text between the room and the person.
  readonly layer?: Layer;
  readonly entry?: TextBehindEntry;
  // Use the accent colour (amber) with its glow.
  readonly accentColor?: boolean;
  readonly color?: string;
  // The font size in px. By default the text fills maxWidth, up to maxFontSize
  // (default 420 for Latin, 560 for Arabic).
  readonly fontSize?: number;
  readonly maxWidth?: number;
  readonly maxFontSize?: number;
  // The vertical centre of the text: head.top + anchorY × head.h.
  // 0 is the top of the hair, 0.5 is the middle of the head.
  // Default: 0.3 for Latin, -0.05 for Arabic (higher, so the word stays readable).
  readonly anchorY?: number;
  // Keep the top of the text below the Instagram header (tokens.canvas.safeZones).
  readonly clampToSafeZone?: boolean;
  // Follow the head left and right. Default: centred on the canvas.
  readonly followHeadX?: boolean;
};

export const TextBehind: React.FC<TextBehindProps> = (props) => {
  const { fps } = useVideoConfig();
  const layer = useLayer();
  const { startContext } = useClip();
  if ((props.layer ?? "behind") !== layer) return null;
  return (
    <Sequence
      name={`text-behind «${props.text}»`}
      from={startToFrames(props.start, fps, startContext)}
      durationInFrames={timeToFrames(props.duration, fps)}
      layout="none"
    >
      <TextBehindInner {...props} />
    </Sequence>
  );
};

const TextBehindInner: React.FC<TextBehindProps> = ({
  text,
  entry = "rise",
  accentColor = false,
  color,
  fontSize,
  maxWidth = 980,
  maxFontSize,
  anchorY,
  clampToSafeZone = true,
  followHeadX = false,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, durationInFrames } = useVideoConfig();
  const head = useHead();
  const ready = useFontsReady();
  const t = textStyleFor(text);
  // Arabic letters look smaller than Latin capitals at the same size, and the
  // head hides their joined middle. So Arabic is bigger and sits higher.
  const rtl = t.dir === "rtl";
  const maxSize = maxFontSize ?? (rtl ? 560 : 420);
  const anchor = anchorY ?? (rtl ? -0.05 : 0.3);

  const size =
    fontSize ??
    (ready
      ? Math.min(
          maxSize,
          fitText({
            text,
            withinWidth: maxWidth,
            fontFamily: t.style.fontFamily,
            fontWeight: t.style.fontWeight,
            letterSpacing: String(t.style.letterSpacing),
          }).fontSize,
        )
      : maxSize);

  let cy = head.top + anchor * head.h;
  // Keep the top of the letters below the Instagram header. Arabic glyphs
  // (with the hamza) reach about 0.45 × size above the centre.
  if (clampToSafeZone) cy = Math.max(cy, canvas.safeZones.topPx + size * (rtl ? 0.45 : 0.55));
  const cx = followHeadX ? head.x : width / 2;

  const inFrames = Math.round(0.55 * fps);
  const outFrames = Math.round(0.3 * fps);
  const enter = interpolate(frame, [0, inFrames], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.bezier(...bezier("decelerate")),
  });
  const exit = interpolate(
    frame,
    [durationInFrames - outFrames, durationInFrames],
    [0, 1],
    {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
      easing: Easing.bezier(...bezier("accelerate")),
    },
  );
  const pop = spring({ frame, fps, config: motion.springs.badgePop });
  // A slow push-in while the word holds, so it never looks frozen.
  const drift = interpolate(frame, [0, durationInFrames], [1, 1.05]);

  let translateY = 0;
  let scale = drift;
  let blur = 0;
  let opacity = 1;
  let clipPath: string | undefined;
  if (entry === "rise") {
    translateY = (1 - enter) * size * 0.35;
    scale *= 1.1 - 0.1 * enter;
    blur = (1 - enter) * 24;
    opacity = enter;
  } else if (entry === "pop") {
    scale *= 0.4 + 0.6 * pop;
    opacity = Math.min(1, pop * 2);
  } else {
    clipPath = `inset(${(1 - enter) * 100}% 0 0 0)`;
    translateY = (1 - enter) * size * 0.25;
  }
  translateY -= exit * size * 0.2;
  blur += exit * 18;
  opacity *= 1 - exit;

  const fill = color ?? (accentColor ? accent.primary : palette.ink);

  return (
    <div
      dir={t.dir}
      lang={t.lang}
      style={{
        position: "absolute",
        left: cx,
        top: cy,
        translate: `-50% calc(-50% + ${translateY}px)`,
        scale: String(scale),
        filter: blur > 0.05 ? `blur(${blur}px)` : undefined,
        opacity,
        clipPath,
        whiteSpace: "nowrap",
        fontSize: size,
        lineHeight: 1,
        color: fill,
        textShadow: accentColor
          ? accentGlow
          : "0 18px 60px rgba(0,0,0,0.35), 0 4px 14px rgba(0,0,0,0.25)",
        ...t.style,
      }}
    >
      {text}
    </div>
  );
};
