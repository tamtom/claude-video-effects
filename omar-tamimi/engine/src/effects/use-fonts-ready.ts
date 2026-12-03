import { useEffect, useState } from "react";
import { useDelayRender } from "remotion";
import { fontsReady } from "./theme";

// True when Readex Pro and Inter are loaded. The render waits for it.
export const useFontsReady = () => {
  const [ready, setReady] = useState(false);
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  const [handle] = useState(() => delayRender("Loading the effect fonts"));
  useEffect(() => {
    fontsReady()
      .then(() => {
        setReady(true);
        continueRender(handle);
      })
      .catch((err) => cancelRender(err));
  }, [handle, continueRender, cancelRender]);
  return ready;
};
