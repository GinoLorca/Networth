/**
 * What the owner typed in because no bank can see it reaches every device: equipment, a vehicle, money owed to them, a
 * loan, another debt (every account of `source: 'manual'` kept as one figure). It travels in the shared file's known
 * section `things`, with its amounts:
 *
 *   things: { <account id>: { f: { <field>: cell },          type, name, inst, basis, quick, qty, apr, due, loan, asOf, same
 *                             h: { <day>: cell of a figure }, { a, note?, qty? }: the record, one figure a day
 *                             gone?: { v: true|false, at } } }  removed, or put back
 *   a cell: { v, at }; a figure taken off the record is { deleted: true, at }.
 *
 * What stays on each device: every balance and row the bank reported, Cash in hand (its counts travel in `income`), and
 * the typed list of stocks. A figure (`a`) is written on its own side, what it is worth or what is owed, never signed, so
 * a change of kind from an asset to a debt changes `type` alone. The note a purchase leaves on a figure names the
 * merchant; it travels as "Counted from a purchase".
 *
 * Merging is cell by cell: the later stamp wins; on an equal stamp a value beats none, then the smaller cell written as
 * JSON with sorted keys, so the merge is commutative, associative and idempotent. An entry is removed while its removal
 * is at least as late as everything else in it: a change made later on another device brings it back, whole, as the
 * removal keeps its cells. A device that lacks an entry never says so: only an entry its own copy holds and its record
 * has lost is a removal.
 *
 * On the device the record holds the accounts and `share.things` the copy: every cell made or taken in. What the owner
 * changes, in any screen, is noted in the store's update hook (`noteThings`): whatever differs between the record and
 * the copy is stamped `max(round(now), the entry's highest stamp + 2)`; an Undo restamps 1 above (`restampThings`). A
 * new figure restamps the count, the basis and the time it was entered with it, so two devices that change one entry at
 * once never leave one's count beside the other's total.
 *
 * The same thing typed on two devices before they met (`lookalikes`): the one that arrives counts, the device's own is
 * set aside (`same`: the id of the other, and `hidden`) on every device until the owner says which it is.
 *
 * Pure: no clock (every stamp is handed in), no DOM, no storage. Imports: schema, dates, stocks, quantity.
 */

import { ACCOUNT_TYPES, makeAccount } from './schema.js';
import { gameDay, isYmd } from './dates.js';
import { isTypedList } from './stocks.js';
import { QTY_MAX } from './quantity.js';

const MAX_STAMP = 1e14;
const MAX_CENTS = 1e14;
/** What a file of this version holds at most: entries, the newest changed first, removals, and figures an entry. */
export const THINGS_CAPS = { live: 500, gone: 300, figures: 400 };
/** What a reader of the file takes at most; the device's own copy has no limit. */
const READ_MAX = { entries: 2000, figures: 2000 };
const NO_MAX = { entries: Infinity, figures: Infinity };
/** A removal older than this is no longer written (share.js keeps the same time for payments). */
const GONE_KEEP_MS = 400 * 86400000;
const NAME_MAX = 60;
const NOTE_MAX = 120;
const EXTRA_MAX = 200;
const FIELDS_MAX = 40;
const FIELD = /^[a-z][A-Za-z0-9]{0,31}$/;
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const TYPE = /^[a-z][a-z_]{0,31}$/;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);
/** The kinds an entry made by hand may be (views/sheet-account.js); any other is carried and never applied. */
const TYPES = new Set(['equipment', 'vehicle', 'receivable', 'investment', 'cash', 'other_asset', 'loan', 'other_debt']);
/** Fields said about a figure: they are stamped again with every new one. */
const WITH_FIGURE = ['qty', 'basis', 'asOf'];
const PURCHASE = /^Counted from /;
const PURCHASE_NOTE = 'Counted from a purchase';

/** Each field: where the account keeps it, and what a value may be. */
const FIELDS = {
  type: { on: 'type', ok: (v) => typeof v === 'string' && TYPE.test(v) },
  name: { on: 'name', ok: (v) => isText(v, NAME_MAX) },
  inst: { on: 'institution', ok: (v) => isText(v, NAME_MAX) },
  basis: { on: 'basis', ok: (v) => v === 'statement' || v === 'estimate' },
  quick: { on: 'quickSale', ok: (v) => v === null || within(v, 0, 1) },
  qty: { on: 'qty', ok: (v) => v === null || (Number.isInteger(v) && v >= 2 && v <= QTY_MAX) },
  apr: { on: 'apr', ok: (v) => v === null || within(v, 0, 100) },
  due: { on: 'dueDay', ok: (v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 31) },
  loan: { on: 'loan', ok: (v) => v === null || (isObject(v) && sameKeys(v, ['payment', 'assumeScheduled']) && Number.isInteger(v.payment)
    && v.payment > 0 && v.payment <= MAX_CENTS && typeof v.assumeScheduled === 'boolean') },
  asOf: { on: 'asOf', ok: (v) => isStamp(v) },
  same: { on: 'same', ok: (v) => v === null || isId(v) },
};
const NAMES = Object.keys(FIELDS);

/* ------------------------------------------------------------------ reading */

/**
 * The section of a shared file, checked (untrusted input): entries under ids, each with its fields, its figures and its
 * removal and nothing else. A field a later version adds is carried when its value is a short text, a number, a switch or
 * null; it is never applied. Anything else is null, and refuses the file. The result is a fresh copy.
 * @param {*} raw
 * @returns {object|null}
 */
export function readThings(raw) {
  return parse(raw, READ_MAX);
}

/** A section this module made (a device's copy, a merge): checked cell by cell, never refused for its length. */
export function readThingsWhole(raw) {
  return parse(raw, NO_MAX);
}

function parse(raw, max) {
  if (!isObject(raw)) return null;
  const ids = Object.keys(raw);
  if (ids.length > max.entries) return null;
  const out = {};
  for (const id of ids.sort()) {
    const entry = isId(id) ? entryOf(raw[id], max) : null;
    if (!entry) return null;
    out[id] = entry;
  }
  return out;
}

function entryOf(raw, max) {
  if (!isObject(raw) || !sameKeys(raw, ['f', 'h', 'gone'])) return null;
  const f = {};
  const h = {};
  if (raw.f !== undefined) {
    if (!isObject(raw.f) || Object.keys(raw.f).length > FIELDS_MAX) return null;
    for (const name of Object.keys(raw.f).sort()) {
      const cell = raw.f[name];
      if (UNSAFE.has(name) || !FIELD.test(name) || !isObject(cell) || !sameKeys(cell, ['v', 'at']) || !isStamp(cell.at)) return null;
      if (!(Object.hasOwn(FIELDS, name) ? FIELDS[name].ok(cell.v) : isExtra(cell.v))) return null;
      f[name] = { v: isObject(cell.v) ? { ...cell.v } : cell.v, at: cell.at };
    }
  }
  if (raw.h !== undefined) {
    if (!isObject(raw.h) || Object.keys(raw.h).length > max.figures) return null;
    for (const day of Object.keys(raw.h).sort()) {
      const cell = isYmd(day) ? figureCell(raw.h[day]) : null;
      if (!cell) return null;
      h[day] = cell;
    }
  }
  const out = { f, h };
  if (raw.gone !== undefined) {
    const { gone } = raw;
    if (!isObject(gone) || !sameKeys(gone, ['v', 'at']) || typeof gone.v !== 'boolean' || !isStamp(gone.at)) return null;
    out.gone = { v: gone.v, at: gone.at };
  }
  return out;
}

function figureCell(raw) {
  if (!isObject(raw) || !isStamp(raw.at)) return null;
  if (raw.deleted !== undefined) return raw.deleted === true && sameKeys(raw, ['deleted', 'at']) ? { deleted: true, at: raw.at } : null;
  const { v } = raw;
  if (!sameKeys(raw, ['v', 'at']) || !isObject(v) || !sameKeys(v, ['a', 'note', 'qty'])) return null;
  if (!Number.isInteger(v.a) || Math.abs(v.a) > MAX_CENTS) return null;
  if (v.note !== undefined && !(isText(v.note, NOTE_MAX) && v.note)) return null;
  if (v.qty !== undefined && !(Number.isInteger(v.qty) && v.qty >= 1 && v.qty <= QTY_MAX)) return null;
  return { v: figureOf(v.a, v.note, v.qty), at: raw.at };
}

function figureOf(a, note, qty) {
  const out = { a: a + 0 };
  if (note) out.note = note;
  if (qty !== undefined && qty !== null) out.qty = qty;
  return out;
}

/** True when a section holds nothing. */
export function isBlankThings(section) {
  return !isObject(section) || Object.keys(section).length === 0;
}

/* ------------------------------------------------------------------ merging */

/**
 * Two sections into one, cell by cell. Either side may be absent or unreadable (read as empty).
 * @returns {object}
 */
export function mergeThings(a, b) {
  const x = sectionOf(a);
  const y = sectionOf(b);
  const out = {};
  for (const id of union(x, y)) {
    const p = own(x, id);
    const q = own(y, id);
    out[id] = !q ? p : !p ? q : joinEntry(p, q);
  }
  return out;
}

function joinEntry(p, q) {
  const out = { f: joinCells(p.f, q.f), h: joinCells(p.h, q.h) };
  const gone = !q.gone ? p.gone : !p.gone ? q.gone : p.gone.at !== q.gone.at ? (p.gone.at > q.gone.at ? p.gone : q.gone) : p.gone.v ? p.gone : q.gone;
  if (gone) out.gone = gone;
  return out;
}

function joinCells(x, y) {
  const out = {};
  for (const key of union(x, y)) out[key] = laterCell(own(x, key), own(y, key));
  return out;
}

/** The later stamp; on the same one a figure before its removal, a value before none, then the smaller canonical form. */
function laterCell(p, q) {
  if (!p) return q;
  if (!q) return p;
  if (p.at !== q.at) return p.at > q.at ? p : q;
  if (!!p.deleted !== !!q.deleted) return p.deleted ? q : p;
  if ((p.v === null) !== (q.v === null)) return p.v === null ? q : p;
  return canon(p) <= canon(q) ? p : q;
}

/** The latest stamp of an entry's fields and figures. */
function lastChange(entry) {
  let top = 0;
  for (const part of [entry.f, entry.h]) for (const key of Object.keys(part)) if (part[key].at > top) top = part[key].at;
  return top;
}

function topOf(entry) {
  return Math.max(lastChange(entry), entry.gone ? entry.gone.at : 0);
}

/** Whether an entry counts as there: not removed, or changed after its removal. */
export function isThere(entry) {
  return !(entry.gone && entry.gone.v && entry.gone.at >= lastChange(entry));
}

/** How many entries of a section are there. */
export function countThings(section) {
  const things = sectionOf(section);
  return Object.keys(things).filter((id) => isThere(things[id]) && isApplicable(things[id])).length;
}

/**
 * The section as a round writes it: without the removals older than 400 days, and within the caps (the entries and the
 * removals changed last, each entry's newest figures). A removal the file just read (`read`) still holds as there is
 * kept whatever its age: that device must receive it once.
 * @param {object} section  (merged)
 * @param {number} nowMs
 * @param {object} [read]
 */
export function boundThings(section, nowMs, read) {
  const things = sectionOf(section);
  const before = sectionOf(read);
  const ranked = Object.keys(things).sort((a, b) => (topOf(things[b]) - topOf(things[a])) || (a < b ? -1 : 1));
  const live = ranked.filter((id) => isThere(things[id])).slice(0, THINGS_CAPS.live);
  const news = (id) => Object.hasOwn(before, id) && isThere(before[id]);
  const gone = ranked.filter((id) => !isThere(things[id]) && (news(id) || !(nowMs - things[id].gone.at > GONE_KEEP_MS)));
  const kept = new Set([...live, ...gone.slice(0, THINGS_CAPS.gone), ...gone.filter(news)]);
  const out = {};
  for (const id of [...kept].sort()) {
    const entry = things[id];
    const days = Object.keys(entry.h).sort();
    out[id] = days.length <= THINGS_CAPS.figures ? entry : { ...entry, h: Object.fromEntries(days.slice(-THINGS_CAPS.figures).map((day) => [day, entry.h[day]])) };
  }
  return out;
}

/** The removed entries that still carry their figures, the oldest removal first: what the guard strips last (share.js guardShared). */
export function strippable(section) {
  const things = isObject(section) ? section : {};
  return Object.keys(things).filter((id) => !isThere(things[id]) && (Object.keys(things[id].f).length || Object.keys(things[id].h).length))
    .sort((a, b) => (things[a].gone.at - things[b].gone.at) || (a < b ? -1 : 1))
    .map((id) => ({ size: JSON.stringify(things[id]).length - 50, drop: (file) => { file.things = { ...file.things, [id]: { f: {}, h: {}, gone: file.things[id].gone } }; } }));
}

/* ------------------------------------------------------------------ the record */

/** An account the owner typed in as one figure: neither Cash in hand (it has a role) nor the typed list of stocks. */
export function isThing(account) {
  return isObject(account) && account.source === 'manual' && !account.role && TYPES.has(account.type) && !isTypedList(account) && isId(account.id);
}

function isDebt(type) {
  return Object.hasOwn(ACCOUNT_TYPES, type) && ACCOUNT_TYPES[type].group === 'debt';
}

/** What the record says of one account, as an entry would: its fields' values and its figures by day. */
function valuesOf(account, rollover) {
  const side = isDebt(account.type) ? -1 : 1;
  const f = {};
  for (const name of NAMES) {
    let v = account[FIELDS[name].on];
    if (name === 'name' || name === 'inst') v = tidyText(v, NAME_MAX);
    else if (name === 'asOf') v = isStamp(v) ? Math.round(v) : 0;
    else if (name === 'basis') v = v === 'statement' ? v : 'estimate';
    else if (name === 'loan') v = isObject(v) ? { payment: v.payment, assumeScheduled: v.assumeScheduled !== false } : null;
    else if (v === undefined) v = null;
    f[name] = FIELDS[name].ok(v) ? v : null;
  }
  const h = {};
  const list = Array.isArray(account.history) ? account.history : [];
  for (const entry of list) {
    if (!isObject(entry) || !isYmd(entry.day) || !isCents(entry.balance)) continue;
    const note = tidyText(entry.note, NOTE_MAX);
    h[entry.day] = figureOf(side * Math.round(entry.balance), PURCHASE.test(note) ? PURCHASE_NOTE : note,
      Number.isInteger(entry.qty) && entry.qty >= 1 && entry.qty <= QTY_MAX ? entry.qty : undefined);
  }
  // an account with no record is its figure, on the day it was entered (ledger historyEntries reads it the same way)
  if (!Object.keys(h).length && f.asOf > 0 && isCents(account.balance)) h[gameDay(f.asOf, rollover)] = figureOf(side * Math.round(account.balance));
  return { f, h };
}

function rolloverOf(state) {
  const hour = isObject(state.settings) ? state.settings.rolloverHour : null;
  return Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 4;
}

/** Every thing on the record: id -> what it says. */
function recordOf(state) {
  const out = {};
  const rollover = rolloverOf(state);
  for (const account of accountsOf(state)) if (isThing(account)) out[account.id] = valuesOf(account, rollover);
  return out;
}

function entryAt(values, at) {
  const f = {};
  for (const name of NAMES) f[name] = { v: values.f[name], at };
  const h = {};
  for (const day of Object.keys(values.h).sort()) h[day] = { v: values.h[day], at };
  return { f, h };
}

/**
 * When the record has no copy yet (the first load of this version), make it from what the record holds, before the owner
 * can change anything (app.js, at boot), every cell at the time its figure was entered: of two copies of one entry (a
 * saved copy restored on another device), the one with the later figure wins. It is saved with the next change.
 * @param {object} state  (mutated)
 * @returns {boolean} true when a copy was made
 */
export function seedThings(state) {
  if (!isObject(state) || hasCopy(state)) return false;
  storeCopy(state, seedsOf(state));
  return true;
}

function seedsOf(state) {
  const record = recordOf(state);
  const out = {};
  for (const id of Object.keys(record).sort()) out[id] = entryAt(record[id], record[id].f.asOf);
  return out;
}

/** The device's copy (the seeds when it has none yet): what this device writes. */
export function exportThings(state) {
  if (!isObject(state)) return {};
  return hasCopy(state) ? sectionOf(state.share.things) : seedsOf(state);
}

/**
 * Note what the owner changed (the store's update hook, after every change, in the same step). An entry the record holds
 * and the copy lacks is new; one the copy holds as there and the record has lost is removed; every value that differs is
 * stamped. An entry set aside for one that is gone counts again first.
 * @param {object} state  (mutated)
 * @param {number} nowMs
 * @returns {boolean} true when anything was noted
 */
export function noteThings(state, nowMs) {
  if (!isObject(state)) return false;
  if (seedThings(state)) return true;
  const freed = freeAside(state);
  const copy = sectionOf(state.share.things);
  const record = recordOf(state);
  const now = Math.round(Number.isFinite(nowMs) && nowMs > 0 ? nowMs : 0);
  const next = { ...copy };
  let noted = false;
  for (const id of Object.keys(record)) {
    const entry = own(copy, id);
    if (!entry) { next[id] = entryAt(record[id], Math.min(MAX_STAMP, now)); noted = true; continue; }
    const made = restated(entry, record[id], null, Math.min(MAX_STAMP, Math.max(now, topOf(entry) + 2)));
    if (made) { next[id] = made; noted = true; }
  }
  const present = new Set(accountsOf(state).filter(isObject).map((account) => account.id));
  for (const id of Object.keys(copy)) {
    // an account that is on the record in a form that does not travel is no removal
    if (present.has(id) || !isThere(copy[id]) || !isApplicable(copy[id])) continue;
    next[id] = { ...copy[id], gone: { v: true, at: Math.min(MAX_STAMP, Math.max(now, topOf(copy[id]) + 2)) } };
    noted = true;
  }
  if (noted) storeCopy(state, next);
  return noted || freed;
}

/**
 * An entry brought to what the record says, every value that differs stamped `at`; null when none does. `was` (an Undo):
 * only what differs between the two records is written.
 */
function restated(entry, values, was, at) {
  const f = { ...entry.f };
  const h = { ...entry.h };
  let changed = false;
  let figure = false;
  for (const name of NAMES) {
    if (was ? canon(was.f[name]) === canon(values.f[name]) : f[name] && canon(f[name].v) === canon(values.f[name])) continue;
    f[name] = { v: values.f[name], at };
    changed = true;
  }
  for (const day of union(values.h, was ? was.h : h)) {
    const v = own(values.h, day);
    const held = own(h, day);
    if (was ? canon(own(was.h, day)) === canon(v) : canon(held && !held.deleted ? held.v : undefined) === canon(v)) continue;
    h[day] = v === undefined ? { deleted: true, at } : { v, at };
    changed = true;
    figure = true;
  }
  if (figure) for (const name of WITH_FIGURE) f[name] = { v: values.f[name], at };
  const out = { f, h };
  if (entry.gone) out.gone = entry.gone;
  // on the record, so there: a removal that still outranks what was noted is taken back
  if (!isThere(out)) { out.gone = { v: false, at }; changed = true; }
  return changed ? out : null;
}

/**
 * Undo of the owner's own change (`store.onRestore`): the copy put back joins the copy before the Undo, then every value
 * that differs between the two records takes the one put back, stamped 1 above the entry's highest stamp.
 * @param {object} before  the record just before the Undo
 * @param {object} after   the record put back (mutated)
 * @returns {boolean} true when anything was restamped
 */
export function restampThings(before, after) {
  if (!isObject(before) || !isObject(after)) return false;
  const was = recordOf(before);
  const now = recordOf(after);
  const copy = mergeThings(exportThings(before), exportThings(after));
  let wrote = false;
  for (const id of union(was, now)) {
    const entry = own(copy, id) || { f: {}, h: {} };
    const at = Math.min(MAX_STAMP, topOf(entry) + 1);
    let made = null;
    if (!Object.hasOwn(now, id)) {
      if (!accountsOf(after).some((account) => isObject(account) && account.id === id)) made = { ...entry, gone: { v: true, at } };
    } else made = restated(entry, now[id], own(was, id) || null, at);
    if (made) { copy[id] = made; wrote = true; }
  }
  storeCopy(after, copy);
  return wrote;
}

/** Whether bringing the device to `section` (a merged one) would change its copy. */
export function thingsDiffer(state, section) {
  const copy = exportThings(state);
  return canon(mergeThings(copy, section)) !== canon(copy);
}

/**
 * Bring the device to `section` (a merged one): the copy takes every cell that wins, and the record follows it. An entry
 * the record lacks is made with the same id, one that differs takes what differs, one that is removed goes, and with it
 * what pointed to it. An account under that id that is not the owner's own is never touched.
 * @param {object} state  (mutated)
 * @param {object} section
 * @returns {boolean} true when anything changed
 */
export function applyThings(state, section) {
  if (!isObject(state)) return false;
  if (!thingsDiffer(state, section) && hasCopy(state)) return false;
  const copy = mergeThings(exportThings(state), section);
  storeCopy(state, copy);
  if (!Array.isArray(state.accounts)) state.accounts = [];
  const rollover = rolloverOf(state);
  for (const id of Object.keys(copy)) {
    const entry = copy[id];
    const account = state.accounts.find((a) => isObject(a) && a.id === id);
    if (account && !isThing(account)) continue;
    if (!isThere(entry)) { if (account) dropAccount(state, id); continue; }
    if (!isApplicable(entry)) continue;
    if (account) follow(account, entry, valuesOf(account, rollover));
    else state.accounts.push(accountOf(id, entry));
  }
  return true;
}

/** Whether this version can put an entry on the record: a kind it knows, and at least one figure. */
function isApplicable(entry) {
  return !!entry.f.type && TYPES.has(entry.f.type.v) && Object.keys(entry.h).some((day) => !entry.h[day].deleted);
}

function accountOf(id, entry) {
  const type = entry.f.type.v;
  const account = makeAccount({ id, source: 'manual', type });
  const blank = { f: {}, h: {} };
  for (const name of NAMES) blank.f[name] = undefined;
  follow(account, entry, blank);
  return account;
}

/** The account takes from the entry every value that differs from what it says now (`said`). */
function follow(account, entry, said) {
  let figures = false;
  const wasDebt = isDebt(account.type);
  for (const name of NAMES) {
    const cell = entry.f[name];
    if (!cell || canon(cell.v) === canon(said.f[name] === undefined ? '' : said.f[name])) continue;
    account[FIELDS[name].on] = isObject(cell.v) ? { ...cell.v } : cell.v;
    if (name === 'same') account.hidden = cell.v !== null;
  }
  const debt = isDebt(account.type);
  const side = debt ? -1 : 1;
  const list = (Array.isArray(account.history) ? account.history : []).filter(isObject);
  // a kind that crossed to the other side of the statement: the figures keep their size
  if (debt !== wasDebt) { for (const one of list) if (Number.isFinite(one.balance)) one.balance = -one.balance + 0; figures = true; }
  const byDay = new Map(list.map((one) => [one.day, one]));
  for (const day of Object.keys(entry.h)) {
    const cell = entry.h[day];
    if (canon(cell.deleted ? undefined : cell.v) === canon(own(said.h, day))) continue;
    figures = true;
    if (cell.deleted) { byDay.delete(day); continue; }
    const one = { day, balance: side * cell.v.a + 0, note: cell.v.note || '' };
    if (cell.v.qty !== undefined) one.qty = cell.v.qty;
    byDay.set(day, one);
  }
  if (!figures) return;
  account.history = [...byDay.values()].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  if (account.history.length) account.balance = account.history[account.history.length - 1].balance;
}

/**
 * Take an account off the record, with what pointed to it: a bill that paid it down (`into`: the account it pays down from
 * now on), and a purchase counted into it, which stays no expense and steps no other account up.
 * @param {object} state  (mutated)
 * @param {string} id
 * @param {string|null} [into]
 */
export function dropAccount(state, id, into = null) {
  state.accounts = accountsOf(state).filter((account) => account.id !== id);
  for (const entry of Array.isArray(state.recurring) ? state.recurring : []) if (entry && entry.toAccountId === id) entry.toAccountId = into;
  for (const tx of Array.isArray(state.txs) ? state.txs : []) if (tx && tx.capital && tx.capital.accountId === id) tx.capital.accountId = null;
}

/** The cells of `merged` that differ from this device's own: what arrived, for the earlier copies Undo keeps. */
export function arrivedThings(local, merged) {
  const x = sectionOf(local);
  const y = sectionOf(merged);
  const out = {};
  for (const id of Object.keys(y)) {
    const mine = own(x, id) || { f: {}, h: {} };
    const part = { f: {}, h: {} };
    let any = false;
    for (const name of ['f', 'h']) {
      for (const key of Object.keys(y[id][name])) {
        if (canon(own(mine[name], key)) !== canon(y[id][name][key])) { part[name][key] = y[id][name][key]; any = true; }
      }
    }
    if (y[id].gone && canon(mine.gone) !== canon(y[id].gone)) { part.gone = y[id].gone; any = true; }
    if (any) out[id] = part;
  }
  return out;
}

/* ------------------------------------------------------------------ one thing typed on two devices */

/** A name for comparing: small letters and digits only. */
function plainName(name) {
  return String(name || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function latestFigure(entry) {
  const days = Object.keys(entry.h).filter((day) => !entry.h[day].deleted).sort();
  return days.length ? entry.h[days[days.length - 1]].v.a : null;
}

/** Whether two entries read as one thing: the same name on the same side, or the same kind and figure under names that agree. */
function alike(p, q) {
  if (isDebt(p.f.type.v) !== isDebt(q.f.type.v)) return false;
  const a = plainName(p.f.name && p.f.name.v);
  const b = plainName(q.f.name && q.f.name.v);
  if (a && a === b) return true;
  return p.f.type.v === q.f.type.v && latestFigure(p) === latestFigure(q) && (a.includes(b) || b.includes(a));
}

/**
 * The entries this device typed and never shared that read as one the file brings and this device never had: typed on two
 * devices before they met. Two entries made on one device are never compared: the owner may well have two.
 * @param {object} local  this device's section before the round
 * @param {object} file   the section just read
 * @returns {{ mine: string, theirs: string }[]} each of the device's own at most once
 */
export function lookalikes(local, file) {
  const x = sectionOf(local);
  const y = sectionOf(file);
  const fresh = (from, other) => Object.keys(from).filter((id) => !Object.hasOwn(other, id) && isThere(from[id]) && isApplicable(from[id])
    && !(from[id].f.same && from[id].f.same.v)).sort();
  const theirs = fresh(y, x);
  const taken = new Set();
  const out = [];
  for (const mine of fresh(x, y)) {
    const hit = theirs.find((id) => !taken.has(id) && alike(x[mine], y[id]));
    if (!hit) continue;
    taken.add(hit);
    out.push({ mine, theirs: hit });
  }
  return out;
}

/** Set the device's own of each pair aside until the owner says whether the two are one (hidden: it is counted nowhere). */
export function setAsideThings(state, pairs, nowMs) {
  let done = false;
  for (const { mine, theirs } of pairs) {
    const account = accountsOf(state).find((a) => isThing(a) && a.id === mine);
    if (!account || account.same || !accountsOf(state).some((a) => isThing(a) && a.id === theirs)) continue;
    account.same = theirs;
    account.hidden = true;
    done = true;
  }
  if (done) noteThings(state, nowMs);
  return done;
}

/** An entry set aside for one that is no longer there (or that is itself set aside for it) counts again. */
function freeAside(state) {
  let freed = false;
  for (const account of accountsOf(state)) {
    if (!isThing(account) || !account.same) continue;
    const other = accountsOf(state).find((a) => isThing(a) && a.id === account.same);
    if (other && !(other.same === account.id && account.id < other.id)) continue;
    account.same = null;
    account.hidden = false;
    freed = true;
  }
  return freed;
}

/** What waits for the owner's word: `[{ own, other }]`, the account set aside and the one that counts. */
export function asideThings(state) {
  const list = accountsOf(state);
  return list.filter((account) => isThing(account) && account.same)
    .map((account) => ({ own: account, other: list.find((a) => isThing(a) && a.id === account.same) || null })).filter((pair) => pair.other);
}

/**
 * The owner's word on one set aside. `keep` null: they are two things, and both count. Else the id of the one to keep: the
 * other goes, and what pointed to it points to the one kept. The caller runs detection.
 * @param {object} state  (mutated)
 * @param {string} id     the one set aside
 * @param {string|null} keep
 * @returns {boolean}
 */
export function answerAside(state, id, keep) {
  const pair = asideThings(state).find((one) => one.own.id === id);
  if (!pair || (keep !== null && keep !== pair.own.id && keep !== pair.other.id)) return false;
  if (keep !== null) dropAccount(state, keep === pair.own.id ? pair.other.id : pair.own.id, keep);
  if (keep !== pair.other.id) { pair.own.same = null; pair.own.hidden = false; }
  return true;
}

/* ------------------------------------------------------------------ helpers */

function sectionOf(raw) {
  return parse(raw === undefined || raw === null ? {} : raw, NO_MAX) || {};
}

function hasCopy(state) {
  return isObject(state.share) && isObject(state.share.things);
}

function storeCopy(state, section) {
  if (!isObject(state.share)) state.share = { tombs: {} };
  state.share.things = section;
}

function accountsOf(state) {
  return isObject(state) && Array.isArray(state.accounts) ? state.accounts : [];
}

function isId(id) {
  return typeof id === 'string' && ID.test(id) && !UNSAFE.has(id);
}

function isStamp(x) {
  return Number.isFinite(x) && x >= 0 && x <= MAX_STAMP;
}

function isCents(x) {
  return Number.isFinite(x) && Math.abs(x) <= MAX_CENTS;
}

function within(v, low, high) {
  return Number.isFinite(v) && v >= low && v <= high;
}

/** A value of a field this version does not know: carried, never read. */
function isExtra(v) {
  return v === null || typeof v === 'boolean' || Number.isFinite(v) || (typeof v === 'string' && v.length <= EXTRA_MAX);
}

const CONTROL = /[\u0000-\u001f\u007f]/;
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(^|[^\ud800-\udbff])[\udc00-\udfff]/;

/** A text on one line, trimmed, possibly empty. */
function isText(v, max) {
  return typeof v === 'string' && v.length <= max && v === v.trim() && !CONTROL.test(v) && !HALF.test(v);
}

/** The owner's text as it can travel: on one line, no longer than its field. */
function tidyText(v, max) {
  if (typeof v !== 'string') return '';
  const text = v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max).trim();
  return HALF.test(text) ? text.replace(/[\ud800-\udfff]/g, '').trim() : text;
}

function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

function sameKeys(obj, allowed) {
  return Object.keys(obj).every((key) => allowed.includes(key));
}

function own(obj, key) {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function union(a, b) {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
}

/** JSON with sorted keys: equal content gives equal text. */
function canon(x) {
  if (Array.isArray(x)) return '[' + x.map(canon).join(',') + ']';
  if (isObject(x)) return '{' + Object.keys(x).sort().map((key) => JSON.stringify(key) + ':' + canon(x[key])).join(',') + '}';
  return x === undefined ? 'undefined' : JSON.stringify(x);
}
