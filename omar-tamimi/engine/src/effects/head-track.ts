import { useEffect, useState } from "react";
import { staticFile, useDelayRender } from "remotion";

// One frame of head.json (lib/head-track.mjs). Values are in video px.
export type HeadSample = {
  x: number; // the centre of the head
  y: number;
  w: number; // the width of the head
  h: number; // the height of the head, from the top of the hair to the neck
  top: number; // the top of the silhouette
  found: boolean;
};

export type HeadTrack = {
  version: 1;
  source: string;
  fps: number;
  width: number;
  height: number;
  frames: HeadSample[];
};

// The head in composition px for the current frame.
export type Head = {
  x: number;
  y: number;
  w: number;
  h: number;
  top: number;
};

export const useHeadTrack = (src: string | null): HeadTrack | null => {
  const [track, setTrack] = useState<HeadTrack | null>(null);
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() =>
    src ? delayRender(`Loading the head track ${src}`) : null,
  );

  useEffect(() => {
    if (!src || handle === null) return;
    fetch(src.startsWith("http") ? src : staticFile(src))
      .then((r) => {
        if (!r.ok) throw new Error(`Cannot load ${src}: ${r.status}`);
        return r.json();
      })
      .then((json: HeadTrack) => {
        setTrack(json);
        continueRender(handle);
      })
      .catch((err) => cancelRender(err));
  }, [src, handle, continueRender, cancelRender]);

  return track;
};

// The head at a time in the clip (seconds), with linear interpolation.
export const headAtTime = (track: HeadTrack, seconds: number): HeadSample => {
  const f = Math.max(0, Math.min(track.frames.length - 1, seconds * track.fps));
  const i = Math.floor(f);
  const j = Math.min(track.frames.length - 1, i + 1);
  const t = f - i;
  const a = track.frames[i];
  const b = track.frames[j];
  const mix = (p: number, q: number) => p + (q - p) * t;
  return {
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    w: mix(a.w, b.w),
    h: mix(a.h, b.h),
    top: mix(a.top, b.top),
    found: a.found || b.found,
  };
};

// The video is drawn with objectFit "cover". Map video px to composition px.
export const coverMap = (
  videoW: number,
  videoH: number,
  compW: number,
  compH: number,
) => {
  const scale = Math.max(compW / videoW, compH / videoH);
  const dx = (compW - videoW * scale) / 2;
  const dy = (compH - videoH * scale) / 2;
  return (s: HeadSample): Head => ({
    x: s.x * scale + dx,
    y: s.y * scale + dy,
    w: s.w * scale,
    h: s.h * scale,
    top: s.top * scale + dy,
  });
};
