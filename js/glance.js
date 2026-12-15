/**
 * The glance on this device (ARCHITECTURE.md section 3.12): glance/<device>.json, the Board's three headline figures for
 * a reader off the device. What the file holds is decided by model/glance.js; this file says when the device writes.
 *
 *  - glance/on.json: the one switch, for every device at once. While it is there (format glance-on/1) the devices write
 *    their glance files; without it none does. It is read on open, when the page comes back, and at most every 5 minutes.
 *    No device writes or removes it: the owner's helper does, in the private repository.
 *  - glance/<device>.json (`exportGlance`): written as the wrap file is (wrap.js makeExporter), but 10 seconds after a change
 *    of the record, only when sharing is on and glance/on.json is there, only when its content changed (the time it was
 *    written is not content), one write at a time. The device id is the wrap's (wrap.js deviceId).
 */

import { store } from './store.js';
import { nowMs } from './model/dates.js';
import { exportGlance, glanceOn } from './model/glance.js';
import { cashAccountOf, isIdleCash } from './model/income.js';
import { makeLedger } from './model/ledger.js';
import { isCountedCash } from './views/income-words.js';
import { putRepoFile, readRepoFile } from './github.js';
import { shareGeneration, shareInfo } from './share.js';
import { deviceId, keyFor, makeExporter, sameContent, usable } from './wrap.js';

const READ_EVERY_MS = 5 * 60 * 1000;
/** Later than the wrap and the shared round (2 seconds), so that its commit seldom lands on the branch at the same moment. */
const SPACING_MS = 10000;

const live = {
  /** glance/on.json: undefined until read, then whether it turns the glance on */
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

/**
 * Whether the Board's cash figure carries its ≈: Cash in hand is part of it (shown, not idle) and is not exactly the
 * owner's latest count (board.js handEst).
 */
export function cashApproxOf(state, at) {
  const account = cashAccountOf(state);
  if (!account || account.hidden || isIdleCash(state, account)) return false;
  const ledger = makeLedger(state, at);
  return !isCountedCash(state, Math.round(ledger.accountValueOn(account.id, ledger.today) || 0));
}

/**
 * The device's glance file as it would be written now, or null when none may be: sharing must be on (`sharing`) and
 * glance/on.json there (`on`).
 */
export function glanceFileContent(state, at, device, { sharing, on }) {
  if (!sharing || on !== true) return null;
  return exportGlance(state, at, device, { cashApprox: cashApproxOf(state, at) });
}

const glanceFile = makeExporter({
  spacingMs: SPACING_MS,
  content: () => glanceFileContent(store.state, nowMs(), deviceId(), { sharing: usable(), on: live.on }),
  write: async (file) => {
    const key = await keyFor(shareGeneration());
    const path = 'glance/' + file.device + '.json';
    await putRepoFile(shareInfo().owner, key, path, (text) => (sameContent(parsed(text), file) ? null : JSON.stringify(file, null, 1) + '\n'), doFetch);
  },
});

/** The store changed: the file follows 2 seconds later when what it would say changed. */
function watch() {
  if (store.rev === seenRev && store.state === seenDoc) return;
  seenRev = store.rev;
  seenDoc = store.state;
  glanceFile.poke();
}

/** Read glance/on.json when the last reading is older than `maxAgeMs`. Never throws. */
export async function readGlanceSwitch(maxAgeMs = READ_EVERY_MS) {
  if (live.reading || !usable() || nowMs() - live.readAt < maxAgeMs) return;
  live.reading = true;
  const gen = shareGeneration();
  try {
    const key = await keyFor(gen);
    const { text } = await readRepoFile(shareInfo().owner, key, 'glance/on.json', doFetch);
    if (gen !== shareGeneration()) return;
    live.on = glanceOn(text);
    live.readAt = nowMs();
    glanceFile.poke();
  } catch { /* read again at the next open */ } finally {
    live.reading = false;
  }
}

/** Call once at boot, after sharing (share.js) has read whether this device holds a key. */
export function initGlance() {
  store.subscribe(watch);
}

/** At load and when the page becomes visible again: the switch is read when due. Never throws. */
export function autoGlance() {
  readGlanceSwitch().catch(() => {});
}
