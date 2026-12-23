#!/usr/bin/env bash
# Build an isolated, relocatable Node runtime for relay and archiver hosts.
set -euo pipefail
cd "$(dirname "$0")/.."
out=${1:-.tmp/nostrface-services.tar.gz}
stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
pnpm --filter @nostrface/core --filter @nostrface/relay build
mkdir -p "$stage"/{packages/core,server/relay,scripts} "$(dirname "$out")"
cp package.json pnpm-workspace.yaml pnpm-lock.yaml "$stage/"
for pkg in packages/core server/relay; do
  cp "$pkg/package.json" "$stage/$pkg/"
  cp -R "$pkg/dist" "$stage/$pkg/"
done
cp scripts/{relay-sync,sync-hf-metrics,sync-hf-spaces,run-tracker-scrape,hf-archiver,hf-hash-worker,magnet-metadata}.mjs "$stage/scripts/"
(
  cd "$stage"
  # The deployed services use pure JS. Do not copy platform-specific addons,
  # install the seeder, or depend on pnpm being installed on the remote host.
  pnpm install --prod --frozen-lockfile --ignore-scripts --no-optional
  node server/relay/dist/index.js --help >/dev/null
  node scripts/hf-archiver.mjs --self-test
  node --check scripts/relay-sync.mjs
  node --check scripts/sync-hf-metrics.mjs
)
tar_flags=()
if tar --version 2>/dev/null | grep -qi bsdtar; then
  tar_flags+=(--no-xattrs --no-mac-metadata)
fi
COPYFILE_DISABLE=1 tar ${tar_flags[@]+"${tar_flags[@]}"} --exclude='*.node' --exclude='*/prebuilds' \
  --exclude='.modules.yaml' --exclude='.pnpm-workspace-state-v1.json' \
  -czf "$stage/service.tar.gz" -C "$stage" package.json packages server scripts node_modules
mv "$stage/service.tar.gz" "$out"
