/**
 * The brief's file (ARCHITECTURE.md section 3.13): its format and its strict reader. The device writes it (model/brief.js),
 * the job in the private repository reads it (night/brief.mjs). It holds whole numbers, dates and codes of this list and
 * nothing else: no text anyone typed and none a bank or another app sent, so nothing such a text says can reach the reader
 * of the brief. The one exception is a stock's symbol, kept only when it has the shape of one (SYMBOL).
 *
 * Pure. Imports: the codes (schema, expenses, spending, assess, inlets) and dates only.
 */

import { ACCOUNT_TYPES, CATEGORIES } from './schema.js';
import { isYmd } from './dates.js';
import { BUNDLES, GROUPS } from './expenses.js';
import { EVERY } from './spending.js';
import { SYMBOLS } from './assess.js';
import { INLET_KINDS } from './inlets.js';

/** brief/1 is the same file without the parts of MORE below: a device that has not taken the newer build still writes it. */
export const BRIEF_FORMAT = 'brief/2';
const BRIEF_FORMAT_FIRST = 'brief/1';
/** The marker that turns the brief on for every device: brief/on.json, `{ "format": "brief-on/1" }`. */
export const BRIEF_ON_FORMAT = 'brief-on/1';
/** How many days ahead the bills, the paydays and the cash are followed. */
export const BRIEF_AHEAD_DAYS = 30;
/** A record of 13 full months comes to about 45 KB as the device writes it. */
export const BRIEF_MAX_BYTES = 262144;
const ON_MAX_BYTES = 1024;

/** What a bill is, when the owner keeps it by hand: read from the words of its name, which never leave the device. */
export const BY_HAND_KINDS = ['studio', 'home', 'insurance', 'phone', 'loan', 'by_hand'];
/** Codes of a due item: a spending category, a kind above, or one of these. */
const DUE_EXTRA = ['card_payment', 'card_minimum', 'loan_payment'];
export const DUE_CODES = new Set([...Object.keys(CATEGORIES), ...BY_HAND_KINDS, ...DUE_EXTRA]);
export const SYMBOL = /^[A-Z]{1,5}(?:[.-][A-Z]{1,2})?$/;

const MOST = 1e12;
const LETTER = /^[A-Z]$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const BASES = new Set(['bank', 'statement', 'estimate']);

/* ------------------------------------------------------------------------------------------ checks */

const cents = (v) => Number.isSafeInteger(v) && Math.abs(v) <= MOST;
const owed = (v) => cents(v) && v >= 0;
const count = (v) => Number.isInteger(v) && v >= 0 && v <= 100000;
const flag = (v) => typeof v === 'boolean';
const iso = (v) => typeof v === 'string' && ISO.test(v) && Number.isFinite(Date.parse(v));
const shares = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e10;
const apr = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1000;
const dayOfMonth = (v) => Number.isInteger(v) && v >= 1 && v <= 31;
const or = (check) => (v) => v === null || check(v);
const oneOf = (set) => (v) => typeof v === 'string' && set.has(v);
const list = (check, most) => (v) => Array.isArray(v) && v.length <= most && v.every(check);
/** An object with exactly these keys, each passing its check. */
const shape = (of) => {
  const keys = Object.keys(of);
  return (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length
    && keys.every((k) => Object.hasOwn(v, k) && of[k](v[k]));
};

const STEP = shape({ low: cents, end: cents });
const PATH = (v) => Array.isArray(v) && v.length === BRIEF_AHEAD_DAYS + 1 && v.every(STEP);

const FLOW = {
  days: count, from: isYmd, to: isYmd, covered: count, in: cents, out: cents, inBefore: or(cents), outBefore: or(cents), unposted: flag,
  cash: or(cents), paid: owed, sent: owed, moved: owed, fees: owed,
  where: list(shape({ category: (v) => typeof v === 'string' && Object.hasOwn(CATEGORIES, v), cents, before: or(cents) }), 60),
};
/** A period as the first builds wrote it, and with the months it cuts through of which another device holds more (model/months.js). */
const FLOWS = [shape(FLOW), shape({ ...FLOW, short: list((v) => typeof v === 'string' && isYmd(v + '-01'), 2) })];

const FIRST = {
  format: (v) => v === BRIEF_FORMAT_FIRST,
  device: (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v),
  writtenAt: iso,
  dataAt: or(iso),
  day: isYmd,
  worth: shape({
    cents, perDay: cents, live: flag,
    parts: shape({ cash: cents, investments: cents, things: cents, cards: cents, loans: cents, pay: cents, bills: cents, pencil: cents }),
  }),
  things: shape({ count, cents, quick: cents, unrated: count }),
  accounts: list(shape({
    kind: (v) => typeof v === 'string' && Object.hasOwn(ACCOUNT_TYPES, v), letter: (v) => LETTER.test(v), cents,
    available: or(cents), pending: cents, asOf: or(iso), basis: oneOf(BASES), reserve: flag,
    apr: or(apr), limit: or(owed), payment: or(owed), dueDay: or(dayOfMonth),
  }), 60),
  due: list(shape({ day: isYmd, what: oneOf(DUE_CODES), cents: owed, from: or(count), to: or(count), overdue: flag, varies: flag }), 200),
  undated: list(shape({ account: count, cents: or(owed) }), 60),
  pay: shape({ next: or(isYmd), days: list(isYmd, 6), awaited: or(isYmd), low: or(owed), high: or(owed), seen: count }),
  cash: shape({ cents, lastsTo: or(isYmd), trouble: flag, usual: or(owed), everyday: or(owed), over: count }),
  ahead: shape({ now: PATH, wait: or(PATH) }),
  flows: list((v) => FLOWS.some((check) => check(v)), 4),
  changes: list(shape({ days: count, from: isYmd, start: cents, end: cents, earned: cents, bills: cents, spent: cents, other: cents, reval: cents, market: cents, today: cents }), 4),
  subs: shape({ count, perMonth: owed }),
  invest: list(shape({
    account: count, typed: flag, cash: or(cents), cost: or(cents), gain: or(cents), added: or(cents), since: or(isYmd),
    holdings: list(shape({ symbol: or((v) => typeof v === 'string' && SYMBOL.test(v)), shares: or(shares), cents, cost: or(cents) }), 100),
  }), 20),
  income: shape({
    year: (v) => Number.isInteger(v) && v >= 2000 && v <= 2999, yearFrom: or(isYmd), yearCents: cents,
    from: or(isYmd), days: count, cents, steady: cents, cash: cents,
    reported: shape({ count, cents: owed, from: or(isYmd) }),
  }),
  goals: shape({ reserve: or(owed), ladder: list(owed, 12), by: or(isYmd) }),
};

const category = (v) => typeof v === 'string' && Object.hasOwn(CATEGORIES, v);
const kindOfAccount = (v) => typeof v === 'string' && Object.hasOwn(ACCOUNT_TYPES, v);
const month = (v) => typeof v === 'string' && isYmd(v + '-01');
const status = or(oneOf(new Set(['awaiting', 'provisional', 'final'])));
const step = oneOf(new Set(SYMBOLS));
const DAY = { day: isYmd, cents, est: flag, status };
const MARK = shape({ count, cents: owed, kinds: list(shape({ kind: kindOfAccount, count, cents: owed }), 20) });

const rowKey = (v) => category(v) || (typeof v === 'string' && Object.hasOwn(BUNDLES, v));
const MONTH = {
  ym: month, from: isYmd, to: isYmd, current: flag, partial: flag, days: count, cents, est: flag, perDay: or(cents), back: owed, cash: cents,
  groups: list(shape({
    key: oneOf(new Set(GROUPS)), cents,
    rows: list(shape({ key: rowKey, cents, parts: list(shape({ category, cents }), 12) }), 60),
  }), GROUPS.length),
};
/** A month as this device alone counted it, and with what another device's count changed in it (`elsewhere`, model/months.js). */
const MONTHS = [shape(MONTH), shape({ ...MONTH, elsewhere: cents })];
const SPENT = {
  months: list((v) => MONTHS.some((check) => check(v)), 24),
  days: list(shape({ ...DAY, bills: cents }), 62), today: shape(DAY), yesterday: shape(DAY), late: or(isYmd), unposted: cents,
  due: list(shape({ day: isYmd, what: oneOf(DUE_CODES), cents: owed, overdue: flag }), 200), dueCents: owed, full: cents,
};
/** Expenses as the first builds of the screen wrote it, and with the ticked payments and the flexible plans beside it. */
const EXPENSES = [shape(SPENT), shape({
  ...SPENT,
  ticked: shape({ count, cents, asks: count }),
  gaps: list(shape({ ym: month, what: oneOf(DUE_CODES), kind: oneOf(new Set(['none', 'moved', 'before'])), cents: owed, day: or(isYmd) }), 60),
  plans: list(shape({
    key: rowKey, from: oneOf(new Set(['set', 'daily'])), cents: owed, spent: cents, left: cents,
    parts: list(shape({ category, cents: owed, amount: owed, every: oneOf(new Set(EVERY)), times: count }), 12),
  }), 60),
})];

/** What brief/2 adds (model/briefparts.js). */
const MORE = {
  format: (v) => v === BRIEF_FORMAT,
  expenses: (v) => EXPENSES.some((check) => check(v)),
  earns: shape({ cents: owed, yes: MARK, no: MARK, none: MARK }),
  now: cents,
  health: shape({ overall: step, networth: step, liquidity: step, debt: step, savings: step }),
  budget: or(shape({ since: isYmd, work: owed, off: owed, winWork: owed, winOff: owed, halves: count, played: count, clean: count, spent: cents, kept: cents, total: cents })),
  plan: shape({ targets: list(shape({ category, cents: owed, pace: or(cents) }), 60), cut: owed, review: owed, frees: owed }),
  sources: list(shape({ days: count, covered: count, kinds: list(shape({ kind: oneOf(new Set(INLET_KINDS)), count, cents }), 8), unfiled: cents, apart: cents }), 4),
};

const FILES = [shape(FIRST), shape({ ...FIRST, ...MORE })];

/* ------------------------------------------------------------------------------------------ reading */

/**
 * A device's brief file as the job reads it (untrusted): anything odd refuses the whole file.
 * @param {string} text
 * @returns {object|null}
 */
export function readBriefFile(text) {
  if (typeof text !== 'string' || text.length > BRIEF_MAX_BYTES) return null;
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!FILES.some((check) => check(raw))) return null;
  const places = [...raw.due.flatMap((d) => [d.from, d.to]), ...raw.undated.map((u) => u.account), ...raw.invest.map((i) => i.account)];
  return places.every((i) => i === null || i < raw.accounts.length) ? raw : null;
}

/** Whether brief/on.json turns the brief on: a JSON object in the format brief-on/1 (anything else, no file included, is off). */
export function briefOn(text) {
  if (typeof text !== 'string' || text.length > ON_MAX_BYTES) return false;
  try {
    const raw = JSON.parse(text);
    return !!raw && typeof raw === 'object' && !Array.isArray(raw) && raw.format === BRIEF_ON_FORMAT;
  } catch {
    return false;
  }
}
