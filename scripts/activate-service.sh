#!/usr/bin/env bash
# Run on a Linux fleet host with a freshly unpacked service bundle.
# Only entry points change. The previous installation, seeder and queue stay put.
set -euo pipefail
role=${1:?relay or archiver}
release=${2:?absolute staging directory}
mode=${3:---check}
[[ "$release" = /* && -d "$release" ]]
cd "$release"
case "$role" in
  relay)
    live=/opt/nostrface
    files=(server/relay/dist/index.js scripts/relay-sync.mjs scripts/sync-hf-metrics.mjs)
    state=/var/lib/nostrface/events.json
    node server/relay/dist/index.js --help >/dev/null
    node --input-type=module <<'JS'
import { startRelay } from "./server/relay/dist/index.js";
import { createRequire } from "node:module";
createRequire(process.cwd() + "/server/relay/package.json")("ws");
const relay = await startRelay(0);
try {
  const res = await fetch("http://127.0.0.1:" + relay.port + "/stats.json");
  if (!res.ok || !Array.isArray((await res.json()).archives)) throw Error("relay preflight failed");
} finally { await relay.close(); }
JS
    ;;
  archiver)
    live=/home/nostrface/.local/share/nostrface
    files=(scripts/hf-archiver.mjs scripts/sync-hf-spaces.mjs)
    state=/var/lib/nostrface/archiver-queue.json
    node --check scripts/hf-hash-worker.mjs
    node --check scripts/sync-hf-spaces.mjs
    node scripts/hf-archiver.mjs --self-test >/dev/null
    ;;
  *) exit 2 ;;
esac
echo "$role preflight passed"
[[ "$mode" != --check ]] || exit 0
[[ "$release" == /opt/nostrface-releases/* ]]

archiver_health() {
  node --env-file=/etc/nostrface/archiver.env --input-type=module - "$1" <<'JS'
const res = await fetch("http://127.0.0.1:" + (process.env.ARCHIVER_PORT || 7778) + "/health", {
  headers: {"x-archiver-secret": process.env.ARCHIVER_SECRET || ""}, signal: AbortSignal.timeout(4000)
});
const health = await res.json();
if (!res.ok || !health.ok) process.exit(1);
if (
  process.argv[2] === "idle" &&
  (health.stats?.running !== 0 ||
    health.stats?.queued !== 0 ||
    Boolean(health.xray?.active) ||
    (health.xray?.queued ?? 0) > 0)
) {
  console.error("Live archiver is busy or missing queue statistics. No restart performed.");
  process.exit(1);
}
JS
}

archiver_state_idle() {
  node -e '
    const {jobs} = JSON.parse(require("fs").readFileSync(process.argv[1]));
    if (!Array.isArray(jobs) || jobs.some(j => ["running","queued"].includes(j.status))) {
      process.exit(1);
    }
  ' "$state"
}

if [[ "$mode" == --schedule ]]; then
  [[ "$role" == archiver ]] || { echo "--schedule is only supported for archiver" >&2; exit 2; }
  [[ -x "$release/activate-service.sh" ]] || { echo "Missing $release/activate-service.sh" >&2; exit 1; }
  if archiver_state_idle 2>/dev/null && archiver_health idle 2>/dev/null; then
    echo "Archiver is already idle — activating immediately."
    exec bash "$release/activate-service.sh" archiver "$release" --activate
  fi
  unit_upgrade="nostrface-archiver-upgrade.service"
  systemctl stop "$unit_upgrade" 2>/dev/null || true
  systemctl reset-failed "$unit_upgrade" 2>/dev/null || true
  watcher="$release/wait-and-activate.sh"
  cat > "$watcher" <<EOF
#!/usr/bin/env bash
set -euo pipefail
release='$release'
state='$state'
for attempt in \$(seq 1 4320); do
  if node -e 'const {jobs}=JSON.parse(require("fs").readFileSync(process.argv[1])); process.exit(Array.isArray(jobs) && !jobs.some(j => ["running","queued"].includes(j.status)) ? 0 : 1)' "\$state" 2>/dev/null && \\
     node --env-file=/etc/nostrface/archiver.env --input-type=module -e 'const r=await fetch("http://127.0.0.1:"+(process.env.ARCHIVER_PORT||7778)+"/health",{headers:{"x-archiver-secret":process.env.ARCHIVER_SECRET||""},signal:AbortSignal.timeout(4000)}); const h=await r.json(); process.exit(r.ok && h.ok && h.stats?.running===0 && h.stats?.queued===0 && !h.xray?.active && !(h.xray?.queued>0) ? 0 : 1);' 2>/dev/null; then
    echo "[\$(date -u +%FT%TZ)] Archiver idle — activating \$release"
    exec bash "\$release/activate-service.sh" archiver "\$release" --activate
  fi
  sleep 20
done
echo "[\$(date -u +%FT%TZ)] Timed out after 24h waiting for archiver to become idle." >&2
exit 1
EOF
  chmod 700 "$watcher"
  systemd-run --unit=nostrface-archiver-upgrade \
    --description="NostrFace deferred archiver upgrade ($release)" \
    --collect \
    "$watcher"
  echo "Scheduled archiver upgrade for $release once current tasks finish."
  echo "Check status:  systemctl status nostrface-archiver-upgrade"
  echo "Follow logs:   journalctl -u nostrface-archiver-upgrade -f"
  exit 0
fi

[[ "$mode" == --activate ]]
unit=nostrface-$role.service
systemctl is-active --quiet "$unit"
exec 9>"/run/lock/nostrface-$role.lock"
flock -n 9
backup="$release/previous"
mkdir -m 700 "$backup"
for file in "${files[@]}"; do
  test -f "$release/$file"
  if [[ -f "$live/$file" ]]; then
    cp -a "$live/$file" "$backup/${file##*/}"
  fi
done

# Scope NIP-11 metadata edits to the single relay vhost, never all of nginx.
config=
if [[ "$role" == relay ]]; then
  config=$(realpath -e "${4:?nginx relay vhost}")
  [[ "$config" == /etc/nginx/* ]]
  grep -q '"supported_nips"' "$config"
  cp -p "$config" "$backup/nginx.conf"
  before=$(curl -fsS --max-time 25 http://127.0.0.1:7777/stats.json |
    node -pe 'JSON.parse(require("fs").readFileSync(0)).archives.length')
  (( before > 0 ))
else
  # An interrupted HF download would start again from zero. Fail closed
  # if we cannot account for the daemon's persisted work.
  if ! archiver_state_idle; then
    echo "Archiver busy or queue unreadable. No restart performed." >&2
    exit 1
  fi
fi
cp -p "$state" "$backup/state.json"
if [[ "$role" == relay && -f /var/lib/nostrface/events.db ]]; then
  cp -p /var/lib/nostrface/events.db "$backup/events.db"
fi

rollback() {
  local rc=$?
  trap - EXIT
  set +e
  echo "Activation failed. Restoring previous $role entry points." >&2
  for file in "${files[@]}"; do
    if [[ -f "$backup/${file##*/}" ]]; then
      cp -a "$backup/${file##*/}" "$live/$file.restore.$$" &&
        mv -Tf "$live/$file.restore.$$" "$live/$file"
    else
      rm -f "$live/$file"
    fi
  done
  if [[ "$config" != "" ]]; then
    cp -p "$backup/nginx.conf" "$config" && nginx -t && systemctl reload nginx
  fi
  systemctl restart "$unit"
  exit "$rc"
}
if [[ "$role" == archiver ]]; then archiver_health idle; fi
trap rollback EXIT
for file in "${files[@]}"; do
  ln -s "$release/$file" "$live/$file.next.$$"
  mv -Tf "$live/$file.next.$$" "$live/$file"
done
systemctl restart "$unit"
healthy=0
for attempt in {1..75}; do
  sleep 1
  systemctl is-active --quiet "$unit" || continue
  if [[ "$role" == relay ]]; then
    if curl -fs --max-time 15 http://127.0.0.1:7777/stats.json |
      node -e 'const j=JSON.parse(require("fs").readFileSync(0)); process.exit(j.archives.length >= Number(process.argv[1]) ? 0 : 1)' "$before" 2>/dev/null; then
      healthy=1
      break
    fi
  else
    if archiver_health ready; then
      healthy=1
      break
    fi
  fi
done
[[ "$healthy" == 1 ]]
if [[ "$role" == relay ]]; then
  if [[ -x /usr/local/bin/nf-relay ]] && systemctl cat "$unit" 2>/dev/null | grep -q '/usr/local/bin/nf-relay'; then
    version=$(/usr/local/bin/nf-relay --version | awk '{print $2}')
  else
    version=$(node -p 'require("./server/relay/package.json").version')
  fi
  [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+[-.a-zA-Z0-9]*$ ]]
  sed -i -E '/"supported_nips"/{s/"version":"[^"]+"/"version":"'"$version"'"/;s/\[1,9,11,35,56\]/[1,9,11,25,28,35,56]/;}' "$config"
  grep -E '"supported_nips":\[1,9,11,(25,)?28,35,56\]' "$config" | grep -F "\"version\":\"$version\"" >/dev/null
  nginx -t
  systemctl reload nginx
fi
trap - EXIT
echo "$unit healthy. Prior files and state snapshot retained at $backup"
