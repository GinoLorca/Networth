/**
 * This device's own counts of its finished months, for the other devices (model/months.js says what a cell holds and which
 * device's count a month takes).
 *
 *   noteMonths(state, device, nowMs)   bring this device's cells up to its record; true when one changed
 *
 * The counts are the ledger's (spendRows), read as if this device were alone, so what another device counted never comes back
 * as this one's. What the owner tapped in and the payments only a tick shows are in none: every device has the ticks itself.
 *
 * Pure: no clock (`nowMs` is given), no DOM, no storage.
 */

import { makeLedger } from './ledger.js';
import { heldAccounts, heldRows, monthSpan, monthsName, putMonths } from './months.js';

const MAX_STAMP = 1e14;

export function noteMonths(state, device, nowMs) {
  if (state === null || typeof state !== 'object' || typeof device !== 'string' || !device) return false;
  const ledger = makeLedger(state, nowMs, { alone: true });
  const { shown } = heldAccounts(state);
  const rows = heldRows(state, ledger.today);
  const paid = ledger.paidByHand();
  const counts = new Map();
  const spent = new Map(); // month -> the ledger's rows
  for (const [name, held] of rows) {
    const ym = name.slice(-7);
    const id = shown.get(name.slice(0, -8));
    if (!spent.has(ym)) { const { from, to } = monthSpan(state, ym); spent.set(ym, ledger.spendRows(from, to)); }
    const c = {};
    for (const tx of spent.get(ym)) {
      if (tx.accountId !== id || tx.source === 'manual') continue;
      const category = typeof tx.category === 'string' && tx.category ? tx.category : 'other';
      c[category] = (c[category] || 0) + (tx.flow === 'in' ? -1 : 1) * Math.round(tx.amount);
    }
    counts.set(name, { ...held, c, s: [], k: {} });
  }
  const ofRow = new Map();
  if (paid.by.size || paid.cuts.length) {
    for (const tx of state.txs) if (tx && shownKey(shown, tx.accountId)) ofRow.set(tx.id, shownKey(shown, tx.accountId) + '|' + String(tx.day).slice(0, 7));
  }
  for (const [key, id] of paid.by) { const count = counts.get(ofRow.get(id)); if (count) count.s.push(key); }
  for (const { key, id, cents } of paid.cuts) { const count = counts.get(ofRow.get(id)); if (count) count.k[key] = (count.k[key] || 0) + cents; }
  return putMonths(state, monthsName(state, device), new Set(shown.keys()), counts, newestSaid(state), nowMs);
}

function shownKey(shown, accountId) {
  for (const [key, id] of shown) if (id === accountId) return key;
  return null;
}

/** The stamp of the newest thing the owner said that can move a purchase: a correction, a decision, a payment or its tick. */
function newestSaid(state) {
  const share = state.share !== null && typeof state.share === 'object' ? state.share : {};
  let newest = 0;
  const look = (x, depth) => {
    if (x === null || typeof x !== 'object' || depth > 8) return;
    for (const key of Object.keys(x)) {
      const v = x[key];
      if (typeof v === 'number') { if ((key === 'at' || key === 'editedAt' || key === 'payeeAt') && v > newest && v <= MAX_STAMP) newest = v; } else look(v, depth + 1);
    }
  };
  for (const part of [share.corrections, share.spending, share.flows, (Array.isArray(state.recurring) ? state.recurring : []).filter((one) => one && one.byHand === true)]) look(part, 0);
  return newest;
}
