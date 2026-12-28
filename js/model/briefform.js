/**
 * The brief's file (ARCHITECTURE.md section 3.13): its format and its strict reader. The device writes it (model/brief.js),
 * the job in the private repository reads it (night/brief.mjs). It holds whole numbers, dates and codes of this list and
 * nothing else: no text anyone typed and none a bank or another app sent, so nothing such a text says can reach the reader
 * of the brief. The one exception is a stock's symbol, kept only when it has the shape of one (SYMBOL).
 *
 * Pure. Imports: schema (the codes of categories and account types) and dates only.
 */

import { ACCOUNT_TYPES, CATEGORIES } from './schema.js';
import { isYmd } from './dates.js';

export const BRIEF_FORMAT = 'brief/1';
/** The marker that turns the brief on for every device: brief/on.json, `{ "format": "brief-on/1" }`. */
export const BRIEF_ON_FORMAT = 'brief-on/1';
/** How many days ahead the bills, the paydays and the cash are followed. */
export const BRIEF_AHEAD_DAYS = 30;
export const BRIEF_MAX_BYTES = 65536;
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

const FILE = shape({
  format: (v) => v === BRIEF_FORMAT,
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
  flows: list(shape({
    days: count, from: isYmd, to: isYmd, covered: count, in: cents, out: cents, inBefore: or(cents), outBefore: or(cents), unposted: flag,
    cash: or(cents), paid: owed, sent: owed, moved: owed, fees: owed,
    where: list(shape({ category: (v) => typeof v === 'string' && Object.hasOwn(CATEGORIES, v), cents, before: or(cents) }), 60),
  }), 4),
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
});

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
  if (!FILE(raw)) return null;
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
