/**
 * Client-side manifest security scanner for signed `kind:2003` file trees.
 *
 * Flags legacy Python pickle weight formats (`.pkl`, `.pickle`, `.pt`, `.pth`,
 * `.ckpt`, `pytorch_model*.bin`, `adapter_model*.bin`, `training_args.bin`, etc.)
 * that can execute arbitrary Python code on `pickle.load()` / `torch.load()`,
 * as well as executable `.py` files (`--trust-remote-code`).
 */

export interface ManifestSecuritySummary {
  /** Legacy pickle-bearing weight or state files in the signed manifest. */
  pickleFiles: string[];
  /** Executable Python source files (`--trust-remote-code` surface). */
  pythonFiles: string[];
  /** True when safe tensor formats (`.safetensors` / `.gguf`) are present. */
  hasSafeTensors: boolean;
  /** Overall manifest file-format posture. */
  risk: "high" | "caution" | "clean";
}

const PICKLE_EXT_RE = /\.(?:pkl|pickle|pt|pth|ckpt|joblib|dill)$/i;

/**
 * Legacy PyTorch `.bin` files that use Python pickle internally (while excluding
 * benign tokenizer/vocab binary assets like `tokenizer.bin`, `vocab.bin`,
 * `sentencepiece.bpe.model`, `spiece.model`).
 */
const SAFE_BIN_BASENAME_RE =
  /^(?:tokenizer|vocab|merges|spiece|sentencepiece|tiktoken|bpe|added_tokens|special_tokens|added_vocab)[^/]*\.bin$/i;

const PICKLE_BIN_BASENAME_RE =
  /(?:^|\/)(?:pytorch_model|adapter_model|model|consolidated|weights|training_args|optimizer|scheduler|rng_state|zero_pp_rank|mp_rank|bf16_zero_pp_rank)[^/]*\.bin$/i;

const SAFE_WEIGHT_EXT_RE = /\.(?:safetensors|gguf)$/i;
const PYTHON_EXT_RE = /\.py$/i;

export function isPickleRiskFile(filePath: string): boolean {
  const clean = String(filePath || "").trim().replace(/^\/+/, "");
  if (!clean) return false;
  if (PICKLE_EXT_RE.test(clean)) return true;
  if (/\.bin$/i.test(clean)) {
    const base = clean.split("/").pop() || clean;
    if (SAFE_BIN_BASENAME_RE.test(base)) return false;
    return PICKLE_BIN_BASENAME_RE.test(clean);
  }
  return false;
}

export function inspectManifestSecurity(
  files: readonly { name: string }[],
): ManifestSecuritySummary {
  const pickleFiles: string[] = [];
  const pythonFiles: string[] = [];
  let hasSafeTensors = false;

  for (const f of files) {
    const name = String(f?.name || "").trim();
    if (!name) continue;
    if (SAFE_WEIGHT_EXT_RE.test(name)) hasSafeTensors = true;
    if (isPickleRiskFile(name)) pickleFiles.push(name);
    else if (PYTHON_EXT_RE.test(name)) pythonFiles.push(name);
  }

  const risk =
    pickleFiles.length > 0
      ? "high"
      : pythonFiles.length > 0
        ? "caution"
        : "clean";

  return { pickleFiles, pythonFiles, hasSafeTensors, risk };
}
