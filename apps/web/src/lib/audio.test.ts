import { SKIN_IDS } from "./skins";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUDIO_PREF_KEY,
  __resetAudioForTest,
  disposeAudioEngine,
  getAudioDebugState,
  initAudioEngine,
  isAudioEnabled,
  playInteractionSfx,
  playParticleBlip,
  setAmbienceActivity,
  setAudioEnabled,
  toggleAudio,
  updateSpatialLoudness,
  type AudioEngineDeps,
} from "./audio";

/* ------------------------- fakes ------------------------- */

class FakeParam {
  value = 0;
  setValueAtTime(v: number) {
    this.value = v;
  }
  linearRampToValueAtTime(v: number) {
    this.value = v;
  }
  exponentialRampToValueAtTime(v: number) {
    this.value = v;
  }
  setTargetAtTime(v: number) {
    this.value = v;
  }
  cancelScheduledValues() {}
}

class FakeNode {
  connect(dest: unknown): unknown {
    return dest;
  }
  disconnect(): void {}
}

class FakeSource extends FakeNode {
  started = false;
  stopCalls = 0;
  onended: (() => void) | null = null;
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopCalls++;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}
class FakeOsc extends FakeSource {
  type = "sine";
  frequency = new FakeParam();
  detune = new FakeParam();
}
class FakeBufferSource extends FakeSource {
  buffer: unknown = null;
  loop = false;
  playbackRate = new FakeParam();
}
class FakeFilter extends FakeNode {
  type = "lowpass";
  frequency = new FakeParam();
  Q = new FakeParam();
}
class FakePanner extends FakeNode {
  panningModel = "";
  distanceModel = "";
  refDistance = 1;
  maxDistance = 10000;
  rolloffFactor = 1;
  positionX = new FakeParam();
  positionY = new FakeParam();
  positionZ = new FakeParam();
}
class FakeCompressor extends FakeNode {
  threshold = new FakeParam();
  knee = new FakeParam();
  ratio = new FakeParam();
  attack = new FakeParam();
  release = new FakeParam();
}

class FakeAudioContext {
  state = "suspended";
  currentTime = 0;
  sampleRate = 44100;
  destination = new FakeNode();
  resumeCalls = 0;
  closeCalls = 0;
  nodes: { kind: string; node: FakeNode }[] = [];
  decoded = 0;

  private track<T extends FakeNode>(kind: string, node: T): T {
    this.nodes.push({ kind, node });
    return node;
  }
  createGain(): GainNode {
    return this.track("gain", new FakeGain()) as unknown as GainNode;
  }
  createOscillator(): OscillatorNode {
    return this.track("oscillator", new FakeOsc()) as unknown as OscillatorNode;
  }
  createBufferSource(): AudioBufferSourceNode {
    return this.track("bufferSource", new FakeBufferSource()) as unknown as AudioBufferSourceNode;
  }
  createBiquadFilter(): BiquadFilterNode {
    return this.track("biquad", new FakeFilter()) as unknown as BiquadFilterNode;
  }
  createPanner(): PannerNode {
    return this.track("panner", new FakePanner()) as unknown as PannerNode;
  }
  createDynamicsCompressor(): DynamicsCompressorNode {
    return this.track("compressor", new FakeCompressor()) as unknown as DynamicsCompressorNode;
  }
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const data = new Float32Array(length);
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      duration: length / sampleRate,
      getChannelData: () => data,
    } as unknown as AudioBuffer;
  }
  decodeAudioData(_data: ArrayBuffer): Promise<AudioBuffer> {
    this.decoded++;
    return Promise.resolve(
      this.createBuffer(1, 4410, 44100)
    ) as Promise<AudioBuffer>;
  }
  async resume(): Promise<void> {
    this.resumeCalls++;
    this.state = "running";
  }
  async suspend(): Promise<void> {
    this.state = "suspended";
  }
  async close(): Promise<void> {
    this.closeCalls++;
    this.state = "closed";
  }
  count(kind: string): number {
    return this.nodes.filter((n) => n.kind === kind).length;
  }
}

function makeMemoryStorage(seed?: Record<string, string>): Storage {
  const map = new Map<string, string>(Object.entries(seed ?? {}));
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => {
      map.delete(k);
    },
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
  } as Storage;
}

interface Harness {
  ctx: FakeAudioContext;
  storage: Storage;
  deps: AudioEngineDeps;
  clock: { t: number };
}

function harness(seedStorage?: Record<string, string>): Harness {
  const ctx = new FakeAudioContext();
  const storage = makeMemoryStorage(seedStorage);
  const clock = { t: 1000 };
  const deps: AudioEngineDeps = {
    createContext: () => ctx as unknown as AudioContext,
    storage,
    now: () => clock.t,
    random: () => 0.5,
  };
  return { ctx, storage, deps, clock };
}

beforeEach(() => {
  __resetAudioForTest();
});
afterEach(() => {
  __resetAudioForTest();
});

/* ------------------------- tests ------------------------- */

describe("sound engine (§3.7)", () => {
  it("is muted by default and creates no AudioContext before the gesture", () => {
    const h = harness();
    expect(isAudioEnabled()).toBe(false);
    expect(getAudioDebugState().initialized).toBe(false);
    // muted-path triggers must be zero-overhead no-ops
    updateSpatialLoudness({ x: 1, y: 0, z: 2 }, 0.8);
    playParticleBlip();
    setAmbienceActivity(1);
    playInteractionSfx("tap");
    playInteractionSfx("confirm");
    expect(h.ctx.nodes.length).toBe(0);
    expect(getAudioDebugState().enabled).toBe(false);
  });

  it("opt-in enables sound, resumes the context and persists openweights:audio", () => {
    const h = harness();
    initAudioEngine(h.deps); // scene mount-time init (graph silent while muted)
    const on = setAudioEnabled(true); // user-gesture opt-in
    expect(on).toBe(true);
    expect(isAudioEnabled()).toBe(true);
    expect(h.storage.getItem(AUDIO_PREF_KEY)).toBe("1");
    const debug = getAudioDebugState();
    expect(debug.initialized).toBe(true);
    expect(debug.contextState).toBe("running");
    expect(h.ctx.resumeCalls).toBe(1);

    const off = toggleAudio();
    expect(off).toBe(false);
    expect(h.storage.getItem(AUDIO_PREF_KEY)).toBe("0");
    expect(getAudioDebugState().enabled).toBe(false);
    expect(h.ctx.resumeCalls).toBe(1); // no extra resume on mute
  });

  it("an existing opt-in preference is honored on re-init (reload simulation)", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps); // "reload": graph rebuilt, pref re-read from storage
    expect(isAudioEnabled()).toBe(true);
    const debug = getAudioDebugState();
    expect(debug.initialized).toBe(true);
    expect(debug.enabled).toBe(true);
    expect(debug.contextState).toBe("running");
    expect(debug.masterGain).toBeGreaterThan(0);
  });

  it("repeated init is idempotent (one context, one graph)", () => {
    const h = harness();
    initAudioEngine(h.deps);
    const nodesAfterFirst = h.ctx.nodes.length;
    initAudioEngine(h.deps);
    initAudioEngine(h.deps);
    expect(h.ctx.nodes.length).toBe(nodesAfterFirst);
    expect(getAudioDebugState().initialized).toBe(true);
  });

  it("spatial loudness drives the ambient accent gain and HRTF panner position", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    updateSpatialLoudness({ x: 3, y: -1, z: 7 }, 0.9);
    const panner = h.ctx.nodes.find((n) => n.kind === "panner")!.node as FakePanner;
    const gains = h.ctx.nodes.filter((n) => n.kind === "gain");
    expect(panner.panningModel).toBe("HRTF");
    expect(panner.positionX.value).toBe(3);
    expect(panner.positionY.value).toBe(-1);
    expect(panner.positionZ.value).toBe(7);
    // one of the gains carries the spatial loudness (0.9 * 0.35)
    expect(gains.some((n) => Math.abs((n.node as FakeGain).gain.value - 0.315) < 1e-9)).toBe(
      true
    );
  });

  it("particle blips are throttled to >= 80ms", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    const oscsBefore = h.ctx.count("oscillator"); // chirp and melody
    h.clock.t = 10_000;
    playParticleBlip();
    h.clock.t = 10_050; // within throttle window -> ignored
    playParticleBlip();
    expect(h.ctx.count("oscillator")).toBe(oscsBefore + 1);
    h.clock.t = 10_080; // 80ms elapsed -> allowed
    playParticleBlip();
    expect(h.ctx.count("oscillator")).toBe(oscsBefore + 2);
  });

  it("returns both accent layers to silence between phrases for every skin", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    expect(h.ctx.count("oscillator")).toBe(2);
    const gains = h.ctx.nodes.filter(n => n.kind === "gain").map(n => n.node as FakeGain);
    for (const skin of SKIN_IDS) {
      for (let step = 0; step < 32; step++) {
        h.ctx.currentTime += 1;
        setAmbienceActivity(1, skin);
      }
      // FakeParam remembers the last scheduled value of each envelope.
      expect(gains.slice(1).every(g => g.gain.value === 0)).toBe(true);
    }
  });

  it("switches from synth pulses back to bells without creating voices", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    const count = h.ctx.nodes.length;
    const oscs = h.ctx.nodes.filter(n => n.kind === "oscillator");
    const bell = oscs[oscs.length - 1].node as FakeOsc;
    setAmbienceActivity(0.5, "cyber-mech-forest");
    expect(bell.type).toBe("triangle");
    expect(bell.frequency.value).toBe(293.66);
    h.ctx.currentTime = 0.4;
    setAmbienceActivity(0.5, "cyber-mech-forest");
    expect(bell.frequency.value).toBe(587.33);
    setAmbienceActivity(0.5, "pandora-night");
    expect(bell.type).toBe("sine");
    expect(h.ctx.nodes).toHaveLength(count);
  });

  it("plays eight distinct phrases through the same graph", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    const count = h.ctx.nodes.length;
    const oscs = h.ctx.nodes.filter(n => n.kind === "oscillator");
    const lead = oscs[oscs.length - 1].node as FakeOsc;
    const phrases = new Set<string>();
    for (const id of SKIN_IDS) {
      const melody = [];
      for (let i = 0; i < 16; i++) {
        h.ctx.currentTime += 1;
        setAmbienceActivity(0.5, id);
        melody.push(lead.frequency.value);
      }
      expect(melody.every(pitch => pitch > 0 && Number.isFinite(pitch))).toBe(true);
      phrases.add(melody.join(","));
    }
    expect(phrases.size).toBe(8);
    expect(h.ctx.nodes).toHaveLength(count);
  });

  it("can enable and mute audio when storage writes fail", () => {
    const h = harness();
    h.storage.setItem = () => { throw new Error("quota"); };
    initAudioEngine(h.deps);
    expect(setAudioEnabled(true)).toBe(true);
    expect(setAudioEnabled(false)).toBe(false);
  });

  it("advances melody without adding voices or replaying missed beats", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    const count = h.ctx.nodes.length;
    const oscs = h.ctx.nodes.filter(n => n.kind === "oscillator").map(n => n.node as FakeOsc);
    setAmbienceActivity(0);
    const first = oscs.map(osc => osc.frequency.value);
    for (let i = 1; i <= 8; i++) {
      h.ctx.currentTime = i * 10;
      setAmbienceActivity(0);
    }
    expect(oscs[1].frequency.value).not.toBe(first[1]);
    expect(h.ctx.nodes).toHaveLength(count);
    expect(getAudioDebugState().activeVoiceCount).toBe(0);
  });

  it("interaction SFX synthesize one procedural voice per call when enabled", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    const oscsBefore = h.ctx.count("oscillator");
    playInteractionSfx("tap");
    playInteractionSfx("confirm");
    playInteractionSfx("dismiss");
    expect(h.ctx.count("oscillator")).toBe(oscsBefore + 3);
    expect(getAudioDebugState().activeVoiceCount).toBe(3);
    // muted engine: interaction SFX stays a no-op
    setAudioEnabled(false);
    playInteractionSfx("tap");
    expect(h.ctx.count("oscillator")).toBe(oscsBefore + 3);
  });

  it("repeat enable/disable cycles release one-shot voices and never rebuild the context", () => {
    const h = harness();
    initAudioEngine(h.deps);
    h.clock.t = 20_000;
    for (let i = 0; i < 5; i++) {
      setAudioEnabled(true);
      h.clock.t = 20_000 + i * 200;
      playParticleBlip();
      playInteractionSfx("tap");
      expect(getAudioDebugState().activeVoiceCount).toBe(2);
      setAudioEnabled(false);
      // muting releases the in-flight one-shot voices
      expect(getAudioDebugState().activeVoiceCount).toBe(0);
    }
    // the shared graph is never rebuilt across cycles: exactly one panner /
    // compressor / master chain (blip + SFX voices come and go, but the
    // base graph nodes are created exactly once)
    expect(h.ctx.count("panner")).toBe(1);
    expect(h.ctx.count("compressor")).toBe(1);
    expect(h.ctx.count("bufferSource")).toBe(1); // only the looping noise buffer
    expect(getAudioDebugState().initialized).toBe(true);
    expect(isAudioEnabled()).toBe(false);
    expect(h.storage.getItem(AUDIO_PREF_KEY)).toBe("0");
  });

  it("never issues any network request for audio (zero external sound sources)", async () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    const fetchSpy = vi.fn(() =>
      Promise.resolve(new Response("", { status: 200 }))
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      initAudioEngine(h.deps);
      updateSpatialLoudness({ x: 1, y: 2, z: 3 }, 0.7);
      setAmbienceActivity(0.5);
      h.clock.t = 30_000;
      playParticleBlip();
      playInteractionSfx("confirm");
      setAudioEnabled(false);
      setAudioEnabled(true);
      disposeAudioEngine();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("dispose releases every resource, is idempotent and allows re-init", () => {
    const h = harness({ [AUDIO_PREF_KEY]: "1" });
    initAudioEngine(h.deps);
    updateSpatialLoudness({ x: 0, y: 0, z: 1 }, 0.5);
    h.clock.t = 10_000;
    playParticleBlip();
    expect(getAudioDebugState().activeVoiceCount).toBe(1);

    disposeAudioEngine();
    expect(h.ctx.closeCalls).toBe(1);
    expect(h.ctx.state).toBe("closed");
    const debug = getAudioDebugState();
    expect(debug.initialized).toBe(false);
    expect(debug.activeVoiceCount).toBe(0);
    // every started source was stopped
    const sources = h.ctx.nodes.filter((n) => n.node instanceof FakeSource);
    expect(sources.length).toBeGreaterThan(0);
    for (const s of sources) expect((s.node as FakeSource).stopCalls).toBeGreaterThan(0);

    disposeAudioEngine(); // idempotent
    expect(h.ctx.closeCalls).toBe(1);

    initAudioEngine(h.deps); // re-init builds a fresh graph
    expect(getAudioDebugState().initialized).toBe(true);
  });
});