import { useEffect, useState } from "react";
import { staticFile, useDelayRender } from "remotion";

// The track files from py/analyse.py. All values are in video px.

export type Point = [number, number];

export type FaceSample = {
  found: boolean;
  // The score of the face detector (0 to 1), smoothed.
  score: number;
  // The centre and the size of the face box (from the 478 landmarks).
  x: number;
  y: number;
  w: number;
  h: number;
  // Degrees. Yaw: left and right. Pitch: up and down. Roll: the tilt.
  yaw: number;
  pitch: number;
  roll: number;
  points: {
    leftEye: Point;
    rightEye: Point;
    nose: Point;
    mouth: Point;
    chin: Point;
    forehead: Point;
  };
};

export type FaceTrack = {
  version: 1;
  fps: number;
  width: number;
  height: number;
  frames: FaceSample[];
};

export type OutlineTrack = {
  version: 1;
  fps: number;
  width: number;
  height: number;
  points: number;
  // For each frame: x0, y0, x1, y1, … The first point is the top of the head.
  // The points run clockwise. At the frame borders, the outline runs outside the frame.
  frames: number[][];
};

export type EventsFile = {
  version: 1;
  // The times of the finger snaps, in seconds of the recording.
  snaps: number[];
};

export type SceneFile = {
  version: 1;
  room: string;
  person: string;
  roomRgb: [number, number, number];
  personRgb: [number, number, number];
};

const resolve = (src: string) =>
  /^(https?:|blob:|data:)/.test(src) ? src : staticFile(src);

// Loads a JSON file. The render waits for it. It gives undefined while it
// loads. With optional=true, a missing file gives null.
export const useJsonFile = <T>(
  src: string | null,
  optional = false,
): T | null | undefined => {
  const [data, setData] = useState<T | null | undefined>(undefined);
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() => (src ? delayRender(`Loading ${src}`) : null));

  useEffect(() => {
    if (!src || handle === null) return;
    fetch(resolve(src))
      .then(async (r) => {
        if (!r.ok) {
          if (optional && r.status === 404) return null;
          throw new Error(`Cannot load ${src}: ${r.status}`);
        }
        return (await r.json()) as T;
      })
      .then((json) => {
        setData(json);
        continueRender(handle);
      })
      .catch((err) => cancelRender(err));
  }, [src, handle, optional, continueRender, cancelRender]);

  return data;
};

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

const frameIndex = (count: number, fps: number, seconds: number) => {
  const f = Math.max(0, Math.min(count - 1, seconds * fps));
  const i = Math.floor(f);
  return { i, j: Math.min(count - 1, i + 1), t: f - i };
};

export const faceAtTime = (track: FaceTrack, seconds: number): FaceSample => {
  const { i, j, t } = frameIndex(track.frames.length, track.fps, seconds);
  const a = track.frames[i];
  const b = track.frames[j];
  const p = (k: keyof FaceSample["points"]): Point => [
    lerp(a.points[k][0], b.points[k][0], t),
    lerp(a.points[k][1], b.points[k][1], t),
  ];
  return {
    found: a.found || b.found,
    score: lerp(a.score, b.score, t),
    x: lerp(a.x, b.x, t),
    y: lerp(a.y, b.y, t),
    w: lerp(a.w, b.w, t),
    h: lerp(a.h, b.h, t),
    yaw: lerp(a.yaw, b.yaw, t),
    pitch: lerp(a.pitch, b.pitch, t),
    roll: lerp(a.roll, b.roll, t),
    points: {
      leftEye: p("leftEye"),
      rightEye: p("rightEye"),
      nose: p("nose"),
      mouth: p("mouth"),
      chin: p("chin"),
      forehead: p("forehead"),
    },
  };
};

export const outlineAtTime = (track: OutlineTrack, seconds: number): Point[] => {
  const { i, j, t } = frameIndex(track.frames.length, track.fps, seconds);
  const a = track.frames[i];
  const b = track.frames[j];
  const out: Point[] = [];
  for (let k = 0; k < a.length; k += 2) {
    out.push([lerp(a[k], b[k], t), lerp(a[k + 1], b[k + 1], t)]);
  }
  return out;
};

// The video is drawn with objectFit "cover". Video px → composition px.
export type Cover = { scale: number; dx: number; dy: number };

export const coverOf = (
  videoW: number,
  videoH: number,
  compW: number,
  compH: number,
): Cover => {
  const scale = Math.max(compW / videoW, compH / videoH);
  return {
    scale,
    dx: (compW - videoW * scale) / 2,
    dy: (compH - videoH * scale) / 2,
  };
};

export const mapPoint = (c: Cover, p: Point): Point => [
  p[0] * c.scale + c.dx,
  p[1] * c.scale + c.dy,
];

export const mapFace = (c: Cover, f: FaceSample): FaceSample => ({
  ...f,
  x: f.x * c.scale + c.dx,
  y: f.y * c.scale + c.dy,
  w: f.w * c.scale,
  h: f.h * c.scale,
  points: {
    leftEye: mapPoint(c, f.points.leftEye),
    rightEye: mapPoint(c, f.points.rightEye),
    nose: mapPoint(c, f.points.nose),
    mouth: mapPoint(c, f.points.mouth),
    chin: mapPoint(c, f.points.chin),
    forehead: mapPoint(c, f.points.forehead),
  },
});

// A closed SVG path through the points.
export const pathOf = (pts: Point[]) =>
  pts.length
    ? `M${pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("L")}Z`
    : "";
