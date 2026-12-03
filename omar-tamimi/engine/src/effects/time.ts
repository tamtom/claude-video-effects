// "When I say X": an effect starts on a spoken word, a second, or a frame.

export type Caption = {
  text: string;
  startMs: number;
  endMs: number;
};

// A time value. A plain number is in seconds.
export type Time = number | { seconds: number } | { frames: number };

// A start time. It can also be a phrase from a words.json file
// (the output of tools/transcribe-words.mjs), as in tools/at.mjs.
export type StartAt =
  | Time
  | {
      say: string;
      words: Caption[];
      // Which match to use when the phrase is spoken more than once. Default 0.
      occurrence?: number;
      // Seconds to add to the time of the word. It can be negative.
      offset?: number;
    }
  | {
      // The nth finger snap in events.json (py/analyse.py). 0 = the first snap.
      snap: number;
      offset?: number;
    };

// What a "snap" start needs. <LayeredClip> gives it to the effects.
export type StartContext = {
  // The snap times in seconds of the recording (events.json).
  snaps?: number[] | null;
  // The clip starts this many seconds into the recording.
  trimBeforeSeconds?: number;
};

export const timeToFrames = (t: Time, fps: number): number => {
  if (typeof t === "number") return Math.round(t * fps);
  if ("frames" in t) return Math.round(t.frames);
  return Math.round(t.seconds * fps);
};

// The same normalization as tools/at.mjs. Keep the two in step.
export const normalizeWord = (w: string) =>
  w
    .toLowerCase()
    .replace(/[\u064B-\u0652\u0640]/g, "")
    .replace(/[إأآا]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/[^\p{L}\p{N}%$]/gu, "");

// The start of a phrase in seconds, or null when it is not in the words.
export const findPhrase = (
  words: Caption[],
  phrase: string,
  occurrence = 0,
): number | null => {
  const ph = phrase.split(/\s+/).map(normalizeWord).filter(Boolean);
  const norm = words.map((w) => normalizeWord(w.text));
  let hit = 0;
  for (let i = 0; i + ph.length <= norm.length; i++) {
    if (ph.every((p, k) => norm[i + k].includes(p))) {
      if (hit === occurrence) return words[i].startMs / 1000;
      hit++;
    }
  }
  return null;
};

export const startToFrames = (
  s: StartAt,
  fps: number,
  ctx: StartContext = {},
): number => {
  if (typeof s === "number" || "seconds" in s || "frames" in s) {
    return timeToFrames(s, fps);
  }
  if ("snap" in s) {
    const snaps = ctx.snaps;
    if (!snaps) {
      throw new Error(
        "A snap start needs events.json. Run py/analyse.py, and put the effect in a <LayeredClip>.",
      );
    }
    const t = snaps[s.snap];
    if (t === undefined) {
      throw new Error(
        `Snap ${s.snap} is not in events.json. It has ${snaps.length} snaps: ${snaps.join(", ")}.`,
      );
    }
    return Math.round((t - (ctx.trimBeforeSeconds ?? 0) + (s.offset ?? 0)) * fps);
  }
  const sec = findPhrase(s.words, s.say, s.occurrence ?? 0);
  if (sec === null) {
    throw new Error(`The phrase "${s.say}" is not in the words file.`);
  }
  return Math.round((sec + (s.offset ?? 0)) * fps);
};
