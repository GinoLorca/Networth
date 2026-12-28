/**
 * The brief on this device (ARCHITECTURE.md section 3.13): brief/<device>.json, the figures the owner's financial helper
 * outside the app reads in words. What the file holds is decided by model/brief.js; this file says when the device writes,
 * as glance.js does for the glance, with a switch of its own:
 *
 *  - brief/on.json (format brief-on/1): the one switch, for every device at once. Without it no device writes a brief.
 *    It is read on open, when the page comes back, and at most every 5 minutes. No device writes or removes it.
 *  - brief/<device>.json: written 15 seconds after a change of the record, only when sharing is on, the switch is there
 *    and the content changed (the time it was written is not content), one write at a time. Never for the sample game.
 */

import { store } from './store.js';
import { nowMs } from './model/dates.js';
import { exportBrief } from './model/brief.js';
import { briefOn } from './model/briefform.js';
import { putRepoFile, readRepoFile } from './github.js';
import { shareGeneration, shareInfo } from './share.js';
import { deviceId, keyFor, makeExporter, sameContent, usable } from './wrap.js';

const READ_EVERY_MS = 5 * 60 * 1000;
/** Later than the glance (10 seconds), so that its commit seldom lands on the branch at the same moment. */
const SPACING_MS = 15000;

const live = {
  /** brief/on.json: undefined until read, then whether it turns the brief on */
  on: undefined,
  readAt: 0,
  reading: false,
};

let seenRev = -1;
let seenDoc = null;

function doFetch(url, init) {
  return fetch(url, init);
}

function parsed(text) {
  try { return JSON.parse(text); } catch { return null; }
}

/** The device's brief file as it would be written now, or null when none may be: sharing on, and brief/on.json there. */
export function briefFileContent(state, at, device, { sharing, on }) {
  return sharing && on === true ? exportBrief(state, at, device) : null;
}

const briefFile = makeExporter({
  spacingMs: SPACING_MS,
  content: () => briefFileContent(store.state, nowMs(), deviceId(), { sharing: usable(), on: live.on }),
  write: async (file) => {
    const key = await keyFor(shareGeneration());
    await putRepoFile(shareInfo().owner, key, 'brief/' + file.device + '.json', (text) => (sameContent(parsed(text), file) ? null : JSON.stringify(file, null, 1) + '\n'), doFetch);
  },
});

function watch() {
  if (store.rev === seenRev && store.state === seenDoc) return;
  seenRev = store.rev;
  seenDoc = store.state;
  if (live.on === true) briefFile.poke();
}

/** Read brief/on.json when the last reading is older than `maxAgeMs`. Never throws. */
export async function readBriefSwitch(maxAgeMs = READ_EVERY_MS) {
  if (live.reading || !usable() || nowMs() - live.readAt < maxAgeMs) return;
  live.reading = true;
  const gen = shareGeneration();
  try {
    const key = await keyFor(gen);
    const { text } = await readRepoFile(shareInfo().owner, key, 'brief/on.json', doFetch);
    if (gen !== shareGeneration()) return;
    live.on = briefOn(text);
    live.readAt = nowMs();
    if (live.on) briefFile.poke();
  } catch { /* read again at the next open */ } finally {
    live.reading = false;
  }
}

/** Call once at boot, after sharing (share.js) has read whether this device holds a key. */
export function initBrief() {
  store.subscribe(watch);
}

/** At load and when the page becomes visible again: the switch is read when due. Never throws. */
export function autoBrief() {
  readBriefSwitch().catch(() => {});
}
