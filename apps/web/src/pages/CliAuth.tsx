/**
 * CLI Auth (`/cli-auth`) — Zero-server, end-to-end encrypted loopback handoff
 * for `nf login` (`nf-cli-auth-v1`).
 *
 * Security properties:
 *   1. Reads `#port=<P>&state=<S>&pub=<P256_UNCOMPRESSED_HEX>` strictly from
 *      the URL hash fragment (never sent to any server) and strips the hash
 *      immediately via `history.replaceState`.
 *   2. The 6-char verification code is NEVER in the URL — the user must read
 *      it from their own terminal and type it in before Authorize unlocks.
 *   3. Encrypts `{ v: 1, state, nsec }` using ephemeral P-256 ECDH +
 *      HKDF-SHA256(salt=state, info="nostrface-cli-auth-v1:" + code) +
 *      AES-256-GCM(aad=state + ":" + browserPubHex), so even loopback sniffers
 *      or misconfigured proxies only see ciphertext.
 *   4. Offers a 1-click "Separate CLI-Only Key" mode so users who don't want
 *      to export their browser nsec can still provision a dedicated CLI key.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  ShieldAlert,
  ShieldCheck,
  Terminal,
} from "lucide-react";
import { generateSecretKey, getPublicKey, nip19 } from "nostr-tools";
import {
  exportLocalKeyHex,
  hasLocalKey,
  isNip07Available,
  loadOrCreateLocalKey,
} from "@nostrface/core";
import { Badge, Button, CopyCommand, Panel } from "../components/ui";
import { useProfile } from "../lib/profiles";
import UserAvatar from "../components/UserAvatar";
import { coolName } from "../lib/coolName";
import { usePageTitle } from "../lib/i18n";

interface HandshakeParams {
  port: number;
  state: string;
  cliPubHex: string;
}

function parseHandshakeHash(rawHash: string): HandshakeParams | null {
  const hash = rawHash.replace(/^#/, "");
  if (!hash) return null;
  const sp = new URLSearchParams(hash);
  const portNum = Number(sp.get("port") || "0");
  const state = (sp.get("state") || "").trim().toLowerCase();
  const cliPubHex = (sp.get("pub") || "").trim().toLowerCase();
  if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) return null;
  if (!/^[0-9a-f]{16,128}$/.test(state)) return null;
  if (!/^04[0-9a-f]{128}$/.test(cliPubHex)) return null;
  return { port: portNum, state, cliPubHex };
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(hex.length / 2);
  const out = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

function normalizeCode(raw: string): string {
  return raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
}

function normalizeNsecInput(input: string): { nsec: string; pubkey: string; npub: string } {
  const trimmed = input.trim();
  let sk: Uint8Array;
  if (trimmed.startsWith("nsec1")) {
    const decoded = nip19.decode(trimmed);
    if (decoded.type !== "nsec" || !(decoded.data instanceof Uint8Array) || decoded.data.length !== 32) {
      throw new Error("Invalid nsec1... key");
    }
    sk = decoded.data;
  } else if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    sk = hexToBytes(trimmed.toLowerCase());
  } else {
    throw new Error("Expected nsec1... or 64-character hex secret key");
  }
  const pubkey = getPublicKey(sk);
  return { nsec: nip19.nsecEncode(sk), pubkey, npub: nip19.npubEncode(pubkey) };
}

function createFreshIdentity(): { nsec: string; pubkey: string; npub: string } {
  const sk = generateSecretKey();
  const pubkey = getPublicKey(sk);
  return { nsec: nip19.nsecEncode(sk), pubkey, npub: nip19.npubEncode(pubkey) };
}

interface EphemeralBrowserKey {
  privateKey: CryptoKey;
  pubHex: string;
}

async function encryptCallbackPayload(
  params: HandshakeParams,
  normalizedCode: string,
  nsec: string,
  browserKey: EphemeralBrowserKey,
): Promise<{ v: 1; state: string; pub: string; iv: string; ct: string }> {
  const subtle = window.crypto?.subtle;
  if (!subtle) {
    throw new Error("WebCrypto is unavailable in this browser context.");
  }

  const cliPubKey = await subtle.importKey(
    "raw",
    hexToBytes(params.cliPubHex),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );

  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: cliPubKey },
    browserKey.privateKey,
    256,
  );

  const hkdfKey = await subtle.importKey("raw", sharedBits, "HKDF", false, ["deriveKey"]);
  const encoder = new TextEncoder();
  const aesKey = await subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: encoder.encode(params.state),
      info: encoder.encode(`nostrface-cli-auth-v1:${normalizedCode}`),
    },
    hkdfKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );

  const iv = new Uint8Array(new ArrayBuffer(12));
  window.crypto.getRandomValues(iv);
  const aad = encoder.encode(`${params.state}:${browserKey.pubHex}`);
  const plaintext = encoder.encode(JSON.stringify({ v: 1, state: params.state, nsec }));

  const ctBuf = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad, tagLength: 128 },
    aesKey,
    plaintext,
  );

  return {
    v: 1,
    state: params.state,
    pub: browserKey.pubHex,
    iv: bytesToHex(iv),
    ct: bytesToHex(new Uint8Array(ctBuf)),
  };
}

export default function CliAuth() {
  usePageTitle("Link NostrFace CLI — NostrFace");

  const [params] = useState<HandshakeParams | null>(() =>
    typeof window !== "undefined" ? parseHandshakeHash(window.location.hash) : null,
  );

  // Strip #port=...&state=...&pub=... from URL bar & history immediately
  useEffect(() => {
    if (typeof window !== "undefined" && window.location.hash) {
      try {
        window.history.replaceState(null, "", window.location.pathname + window.location.search);
      } catch {
        /* ignore */
      }
    }
  }, []);

  // Reusable per-session browser P-256 key so retrying after a code typo works
  const browserEcdhRef = useRef<EphemeralBrowserKey | null>(null);

  const nip07Present = isNip07Available();
  const [hasExistingLocal, setHasExistingLocal] = useState<boolean>(() => hasLocalKey());
  const [localHex, setLocalHex] = useState<string | null>(() => exportLocalKeyHex());
  const [separateIdentity, setSeparateIdentity] = useState<{
    nsec: string;
    pubkey: string;
    npub: string;
  }>(() => createFreshIdentity());
  const [mode, setMode] = useState<"browser" | "separate" | "paste">("browser");
  const [pastedNsec, setPastedNsec] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "linked" | "error">("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [linkedNpub, setLinkedNpub] = useState<string | null>(null);
  const [copiedFallback, setCopiedFallback] = useState(false);

  const browserIdentity = useMemo(() => {
    if (!localHex) return null;
    try {
      const sk = hexToBytes(localHex);
      const pubkey = getPublicKey(sk);
      return {
        nsec: nip19.nsecEncode(sk),
        pubkey,
        npub: nip19.npubEncode(pubkey),
      };
    } catch {
      return null;
    }
  }, [localHex]);

  const profile = useProfile(browserIdentity?.pubkey ?? "");

  const activeSelection = useMemo(() => {
    if (mode === "separate") return separateIdentity;
    if (mode === "paste") {
      if (!pastedNsec.trim()) return null;
      try {
        return normalizeNsecInput(pastedNsec);
      } catch {
        return null;
      }
    }
    return browserIdentity;
  }, [mode, pastedNsec, browserIdentity, separateIdentity]);

  const normalizedCode = useMemo(() => normalizeCode(codeInput), [codeInput]);

  const generateBrowserKey = useCallback(() => {
    const { secretKey } = loadOrCreateLocalKey();
    setLocalHex(bytesToHex(secretKey));
    setHasExistingLocal(true);
    setMode("browser");
    setErrorMsg(null);
  }, []);

  const authorizeCli = useCallback(async () => {
    if (!params) return;
    setErrorMsg(null);

    if (normalizedCode.length !== 6) {
      setErrorMsg("Enter the 6-character verification code printed in your terminal.");
      return;
    }

    let chosen = activeSelection;
    if (mode === "browser" && !chosen) {
      const { secretKey, pubkey } = loadOrCreateLocalKey();
      setLocalHex(bytesToHex(secretKey));
      setHasExistingLocal(true);
      chosen = { nsec: nip19.nsecEncode(secretKey), pubkey, npub: nip19.npubEncode(pubkey) };
    }
    if (mode === "paste") {
      try {
        chosen = normalizeNsecInput(pastedNsec);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : "Invalid secret key");
        return;
      }
    }
    if (!chosen) {
      setErrorMsg("No signing key ready to link.");
      return;
    }

    setStatus("sending");
    try {
      if (!browserEcdhRef.current) {
        const kp = await window.crypto.subtle.generateKey(
          { name: "ECDH", namedCurve: "P-256" },
          false,
          ["deriveBits"],
        );
        const rawPub = new Uint8Array(await window.crypto.subtle.exportKey("raw", kp.publicKey));
        browserEcdhRef.current = {
          privateKey: kp.privateKey,
          pubHex: bytesToHex(rawPub),
        };
      }

      const envelope = await encryptCallbackPayload(
        params,
        normalizedCode,
        chosen.nsec,
        browserEcdhRef.current,
      );

      const res = await fetch(`http://127.0.0.1:${params.port}/callback`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(envelope),
        signal: AbortSignal.timeout(8000),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        npub?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok) {
        throw new Error(data?.error || `CLI returned HTTP ${res.status}`);
      }
      setLinkedNpub(data.npub || chosen.npub);
      setStatus("linked");
    } catch (err) {
      setStatus("error");
      setErrorMsg(
        err instanceof Error
          ? err.message
          : "Could not reach local CLI on 127.0.0.1. If your CLI runs remotely or over Tor, use the manual fallback below.",
      );
    }
  }, [params, normalizedCode, activeSelection, mode, pastedNsec]);

  const copyNsecForFallback = useCallback(async () => {
    const nsec = activeSelection?.nsec;
    if (!nsec) return;
    try {
      await navigator.clipboard.writeText(nsec);
      setCopiedFallback(true);
      window.setTimeout(() => setCopiedFallback(false), 2000);
    } catch {
      /* ignore */
    }
  }, [activeSelection]);

  const canSubmit =
    status !== "sending" &&
    normalizedCode.length === 6 &&
    (mode !== "paste" || Boolean(activeSelection));

  return (
    <main className="mx-auto max-w-[640px] px-4 sm:px-6 py-10 space-y-6">
      <header className="space-y-2">
        <div className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold uppercase tracking-widest text-primary">
          <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
          <span>E2E Encrypted Loopback · Zero Server</span>
        </div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-ink">
          Link NostrFace CLI
        </h1>
        <p className="text-sm text-ink-dim leading-relaxed">
          Transfers a Nostr signing key directly from this browser to your local{" "}
          <code className="font-mono text-xs text-ink">nf</code> CLI on{" "}
          <code className="font-mono text-xs text-ink">127.0.0.1</code> using ephemeral P-256 ECDH +
          AES-256-GCM encryption bound to your terminal code.
        </p>
      </header>

      {!params ? (
        <Panel className="p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-2 font-mono text-xs font-semibold text-ink">
            <Terminal className="w-4 h-4 text-primary" aria-hidden="true" />
            <span>Start from your terminal</span>
          </div>
          <p className="text-xs sm:text-sm text-ink-dim leading-relaxed">
            Run <code className="font-mono text-xs text-ink">nf login</code> in your terminal to
            open an encrypted loopback session and type the 6-character code printed there.
          </p>
          <CopyCommand command="nf login" />
          <div className="pt-2 border-t border-edge flex items-center justify-between gap-2 font-mono text-xs">
            <Link to="/cli" className="text-primary hover:underline">
              Install nf CLI →
            </Link>
            <Link to="/settings" className="text-ink-dim hover:text-primary hover:underline">
              Manage Browser Key
            </Link>
          </div>
        </Panel>
      ) : status === "linked" ? (
        <Panel className="p-6 border-ok/50 bg-ok-tint/25 space-y-4">
          <div className="flex items-center gap-2 font-display text-lg font-bold text-ok">
            <CheckCircle2 className="w-5 h-5" aria-hidden="true" />
            <span>CLI Linked Successfully</span>
          </div>
          <p className="text-sm text-ink leading-relaxed">
            Your local <code className="font-mono text-xs">nf</code> CLI decrypted and saved your
            key to <code className="font-mono text-xs">~/.config/nostrface/nkey</code> (mode{" "}
            <code className="font-mono text-xs">0600</code>). Keep that file safely backed up. You
            can close this tab and return to your terminal.
          </p>
          {linkedNpub && (
            <div className="rounded border border-edge bg-panel px-3 py-2 font-mono text-xs text-ink break-all">
              {linkedNpub}
            </div>
          )}
        </Panel>
      ) : (
        <Panel className="p-5 sm:p-6 space-y-5">
          {/* Irrevocable private key warning */}
          <div className="rounded border border-warn/50 bg-warn-tint/25 p-3.5 flex items-start gap-2.5 text-xs text-ink leading-relaxed">
            <ShieldAlert className="w-4 h-4 text-warn shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <span className="font-semibold">Irrevocable secret key transfer:</span> unlike OAuth
              tokens, a Nostr <code className="font-mono">nsec</code> cannot be revoked. Only
              continue if <strong>you personally ran</strong>{" "}
              <code className="font-mono">nf login</code> in your terminal — or choose{" "}
              <strong>Separate CLI-Only Key</strong> below to keep your browser identity isolated.
            </div>
          </div>

          {/* Mandatory Terminal Verification Code Input */}
          <div className="rounded border border-primary/45 bg-primary-tint/15 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <label
                htmlFor="cli-auth-code"
                className="font-mono text-[11px] font-semibold uppercase tracking-widest text-primary"
              >
                Enter 6-Character Terminal Code
              </label>
              <span className="font-mono text-[11px] text-ink-faint">
                127.0.0.1:{params.port} · max 3 tries
              </span>
            </div>
            <p className="text-xs text-ink-dim">
              For your safety, this code is never included in the URL. Type the code printed by{" "}
              <code className="font-mono text-ink">nf login</code> in your terminal:
            </p>
            <input
              id="cli-auth-code"
              type="text"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              placeholder="XXX-XXX"
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={9}
              className="w-full sm:w-56 rounded border border-primary/60 bg-bg px-3.5 py-2 font-mono text-xl font-bold tracking-[0.22em] uppercase text-ink placeholder:text-ink-faint/50 focus:border-primary focus:outline-none"
            />
          </div>

          {/* Identity Selector */}
          <div className="space-y-3">
            <div className="flex items-center gap-2 flex-wrap font-mono text-xs">
              <button
                type="button"
                onClick={() => setMode("browser")}
                className={`rounded border px-3 py-1.5 font-semibold cursor-pointer transition-colors ${
                  mode === "browser"
                    ? "border-primary bg-primary-tint text-primary"
                    : "border-edge bg-panel-subtle text-ink-dim hover:text-ink"
                }`}
              >
                {hasExistingLocal ? "Use Browser Key" : "Create & Share Key"}
              </button>
              <button
                type="button"
                onClick={() => setMode("separate")}
                className={`rounded border px-3 py-1.5 font-semibold cursor-pointer transition-colors ${
                  mode === "separate"
                    ? "border-primary bg-primary-tint text-primary"
                    : "border-edge bg-panel-subtle text-ink-dim hover:text-ink"
                }`}
              >
                Separate CLI-Only Key
              </button>
              <button
                type="button"
                onClick={() => setMode("paste")}
                className={`rounded border px-3 py-1.5 font-semibold cursor-pointer transition-colors ${
                  mode === "paste"
                    ? "border-primary bg-primary-tint text-primary"
                    : "border-edge bg-panel-subtle text-ink-dim hover:text-ink"
                }`}
              >
                Paste Existing nsec
              </button>
            </div>

            {mode === "browser" ? (
              browserIdentity ? (
                <div className="rounded border border-edge bg-panel-subtle p-3.5 flex items-center gap-3">
                  <UserAvatar
                    pubkey={browserIdentity.pubkey}
                    picture={profile?.picture}
                    name={profile?.name || coolName(browserIdentity.pubkey)}
                    size={36}
                  />
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-display text-sm font-bold text-ink truncate">
                        {profile?.name || coolName(browserIdentity.pubkey)}
                      </span>
                      <Badge tone="verified">Browser Local Key</Badge>
                    </div>
                    <div className="font-mono text-[11px] text-ink-faint break-all">
                      {browserIdentity.npub}
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded border border-edge bg-panel-subtle p-4 space-y-2.5">
                  <p className="text-xs text-ink-dim leading-relaxed">
                    {nip07Present
                      ? "You're signed in with a NIP-07 browser extension (which rightly never exports its private key). Switch to 'Separate CLI-Only Key', generate a shared key below, or paste an existing nsec."
                      : "No local browser key is stored yet. Clicking below generates a fresh secp256k1 keypair saved in both this browser and your CLI so your identity stays in sync."}
                  </p>
                  <button
                    type="button"
                    onClick={generateBrowserKey}
                    className="rounded border border-primary/50 bg-primary-tint px-3 py-1.5 font-mono text-xs font-semibold text-primary hover:bg-primary hover:text-on-primary transition-colors cursor-pointer"
                  >
                    Generate Fresh Shared Key
                  </button>
                </div>
              )
            ) : mode === "separate" ? (
              <div className="rounded border border-edge bg-panel-subtle p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <Lock className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                    <span className="font-mono text-xs font-semibold text-ink">
                      Isolated CLI-Only Keypair
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSeparateIdentity(createFreshIdentity())}
                    className="font-mono text-[11px] text-primary hover:underline cursor-pointer"
                  >
                    Regenerate
                  </button>
                </div>
                <p className="text-xs text-ink-dim leading-relaxed">
                  Never touches or exports your browser key. Generates a brand-new key strictly for{" "}
                  <code className="font-mono text-ink">~/.config/nostrface/nkey</code>:
                </p>
                <div className="rounded border border-edge bg-bg px-2.5 py-1.5 font-mono text-[11px] text-ink break-all">
                  {separateIdentity.npub}
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <label htmlFor="cli-auth-nsec" className="block font-mono text-xs text-ink-dim">
                  Secret key (<code className="text-ink">nsec1...</code> or 64-char hex — encrypted
                  before sending to <code className="text-ink">127.0.0.1:{params.port}</code>)
                </label>
                <input
                  id="cli-auth-nsec"
                  type="password"
                  value={pastedNsec}
                  onChange={(e) => setPastedNsec(e.target.value)}
                  placeholder="nsec1..."
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded border border-edge-strong bg-bg px-3 py-2 font-mono text-xs text-ink focus:border-primary focus:outline-none"
                />
                {activeSelection && (
                  <p className="font-mono text-[11px] text-ok break-all">
                    Valid key → {activeSelection.npub}
                  </p>
                )}
              </div>
            )}
          </div>

          {errorMsg && (
            <div
              role="alert"
              className="rounded border border-danger/50 bg-danger-tint/25 p-3.5 space-y-2.5 font-mono text-xs text-danger"
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorMsg}</span>
              </div>
              {activeSelection && (
                <div className="pt-2 border-t border-danger/30 text-ink-dim space-y-2">
                  <p>Manual headless / SSH / Tor fallback — copy your nsec and run:</p>
                  <CopyCommand command="nf key import" compact />
                  <button
                    type="button"
                    onClick={() => void copyNsecForFallback()}
                    className="inline-flex items-center gap-1.5 rounded border border-edge-strong bg-panel px-2.5 py-1 text-[11px] font-semibold text-ink hover:border-primary hover:text-primary cursor-pointer"
                  >
                    {copiedFallback ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
                        <span className="text-ok">Copied nsec</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Copy nsec to clipboard</span>
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-between gap-3 pt-2 border-t border-edge flex-wrap">
            <div className="inline-flex items-center gap-1.5 font-mono text-[11px] text-ink-faint">
              <ShieldCheck className="w-3.5 h-3.5 text-ok" aria-hidden="true" />
              <span>P-256 ECDH + AES-256-GCM · loopback only</span>
            </div>
            <Button
              type="button"
              onClick={() => void authorizeCli()}
              disabled={!canSubmit}
            >
              {status === "sending" ? "Encrypting & Linking…" : "Authorize Local CLI"}
            </Button>
          </div>
        </Panel>
      )}
    </main>
  );
}
