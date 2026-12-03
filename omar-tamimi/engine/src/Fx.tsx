import React from "react";
import { AbsoluteFill } from "remotion";
import type { BackgroundSpec } from "./effects/ChangeBackground";
import { FreezeFrame } from "./effects/FreezeFrame";
import { LayeredClip } from "./effects/LayeredClip";
import { LockedOn, ObjectTrack } from "./effects/LockedOn";
import { Orbit, OrbitItem } from "./effects/Orbit";
import { TextBehind } from "./effects/TextBehind";
import { useJsonFile } from "./effects/tracks";

// One effect on one prepared range of a video. The composition is the range
// only. The CLI joins it with the original parts before and after it.
export type FxEffect =
  | {
      type: "orbit";
      cards: OrbitItem[];
      words: OrbitItem[];
      // Seconds after the start when the ring of words comes in.
      wordsDelay?: number;
      // Move the rings up by this many head heights (negative = down).
      lift?: number;
      // The radius of the card ring in px at 1080 wide.
      radius?: number;
    }
  | {
      type: "text-behind";
      text: string;
      // Move the text up by this many head heights (negative = down).
      lift?: number;
    }
  | {
      type: "lock-in";
      // The label over the numbers. "FACE" for the face, else the object name.
      label: string;
      // The object track file in the clip folder. No file = lock on the face.
      track?: string;
      // Seconds after the start when the frame starts to follow.
      followDelay: number;
      // The follow zoom. 1 = no follow. Default 1.3 (face) or 1.35 (object).
      zoom?: number;
    }
  | {
      type: "freeze-frame";
      name?: string;
      title?: string;
      // The person-only matte of the frozen frame (lib/prep.mjs).
      foreground?: string;
    }
  | {
      type: "change-background";
      src: string;
      // true: the real room comes back at the end of the range.
      wipeOut: boolean;
    };

export type FxProps = {
  // The http URL of the prepared folder (base.webm, foreground.webm, head.json, …).
  clip: string;
  // The range starts this many seconds into the prepared clip (the handle).
  trimBeforeSeconds: number;
  width: number;
  height: number;
  fps: number;
  durationInFrames: number;
  effect: FxEffect;
};

const all = (frames: number) => ({ start: { frames: 0 }, duration: { frames } });

export const Fx: React.FC<FxProps> = ({ clip, trimBeforeSeconds, durationInFrames, fps, effect, width, height }) => {
  const trackFile = effect.type === "lock-in" && effect.track ? `${clip}/${effect.track}` : null;
  const track = useJsonFile<ObjectTrack>(trackFile, true);
  if (trackFile && track === undefined) return null;

  const range = all(durationInFrames);
  // The sizes in the effects are for a 1080 x 1920 canvas. Scale the few fixed
  // values for other heights.
  const k = height / 1920;
  const kw = width / 1080;
  let children: React.ReactNode = null;
  let foreground: string | undefined;
  let background: BackgroundSpec | undefined;

  switch (effect.type) {
    case "orbit": {
      const delay = Math.round((effect.wordsDelay ?? 0) * fps);
      const n = effect.cards.length;
      children = (
        <>
          {n ? (
            <Orbit
              items={effect.cards}
              {...range}
              count={Math.max(6, Math.min(10, n))}
              // The far side of the ring passes behind the head. The near
              // side passes in front of the chest, below the chin.
              anchorY={0.45 - (effect.lift ?? 0)}
              tilt={30}
              heightSpread={0.1}
              radius={(effect.radius ?? 520) * kw}
              cardWidth={210 * kw}
            />
          ) : null}
          {effect.words.length && durationInFrames - delay > fps * 0.5 ? (
            <Orbit
              items={effect.words}
              variant="words"
              start={{ frames: delay }}
              duration={{ frames: durationInFrames - delay }}
              wordSize={74 * kw}
              radius={((effect.radius ?? 520) / 520) * 400 * kw}
              tilt={50}
              anchorY={0.3 - (effect.lift ?? 0)}
            />
          ) : null}
        </>
      );
      break;
    }
    case "text-behind":
      children = (
        <TextBehind
          text={effect.text}
          {...range}
          entry="rise"
          accentColor
          anchorY={0.05 - (effect.lift ?? 0)}
          maxFontSize={400 * k}
          maxWidth={880 * k}
        />
      );
      break;
    case "lock-in": {
      const object = effect.track && track ? track : undefined;
      const zoom = effect.zoom ?? (object ? 1.35 : 1.3);
      children = (
        <LockedOn
          {...range}
          target={object}
          label={effect.label}
          eyeMarks={!object}
          padding={object ? 1.5 : 1.35}
          labelSide={object ? "below" : "auto"}
          numberSize={object ? 32 : undefined}
          follow={zoom > 1.001 ? { zoom, x: 0.5, y: object ? 0.55 : 0.33 } : false}
          followDelay={effect.followDelay}
        />
      );
      break;
    }
    case "freeze-frame":
      foreground = effect.foreground;
      children = (
        <FreezeFrame
          {...range}
          name={effect.name}
          title={effect.title}
          tagDrop={0.45}
          tagMaxY={1460 * k}
          titleSize={30}
        />
      );
      break;
    case "change-background":
      background = {
        src: effect.src,
        start: 0,
        duration: effect.wipeOut ? { frames: durationInFrames } : undefined,
        transition: "wipe",
        transitionDuration: 0.6,
      };
      break;
  }

  return (
    <AbsoluteFill style={{ backgroundColor: "#000" }}>
      <LayeredClip
        clip={clip}
        trimBeforeSeconds={trimBeforeSeconds}
        volume={0}
        foreground={foreground}
        background={background}
      >
        {children}
      </LayeredClip>
    </AbsoluteFill>
  );
};
