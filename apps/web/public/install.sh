#!/bin/sh
# NostrFace CLI installer — https://nostrface.co/install.sh
# Default: installs zero-runtime native `nf` + `nf-relay` binaries (Rust `nf-rs`, fallback Go `nf-go`).
# Override runtime via NF_FLAVOR=rust|go|node.
set -eu

FLAVOR="${NF_FLAVOR:-auto}"
BIN_DIR="${NOSTRFACE_BIN:-$HOME/.local/bin}"
INSTALL_DIR="${NOSTRFACE_HOME:-$HOME/.local/share/nostrface}"
TARBALL_URL="${NOSTRFACE_TARBALL_URL:-https://nostrface.co/releases/nostrface-cli.tar.gz}"

say() { printf '[nostrface] %s\n' "$*"; }
die() { printf '[nostrface] error: %s\n' "$*" >&2; exit 1; }

command -v curl >/dev/null 2>&1 || die "curl is required"

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nostrface-install.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

verify_sha256() {
  file="$1"
  sums="$2"
  name="$3"
  [ -s "$sums" ] || die "Missing or empty SHA256SUMS file while verifying $name"
  expected="$(awk -v n="$name" '$2 == n || $2 == ("*" n) { print tolower($1); exit }' "$sums" 2>/dev/null || true)"
  [ -n "$expected" ] || die "SHA-256 entry for $name not found in SHA256SUMS"
  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print tolower($1)}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{print tolower($1)}')"
  elif command -v openssl >/dev/null 2>&1; then
    actual="$(openssl dgst -sha256 "$file" | awk '{print tolower($NF)}')"
  else
    die "sha256sum, shasum, or openssl is required to verify SHA-256 integrity"
  fi
  [ "$actual" = "$expected" ] || die "SHA-256 mismatch for $name (got $actual, expected $expected)"
  say "Verified SHA-256 ($name)"
}

install_rust() {
  os="$(uname -s)"
  arch="$(uname -m)"
  ext="tar.gz"
  bin_ext=""
  case "${os}:${arch}" in
    Darwin:arm64|Darwin:aarch64) target="aarch64-apple-darwin" ;;
    Darwin:x86_64)               target="x86_64-apple-darwin" ;;
    Linux:x86_64|Linux:amd64)    target="x86_64-unknown-linux-gnu" ;;
    Linux:aarch64|Linux:arm64)   target="aarch64-unknown-linux-gnu" ;;
    MINGW*:x86_64|MINGW*:amd64|MSYS*:x86_64|MSYS*:amd64|CYGWIN*:x86_64|CYGWIN*:amd64|MINGW*:aarch64|MINGW*:arm64|MSYS*:aarch64|MSYS*:arm64)
      target="x86_64-pc-windows-msvc"
      ext="zip"
      bin_ext=".exe"
      ;;
    *) return 1 ;;
  esac

  latest_url="$(curl -fsSLI -o /dev/null -w '%{url_effective}' https://github.com/nostrface/nf-rs/releases/latest 2>/dev/null || true)"
  tag="${latest_url##*/}"
  case "$tag" in
    v*) ;;
    *) return 1 ;;
  esac

  asset="nf-${tag}-${target}.${ext}"
  base="https://github.com/nostrface/nf-rs/releases/download/${tag}"
  say "Downloading native Rust CLI (nf-rs ${tag}, ${target})..."
  curl -fsSL "${base}/${asset}" -o "${TMP_DIR}/${asset}" 2>/dev/null || return 1
  curl -fsSL "${base}/SHA256SUMS" -o "${TMP_DIR}/SHA256SUMS" 2>/dev/null || return 1
  verify_sha256 "${TMP_DIR}/${asset}" "${TMP_DIR}/SHA256SUMS" "$asset" || return 1
  mkdir -p "$BIN_DIR" "${TMP_DIR}/extract"
  if [ "$ext" = "zip" ]; then
    if command -v unzip >/dev/null 2>&1; then
      unzip -q "${TMP_DIR}/${asset}" -d "${TMP_DIR}/extract" || return 1
    elif command -v tar >/dev/null 2>&1 && tar -xf "${TMP_DIR}/${asset}" -C "${TMP_DIR}/extract" 2>/dev/null; then
      :
    elif command -v powershell.exe >/dev/null 2>&1; then
      NF_ZIP="${TMP_DIR}/${asset}" NF_DST="${TMP_DIR}/extract" powershell.exe -NoProfile -NonInteractive -Command 'Expand-Archive -Force -LiteralPath $env:NF_ZIP -DestinationPath $env:NF_DST' >/dev/null || return 1
    else
      return 1
    fi
  else
    tar -xzf "${TMP_DIR}/${asset}" -C "${TMP_DIR}/extract"
  fi
  nf_bin="$(find "${TMP_DIR}/extract" -maxdepth 2 -type f -name "nf${bin_ext}" | head -n 1 || true)"
  [ -n "$nf_bin" ] && [ -f "$nf_bin" ] || return 1
  chmod +x "$nf_bin" 2>/dev/null || true
  mv -f "$nf_bin" "${BIN_DIR}/nf${bin_ext}"
  nf_relay_bin="$(find "${TMP_DIR}/extract" -maxdepth 2 -type f -name "nf-relay${bin_ext}" | head -n 1 || true)"
  if [ -n "$nf_relay_bin" ] && [ -f "$nf_relay_bin" ]; then
    chmod +x "$nf_relay_bin" 2>/dev/null || true
    mv -f "$nf_relay_bin" "${BIN_DIR}/nf-relay${bin_ext}"
    say "Installed: ${BIN_DIR}/nf${bin_ext} + ${BIN_DIR}/nf-relay${bin_ext} (nf-rs ${tag}, zero runtime)"
  else
    say "Installed: ${BIN_DIR}/nf${bin_ext} (nf-rs ${tag}, zero runtime)"
  fi
  return 0
}

install_go() {
  raw_os="$(uname -s | tr '[:upper:]' '[:lower:]')"
  arch="$(uname -m)"
  case "$arch" in
    x86_64|amd64)  arch="amd64" ;;
    aarch64|arm64) arch="arm64" ;;
    *) return 1 ;;
  esac
  bin_ext=""
  case "$raw_os" in
    darwin|linux) os="$raw_os" ;;
    mingw*|msys*|cygwin*) os="windows"; bin_ext=".exe" ;;
    *) return 1 ;;
  esac

  asset="nf-${os}-${arch}${bin_ext}"
  base="https://github.com/nostrface/nf-go/releases/latest/download"
  say "Downloading static Go CLI (nf-go, ${os}/${arch})..."
  if ! curl -fsSL "${base}/${asset}" -o "${TMP_DIR}/${asset}" 2>/dev/null; then
    if [ "$os" = "windows" ] && [ "$arch" = "arm64" ]; then
      asset="nf-windows-amd64.exe"
      curl -fsSL "${base}/${asset}" -o "${TMP_DIR}/${asset}" 2>/dev/null || return 1
    else
      return 1
    fi
  fi
  curl -fsSL "${base}/SHA256SUMS" -o "${TMP_DIR}/SHA256SUMS" 2>/dev/null || return 1
  verify_sha256 "${TMP_DIR}/${asset}" "${TMP_DIR}/SHA256SUMS" "$asset" || return 1
  mkdir -p "$BIN_DIR"
  chmod +x "${TMP_DIR}/${asset}" 2>/dev/null || true
  mv -f "${TMP_DIR}/${asset}" "${BIN_DIR}/nf${bin_ext}"
  say "Installed: ${BIN_DIR}/nf${bin_ext} (nf-go, zero runtime)"
  return 0
}

install_node() {
  command -v node >/dev/null 2>&1 || die "Node.js >= 22 is required for NF_FLAVOR=node. Install from https://nodejs.org/"
  node_major="$(node -p 'Number(process.versions.node.split(".")[0])')"
  if [ "$node_major" -lt 22 ]; then
    die "Node.js >= 22 is required (found $(node -v))."
  fi

  say "Downloading NostrFace Node.js CLI + relay bundle..."
  tarball_name="${TARBALL_URL##*/}"
  if [ -f "$TARBALL_URL" ]; then
    cp "$TARBALL_URL" "${TMP_DIR}/cli.tar.gz"
    tarball_dir="$(dirname "$TARBALL_URL")"
    if [ -n "${NOSTRFACE_TARBALL_SHA256:-}" ]; then
      printf '%s  %s\n' "$NOSTRFACE_TARBALL_SHA256" "$tarball_name" > "${TMP_DIR}/NODE_SHA256SUMS"
      verify_sha256 "${TMP_DIR}/cli.tar.gz" "${TMP_DIR}/NODE_SHA256SUMS" "$tarball_name"
    elif [ -f "${tarball_dir}/SHA256SUMS" ]; then
      verify_sha256 "${TMP_DIR}/cli.tar.gz" "${tarball_dir}/SHA256SUMS" "$tarball_name"
    else
      die "Missing ${tarball_dir}/SHA256SUMS (or NOSTRFACE_TARBALL_SHA256) to verify local tarball $tarball_name"
    fi
  else
    curl -fsSL "$TARBALL_URL" -o "${TMP_DIR}/cli.tar.gz"
    if [ -n "${NOSTRFACE_TARBALL_SHA256:-}" ]; then
      printf '%s  %s\n' "$NOSTRFACE_TARBALL_SHA256" "$tarball_name" > "${TMP_DIR}/NODE_SHA256SUMS"
    else
      sums_url="${TARBALL_URL%/*}/SHA256SUMS"
      curl -fsSL "$sums_url" -o "${TMP_DIR}/NODE_SHA256SUMS" || die "Could not fetch $sums_url to verify $tarball_name"
    fi
    verify_sha256 "${TMP_DIR}/cli.tar.gz" "${TMP_DIR}/NODE_SHA256SUMS" "$tarball_name"
  fi

  rm -rf "$INSTALL_DIR"
  mkdir -p "$INSTALL_DIR" "$BIN_DIR"
  tar -xzf "${TMP_DIR}/cli.tar.gz" -C "$INSTALL_DIR"

  say "Installing runtime dependencies in $INSTALL_DIR..."
  cd "$INSTALL_DIR"
  if command -v pnpm >/dev/null 2>&1; then
    pnpm_cmd="pnpm"
  else
    command -v npx >/dev/null 2>&1 || die "pnpm or npx is required"
    pnpm_cmd="npx --yes pnpm@10"
  fi

  $pnpm_cmd install --prod --frozen-lockfile --filter @nostrface/core --filter @nostrface/relay --filter @nostrface/cli >/dev/null
  $pnpm_cmd -r rebuild >/dev/null 2>&1 || true

  chmod +x "$INSTALL_DIR/apps/cli/dist/cli.js" "$INSTALL_DIR/server/relay/dist/index.js" 2>/dev/null || true
  case "$(uname -s)" in
    MINGW*|MSYS*|CYGWIN*)
      cat > "$BIN_DIR/nf" <<EOF
#!/bin/sh
exec node "$INSTALL_DIR/apps/cli/dist/cli.js" "\$@"
EOF
      cat > "$BIN_DIR/nf-relay" <<EOF
#!/bin/sh
exec node "$INSTALL_DIR/server/relay/dist/index.js" "\$@"
EOF
      chmod +x "$BIN_DIR/nf" "$BIN_DIR/nf-relay" 2>/dev/null || true
      win_install_dir="$(cd "$INSTALL_DIR" && pwd -W 2>/dev/null || printf '%s' "$INSTALL_DIR")"
      printf '@echo off\r\nnode "%s/apps/cli/dist/cli.js" %%*\r\n' "$win_install_dir" > "$BIN_DIR/nf.cmd"
      printf '@echo off\r\nnode "%s/server/relay/dist/index.js" %%*\r\n' "$win_install_dir" > "$BIN_DIR/nf-relay.cmd"
      ;;
    *)
      ln -sf "$INSTALL_DIR/apps/cli/dist/cli.js" "$BIN_DIR/nf"
      ln -sf "$INSTALL_DIR/server/relay/dist/index.js" "$BIN_DIR/nf-relay"
      ;;
  esac

  say "Installed:"
  say "  $BIN_DIR/nf"
  say "  $BIN_DIR/nf-relay"
}

case "$FLAVOR" in
  auto)
    install_rust || install_go || die "No pre-built binary matched $(uname -s)/$(uname -m). Try NF_FLAVOR=node or Docker."
    ;;
  rust)
    install_rust || die "Could not install nf-rs for $(uname -s)/$(uname -m). Check https://github.com/nostrface/nf-rs/releases"
    ;;
  go)
    install_go || die "Could not install nf-go for $(uname -s)/$(uname -m). Check https://github.com/nostrface/nf-go/releases"
    ;;
  node)
    install_node
    ;;
  *)
    die "Unknown NF_FLAVOR='$FLAVOR' (expected auto, rust, go, or node)"
    ;;
esac

case ":${PATH:-}:" in
  *":$BIN_DIR:"*) ;;
  *)
    say ""
    say "Add $BIN_DIR to your PATH:"
    say "  export PATH=\"$BIN_DIR:\$PATH\""
    ;;
esac

say ""
say "Try it now:"
say "  nf search \"qwen\""
say "  nf pledge                   # interactive autopilot seeder (capped disk + upload)"
say "  nf pull Qwen/Qwen4-35B-A3B --seed"
say "  nf serve --port 8765        # drop-in local HF_ENDPOINT proxy"
