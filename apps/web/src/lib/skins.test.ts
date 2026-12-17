import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocale, t, __resetLocaleCacheForTests } from "./i18n";
import {
  DEFAULT_SKIN,
  SKIN_IDS,
  SKIN_STORAGE_KEY,
  SKINS,
  SKINS_BY_SCENE,
  __setSkinStorageForTest,
  effectiveSkinId,
  forestSkinValid,
  forestFogDensity,
  galaxyPaletteValid,
  hexCss,
  isSkinId,
  readStoredSkinId,
  resolveSkin,
  setSceneSkin,
  subscribeSkinChanges,
  type ForestSkinDef,
  type GalaxySkinDef,
  type SkinId,
} from "./skins";

/* ------------------------- storage fake ------------------------- */

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    _map: map,
  };
}

/** Minimal EventTarget stand-in for the node test environment. */
function installEventTargetStub(): {
  restore: () => void;
  fired: string[];
} {
  const g = globalThis as unknown as {
    addEventListener?: unknown;
    removeEventListener?: unknown;
    dispatchEvent?: unknown;
    CustomEvent?: unknown;
    StorageEvent?: unknown;
  };
  const saved = {
    addEventListener: g.addEventListener,
    removeEventListener: g.removeEventListener,
    dispatchEvent: g.dispatchEvent,
    CustomEvent: g.CustomEvent,
    StorageEvent: g.StorageEvent,
  };
  const listeners = new Map<string, Set<EventListener>>();
  const fired: string[] = [];
  g.addEventListener = (type: string, fn: EventListener) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type)!.add(fn);
  };
  g.removeEventListener = (type: string, fn: EventListener) => {
    listeners.get(type)?.delete(fn);
  };
  g.dispatchEvent = (event: { type: string; key?: string }) => {
    fired.push(event.type);
    for (const fn of listeners.get(event.type) ?? []) fn(event as Event);
    return true;
  };
  return {
    fired,
    restore: () => {
      g.addEventListener = saved.addEventListener;
      g.removeEventListener = saved.removeEventListener;
      g.dispatchEvent = saved.dispatchEvent;
      g.CustomEvent = saved.CustomEvent;
      g.StorageEvent = saved.StorageEvent;
    },
  };
}

/* ------------------------- catalogue ------------------------- */

describe("skin catalogue (§3.6/§3.12)", () => {
  it("declares all 8 specified skins across both scenes", () => {
    expect(SKIN_IDS).toHaveLength(8);
    expect(SKINS_BY_SCENE.forest).toEqual([
      "sunlit-forest",
      "pandora-night",
      "cyber-mech-forest",
      "abyss-coral-forest",
    ]);
    expect(SKINS_BY_SCENE.galaxy).toEqual([
      "orbital-dark",
      "nebula",
      "swarm-hive",
      "circuit-board",
    ]);
    for (const id of SKIN_IDS) expect(isSkinId(id)).toBe(true);
    expect(isSkinId("nope")).toBe(false);
    expect(isSkinId(null)).toBe(false);
    expect(isSkinId(42)).toBe(false);
  });

  it("labels the new skins via the i18n skin catalog (zh locale)", () => {
    __resetLocaleCacheForTests();
    setLocale("zh");
    try {
      expect(t("skin.cyber-mech-forest")).toBe("赛博机械林");
      expect(t("skin.abyss-coral-forest")).toBe("深海珊瑚林");
      expect(t("skin.nebula")).toBe("太空星云");
      expect(t("skin.swarm-hive")).toBe("虫群");
      expect(t("skin.circuit-board")).toBe("电路板");
    } finally {
      setLocale("en");
      __resetLocaleCacheForTests();
    }
  });

  it("every forest skin has valid hex colors, fog and texture specs", () => {
    for (const id of SKINS_BY_SCENE.forest) {
      const def = SKINS[id] as ForestSkinDef;
      expect(forestSkinValid(def), id).toBe(true);
      expect(["leaf-standard", "circuit-leaf", "coral-leaf"]).toContain(def.texture.kind);
      expect(def.texture.metalness).toBeGreaterThanOrEqual(0);
      expect(def.texture.metalness).toBeLessThanOrEqual(1);
    }
    // cyber forest is metallic with emissive circuit lines; coral has dense fog
    const cyber = SKINS["cyber-mech-forest"] as ForestSkinDef;
    expect(cyber.texture.metalness).toBeGreaterThan(0.5);
    expect(cyber.texture.emissive).not.toBeNull();
    const abyss = SKINS["abyss-coral-forest"] as ForestSkinDef;
    expect(abyss.texture.kind).toBe("coral-leaf");
    expect(abyss.fog.density).toBeGreaterThan(0.009);
  });

  it("every galaxy skin palette is a complete valid Swarm3DPaletteConfig", () => {
    for (const id of SKINS_BY_SCENE.galaxy) {
      const def = SKINS[id] as GalaxySkinDef;
      expect(galaxyPaletteValid(def), id).toBe(true);
      expect(["glow-sphere", "hive-sphere", "chip-box"]).toContain(def.nodeShape);
    }
  });

  it("orbital-dark default palette is byte-identical to DEFAULT_SWARM3D_PALETTE", () => {
    const def = SKINS["orbital-dark"] as GalaxySkinDef;
    expect(def.palette).toBe(DEFAULT_SWARM3D_PALETTE_REFERENCE);
  });

  it("nebula uses params-driven node size and quant satellites (§3.6)", () => {
    const neb = SKINS["nebula"] as GalaxySkinDef;
    expect(neb.nodeSizeDriver).toBe("params");
    expect(neb.satelliteAttachment).toBe("quant-satellites");
  });
});

/* ------------------------- defaults ------------------------- */

describe("default skin per scheme (acceptance §3.6.2)", () => {
  beforeEach(() => {
    __setSkinStorageForTest(makeMemoryStorage());
  });
  afterEach(() => {
    __setSkinStorageForTest(undefined);
  });

  it("dark defaults to Pandora Night (forest) / nebula (galaxy) per plan §3.6", () => {
    expect(effectiveSkinId("forest", false)).toBe("pandora-night");
    expect(effectiveSkinId("galaxy", false)).toBe("nebula");
    expect(DEFAULT_SKIN.forest.dark).toBe("pandora-night");
    expect(DEFAULT_SKIN.galaxy.dark).toBe("nebula");
  });

  it("light keeps the existing Sunlit forest; galaxy stays orbital-dark", () => {
    expect(effectiveSkinId("forest", true)).toBe("sunlit-forest");
    expect(effectiveSkinId("galaxy", true)).toBe("orbital-dark");
  });
});

/* ------------------------- switching + persistence ------------------------- */

describe("skin switch persistence (openweights:sceneSkin)", () => {
  let storage: ReturnType<typeof makeMemoryStorage>;

  beforeEach(() => {
    storage = makeMemoryStorage();
    __setSkinStorageForTest(storage);
  });
  afterEach(() => {
    __setSkinStorageForTest(undefined);
  });

  it("switching each skin writes the key and is read back (逐项切换)", () => {
    for (const id of SKIN_IDS) {
      expect(setSceneSkin(id)).toBe(true);
      expect(storage.getItem(SKIN_STORAGE_KEY)).toBe(id);
      expect(readStoredSkinId()).toBe(id);
      expect(effectiveSkinId(SKINS[id].scene, false)).toBe(id);
    }
  });

  it("choice survives a simulated page reload (刷新恢复)", () => {
    setSceneSkin("cyber-mech-forest");
    __setSkinStorageForTest(storage);
    expect(readStoredSkinId()).toBe("cyber-mech-forest");
    expect(effectiveSkinId("forest", true)).toBe("cyber-mech-forest");
  });

  it("invalid stored values fall back to the scene default (无效值回退)", () => {
    __setSkinStorageForTest(makeMemoryStorage({ [SKIN_STORAGE_KEY]: "not-a-skin" }));
    expect(readStoredSkinId()).toBeNull();
    expect(effectiveSkinId("forest", false)).toBe("pandora-night");
    expect(effectiveSkinId("forest", true)).toBe("sunlit-forest");
    expect(effectiveSkinId("galaxy", false)).toBe("nebula");
  });

  it("setSceneSkin rejects invalid ids without writing", () => {
    expect(setSceneSkin("nope" as SkinId)).toBe(false);
    expect(storage.getItem(SKIN_STORAGE_KEY)).toBeNull();
  });

  it("cross-scene stored id falls back to the other scene's default", () => {
    // shared key: a galaxy skin stored while the forest scene reads it
    __setSkinStorageForTest(makeMemoryStorage({ [SKIN_STORAGE_KEY]: "nebula" }));
    expect(effectiveSkinId("forest", false)).toBe("pandora-night");
    expect(effectiveSkinId("galaxy", false)).toBe("nebula");
  });

  it("resolveSkin returns the def for matching scene, else the default def", () => {
    expect(resolveSkin("nebula", "galaxy").id).toBe("nebula");
    expect(resolveSkin("nebula", "forest").id).toBe("pandora-night");
  });

  it("preserves a legacy forest choice when switching the galaxy and reloading", () => {
    storage.setItem(SKIN_STORAGE_KEY, "abyss-coral-forest");
    setSceneSkin("circuit-board");
    __setSkinStorageForTest(storage);
    expect(effectiveSkinId("forest", true)).toBe("abyss-coral-forest");
    expect(effectiveSkinId("galaxy", false)).toBe("circuit-board");
  });

  it("uses the selected skin despite a quota failure and a readable old preference", () => {
    __setSkinStorageForTest({
      getItem: () => "sunlit-forest",
      setItem: () => { throw new Error("QuotaExceededError"); },
      removeItem() {},
    });
    setSceneSkin("pandora-night");
    expect(effectiveSkinId("forest", true)).toBe("pandora-night");
  });

  it("blocked storage does not throw (getItem throws)", () => {
    __setSkinStorageForTest({
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
      removeItem() {},
    });
    expect(readStoredSkinId()).toBeNull();
    expect(setSceneSkin("swarm-hive")).toBe(true);
    expect(effectiveSkinId("galaxy", false)).toBe("swarm-hive");
    expect(effectiveSkinId("forest", false)).toBe("pandora-night");
  });
});

/* ------------------------- subscriptions ------------------------- */

describe("subscribeSkinChanges", () => {
  let storage: ReturnType<typeof makeMemoryStorage>;

  beforeEach(() => {
    storage = makeMemoryStorage();
    __setSkinStorageForTest(storage);
  });
  afterEach(() => {
    __setSkinStorageForTest(undefined);
  });

  it("in-tab custom event and cross-tab storage event both notify; unsubscribe detaches", () => {
    const stub = installEventTargetStub();
    try {
      let hits = 0;
      const unsub = subscribeSkinChanges(() => hits++);

      setSceneSkin("circuit-board"); // in-tab CustomEvent path
      expect(hits).toBe(1);

      // cross-tab storage event
      const ev = { type: "storage", key: SKIN_STORAGE_KEY } as StorageEvent;
      (globalThis as unknown as { dispatchEvent: (e: Event) => boolean }).dispatchEvent(ev);
      expect(hits).toBe(2);

      // other key ignored
      (globalThis as unknown as { dispatchEvent: (e: Event) => boolean }).dispatchEvent({
        type: "storage",
        key: "openweights:audio",
      } as StorageEvent);
      expect(hits).toBe(2);

      unsub();
      setSceneSkin("nebula");
      expect(hits).toBe(2); // detached
    } finally {
      stub.restore();
    }
  });
});

/* ------------------------- misc ------------------------- */

it("hexCss formats 0xRRGGBB for canvas painting", () => {
  expect(hexCss(0x040706)).toBe("#040706");
  expect(hexCss(0xffffff)).toBe("#ffffff");
  expect(hexCss(0x5a)).toBe("#00005a");
});

/* Reference imported lazily to keep the identity check honest. */
import { DEFAULT_SWARM3D_PALETTE as DEFAULT_SWARM3D_PALETTE_REFERENCE } from "./swarm3d";
it("keeps distant trees visible in Sunlit rain without changing night fog", () => {
  const day = resolveSkin("sunlit-forest", "forest") as ForestSkinDef;
  const night = resolveSkin("pandora-night", "forest") as ForestSkinDef;
  const rain = forestFogDensity(day, 0.02);
  expect(rain).toBeGreaterThan(forestFogDensity(day, 0.0072));
  expect(Math.exp(-((100 * rain) ** 2))).toBeGreaterThan(0.69);
  expect(day.bloom.strength).toBe(0);
  expect(forestFogDensity(night, 0.02)).toBe(0.02);
});
