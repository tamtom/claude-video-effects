import { loadFont } from "@remotion/fonts";
import { staticFile } from "remotion";
import tokens from "../tokens.json";

// All visual values come from src/tokens.json.
export const palette = tokens.palette;
export const accent = tokens.accent.presets.deskAmber;
export const radii = tokens.radii;
export const shadows = tokens.shadows;
export const canvas = tokens.canvas;

// The fonts are local files in public/fonts (variable fonts, SIL OFL 1.1).
// The render does not need the network.
const local = (family: string, file: string) => {
  const done = loadFont({ family, url: staticFile(`fonts/${file}`), weight: "100 900" });
  return { fontFamily: `"${family}"`, waitUntilDone: () => done };
};
const readex = local("Readex Pro", "ReadexPro.ttf");
const inter = local("Inter", "Inter.ttf");
const azeret = local("Azeret Mono", "AzeretMono.ttf");

const arabicFallback = tokens.typography.families.readexPro.fallback.join(", ");
const latinFallback = tokens.typography.families.inter.fallback.join(", ");

// The display role of the pureReadex preset: Readex Pro 700 for Arabic.
export const arabicDisplay = {
  fontFamily: `${readex.fontFamily}, ${arabicFallback}`,
  fontWeight: tokens.typography.presets.pureReadex.roles.display.weight,
  letterSpacing: 0,
} as const;

// Latin words and numbers: Inter 700 (role latinInArabic).
export const latinDisplay = {
  fontFamily: `${inter.fontFamily}, ${latinFallback}`,
  fontWeight: tokens.typography.roles.latinInArabic.weight,
  letterSpacing: tokens.typography.roles.latinInArabic.letterSpacing,
} as const;

export const motion = tokens.motion;
export const bezier = (name: keyof typeof tokens.motion.bezier) =>
  tokens.motion.bezier[name] as [number, number, number, number];

// Resolves when both fonts are ready. fitText() needs the real font.
export const fontsReady = () =>
  Promise.all([readex.waitUntilDone(), inter.waitUntilDone(), azeret.waitUntilDone()]);

export const fontNames = {
  readex: readex.fontFamily,
  inter: inter.fontFamily,
  mono: azeret.fontFamily,
};

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

// Decide the direction from the words, not from the first letter.
export const isRtl = (text: string) => {
  const words = text.split(/\s+/).filter(Boolean);
  return words.filter((w) => RTL.test(w)).length > words.length / 2;
};

// Arabic text gets Readex Pro and dir="rtl". Latin text gets Inter.
export const textStyleFor = (text: string) =>
  isRtl(text)
    ? { dir: "rtl" as const, lang: "ar-JO", style: arabicDisplay }
    : { dir: "ltr" as const, lang: "en", style: latinDisplay };

export const accentGlow = tokens.glow.accentText.layers
  .map(
    (l) =>
      `0 0 ${l.blurPx}px ${l.colorRole === "primary" ? accent.primary : accent.glow}${Math.round(
        l.alpha * 255,
      )
        .toString(16)
        .padStart(2, "0")}`,
  )
  .join(", ");

const LATIN = /[A-Za-z0-9]/;

// Text with Arabic and Latin words (for example «أدوات الـ AI»). Each Latin
// word goes in <bdi> with Inter (role latinInArabic). «الـ» stays on one line
// with the next word.
export const mixedTextParts = (text: string) => {
  const words = text.split(/\s+/).filter(Boolean);
  const parts: { text: string; latin: boolean; glue: boolean }[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    parts.push({ text: w, latin: LATIN.test(w) && !RTL.test(w), glue: false });
    if (w.endsWith("ـ") && i + 1 < words.length) parts[parts.length - 1].glue = true;
  }
  return parts;
};
