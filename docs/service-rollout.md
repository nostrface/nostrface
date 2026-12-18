# Relay and archiver rollout

Run these commands from the repository root with Node 22 and pnpm.

```sh
scripts/build-service-bundle.sh
node scripts/test-service-bundle.mjs
```

The test extracts the archive, checks the archiver and relay, and syncs signed model,
chat and OAP events between two loopback relays. The bundle contains production
dependencies for both services. Keep the seeder on its own installation.

## Deploy one host at a time

Upgrade the mirrors first, then the primary. Verify the SHA-256 of the transferred
`.tmp/nostrface-services.tar.gz` and extract it into a fresh directory under
`/opt/nostrface-releases/`. Keep that directory while any service or rollback
link uses it. Run the helper from the same checkout as the build. On the Linux
host, with RELEASE set to the absolute directory and VHOST to the relay nginx file,
the commands are

```sh
bash activate-service.sh relay "$RELEASE" --check
bash activate-service.sh relay "$RELEASE" --activate "$VHOST"
```

Activation expects the fleet's existing systemd units and paths. It saves entry
points, nginx configuration and a state snapshot in `previous/`. If startup,
catalog count or nginx checks fail, it attempts to restore the old entry points
and configuration and restart the service. Check the journal after a failure.
The live database stays in place. Restoring an older snapshot can lose new events.

Compare the sorted archive hashes from each host's `/stats.json` after sync.
Check NIP-11 and the mirror sync timers before moving on.

## Archiver

Use a separate release directory on the archiver host. Pause incoming submissions
and automatic scheduling during the maintenance window. Wait for both running
and queued counts to reach zero. An interrupted download starts over. The helper
checks persisted and live counts, but a new submission could race the restart.

```sh
bash activate-service.sh archiver "$RELEASE" --check
bash activate-service.sh archiver "$RELEASE" --activate
```

Check authenticated `/health` and `/queue` before resuming submissions. Native
OAP dual emission remains opt-in via `ARCHIVER_OAP_DUAL_EMIT=1`. Configure
`ARCHIVER_OAP_TREE_DIR` and a publicly readable `ARCHIVER_OAP_TREE_URL` for
detached trees before enabling it for large archives.
