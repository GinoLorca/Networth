/**
 * Which of the owner's assets earn for them: the mark they put on each one, on every device.
 *
 *   'yes'  it earns: they work with it to make money (an instrument, a camera), or it pays by itself (stocks)
 *   'no'   it does not
 *   none   not marked yet. Networth never marks one by itself, and never reads "not marked" as "does not earn"
 *
 * The mark says what earns, never how much. It is no figure: net worth, the closes and every other page read none of it.
 *
 * It travels in a section of the shared file of its own, `earning: { <key>: { v, at } }` (v null: the mark was taken
 * off). The key is the id of something typed in by hand, and for an account the bank reports an unreadable fingerprint
 * of its provider id, which is the same on every device. A build made before this one keeps a section it does not know
 * whole and never writes in it, so it neither shows a mark nor loses one. The device's copy is `share.earning`, and it
 * is the only one: there is nothing on the account for the two to disagree about.
 *
 * Merging is mark by mark: the later stamp wins; on an equal one a mark beats none, then the smaller value.
 *
 * Pure: no clock (every stamp is handed in), no DOM, no storage. Imports: schema, corrections.
 */

import { ACCOUNT_TYPES } from './schema.js';
import { accountKeys } from './corrections.js';

export const EARNS = Object.freeze(['yes', 'no']);

const MAX_STAMP = 1e14;
/** What a reader of the file takes at most, and what a round writes: the marks made last. */
const READ_MAX = 4000;
export const EARNING_CAP = 1000;
const KEY = /^[A-Za-z0-9_.:-]{1,80}$/;
/** A mark a later version adds is carried and never shown. */
const VALUE = /^[a-z][A-Za-z0-9]{0,31}$/;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/* --------------------------------------------------------------- the marks */

/** The kinds that can be marked: what is owned and kept. Cash is not one, nor is money owed to the owner. */
export function canEarn(type) {
  return Object.hasOwn(ACCOUNT_TYPES, type) && ACCOUNT_TYPES[type].group === 'asset' && type !== 'receivable';
}

/** Where an account's mark is kept, the same on every device; null for one that has no id. */
function keyOf(account) {
  if (!isObject(account)) return null;
  const known = account.source === 'bank' ? accountKeys({ accounts: [account] }).get(account.id) : null;
  const key = known ? known.key : account.id;
  return isKey(key) ? key : null;
}

/** 'yes', 'no', or null while the owner has not said. */
export function earnsOf(state, account) {
  const key = keyOf(account);
  const cell = key === null ? undefined : own(copyOf(state), key);
  return cell && EARNS.includes(cell.v) ? cell.v : null;
}

/**
 * The owner's word on one asset, stamped with the moment and always above the mark it replaces, so that a change made
 * after seeing another device's wins even when this device's clock runs behind.
 * @param {object} state   (mutated)
 * @param {object} account
 * @param {'yes'|'no'|null} value
 * @param {number} nowMs
 * @returns {boolean} true when the mark changed
 */
export function setEarns(state, account, value, nowMs) {
  const next = EARNS.includes(value) ? value : null;
  const key = keyOf(account);
  if (key === null || earnsOf(state, account) === next) return false;
  const copy = copyOf(state);
  const held = own(copy, key);
  const now = Number.isFinite(nowMs) && nowMs > 0 ? Math.round(nowMs) : 0;
  store(state, { ...copy, [key]: { v: next, at: Math.min(MAX_STAMP, Math.max(now, held ? held.at + 2 : 0)) } });
  return true;
}

/** One thing typed on two devices is kept once: the one kept takes the other's mark when it has none of its own. */
export function keepEarns(state, kept, dropped, nowMs) {
  const mark = earnsOf(state, dropped);
  return mark !== null && earnsOf(state, kept) === null && setEarns(state, kept, mark, nowMs);
}

/**
 * The assets that can be marked, by their mark, each list the largest first, with what each list comes to.
 * @param {object} state
 * @param {object[]} accounts                     the assets that count today
 * @param {(account: object) => number} valueOf   what one is worth today, in cents
 */
export function earningSplit(state, accounts, valueOf) {
  const lists = { yes: [], no: [], none: [] };
  for (const account of accounts) {
    if (canEarn(account.type)) lists[earnsOf(state, account) || 'none'].push({ account, cents: Math.max(0, Math.round(valueOf(account) || 0)) });
  }
  const out = { total: 0, count: 0 };
  for (const name of Object.keys(lists)) {
    const rows = lists[name].sort((a, b) => b.cents - a.cents);
    const cents = rows.reduce((n, one) => n + one.cents, 0);
    out[name] = { rows, cents };
    out.total += cents;
    out.count += rows.length;
  }
  return out;
}

/* ------------------------------------------------------------- the section */

/**
 * The section of a shared file, checked (untrusted input): marks under keys, each `{ v, at }` and nothing else. Anything
 * else is null, and refuses the file. The result is a fresh copy.
 */
export function readEarning(raw) {
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length > READ_MAX) return null;
  const out = {};
  for (const key of keys.sort()) {
    const cell = raw[key];
    if (!isKey(key) || !isObject(cell) || Object.keys(cell).some((name) => name !== 'v' && name !== 'at') || !isStamp(cell.at)) return null;
    if (cell.v !== null && !(typeof cell.v === 'string' && VALUE.test(cell.v))) return null;
    out[key] = { v: cell.v, at: cell.at };
  }
  return out;
}

export function isBlankEarning(section) {
  return !isObject(section) || Object.keys(section).length === 0;
}

/** Two sections into one. Either side may be absent or unreadable (read as empty). */
export function mergeEarning(a, b) {
  const x = readEarning(a) || {};
  const y = readEarning(b) || {};
  const out = {};
  for (const key of union(x, y)) out[key] = laterCell(own(x, key), own(y, key));
  return out;
}

function laterCell(p, q) {
  if (!p || !q) return p || q;
  if (p.at !== q.at) return p.at > q.at ? p : q;
  if ((p.v === null) !== (q.v === null)) return p.v === null ? q : p;
  return p.v <= q.v ? p : q;
}

/** The section as a round writes it: at most the 1,000 marks made last. */
export function boundEarning(section) {
  const cells = readEarning(section) || {};
  const keys = Object.keys(cells);
  if (keys.length <= EARNING_CAP) return cells;
  const kept = keys.sort((a, b) => (cells[b].at - cells[a].at) || (a < b ? -1 : 1)).slice(0, EARNING_CAP).sort();
  return Object.fromEntries(kept.map((key) => [key, cells[key]]));
}

/** This device's copy, as it writes it. */
export function exportEarning(state) {
  return copyOf(state);
}

/** Whether bringing the device to `section` (a merged one) would change it. */
export function earningDiffers(state, section) {
  const copy = copyOf(state);
  return !sameCells(mergeEarning(copy, section), copy);
}

/** Bring the device to `section` (a merged one): it takes every mark that wins. */
export function applyEarning(state, section) {
  if (!isObject(state) || !earningDiffers(state, section)) return false;
  store(state, mergeEarning(copyOf(state), section));
  return true;
}

/** The marks of `merged` that differ from this device's own: what arrived, for the earlier copies Undo keeps. */
export function arrivedEarning(local, merged) {
  const x = readEarning(local) || {};
  const y = readEarning(merged) || {};
  return Object.fromEntries(Object.keys(y).filter((key) => !sameCell(own(x, key), y[key])).map((key) => [key, y[key]]));
}

/**
 * Undo of the owner's own change (`store.onRestore`): every mark that differs between the two records takes the one put
 * back, stamped 1 above the highest, so the other devices take the Undo and do not bring the change back.
 * @param {object} before  the record just before the Undo
 * @param {object} after   the record put back (mutated)
 */
export function restampEarning(before, after) {
  if (!isObject(before) || !isObject(after)) return false;
  const was = copyOf(before);
  const now = copyOf(after);
  const out = mergeEarning(was, now);
  let wrote = false;
  for (const key of Object.keys(out)) {
    const from = own(was, key);
    const to = own(now, key);
    const back = to ? to.v : null;
    if ((from ? from.v : null) === back) continue;
    out[key] = { v: back, at: Math.min(MAX_STAMP, out[key].at + 1) };
    wrote = true;
  }
  if (wrote || !sameCells(out, now)) store(after, out);
  return wrote;
}

/* ----------------------------------------------------------------- helpers */

function copyOf(state) {
  return (isObject(state) && isObject(state.share) && readEarning(state.share.earning)) || {};
}

function store(state, section) {
  if (!isObject(state.share)) state.share = { tombs: {} };
  state.share.earning = section;
}

function sameCell(p, q) {
  return !!p && !!q && p.v === q.v && p.at === q.at;
}

function sameCells(x, y) {
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => sameCell(x[key], own(y, key)));
}

function isKey(key) {
  return typeof key === 'string' && KEY.test(key) && !UNSAFE.has(key);
}

function isStamp(x) {
  return Number.isFinite(x) && x >= 0 && x <= MAX_STAMP;
}

function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

function own(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function union(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
}
