/**
 * What the owner says about their expenses that no bank can know, on every device (the shared file's `spending` section):
 *
 *   fix:<row>            'fixed' (it has to be paid as it is) or 'flexible' (it can be tightened): where a line of Expenses stands
 *   plan:<category>      { cents, every, from, since, month }: a flexible expense as an amount and how often. The amount a
 *                        month it comes to is the category's target (settings.targets, model/flowsection.js), the one figure
 *                        every other page and an older build read; `month` is that figure, so a target changed elsewhere since
 *                        is no longer this plan, and stands as an amount a month
 *   paid:<payment>|<day> { how, cents }: a payment the owner ticked: what it was (its amount may change later), and how it was
 *                        paid: 'cash' (with cash taken out), 'own' (from where no linked account shows it), or the key of the
 *                        bank's row that paid it (corrections.rowWhere); null while nobody has said
 *   bill:<payment>       the category of a payment the owner sends, when they chose one
 *
 * Each cell is { v, at }, v null when it was taken back. Merged cell by cell: the later stamp wins; on an equal one a value
 * beats none, then the smaller text. A build made before this one keeps the section whole and never writes in it. The device's
 * copy is `share.spending`, and it is the only one.
 *
 * Pure: no clock (every stamp is handed in), no DOM, no storage.
 */

import { CADENCES, CATEGORIES } from './schema.js';
import { isYmd, startOfMonth, monthOf, endOfMonth, addDays } from './dates.js';
import { occurrences } from './book.js';
import { noteTarget } from './flowsection.js';

const MAX_STAMP = 1e14;
const READ_MAX = 6000;
/** What a round writes at most: the cells changed last. */
export const SPENDING_CAP = 2000;
const KEY = /^[a-z]{1,12}:[A-Za-z0-9_.:|-]{1,120}$/;
const TEXT = /^[A-Za-z0-9_.:|-]{1,80}$/;
const ROW_KEY = /^[if][0-9a-f]{13}$/;
const AMOUNT_MAX = 1e10;
/** How often a flexible expense comes round. */
export const EVERY = Object.freeze(['weekly', 'biweekly', 'semimonthly', 'monthly']);

/* --------------------------------------------------------------- the cells */

/** The value of a cell, or null. */
export function said(state, key) {
  const cell = own(copyOf(state), key);
  return cell ? cell.v : null;
}

/** Write a cell, stamped with the moment and always above the one it replaces. True when its value changed. */
export function say(state, key, value, nowMs) {
  if (!isObject(state) || !isKey(key)) return false;
  const v = value === null || value === undefined ? null : valueOf(value);
  if (v === undefined) return false;
  const copy = copyOf(state);
  const held = own(copy, key);
  if (held ? same(held.v, v) : v === null) return false;
  const now = Number.isFinite(nowMs) && nowMs > 0 ? Math.round(nowMs) : 0;
  store(state, { ...copy, [key]: { v, at: Math.min(MAX_STAMP, Math.max(now, held ? held.at + 2 : 0)) } });
  return true;
}

/* ------------------------------------------------------- fixed or flexible */

/** 'fixed', 'flexible', or null while the line stands where it does by itself. */
export function kindSaid(state, row) {
  const v = said(state, 'fix:' + row);
  return v === 'fixed' || v === 'flexible' ? v : null;
}

export function setKind(state, row, kind, nowMs) {
  return say(state, 'fix:' + row, kind === 'fixed' || kind === 'flexible' ? kind : null, nowMs);
}

/* ---------------------------------------------------------- a flexible plan */

/** What an amount every so often comes to in an average month, in cents. */
export function monthlyOf(cents, every) {
  return Math.round(cents * CADENCES[every].perYear / 12);
}

/**
 * The plan of a category: what the owner holds it to, and how often; null with none. A target set as an amount a month (on the
 * plan of money in and out, or on an older build) is one too.
 * @returns {{ category: string, cents: number, every: string, from: string|null, since: string|null, month: number }|null}
 */
export function planFor(state, category) {
  const targets = isObject(state) && isObject(state.settings) && isObject(state.settings.targets) ? state.settings.targets : {};
  const month = own(targets, category);
  if (!Number.isInteger(month) || month <= 0) return null;
  const v = said(state, 'plan:' + category);
  if (isPlan(v) && v.month === month) return { category, cents: v.cents, every: v.every, from: v.from, since: v.since, month };
  return { category, cents: month, every: 'monthly', from: null, since: null, month };
}

/** Set the plan of a category (its target follows), or clear both with null. */
export function setPlan(state, category, plan, today, nowMs) {
  if (!Object.hasOwn(CATEGORIES, category)) return false;
  if (plan === null) {
    if (!planFor(state, category)) return false;
    noteTarget(state, category, null, nowMs);
    say(state, 'plan:' + category, null, nowMs);
    return true;
  }
  if (!isObject(plan) || !isAmount(plan.cents) || !EVERY.includes(plan.every) || !isYmd(today)) return false;
  const month = monthlyOf(plan.cents, plan.every);
  if (!(month > 0)) return false;
  const next = { cents: plan.cents, every: plan.every, from: isYmd(plan.from) ? plan.from : today, month, since: startOfMonth(monthOf(today)) };
  const held = planFor(state, category);
  if (held && ['cents', 'every', 'from', 'month'].every((name) => held[name] === next[name])) return false;
  noteTarget(state, category, month, nowMs);
  say(state, 'plan:' + category, next, nowMs);
  return true;
}

/**
 * What the plan comes to in one calendar month: its amount times the days it falls on there, so a plan of every 2 weeks holds
 * three in some months. Null for a month before the one it was set in.
 * @returns {{ cents: number, times: number }|null}
 */
export function planIn(plan, ym, today) {
  if (ym < (plan.since ? monthOf(plan.since) : monthOf(today))) return null;
  if (plan.every === 'monthly' || !plan.from) return { cents: plan.cents, times: 1 };
  const times = occurrences({ cadence: plan.every, anchor: plan.from }, addDays(startOfMonth(ym), -1), endOfMonth(ym)).length;
  return { cents: plan.cents * times, times };
}

function isPlan(v) {
  return isObject(v) && isAmount(v.cents) && EVERY.includes(v.every) && isYmd(v.from) && isYmd(v.since) && isAmount(v.month);
}

/* --------------------------------------------------------- a ticked payment */

const paidKey = (id, day) => 'paid:' + id + '|' + day;

/** What was said of a payment ticked for that day: { how: 'cash'|'own'|<row key>|null, cents: number|null }. */
export function paidSaid(state, id, day) {
  const v = said(state, paidKey(id, day));
  if (!isObject(v)) return { how: null, cents: null };
  return { how: v.how === 'cash' || v.how === 'own' || (typeof v.how === 'string' && ROW_KEY.test(v.how)) ? v.how : null, cents: isAmount(v.cents) ? v.cents : null };
}

/** Say how a ticked payment was paid (null: nobody has said), keeping what it came to. */
export function setPaid(state, id, day, how, cents, nowMs) {
  return say(state, paidKey(id, day), { how: how === undefined ? null : how, cents: isAmount(cents) ? cents : null }, nowMs);
}

/**
 * A payment's amount is about to change: every tick it carries keeps what was paid at the time.
 * @param {object} entry  the payment, before the change
 */
export function keepPaid(state, entry, nowMs) {
  for (const day of Object.keys(isObject(entry.marks) ? entry.marks : {})) {
    const mark = entry.marks[day];
    if (!isObject(mark) || mark.paid !== true || !isYmd(day)) continue;
    const held = paidSaid(state, entry.id, day);
    if (held.cents === null) setPaid(state, entry.id, day, held.how, entry.amount, nowMs);
  }
}

/* ------------------------------------------------------ a payment's category */

export function billSaid(state, id) {
  const v = said(state, 'bill:' + id);
  return typeof v === 'string' && Object.hasOwn(CATEGORIES, v) ? v : null;
}

export function setBill(state, id, category, nowMs) {
  return say(state, 'bill:' + id, Object.hasOwn(CATEGORIES, category || '') ? category : null, nowMs);
}

/* ------------------------------------------------------------- the section */

/** The section of a shared file, checked (untrusted input); null refuses the file. The result is a fresh copy. */
export function readSpending(raw) {
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length > READ_MAX) return null;
  const out = {};
  for (const key of keys.sort()) {
    const cell = raw[key];
    if (!isKey(key) || !isObject(cell) || Object.keys(cell).some((name) => name !== 'v' && name !== 'at') || !isStamp(cell.at)) return null;
    const v = cell.v === null ? null : valueOf(cell.v);
    if (v === undefined) return null;
    out[key] = { v, at: cell.at };
  }
  return out;
}

/** A value a cell may hold: a short text, or a flat object of short texts, whole numbers and nulls; undefined for anything else. */
function valueOf(v) {
  if (typeof v === 'string') return TEXT.test(v) ? v : undefined;
  if (!isObject(v)) return undefined;
  const names = Object.keys(v).sort();
  if (!names.length || names.length > 8) return undefined;
  const out = {};
  for (const name of names) {
    const one = v[name];
    if (!/^[a-z][A-Za-z0-9]{0,15}$/.test(name) || name === 'constructor') return undefined;
    if (one !== null && !Number.isSafeInteger(one) && !(typeof one === 'string' && TEXT.test(one))) return undefined;
    out[name] = one;
  }
  return out;
}

export function isBlankSpending(section) {
  return !isObject(section) || Object.keys(section).length === 0;
}

/** Two sections into one. Either side may be absent or unreadable (read as empty). */
export function mergeSpending(a, b) {
  const x = readSpending(a) || {};
  const y = readSpending(b) || {};
  const out = {};
  for (const key of union(x, y)) out[key] = laterCell(own(x, key), own(y, key));
  return out;
}

function laterCell(p, q) {
  if (!p || !q) return p || q;
  if (p.at !== q.at) return p.at > q.at ? p : q;
  if ((p.v === null) !== (q.v === null)) return p.v === null ? q : p;
  return JSON.stringify(p.v) <= JSON.stringify(q.v) ? p : q;
}

/** The section as a round writes it: at most the cells changed last. */
export function boundSpending(section) {
  const cells = readSpending(section) || {};
  const keys = Object.keys(cells);
  if (keys.length <= SPENDING_CAP) return cells;
  const kept = keys.sort((a, b) => (cells[b].at - cells[a].at) || (a < b ? -1 : 1)).slice(0, SPENDING_CAP).sort();
  return Object.fromEntries(kept.map((key) => [key, cells[key]]));
}

/** This device's copy, as it writes it. */
export function exportSpending(state) {
  return copyOf(state);
}

/** Whether bringing the device to `section` (a merged one) would change it. */
export function spendingDiffers(state, section) {
  const copy = copyOf(state);
  return !sameCells(mergeSpending(copy, section), copy);
}

export function applySpending(state, section) {
  if (!isObject(state) || !spendingDiffers(state, section)) return false;
  store(state, mergeSpending(copyOf(state), section));
  return true;
}

/** The cells of `merged` that differ from this device's own: what arrived, for the earlier copies Undo keeps. */
export function arrivedSpending(local, merged) {
  const x = readSpending(local) || {};
  const y = readSpending(merged) || {};
  return Object.fromEntries(Object.keys(y).filter((key) => !sameCell(own(x, key), y[key])).map((key) => [key, y[key]]));
}

/**
 * Undo of the owner's own change (`store.onRestore`): every cell that differs between the two records takes the value put back,
 * stamped 1 above the highest, so the other devices take the Undo.
 */
export function restampSpending(before, after) {
  if (!isObject(before) || !isObject(after)) return false;
  const was = copyOf(before);
  const now = copyOf(after);
  const out = mergeSpending(was, now);
  let wrote = false;
  for (const key of Object.keys(out)) {
    const from = own(was, key);
    const to = own(now, key);
    const back = to ? to.v : null;
    if (same(from ? from.v : null, back)) continue;
    out[key] = { v: back, at: Math.min(MAX_STAMP, out[key].at + 1) };
    wrote = true;
  }
  if (wrote || !sameCells(out, now)) store(after, out);
  return wrote;
}

/* ----------------------------------------------------------------- helpers */

/** The device's copy, checked once for each object it is (a render asks it many times). */
const read = new WeakMap();
function copyOf(state) {
  const raw = isObject(state) && isObject(state.share) ? state.share.spending : null;
  if (!isObject(raw)) return {};
  if (!read.has(raw)) read.set(raw, readSpending(raw) || {});
  return read.get(raw);
}

function store(state, section) {
  if (!isObject(state.share)) state.share = { tombs: {} };
  state.share.spending = section;
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function sameCell(p, q) {
  return !!p && !!q && p.at === q.at && same(p.v, q.v);
}

function sameCells(x, y) {
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => sameCell(x[key], own(y, key)));
}

function isKey(key) {
  return typeof key === 'string' && KEY.test(key);
}

function isAmount(x) {
  return Number.isInteger(x) && x > 0 && x <= AMOUNT_MAX;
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
