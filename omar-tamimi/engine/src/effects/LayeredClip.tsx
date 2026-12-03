import { Audio, Video } from "@remotion/media";
import React, { createContext, useContext, useId, useMemo } from "react";
import {
  AbsoluteFill,
  Freeze,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import {
  BackgroundLayers,
  BackgroundSpec,
  backgroundStates,
  PersonMatchFilter,
  personMatch,
  useBackgroundColors,
} from "./ChangeBackground";
import { coverMap, Head, headAtTime, useHeadTrack } from "./head-track";
import { StartContext } from "./time";
import {
  coverOf,
  EventsFile,
  FaceSample,
  FaceTrack,
  faceAtTime,
  mapFace,
  mapPoint,
  OutlineTrack,
  outlineAtTime,
  Point,
  SceneFile,
  useJsonFile,
} from "./tracks";

// The layers, from the back to the front:
//   the original frame → the new background (prop) → "room" → "behind" →
//   the person → "front" → "hud".
// "room" draws over the room but under the person (a clean plate, a dim).
// "hud" draws over everything, outside the camera move of locked-on.
export type Layer = "room" | "behind" | "front" | "hud";

const LayerContext = createContext<Layer>("front");

// What an effect knows about the clip at the current frame. All values are in
// composition px, before the camera move.
export type ClipState = {
  clip: string;
  trimBeforeSeconds: number;
  head: Head;
  // The frame of the clip now (0 = the first frame of <LayeredClip>).
  clipFrame: number;
  headAtClipFrame: (frame: number) => Head;
  // null when the clip has no face.json.
  face: FaceSample | null;
  faceAtClipFrame: (frame: number) => FaceSample | null;
  // The outline of the person (outline.json), or null.
  outlineAtClipFrame: (frame: number) => Point[] | null;
  scene: SceneFile | null;
  // For "snap" start times.
  startContext: StartContext;
  // The scale from video px to composition px.
  videoScale: number;
  // Composition px → screen px (the camera move of locked-on). For the "hud" layer.
  toScreen: (p: Point) => Point;
  camera: Camera;
};

const ClipContext = createContext<ClipState | null>(null);

// Which layer an effect draws in now. LayeredClip renders its children in
// each layer. Each effect draws only the parts that belong to that layer.
export const useLayer = () => useContext(LayerContext);

export const useClip = (): ClipState => {
  const state = useContext(ClipContext);
  if (!state) {
    throw new Error("This effect needs a <LayeredClip> with a prepared clip.");
  }
  return state;
};

// The head of the person for the current frame, in composition px.
export const useHead = (): Head => useClip().head;
export const useHeadState = useClip;

// ---- How an effect changes the person or the camera ----------------------
//
// An effect component can have static functions. LayeredClip finds its direct
// children (also inside fragments) and calls these functions for each frame.
// Put such effects directly under <LayeredClip>.

export type PersonMod = {
  // CSS for the person layer (transform, opacity, filter).
  style?: React.CSSProperties;
  // Freeze the picture (the person and the room) at this clip frame.
  freezeAt?: number;
};

// screen = scale × p + (x, y)
export type Camera = { scale: number; x: number; y: number };
export const NO_CAMERA: Camera = { scale: 1, x: 0, y: 0 };

export type ModInfo = {
  frame: number;
  fps: number;
  width: number;
  height: number;
  state: ClipState;
};

export type EffectStatics<P> = {
  personMod?: (props: P, info: ModInfo) => PersonMod | null;
  cameraMod?: (props: P, info: ModInfo) => Camera | null;
};

type AnyStatics = EffectStatics<Record<string, unknown>>;

const flatten = (children: React.ReactNode): React.ReactElement[] => {
  const out: React.ReactElement[] = [];
  React.Children.forEach(children, (c) => {
    if (!React.isValidElement(c)) return;
    if (c.type === React.Fragment) {
      out.push(...flatten((c.props as { children?: React.ReactNode }).children));
    } else {
      out.push(c);
    }
  });
  return out;
};

const staticsOf = (el: React.ReactElement): AnyStatics | null => {
  const t = el.type as unknown as AnyStatics;
  return typeof t === "function" || typeof t === "object"
    ? t.personMod || t.cameraMod
      ? t
      : null
    : null;
};

// --------------------------------------------------------------------------

export type LayeredClipProps = {
  // A prepared folder (lib/prep.mjs): a path in public/ or an http URL.
  readonly clip: string;
  // Skip this many seconds of the clip.
  readonly trimBeforeSeconds?: number;
  readonly volume?: number;
  // The person layer: a file with alpha in the clip folder. Default "foreground.webm".
  // freeze-frame can use a person-only matte (py/person-matte.py) without the chair.
  readonly foreground?: string;
  // change-background: one new room, or a list (one after the other).
  readonly background?: BackgroundSpec | BackgroundSpec[];
  // Draw the head box from the track (for checks only).
  readonly debugHead?: boolean;
  // Draw the face box and the key points from face.json (for checks only).
  readonly debugFace?: boolean;
  // The effects. Each effect uses useLayer() to draw in the right layer.
  readonly children?: React.ReactNode;
};

const src = (clip: string, file: string) =>
  clip.startsWith("http") ? `${clip}/${file}` : staticFile(`${clip}/${file}`);

const cssId = (raw: string) => raw.replace(/[^a-zA-Z0-9_-]/g, "");

export const LayeredClip: React.FC<LayeredClipProps> = ({
  clip,
  trimBeforeSeconds = 0,
  volume = 1,
  foreground = "foreground.webm",
  background,
  debugHead = false,
  debugFace = false,
  children,
}) => {
  const frame = useCurrentFrame();
  const { fps, width, height, durationInFrames } = useVideoConfig();
  const uid = cssId(useId());
  const track = useHeadTrack(`${clip}/head.json`);
  const faceTrack = useJsonFile<FaceTrack>(`${clip}/face.json`, true);
  const outlineTrack = useJsonFile<OutlineTrack>(`${clip}/outline.json`, true);
  const events = useJsonFile<EventsFile>(`${clip}/events.json`, true);
  const scene = useJsonFile<SceneFile>(`${clip}/scene.json`, true);

  const bgSpecs = useMemo(
    () => (background ? (Array.isArray(background) ? background : [background]) : []),
    [background],
  );
  const bgColors = useBackgroundColors(bgSpecs);

  // Wait for all files. The optional files are null when they are missing.
  const loaded =
    track !== null &&
    faceTrack !== undefined &&
    outlineTrack !== undefined &&
    events !== undefined &&
    scene !== undefined;

  const base = useMemo<Omit<ClipState, "toScreen" | "camera"> | null>(() => {
    if (!track || !loaded) return null;
    const cover = coverOf(track.width, track.height, width, height);
    const map = coverMap(track.width, track.height, width, height);
    const sec = (f: number) => f / fps + trimBeforeSeconds;
    const headAtClipFrame = (f: number) => map(headAtTime(track, sec(f)));
    const faceAtClipFrame = (f: number) =>
      faceTrack ? mapFace(cover, faceAtTime(faceTrack, sec(f))) : null;
    const outlineAtClipFrame = (f: number) =>
      outlineTrack ? outlineAtTime(outlineTrack, sec(f)).map((p) => mapPoint(cover, p)) : null;
    return {
      clip,
      trimBeforeSeconds,
      head: headAtClipFrame(frame),
      clipFrame: frame,
      headAtClipFrame,
      face: faceAtClipFrame(frame),
      faceAtClipFrame,
      outlineAtClipFrame,
      scene: scene ?? null,
      startContext: { snaps: events?.snaps ?? null, trimBeforeSeconds },
      videoScale: cover.scale,
    };
  }, [track, loaded, faceTrack, outlineTrack, events, scene, clip, width, height, fps, trimBeforeSeconds, frame]);

  // The person and camera changes of the effects.
  const effects = flatten(children);
  let camera: Camera = NO_CAMERA;
  let person: PersonMod = {};
  if (base) {
    const pre: ClipState = { ...base, toScreen: (p) => p, camera: NO_CAMERA };
    const info: ModInfo = { frame, fps, width, height, state: pre };
    for (const el of effects) {
      const s = staticsOf(el);
      if (!s) continue;
      const props = el.props as Record<string, unknown>;
      const cam = s.cameraMod?.(props, info);
      if (cam && camera === NO_CAMERA) camera = cam;
      const pm = s.personMod?.(props, info);
      if (pm) {
        person = {
          freezeAt: person.freezeAt ?? pm.freezeAt,
          style: { ...person.style, ...pm.style },
        };
      }
    }
  }
  const cam = camera;
  const state: ClipState | null = base
    ? {
        ...base,
        camera: cam,
        toScreen: (p) => [cam.scale * p[0] + cam.x, cam.scale * p[1] + cam.y],
      }
    : null;
  const head = state?.head ?? null;

  const bgStates = backgroundStates(bgSpecs, frame, fps, durationInFrames, state?.startContext ?? {});
  const match = personMatch(bgStates, bgColors, scene ?? null);
  const matchId = `person-match-${uid}`;
  const personFilter = [match ? `url(#${matchId})` : null, person.style?.filter ?? null]
    .filter(Boolean)
    .join(" ");

  const trimBefore = Math.round(trimBeforeSeconds * fps);
  const fill: React.CSSProperties = { width: "100%", height: "100%" };
  const frozen = person.freezeAt !== undefined;
  const freezeFrame = person.freezeAt ?? 0;

  const layer = (name: Layer) => (
    <AbsoluteFill>
      <LayerContext.Provider value={name}>{head ? children : null}</LayerContext.Provider>
    </AbsoluteFill>
  );

  return (
    <AbsoluteFill style={{ backgroundColor: "#000", overflow: "hidden" }}>
      <ClipContext.Provider value={state}>
        {/* The sound plays on, also during a freeze. */}
        {volume > 0 ? (
          <Audio src={src(clip, "base.webm")} trimBefore={trimBefore} volume={volume} />
        ) : null}
        <AbsoluteFill
          style={{
            transformOrigin: "0 0",
            transform:
              cam === NO_CAMERA
                ? undefined
                : `translate(${cam.x.toFixed(2)}px, ${cam.y.toFixed(2)}px) scale(${cam.scale.toFixed(4)})`,
          }}
        >
          <Freeze frame={freezeFrame} active={frozen}>
            <AbsoluteFill>
              <Video
                src={src(clip, "base.webm")}
                trimBefore={trimBefore}
                muted
                objectFit="cover"
                style={fill}
              />
            </AbsoluteFill>
          </Freeze>
          <BackgroundLayers states={bgStates} frame={frame} fps={fps} width={width} height={height} />
          {layer("room")}
          {layer("behind")}
          {match ? (
            <PersonMatchFilter id={matchId} match={match} scale={state?.videoScale ?? 1} />
          ) : null}
          <AbsoluteFill style={{ ...person.style, filter: personFilter || undefined }}>
            <Freeze frame={freezeFrame} active={frozen}>
              <AbsoluteFill>
                <Video
                  src={src(clip, foreground)}
                  trimBefore={trimBefore}
                  muted
                  objectFit="cover"
                  style={fill}
                  fallbackOffthreadVideoProps={{ transparent: true }}
                />
              </AbsoluteFill>
            </Freeze>
          </AbsoluteFill>
          {layer("front")}
          {debugHead && head ? (
            <div
              style={{
                position: "absolute",
                left: head.x - head.w / 2,
                top: head.y - head.h / 2,
                width: head.w,
                height: head.h,
                border: "4px solid #34D399",
                boxSizing: "border-box",
              }}
            />
          ) : null}
          {debugFace && state?.face ? <FaceDebug face={state.face} /> : null}
        </AbsoluteFill>
        {layer("hud")}
      </ClipContext.Provider>
    </AbsoluteFill>
  );
};

const FaceDebug: React.FC<{ face: FaceSample }> = ({ face }) => (
  <>
    <div
      style={{
        position: "absolute",
        left: face.x - face.w / 2,
        top: face.y - face.h / 2,
        width: face.w,
        height: face.h,
        border: "4px solid #38BDF8",
        boxSizing: "border-box",
      }}
    />
    {Object.values(face.points).map((p, i) => (
      <div
        key={i}
        style={{
          position: "absolute",
          left: p[0] - 6,
          top: p[1] - 6,
          width: 12,
          height: 12,
          borderRadius: 6,
          background: "#F43F5E",
        }}
      />
    ))}
  </>
);
