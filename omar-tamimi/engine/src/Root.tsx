import React from "react";
import { CalculateMetadataFunction, Composition } from "remotion";
import { Fx, FxProps } from "./Fx";

// The CLI (bin/fx.mjs) gives all values in the input props.
const calculateMetadata: CalculateMetadataFunction<FxProps> = ({ props }) => ({
  width: props.width,
  height: props.height,
  fps: props.fps,
  durationInFrames: Math.max(1, props.durationInFrames),
});

const defaults: FxProps = {
  clip: "",
  trimBeforeSeconds: 0,
  width: 1080,
  height: 1920,
  fps: 30,
  durationInFrames: 30,
  effect: { type: "text-behind", text: "AI" },
};

export const Root: React.FC = () => (
  <Composition
    id="Fx"
    component={Fx}
    width={1080}
    height={1920}
    fps={30}
    durationInFrames={30}
    defaultProps={defaults}
    calculateMetadata={calculateMetadata}
  />
);
