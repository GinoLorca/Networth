/**
 * What a finished month cost, on every device (the shared file's `months` section).
 *
 * Each device reads the bank for itself, so one that was linked later, or that never saw an account the bank link has since
 * dropped, holds less of a past month than another. Every device therefore puts what it counted in the file, account by
 * account and by category, and a month reads the same on all of them.
 *
 *   <device>|<account>|<month>   { v: { d, n, h, c, s?, k?, e?, seen }, at }
 *     d, n   the bank's posted rows of the account in the month: how many different ones, and how many in all
 *     h      a fingerprint of those rows together: equal on two devices that hold the same ones
 *     c      what they come to by category, in cents, net of refunds, as the ledger counts them
 *     s      the payments the owner sends that a row of them paid: '<payment>|<day>' (handpaid.js), so no tick counts beside it
 *     k      what cash taken out paid of a ticked payment, in cents: it is already off `c`
 *     e      how the owner's corrections changed `c` while the rows stayed the same: [stamp, { category: cents }]
 *     seen   the newest of the owner's corrections `c` was counted with
 *
 * Never a purchase, a merchant, a day or a balance; the account and the device are hashes. A device writes its own cells
 * (monthnote.js) and reads the others'. Merged cell by cell, the later stamp wins. A build made before this one keeps the
 * section whole. The device's copy is `share.months`, and `share.monthsBy` is the name its own cells go under.
 *
 * Which figures a month takes (`elect`), the same on every device:
 * - by account, never by month: what one device lacks is an account, and another may lack another.
 * - an account's months come from the device that holds the most different rows of it over all of them (of two that hold as
 *   many, the one with fewer read twice), unless another holds more than SLACK rows more in one month, or it holds none. More money is never what decides: a row read twice, a transfer or an old
 *   category makes a total higher. A row or two more is no fuller either: a purchase dated a day apart by two devices sits in
 *   one month on the first and in the next on the second, and would count in both.
 * - where this device holds the very same rows, its own count stands, so its purchases can be listed.
 * - a correction made since the device it came from last counted is applied to its figures (`e`), so it is never undone by an
 *   older total.
 * - one account under two ids (the bank was linked again on one of the devices) is told by a month that is alike on both.
 *
 * Pure: no clock (`today` and every stamp are handed in), no DOM, no storage.
 */

import { CATEGORIES } from './schema.js';
import { addDays, addMonthsYm, endOfMonth, isYmd, monthOf, startOfMonth } from './dates.js';
import { payeeKey } from './byhand.js';
import { accountKeys } from './corrections.js';
import { floorOf } from './flowsection.js';

/** A month is finished for good this many days after its last one: a reading of the bank goes back 7. */
const SETTLE_DAYS = 7;
/** How many months back a device writes, and the file keeps. */
export const MONTHS_KEPT = 24;
const SLACK = 2;
/** At least this many rows before two accounts can be told to be one. */
const ALIKE_ROWS = 5;
const READ_MAX = 12000;
export const MONTHS_CAP = 4000;
const TOMB_KEEP_MS = 400 * 86400000;
const MAX_STAMP = 1e14;
const MAX_CENTS = 1e12;
const EDITS_KEPT = 6;
const KEY = /^[a-z0-9]{8,24}\|a[0-9a-f]{13}\|\d{4}-\d{2}$/;
const CODE = /^[a-z][a-z0-9_]{0,39}$/;
const PAID = /^[A-Za-z0-9_.:-]{1,80}\|\d{4}-\d{2}-\d{2}$/;
const PRINT = /^p[0-9a-f]{13}$/;

/* --------------------------------------------------------------- the cells */

function partsOf(key) {
  const [by, account, ym] = key.split('|');
  return { by, account, ym };
}

export function cellKey(by, account, ym) {
  return by + '|' + account + '|' + ym;
}

function centsMap(raw, keyOk, most) {
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw).sort();
  if (keys.length > most) return null;
  const out = {};
  for (const key of keys) {
    if (!keyOk(key) || !isCents(raw[key])) return null;
    out[key] = raw[key];
  }
  return out;
}

/** What a cell says, checked; null for a removed one, and for one a later build writes another way (it is carried as it is). */
export function countOf(v) {
  if (!isObject(v) || !isCount(v.d) || !isCount(v.n) || v.d > v.n || !PRINT.test(typeof v.h === 'string' ? v.h : '') || !isStamp(v.seen)) return null;
  const c = centsMap(v.c, (key) => CODE.test(key), 80);
  const k = v.k === undefined ? {} : centsMap(v.k, (key) => PAID.test(key), 200);
  const s = v.s === undefined ? [] : v.s;
  const e = v.e === undefined ? [] : v.e;
  if (!c || !k || !Array.isArray(s) || s.length > 200 || !s.every((one) => typeof one === 'string' && PAID.test(one))) return null;
  if (!Array.isArray(e) || e.length > 20) return null;
  const edits = [];
  for (const one of e) {
    const moved = Array.isArray(one) && one.length === 2 && isStamp(one[0]) ? centsMap(one[1], (key) => CODE.test(key), 80) : null;
    if (!moved) return null;
    edits.push([one[0], moved]);
  }
  return { d: v.d, n: v.n, h: v.h, c, s: [...s], k, e: edits, seen: v.seen };
}

/** The section of a shared file, checked (untrusted input); null refuses the file. The result is a fresh copy. */
export function readMonths(raw) {
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length > READ_MAX) return null;
  const out = {};
  for (const key of keys.sort()) {
    const cell = raw[key];
    if (!KEY.test(key) || !isYmd(key.slice(-7) + '-01') || !isObject(cell) || !isStamp(cell.at) || (cell.v !== null && !isObject(cell.v))) return null;
    const v = cell.v === null ? null : plain(cell.v, 0);
    if (v === undefined || JSON.stringify(v).length > 20000) return null;
    out[key] = { v, at: cell.at };
  }
  return out;
}

export function isBlankMonths(section) {
  return !isObject(section) || Object.keys(section).length === 0;
}

/** Two sections into one. Either side may be absent or unreadable (read as empty). */
export function mergeMonths(a, b) {
  const x = readMonths(a) || {};
  const y = readMonths(b) || {};
  const out = {};
  for (const key of union(x, y)) out[key] = laterCell(own(x, key), own(y, key));
  return out;
}

function laterCell(p, q) {
  if (!p || !q) return p || q;
  if (p.at !== q.at) return p.at > q.at ? p : q;
  if ((p.v === null) !== (q.v === null)) return p.v === null ? q : p;
  return canon(p.v) <= canon(q.v) ? p : q;
}

/** The section as a round writes it: the newest 24 months, no old removal. Read from its content alone, the same on every device. */
export function boundMonths(section) {
  const cells = readMonths(section) || {};
  let keys = Object.keys(cells);
  if (!keys.length) return cells;
  const newest = keys.reduce((ym, key) => (key.slice(-7) > ym ? key.slice(-7) : ym), '');
  const oldest = addMonthsYm(newest, -(MONTHS_KEPT - 1));
  const last = keys.reduce((at, key) => Math.max(at, cells[key].at), 0);
  keys = keys.filter((key) => key.slice(-7) >= oldest && (cells[key].v !== null || last - cells[key].at <= TOMB_KEEP_MS));
  if (keys.length > MONTHS_CAP) keys = keys.sort((a, b) => (a.slice(-7) < b.slice(-7) ? 1 : a.slice(-7) > b.slice(-7) ? -1 : cells[b].at - cells[a].at || (a < b ? -1 : 1))).slice(0, MONTHS_CAP);
  return Object.fromEntries(keys.sort().map((key) => [key, cells[key]]));
}

/* ---------------------------------------------------------- the device's copy */

function copyOf(state) {
  return isObject(state) && isObject(state.share) ? readMonths(state.share.months) || {} : {};
}

function store(state, cells) {
  if (!isObject(state.share)) state.share = { tombs: {} };
  state.share.months = cells;
}

export function exportMonths(state) {
  return copyOf(state);
}

export function monthsDiffer(state, section) {
  const copy = copyOf(state);
  return canon(mergeMonths(copy, section)) !== canon(copy);
}

export function applyMonths(state, section) {
  if (!isObject(state) || !monthsDiffer(state, section)) return false;
  store(state, mergeMonths(copyOf(state), section));
  return true;
}

/** The cells of `merged` that differ from this device's own: what arrived, for the earlier copies Undo keeps. */
export function arrivedMonths(local, merged) {
  const x = readMonths(local) || {};
  const y = readMonths(merged) || {};
  return Object.fromEntries(Object.keys(y).filter((key) => canon(own(x, key)) !== canon(y[key])).map((key) => [key, y[key]]));
}

/** The name this device's cells go under: of the device and of its record, so a record begun anew takes no fuller one's place. */
export function monthsName(state, device) {
  const made = isObject(state.meta) && Number.isFinite(state.meta.createdAt) ? state.meta.createdAt : 0;
  return payeeKey('months\n' + device + '\n' + made).slice(1);
}

/**
 * Put this device's own counts in its copy. `counts` holds every month it can count now, by cell key without the device:
 * '<account>|<month>' -> { d, n, h, c, s, k }; `accounts` the keys of the accounts it counts.
 * @returns {boolean} true when a cell changed
 */
export function putMonths(state, by, accounts, counts, seen, nowMs) {
  const cells = copyOf(state);
  let wrote = state.share && state.share.monthsBy !== by;
  const put = (key, v) => {
    const held = own(cells, key);
    cells[key] = { v, at: Math.min(MAX_STAMP, Math.max(Math.round(nowMs), held ? held.at + 1 : 0)) };
    wrote = true;
  };
  for (const [name, count] of counts) {
    const key = by + '|' + name;
    const cell = own(cells, key);
    const held = cell ? countOf(cell.v) : null;
    const v = { d: count.d, n: count.n, h: count.h, c: sorted(count.c), seen };
    if (count.s.length) v.s = [...new Set(count.s)].sort().slice(0, 200);
    if (Object.keys(count.k).length) v.k = sorted(count.k);
    if (!held) { put(key, v); continue; }
    const moved = difference(v.c, held.c);
    const same = !Object.keys(moved).length;
    const edits = same || held.h !== v.h ? held.e : [...held.e, [seen, moved]].slice(-EDITS_KEPT);
    if (edits.length) v.e = edits;
    if (same) v.seen = held.seen;
    if (canon({ ...v, seen: 0 }) !== canon({ ...cell.v, seen: 0 })) put(key, v);
  }
  // an account the owner left out here, or one the bank gave a new id: its cells go (under the new id they are written anew)
  for (const key of Object.keys(cells)) {
    const one = partsOf(key);
    if (one.by === by && !accounts.has(one.account) && cells[key].v !== null) put(key, null);
  }
  if (!wrote) return false;
  store(state, cells);
  state.share.monthsBy = by;
  return true;
}

/* ------------------------------------------------------------- what is held */

/** The newest month every device can have read whole. */
export function lastSettled(today) {
  const ym = addMonthsYm(monthOf(today), -1);
  return addDays(endOfMonth(ym), SETTLE_DAYS) < today ? ym : addMonthsYm(ym, -1);
}

/** The bank accounts that count on this device, by key, and the keys of those the owner left out. */
export function heldAccounts(state) {
  const shown = new Map();
  const out = new Set();
  const keys = accountKeys(state);
  for (const account of Array.isArray(state.accounts) ? state.accounts : []) {
    const at = account ? keys.get(account.id) : null;
    if (!at) continue;
    if (account.hidden) out.add(at.key); else shown.set(at.key, account.id);
  }
  return { shown, out };
}

/** The bank's posted rows this device holds, by account and finished month: '<account>|<month>' -> { d, n, h }. */
export function heldRows(state, today) {
  const first = floorOf(state);
  const last = lastSettled(today);
  const out = new Map();
  if (!isYmd(first)) return out;
  const oldest = addMonthsYm(last, -(MONTHS_KEPT - 1));
  const keyOf = new Map([...heldAccounts(state).shown].map(([key, id]) => [id, key]));
  const rows = new Map();
  for (const tx of Array.isArray(state.txs) ? state.txs : []) {
    if (!tx || tx.source !== 'bank' || tx.pending || tx.kind === 'decline' || !isYmd(tx.day) || tx.day < first || !keyOf.has(tx.accountId)) continue;
    const ym = monthOf(tx.day);
    if (ym > last || ym < oldest) continue;
    const name = keyOf.get(tx.accountId) + '|' + ym;
    if (!rows.has(name)) rows.set(name, []);
    rows.get(name).push(tx);
  }
  for (const [name, list] of rows) {
    // the day is no part of what makes two rows different here: one read twice, a day apart, is not two purchases
    const kinds = new Set(list.map((tx) => tx.flow + '|' + Math.round(tx.amount) + '|' + (tx.mkey || '')));
    out.set(name, { d: kinds.size, n: list.length, h: payeeKey(list.map((tx) => tx.day + '|' + tx.flow + '|' + Math.round(tx.amount)).sort().join('\n')) });
  }
  return out;
}

/* ------------------------------------------------------- which count stands */

/** The copy as it was last checked: a ledger is made at every render, and the copy is replaced whole when it changes. */
const checked = new WeakMap();
function cellsOf(state) {
  const raw = isObject(state) && isObject(state.share) && isObject(state.share.months) ? state.share.months : null;
  if (!raw) return {};
  if (!checked.has(raw)) checked.set(raw, readMonths(raw) || {});
  return checked.get(raw);
}

const NONE = Object.freeze({ months: new Map(), settled: new Set(), cash: new Map() });

/**
 * The months this device takes from another one, account by account.
 * @param {object} state
 * @param {string} today  the game day
 * @returns {{
 *   months: Map<string, { accounts: Set<string>, cents: Map<string, number> }>,   month -> the accounts of this device whose own
 *             rows stand aside in it, and what the other devices counted in their place, by category
 *   settled: Set<string>,         the payments the owner sends that a row counted there paid
 *   cash: Map<string, number> }}  what cash counted there paid of a ticked payment
 */
export function elect(state, today) {
  const cells = cellsOf(state);
  const me = isObject(state) && isObject(state.share) && typeof state.share.monthsBy === 'string' ? state.share.monthsBy : '';
  const last = lastSettled(today);
  const floor = floorOf(state);
  if (!isYmd(floor)) return NONE;
  // account -> device -> month -> what it counted
  const lanes = new Map();
  let others = false;
  for (const key of Object.keys(cells)) {
    const { by, account, ym } = partsOf(key);
    const count = ym <= last && ym >= monthOf(floor) ? countOf(cells[key].v) : null;
    if (!count) continue;
    if (by !== me) others = true;
    at(at(lanes, account), by).set(ym, count);
  }
  if (!others) return NONE;
  const { shown, out: leftOut } = heldAccounts(state);
  const mine = heldRows(state, today);
  const result = { months: new Map(), settled: new Set(), cash: new Map() };
  for (const group of accountGroups(lanes, new Set([...shown.keys(), ...leftOut]), me)) {
    if (group.some((key) => leftOut.has(key))) continue; // the owner left it out on this device
    const ids = group.filter((key) => shown.has(key)).map((key) => shown.get(key));
    const held = new Map(); // device -> month -> { d, n, h }
    const stored = new Map();
    for (const key of group) {
      for (const [by, months] of lanes.get(key) || []) {
        for (const [ym, count] of months) {
          at(stored, by).set(ym, count);
          if (by !== me) at(held, by).set(ym, count);
        }
      }
      for (const [name, count] of mine) if (name.startsWith(key + '|')) at(held, me).set(name.slice(-7), count);
    }
    const devices = [...held.keys()].sort();
    if (!devices.length) continue; // an account with no purchase in a finished month, here or anywhere (a brokerage, savings)
    const all = (by, name) => [...held.get(by).values()].reduce((sum, one) => sum + one[name], 0);
    const base = devices.reduce((a, b) => (all(b, 'd') > all(a, 'd') || (all(b, 'd') === all(a, 'd') && all(b, 'n') < all(a, 'n')) ? b : a));
    for (const ym of new Set(devices.flatMap((by) => [...held.get(by).keys()]))) {
      const of = (by) => held.get(by).get(ym) || null;
      const top = devices.filter(of).reduce((a, b) => (of(b).d > of(a).d || (of(b).d === of(a).d && of(b).n < of(a).n) ? b : a));
      const from = !of(base) || of(top).d > of(base).d + SLACK ? top : base;
      const here = held.has(me) ? of(me) : null;
      if (from === me || (here && here.h === of(from).h)) continue;
      take(result, ym, ids, corrected(stored, from, ym));
    }
  }
  return result;
}

/** What a device counted, with the corrections made since by the device that knows the latest of them. */
function corrected(stored, from, ym) {
  const count = stored.get(from).get(ym);
  let latest = null;
  for (const [by, months] of stored) {
    const other = by === from ? null : months.get(ym);
    if (!other || !other.e.length) continue;
    const newest = other.e[other.e.length - 1][0];
    if (newest > count.seen && (!latest || newest > latest.newest)) latest = { newest, e: other.e };
  }
  const cents = new Map(Object.entries(count.c));
  for (const [stamp, moved] of latest ? latest.e : []) {
    if (stamp > count.seen) for (const key of Object.keys(moved)) cents.set(key, (cents.get(key) || 0) + moved[key]);
  }
  return { cents, s: count.s, k: count.k };
}

function take(result, ym, ids, count) {
  if (!result.months.has(ym)) result.months.set(ym, { accounts: new Set(), cents: new Map() });
  const month = result.months.get(ym);
  for (const id of ids) month.accounts.add(id);
  for (const [category, cents] of count.cents) {
    const key = Object.hasOwn(CATEGORIES, category) ? category : 'other';
    month.cents.set(key, (month.cents.get(key) || 0) + cents);
  }
  for (const key of count.s) result.settled.add(key);
  for (const key of Object.keys(count.k)) result.cash.set(key, (result.cash.get(key) || 0) + count.k[key]);
}

/** The accounts, each alone, or with the other ids it goes under on a device where the bank was linked again. */
function accountGroups(lanes, here, me) {
  const keys = [...new Set([...lanes.keys(), ...here])].sort();
  const devicesOf = (key) => new Set([...(lanes.has(key) ? lanes.get(key).keys() : []), ...(here.has(key) ? [me] : [])]);
  const groups = [];
  for (const key of keys) {
    const group = groups.find((one) => one.some((other) => alike(lanes.get(key), lanes.get(other)))
      && one.every((other) => ![...devicesOf(key)].some((by) => devicesOf(other).has(by))));
    if (group) group.push(key); else groups.push([key]);
  }
  return groups;
}

/** Whether two accounts no device holds both of have a month in common that cost the same, category by category, in as many rows. */
function alike(a, b) {
  if (!a || !b) return false;
  for (const x of a.values()) {
    for (const y of b.values()) {
      for (const [ym, p] of x) {
        const q = y.get(ym);
        if (!q || Math.min(p.d, q.d) < ALIKE_ROWS || Math.abs(p.d - q.d) > SLACK) continue;
        if (p.h === q.h) return true;
        const size = Object.values(p.c).reduce((n, v) => n + Math.abs(v), 0);
        const apart = Object.values(difference(p.c, q.c)).reduce((n, v) => n + Math.abs(v), 0);
        if (size > 0 && apart <= size / 20) return true;
      }
    }
  }
  return false;
}

/** The days of a month the record covers: from the shared floor when it falls inside. */
export function monthSpan(state, ym) {
  const floor = floorOf(state);
  const start = startOfMonth(ym);
  return { from: isYmd(floor) && floor > start ? floor : start, to: endOfMonth(ym) };
}

/* ------------------------------------------------------------------ helpers */

function difference(a, b) {
  const out = {};
  for (const key of union(a, b)) {
    const cents = (own(a, key) || 0) - (own(b, key) || 0);
    if (cents) out[key] = cents;
  }
  return out;
}

function sorted(map) {
  return Object.fromEntries(Object.keys(map).sort().filter((key) => map[key]).map((key) => [key, map[key]]));
}

function at(map, key) {
  if (!map.has(key)) map.set(key, new Map());
  return map.get(key);
}

/** A copy of parsed JSON, numbers, texts and nulls in flat shapes; undefined for anything deeper than a cell of any build should be. */
function plain(value, depth) {
  if (value === null || typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value !== 'object' || depth >= 6) return undefined;
  if (Array.isArray(value)) {
    const list = value.map((one) => plain(one, depth + 1));
    return list.includes(undefined) ? undefined : list;
  }
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return undefined;
    const one = plain(value[key], depth + 1);
    if (one === undefined) return undefined;
    out[key] = one;
  }
  return out;
}

function canon(x) {
  if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
  if (isObject(x)) return '{' + Object.keys(x).sort().map((key) => JSON.stringify(key) + ':' + canon(x[key])).join(',') + '}';
  return x === undefined ? 'null' : JSON.stringify(x);
}

function isStamp(x) {
  return Number.isFinite(x) && x >= 0 && x <= MAX_STAMP;
}

function isCount(x) {
  return Number.isInteger(x) && x >= 0 && x <= 100000;
}

function isCents(x) {
  return Number.isSafeInteger(x) && Math.abs(x) <= MAX_CENTS;
}

function own(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function union(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
}

function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}
