/**
 * Which of the owner's bank accounts have left the bank link, settled on every device as soon as one has settled it.
 *
 * Each device reads the bank by itself, and settles alone that an account has left after two readings without it a day or
 * more apart (merge.noteAbsence). A device opened after weeks has made one of them, and would go on counting for days what
 * the others no longer count. So what one device settled travels, in a section of the shared file of its own:
 *
 *   carried: { <key>: { gone, back, keep, drop } }, each a time in ms, each there once it has happened
 *
 *   gone   when the readings of one device settled that it had left
 *   back   a reading that carried it after that, or after the choice below
 *   keep   the owner's last choice to go on counting it all the same ("Go on counting it", on its page)
 *   drop   their last choice not to
 *
 * A time only ever moves forward, so merging takes the later one, field by field, and the order of the devices and of
 * their rounds changes nothing. An account has left while `gone` is later than `back`. The owner's choice to keep it holds
 * while `keep` is later than `drop` and than `back`: one that came back and leaves again asks them anew.
 *
 * Another device's word never moves an account by itself: it makes one reading enough. A device drops an account when its
 * own latest reading missed it and the last one that carried it is older than `gone`. Its figures so stay those of one
 * reading (money moved to another account arrives with the reading that misses the old one); an account its own link
 * carries is never taken from it, whatever another link or another clock says; and only its own reading brings one back,
 * with its balance. A device that carried it later than `gone`, or later than `keep`, answers with `back`.
 *
 * So it is with the choice. One that no longer holds is taken up by no device; but a device that counts the account by it
 * goes on until it sees for itself: a reading of its own, later than that return, brings the account back, or misses it and
 * ends the choice. Only where another device has settled that it left again does it end at once.
 *
 * The key is an unreadable fingerprint of the provider's id, the same on every device (corrections.accountKeys): no name,
 * no balance and no id goes there, and an account that never left has no entry. Some banks change their ids, and a device
 * closed meanwhile knows the account by the old one: what is known of an account is written under a second key too, the
 * fingerprint of its bank and name, by which a record recognises it under a new id (merge.adoptChangedIds). An account that
 * shares both with another of the record has the first key alone.
 *
 * A build made before this one keeps a section it does not know whole and never writes in it. The device's copy is
 * `share.carried`.
 *
 * Pure: no clock (every time is handed in), no DOM, no storage. Imports: schema, corrections.
 */

import { hasLeftFeed } from './schema.js';
import { accountKeys } from './corrections.js';

const MAX_STAMP = 1e14;
/** What a reader of the file takes at most, and what a round writes: the entries heard of last, two for most accounts. */
const READ_MAX = 4000;
export const CARRIED_CAP = 200;
const KEY = /^[A-Za-z0-9_.:-]{1,80}$/;
/** A time a later version adds is carried and never read. */
const FIELD = /^[a-z][A-Za-z0-9]{0,31}$/;
const FIELDS_MAX = 8;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/* ------------------------------------------------------------ what an entry says */

const hasLeft = (cell) => timeOf(cell, 'gone') > timeOf(cell, 'back');
/** When the owner last chose, either way, on any device, and whether it was to go on counting it. */
const CHOICES = ['keep', 'drop'];
const chosenAt = (cell) => Math.max(...CHOICES.map((name) => timeOf(cell, name)));
const choseToKeep = (cell) => timeOf(cell, 'keep') > timeOf(cell, 'drop');
/** The owner's choice to go on counting it holds: no later one says otherwise, and no reading has carried it since. */
const isKept = (cell) => timeOf(cell, 'keep') > Math.max(timeOf(cell, 'drop'), timeOf(cell, 'back'));
/** Whether a device where it is gone counts it all the same: by a choice that holds, or by one it has yet to see ended. */
const countsOn = (account, cell) => isKept(cell)
  || (account.keep === true && !hasLeft(cell) && choseToKeep(cell) && missedAt(account) <= timeOf(cell, 'back'));

/** The record's bank accounts, each with its keys on every device: its id's, and its bank and name's where they are its own. */
function linked(state) {
  const list = (isObject(state) && Array.isArray(state.accounts) ? state.accounts : []).filter((account) => isObject(account) && account.source === 'bank');
  const ids = accountKeys({ accounts: list });
  const names = accountKeys({ accounts: list.filter((account) => typeof account.name === 'string' && account.name)
    .map((account) => ({ id: account.id, ext: { id: (account.institution || '') + '\u0000' + account.name } })) });
  const all = [...names.values()].map((one) => one.key);
  return list.filter((account) => ids.has(account.id)).map((account) => {
    const name = names.get(account.id);
    const alone = name && all.filter((key) => key === name.key).length === 1;
    return { account, keys: [ids.get(account.id).key, ...(alone ? ['n' + name.key.slice(1)] : [])] };
  });
}

/** What is known of an account under any of its keys, the later time of each field. */
const cellOf = (section, keys) => keys.map((key) => own(section, key)).filter(Boolean).reduce(later, {});

function later(p, q) {
  return Object.fromEntries(union(p, q).map((name) => [name, Math.max(timeOf(p, name), timeOf(q, name))]));
}

/** This device's latest reading that carried the account: when it was made, else the time of its balance. */
function seenOf(account) {
  return positive(isObject(account.feed) ? account.feed.readAt : null) || positive(account.asOf);
}

/** The last reading of this device known to have missed the account (merge.noteAbsence keeps it while it must be known). */
const missedAt = (account) => positive(isObject(account.absent) ? account.absent.last : null);

/** When it was settled that an account left: here, or where `since` says otherwise (`at` is when it stopped counting here). */
const settledOf = (account) => positive(account.gone.since) || positive(account.gone.at);

/**
 * `section` with what this device knows by itself, under each of an account's keys: that its readings settled it as gone,
 * and that one of them carried it after the removal the entry speaks of, or after the owner's choice on that removal. It
 * adds only what changes the entry's meaning, so a later reading writes nothing new.
 */
function withOwn(state, section) {
  const out = { ...section };
  for (const { account, keys } of linked(state)) {
    const seen = seenOf(account);
    let cell = cellOf(out, keys);
    const add = (fields) => { cell = later(cell, fields); };
    // it came back after that removal, which counts also where it has left again since and no round ran in between
    if (hasLeft(cell) && seen >= cell.gone) add({ back: seen });
    if (hasLeftFeed(account)) {
      const settled = settledOf(account);
      if (!hasLeft(cell) && settled > timeOf(cell, 'back')) add({ gone: settled });
      // chosen in a version that kept the choice on the device, with no time: just after the removal was settled
      if (account.keep === true && !chosenAt(cell)) add({ keep: settled + 1 });
    }
    // carried after the owner's choice, which is over: also where an earlier return is known, or it has left again since
    if (isKept(cell) && seen >= cell.keep) add({ back: seen });
    if (Object.keys(cell).length) for (const key of keys) out[key] = { ...cell };
  }
  return out;
}

/** Another device settled that the account left, and no reading of this one has carried it since. */
const isHeard = (account, cell) => hasLeft(cell) && seenOf(account) < cell.gone;

/** What `section` changes on this device's accounts, each with the fields it takes: only on one its own readings missed. */
function changesOf(state, section, nowMs) {
  const out = [];
  for (const { account, keys } of linked(state)) {
    const cell = cellOf(section, keys);
    const gone = hasLeftFeed(account);
    if (!Object.keys(cell).length || (!gone && !(isObject(account.absent) && isHeard(account, cell)))) continue;
    const keep = countsOn(account, cell);
    const fields = {};
    if (!gone) fields.gone = { at: nowMs, since: cell.gone };
    // counted until now, as the owner had chosen: now is when it stops
    else if (account.keep === true && !keep) fields.gone = { at: nowMs, since: settledOf(account) };
    if ((account.keep === true) !== keep) fields.keep = keep;
    if (Object.keys(fields).length) out.push({ account, fields });
  }
  return out;
}

/**
 * A reading of this device has just missed an account (merge.noteAbsence, which has noted it), and what the others have told
 * settles it: one they settled as gone stops counting, or counts as the owner chose; one gone here that counts by a choice
 * which is over stops counting. Null when nothing is settled. `since` is when it was settled that it left.
 * @returns {{ since: number, keep: boolean }|null}
 */
export function heardLeft(state, account) {
  const cell = knownOf(state, account);
  if (!hasLeftFeed(account)) return isHeard(account, cell) ? { since: cell.gone, keep: isKept(cell) } : null;
  return account.keep === true && !countsOn(account, cell) ? { since: settledOf(account), keep: false } : null;
}

/** Whether the owner chose, on any device, to go on counting an account this one has just settled as gone (merge.noteAbsence). */
export function isChosen(state, account) {
  return isKept(knownOf(state, account));
}

/** All that is known here of one account. */
function knownOf(state, account) {
  const one = linked(state).find((each) => each.account === account);
  return one ? cellOf(exportCarried(state), one.keys) : {};
}

/**
 * The owner's choice on the page of an account that left: go on counting it, or not.
 * @param {object} state    (mutated)
 * @param {object} account  one of its accounts (mutated)
 * @param {boolean} on
 * @param {number} nowMs
 * @returns {boolean} true when the choice changed
 */
export function setKeep(state, account, on, nowMs) {
  const next = on === true && hasLeftFeed(account);
  if ((account.keep === true) === next) return false;
  if (!hasLeftFeed(account)) { account.keep = false; return true; }
  account.chose = choose(state, account, next, nowMs);
  if (!next) account.gone = { at: positive(nowMs) || account.gone.at, since: settledOf(account) };
  return true;
}

/**
 * The choice and its stamp: the moment, and always above what it answers, so that it holds even when this clock runs behind.
 * @returns {number} the stamp; 0 for an account with no key, whose choice stays on this device
 */
function choose(state, account, on, nowMs) {
  const known = withOwn(state, copyOf(state));
  account.keep = on;
  const one = linked(state).find((each) => each.account === account);
  if (!one) return 0;
  const cell = cellOf(known, one.keys);
  const above = Math.max(0, ...Object.values(cell)) + 1;
  const stamp = Math.min(MAX_STAMP, Math.max(above, Math.round(positive(nowMs))));
  const said = { ...cell, [on ? 'keep' : 'drop']: stamp };
  store(state, { ...known, ...Object.fromEntries(one.keys.map((key) => [key, { ...said }])) });
  return stamp;
}

/* ------------------------------------------------------------- the section */

/**
 * The section of a shared file, checked (untrusted input): times under names, under keys, and nothing else. Anything else
 * is null, and refuses the file. The result is a fresh copy.
 */
export function readCarried(raw) {
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw);
  if (keys.length > READ_MAX) return null;
  const out = {};
  for (const key of keys.sort()) {
    const cell = raw[key];
    if (!isKey(key) || !isObject(cell)) return null;
    const names = Object.keys(cell);
    if (!names.length || names.length > FIELDS_MAX || names.some((name) => !FIELD.test(name) || UNSAFE.has(name) || !isStamp(cell[name]))) return null;
    out[key] = Object.fromEntries(names.sort().map((name) => [name, cell[name]]));
  }
  return out;
}

export function isBlankCarried(section) {
  return !isObject(section) || Object.keys(section).length === 0;
}

/** Two sections into one, the later time of each field. Either side may be absent or unreadable (read as empty). */
export function mergeCarried(a, b) {
  const x = readCarried(a) || {};
  const y = readCarried(b) || {};
  const out = {};
  for (const key of union(x, y)) out[key] = later(own(x, key) || {}, own(y, key) || {});
  return out;
}

/** The section as a round writes it: at most the 200 entries heard of last. */
export function boundCarried(section) {
  const cells = readCarried(section) || {};
  const keys = Object.keys(cells);
  if (keys.length <= CARRIED_CAP) return cells;
  const latest = (key) => Math.max(...Object.values(cells[key]));
  const kept = keys.sort((a, b) => (latest(b) - latest(a)) || (a < b ? -1 : 1)).slice(0, CARRIED_CAP).sort();
  return Object.fromEntries(kept.map((key) => [key, cells[key]]));
}

/** What this device writes: its copy, and what its own readings have settled since. */
export function exportCarried(state) {
  return withOwn(state, copyOf(state));
}

/** Whether bringing the device to `section` (a merged one) would change it. */
export function carriedDiffers(state, section) {
  const next = withOwn(state, mergeCarried(copyOf(state), section));
  return !sameCells(next, copyOf(state)) || changesOf(state, next, 0).length > 0;
}

/** Bring the device to `section` (a merged one): its copy takes the later times, and its accounts follow. */
export function applyCarried(state, section, nowMs) {
  if (!isObject(state) || !carriedDiffers(state, section)) return false;
  const next = withOwn(state, mergeCarried(copyOf(state), section));
  for (const { account, fields } of changesOf(state, next, nowMs)) Object.assign(account, fields);
  store(state, next);
  return true;
}

/**
 * The times of `merged` that are later than this device's own: what arrived, for the earlier copies Undo keeps. A choice
 * older than this device's last is left out: those copies do not know that last one, and would take the older for it.
 */
export function arrivedCarried(local, merged) {
  const x = readCarried(local) || {};
  const y = readCarried(merged) || {};
  const out = {};
  for (const key of Object.keys(y)) {
    const mine = own(x, key);
    const names = Object.keys(y[key]).filter((name) => y[key][name] > timeOf(mine, name) && (!CHOICES.includes(name) || y[key][name] > chosenAt(mine)));
    if (names.length) out[key] = Object.fromEntries(names.map((name) => [name, y[key][name]]));
  }
  return out;
}

/**
 * Undo of the owner's own change (`store.onRestore`). The record put back is whole: the balances, the rows and the marks are
 * those of the readings it had made, and a reading made since is made good by the next one. It is given what is known of
 * the accounts that left: one its own readings had missed stops counting now, any other at its next reading without it.
 * An Undo is a choice only where it takes one back: one made on this device since that record (`account.chose` differs), and
 * which still showed, so not where the account has come back and left again after it. What the record held before it is then
 * stamped as chosen now, so that the other devices take the Undo and do not bring the change back. Any other Undo stamps
 * nothing: the last choice stands, whoever made it.
 * @param {object} before  the record just before the Undo
 * @param {object} after   the record put back (mutated)
 * @param {number} nowMs
 */
export function restampCarried(before, after, nowMs) {
  if (!isObject(before) || !isObject(after)) return false;
  const said = copyOf(before);
  const were = new Map((Array.isArray(before.accounts) ? before.accounts : []).filter(isObject).map((account) => [account.id, account]));
  const chosen = linked(after).filter(({ account, keys }) => {
    const was = were.get(account.id);
    if (!was || !hasLeftFeed(account) || positive(was.chose) === positive(account.chose)) return false;
    if (hasLeftFeed(was)) return settledOf(was) <= positive(was.chose) && (was.keep === true) !== (account.keep === true);
    // one that has come back since shows its own balance: there, the last choice known
    return choseToKeep(cellOf(said, keys)) !== (account.keep === true);
  }).map(({ account }) => ({ account, keep: account.keep === true, gone: account.gone }));
  const wrote = applyCarried(after, exportCarried(before), nowMs);
  for (const { account, keep, gone } of chosen) {
    choose(after, account, keep, nowMs);
    account.gone = gone; // the day it stopped counting is the one it had
  }
  return wrote || chosen.length > 0;
}

/* ----------------------------------------------------------------- helpers */

function copyOf(state) {
  return (isObject(state) && isObject(state.share) && readCarried(state.share.carried)) || {};
}

function store(state, section) {
  if (!isObject(state.share)) state.share = { tombs: {} };
  state.share.carried = section;
}

function timeOf(cell, name) {
  const at = isObject(cell) ? own(cell, name) : undefined;
  return Number.isFinite(at) ? at : 0;
}

function positive(x) {
  return Number.isFinite(x) && x > 0 && x <= MAX_STAMP ? x : 0;
}

function sameCells(x, y) {
  const keys = Object.keys(x);
  return keys.length === Object.keys(y).length && keys.every((key) => {
    const other = own(y, key);
    const names = Object.keys(x[key]);
    return !!other && names.length === Object.keys(other).length && names.every((name) => x[key][name] === own(other, name));
  });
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
