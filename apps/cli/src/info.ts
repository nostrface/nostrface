/**
 * ow info <org/model>: resolve the best trusted kind-2003 event for a model id
 * from the relay pool (ranked via nostr-social-graph WoT), print the parsed event,
 * publisher profile name, social relation, and magnet.
 */

import { magnetForEvent } from "./magnet.js";
import { resolveModelEvent } from "./download.js";
import {
  resolveCliProfileNames,
  type CliSocialGraph,
  type CliSocialGraphOptions,
} from "./social-graph.js";

export interface InfoOptions {
  revision?: string;
  authors?: string[];
  wot?: CliSocialGraphOptions;
  socialGraph?: CliSocialGraph | null;
}

export async function runInfo(
  modelId: string,
  relays: string[],
  write: (s: string) => void = (s) => process.stdout.write(s),
  opts: InfoOptions = {},
): Promise<number> {
  if (relays.length === 0) {
    throw new Error("info: no relays configured (use --relay or --relays)");
  }
  const { selected: latest, filteredOut, socialGraph } = await resolveModelEvent({
    modelId,
    relays,
    revision: opts.revision,
    authors: opts.authors,
    wot: opts.wot,
    socialGraph: opts.socialGraph,
  });
  if (!latest) {
    const errMsg =
      filteredOut && filteredOut > 0
        ? `no trusted kind-2003 event found for ${modelId} (${filteredOut} hidden by social graph WoT; pass --no-wot to include)`
        : "no kind-2003 event found for " + modelId;
    write(
      JSON.stringify({ ok: false, error: errMsg, ...(filteredOut ? { filteredOut } : {}) }) + "\n",
    );
    return 1;
  }

  const magnet = magnetForEvent(latest);
  const social = socialGraph ? socialGraph.getRelation(latest.event.pubkey) : undefined;
  const names = await resolveCliProfileNames([latest.event.pubkey], relays, {
    cacheDir: socialGraph?.cacheDir ?? opts.wot?.cacheDir,
    noPublicRelays: opts.wot?.noPublicRelays,
  }).catch(() => new Map<string, string>());
  const publisherName = names.get(latest.event.pubkey.toLowerCase()) ?? null;

  write(
    JSON.stringify(
      {
        ok: true,
        modelId: latest.modelId,
        title: latest.title,
        license: latest.license,
        architecture: latest.architecture,
        quantization: latest.quantization,
        params: latest.params,
        type: latest.type,
        revision: latest.revision,
        upstream: latest.upstream,
        formats: latest.formats,
        totalSize: latest.totalSize,
        infoHash: latest.infoHashHex,
        infoHashV2: latest.infoHashV2,
        ...(latest.oapContentId ? { oapContentId: latest.oapContentId } : {}),
        trackers: latest.trackers,
        files: latest.files,
        webSeeds: latest.webSeeds,
        webSeedEntries: latest.webSeedEntries,
        categories: latest.categories,
        description: latest.description,
        pubkey: latest.event.pubkey,
        ...(publisherName ? { publisherName } : {}),
        ...(social ? { social } : {}),
        created_at: latest.event.created_at,
        magnet,
        event: latest.event,
      },
      null,
      2,
    ) + "\n",
  );
  return 0;
}
