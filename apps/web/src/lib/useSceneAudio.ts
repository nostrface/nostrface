import { useEffect, useRef } from "react";
import { attachSceneAudio, type SceneAudioHandle } from "./sceneAudio";

/** Feed updates can rebuild the canvas. Only leaving the route should stop its music. */
export function useSceneAudio(webglOk: boolean) {
  const ref = useRef<SceneAudioHandle | null>(null);
  useEffect(() => {
    if (!webglOk) return;
    const handle = attachSceneAudio();
    ref.current = handle;
    return () => {
      ref.current = null;
      handle.dispose();
    };
  }, [webglOk]);
  return ref;
}
