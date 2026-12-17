import { useState } from "react";
import { t } from "../lib/i18n";
import { SceneTour, SHOTS, type TourCaption } from "../lib/sceneTour";
import { SkinHudSelect } from "./SkinHudSelect";
import { SoundHudToggle } from "./SoundHudToggle";

export function useSceneTour() {
  const [tour] = useState(() => new SceneTour());
  const [caption, setCaption] = useState<TourCaption | null>(null);
  return { tour, caption, setCaption };
}

export function TourHud({ scene, daylight = false, caption, tour, stop }: {
  scene: "forest" | "galaxy";
  daylight?: boolean;
  caption: TourCaption | null;
  tour: SceneTour;
  stop: () => void;
}) {
  return <>
    <div className="absolute right-3 top-3 z-40 flex items-center gap-2">
      <SoundHudToggle compact className="rounded bg-black/60 p-2" />
      <SkinHudSelect scene={scene} daylight={daylight} className="" />
    </div>
    <div className="absolute bottom-5 left-1/2 z-40 flex w-[min(94%,36rem)] -translate-x-1/2 items-center gap-3 rounded-xl border border-white/15 bg-slate-950/80 p-3 font-mono text-sm text-white backdrop-blur-md">
      <div className="min-w-0 flex-1" aria-live="polite">
        {caption && <>
          <div className="text-xs text-emerald-300">{caption.index+1} / {SHOTS} · {t(caption.key)}</div>
          {caption.model && <div className="truncate" title={caption.model}>{caption.model}</div>}
        </>}
      </div>
      <button type="button" className="cursor-pointer p-2 hover:text-emerald-300" onClick={() => tour.next()}>{t("tour.next")} →</button>
      <button type="button" className="cursor-pointer rounded-md border border-white/25 px-3 py-2 hover:bg-white/15" onClick={stop}>{t("scene.tour.stop")}</button>
    </div>
  </>;
}
