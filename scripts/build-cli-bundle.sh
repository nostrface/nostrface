#!/usr/bin/env bash
# Package pre-built @nostrface/{core,relay,cli} into apps/web/public/releases/nostrface-cli.tar.gz
# so `curl -fsSL https://nostrface.co/install.sh | sh` works with zero TypeScript build step.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT/apps/web/public/releases"
OUT_FILE="$OUT_DIR/nostrface-cli.tar.gz"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

cd "$ROOT"
pnpm --filter @nostrface/core --filter @nostrface/relay --filter @nostrface/cli build >/dev/null

mkdir -p "$STAGE/packages/core" "$STAGE/server/relay" "$STAGE/apps/cli" "$OUT_DIR"

cp "$ROOT/package.json" "$ROOT/pnpm-workspace.yaml" "$ROOT/pnpm-lock.yaml" "$STAGE/"
cp "$ROOT/packages/core/package.json" "$STAGE/packages/core/"
cp -R "$ROOT/packages/core/dist" "$STAGE/packages/core/"
cp "$ROOT/server/relay/package.json" "$STAGE/server/relay/"
cp -R "$ROOT/server/relay/dist" "$STAGE/server/relay/"
cp "$ROOT/apps/cli/package.json" "$STAGE/apps/cli/"
cp -R "$ROOT/apps/cli/dist" "$STAGE/apps/cli/"

# Only ship the current build. In particular, a stale core without the native
# OAP signer would cause an import failure before the CLI can parse arguments.
test -s "$STAGE/packages/core/dist/oap-records.js"
test -s "$STAGE/packages/core/dist/oap.js"

chmod +x "$STAGE/apps/cli/dist/cli.js" "$STAGE/server/relay/dist/index.js"
if tar --version 2>/dev/null | grep -qi bsdtar; then
  COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata -czf "$OUT_FILE" -C "$STAGE" .
else
  COPYFILE_DISABLE=1 tar -czf "$OUT_FILE" -C "$STAGE" .
fi
if command -v sha256sum >/dev/null 2>&1; then
  (cd "$OUT_DIR" && sha256sum "$(basename "$OUT_FILE")" > SHA256SUMS)
else
  (cd "$OUT_DIR" && shasum -a 256 "$(basename "$OUT_FILE")" > SHA256SUMS)
fi
ls -lh "$OUT_FILE" "$OUT_DIR/SHA256SUMS"
