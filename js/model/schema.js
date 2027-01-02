/**
 * The Networth document: every persisted field, its meaning and its defaults.
 * This file is the contract between the bank feed, the engine and the views.
 *
 * Where data comes from
 *  - BANK: balances and transactions arrive automatically from the linked bank feed
 *    (see model/feed.js). The owner never types or imports them.
 *  - OWNER: a handful of things no bank can see (the value of equipment, a loan's terms)
 *    and optional notes on moves (a category correction, a morning plan, a bye).
 *  - DERIVED: everything else (recurring bills, pay schedule, the habit baseline, rounds,
 *    net worth) is computed and never stored unless noted.
 *
 * Conventions
 *  - Money: INTEGER CENTS. Balances are SIGNED in the owner's favour: positive = you have it,
 *    negative = you owe it (a card you owe $4,200 on has balance -420000). Net worth is the
 *    plain sum of balances. Transaction amounts are magnitudes > 0 with a `flow`.
 *  - Day: 'YYYY-MM-DD' — the GAME day (settings.rolloverHour): a 1 a.m. purchase after a
 *    late session belongs to the day that started the evening before.
 *  - Timestamp: epoch milliseconds.
 *  - Ids: short random strings with a prefix ('acc_', 'tx_', 'rec_', 'str_').
 *  - Nothing in this repository may contain a real person's financial data.
 */

import { GLYPH_NAMES, phrase, wordsMode } from './words.js';
import { isSoundStocks } from './stocks.js';

export const SCHEMA_VERSION = 2;

/* ------------------------------------------------------------ enumerations */

/**
 * Account types.
 *  group: cash (spendable now) | card (revolving debt) | asset | debt
 *  tier:  how quickly it turns into money — 'now' | 'days' | 'slow' (assets only)
 *  fast:  true for the accounts daily behaviour moves (cash and cards)
 */
export const ACCOUNT_TYPES = {
  checking: { group: 'cash', label: 'Checking', tier: 'now', fast: true },
  savings: { group: 'cash', label: 'Savings', tier: 'now', fast: true },
  cash: { group: 'cash', label: phrase('schema.account.cash', 'chess'), tier: 'now', fast: true },
  credit_card: { group: 'card', label: 'Credit card', fast: true },
  investment: { group: 'asset', label: 'Investments', tier: 'days' },
  equipment: { group: 'asset', label: 'Equipment', tier: 'slow' },
  vehicle: { group: 'asset', label: 'Vehicle', tier: 'slow' },
  receivable: { group: 'asset', label: 'Owed to you', tier: 'days' },
  other_asset: { group: 'asset', label: 'Other asset', tier: 'slow' },
  loan: { group: 'debt', label: 'Loan' },
  other_debt: { group: 'debt', label: 'Other debt' },
};

/**
 * Provenance of a figure. The UI must never present an estimate as bank-verified.
 *  bank      — reported by the bank feed at `asOf`
 *  statement — typed by the owner from a statement
 *  estimate  — the owner's own valuation, or a figure Networth computed (amortised loan, accrued pay)
 */
export const BASES = {
  bank: { label: 'From the bank', rank: 3 },
  statement: { label: 'From a statement', rank: 2 },
  estimate: { label: 'Estimate', rank: 1 },
};

/** Transaction kinds. */
export const TX_KINDS = {
  spend: { label: 'Spend' },          // money leaves for goods or services (cash falls, or card debt rises)
  income: { label: 'Income' },        // money arrives from outside
  transfer: { label: 'Transfer' },    // between the owner's own accounts — never income or spending
  payment: { label: 'Debt payment' }, // toward a card or loan — never spending (interest is its own spend)
  refund: { label: 'Refund' },        // reverses a spend
  decline: { label: phrase('schema.kind.decline', 'chess') }, // a purchase considered and not made: no monetary effect at all
};

/**
 * Spending classes — how a spend is judged.
 *  game   — convenience food and drink bought on the go (cafes, delis, restaurants, delivery,
 *           snacks). The ONLY class judged in the daily round against Habit.
 *  need   — necessary variable spending (groceries, transit, tolls, health, work supplies).
 *  want   — extras (a night out, entertainment, personal shopping, rideshare). Judged monthly, never daily.
 *  book   — a recurring bill (The Book). A forced move.
 *  oneoff — an exceptional item outside the usual pattern (equipment, a tax bill).
 */
export const KLASSES = {
  game: { label: 'Convenience', short: phrase('schema.klass.game.short', 'chess') },
  need: { label: 'Necessary', short: 'Necessary' },
  want: { label: 'Extra', short: 'Extras' },
  book: { label: phrase('schema.klass.book', 'chess'), short: phrase('schema.klass.book.short', 'chess') },
  oneoff: { label: 'One-off', short: 'One-off' },
};

/** What a transaction was for. Labels are the owner's to rename (settings.purposes). */
export const PURPOSES = ['personal', 'work', 'coaching', 'studio'];

/**
 * Spending categories. `klass` is the default class; `stop: true` marks the categories
 * counted as "stops" when looking for stacked cafe/deli visits.
 */
export const CATEGORIES = {
  cafe: { label: 'Coffee & cafes', klass: 'game', stop: true },
  eating_out: { label: 'Delis & restaurants', klass: 'game', stop: true },
  convenience: { label: 'Snacks & corner stores', klass: 'game', stop: true },
  delivery: { label: 'Food delivery', klass: 'game', stop: true },
  groceries: { label: 'Groceries', klass: 'need' },
  transit: { label: 'Transit', klass: 'need' },
  tolls_parking: { label: 'Tolls & parking', klass: 'need' },
  fuel_auto: { label: 'Fuel & car', klass: 'need' },
  health: { label: 'Health', klass: 'need' },
  // the laundromat, wash and fold, the dry cleaner (newcats.js: how it travels)
  laundry: { label: 'Laundry', klass: 'need' },
  household: { label: 'Household', klass: 'need' },
  personal_care: { label: 'Personal care', klass: 'need' },
  supplies: { label: 'Work supplies', klass: 'need' },
  cash_withdrawal: { label: 'Cash withdrawal', klass: 'need' },
  fees_interest: { label: 'Interest & fees', klass: 'need' },
  // people, not a habit: a dinner, a bar, a date. In all spending, never in the daily round (newcats.js: how it travels)
  social: { label: 'Social & going out', klass: 'want' },
  rideshare: { label: 'Rideshare & taxis', klass: 'want' },
  shopping: { label: 'Shopping', klass: 'want' },
  entertainment: { label: 'Entertainment', klass: 'want' },
  travel: { label: 'Travel', klass: 'want' },
  gifts: { label: 'Gifts & giving', klass: 'want' },
  gear: { label: 'Equipment & gear', klass: 'oneoff' },
  software: { label: 'Software & tools', klass: 'oneoff' },
  education: { label: 'Education', klass: 'oneoff' },
  taxes: { label: 'Taxes', klass: 'oneoff' },
  housing: { label: 'Rent & housing', klass: 'book' },
  utilities: { label: 'Utilities', klass: 'book' },
  insurance: { label: 'Insurance', klass: 'book' },
  phone_internet: { label: 'Phone & internet', klass: 'book' },
  subscriptions: { label: 'Subscriptions', klass: 'book' },
  debt_service: { label: 'Loan payments', klass: 'book' },
  other: { label: 'Uncategorized', klass: 'need' },
};

/** Labels for flows that are never spending. */
export const FLOW_CATEGORIES = {
  income: { label: 'Income' },
  transfer: { label: 'Transfer' },
  card_payment: { label: 'Card payment' },
};

/**
 * Annotation symbols (standard chess annotation). Most moves carry none.
 * Negative symbols are only ever applied to unplanned `game` moves.
 * `name` is the sign's name in Chess words; the names in both modes are words.js GLYPH_NAMES (glyphName).
 */
export const GLYPHS = {
  '!!': { name: GLYPH_NAMES['!!'].chess, tone: 'good' },   // a clean-sheet workday
  '!': { name: GLYPH_NAMES['!'].chess, tone: 'good' },     // a declined purchase, an extra debt payment, a day played to plan
  '!?': { name: GLYPH_NAMES['!?'].chess, tone: 'open' },   // a business purchase awaiting its return check
  '?!': { name: GLYPH_NAMES['?!'].chess, tone: 'warn' },   // an unplanned 2nd stop
  '?': { name: GLYPH_NAMES['?'].chess, tone: 'bad' },      // an unplanned 3rd stop; a business purchase that did not pay back
  '??': { name: GLYPH_NAMES['??'].chess, tone: 'bad' },    // an avoidable penalty only: late fee, over-limit fee, overdraft
  '□': { name: GLYPH_NAMES['□'].chess, tone: 'forced' },  // rent, a loan payment
};

export const CADENCES = {
  weekly: { label: 'Weekly', perYear: 52, days: 7 },
  biweekly: { label: 'Every 2 weeks', perYear: 26, days: 14 },
  semimonthly: { label: 'Twice a month', perYear: 24, days: 365.25 / 24 },
  monthly: { label: 'Monthly', perYear: 12, days: 365.25 / 12 },
  quarterly: { label: 'Quarterly', perYear: 4, days: 365.25 / 4 },
  semiannual: { label: 'Twice a year', perYear: 2, days: 365.25 / 2 },
  annual: { label: 'Yearly', perYear: 1, days: 365.25 },
};

export const STREAM_KINDS = {
  salary: { label: 'Salary' },
  lessons: { label: 'Lessons & clients' },
  creative: { label: 'Creative & studio' },
  other: { label: 'Other income' },
};

/* ------------------------------------------------------------------ typedefs */

/**
 * @typedef {Object} Account
 * @property {string} id
 * @property {'bank'|'manual'} source      bank = from the feed (never typed); manual = owner-entered (equipment, a loan)
 * @property {{ src: string, id: string, conn: string }|null} ext   provider identity for bank accounts
 * @property {keyof ACCOUNT_TYPES} type
 * @property {boolean} typeLocked          the owner corrected the type; do not re-infer it
 * @property {boolean} flip                the feed reports this debt as a positive number; it is negated on merge
 * @property {boolean} flipLocked          the owner set `flip` by hand; it is never changed automatically
 * @property {string} name                 the bank's name for it ("360 Checking")
 * @property {string} nick                 the owner's own label ('' = use name)
 * @property {string} institution
 * @property {number} balance              SIGNED cents (see conventions). Bank accounts: ledger balance from the feed.
 * @property {number|null} available       bank accounts: available balance, signed cents
 * @property {number} asOf                 timestamp the balance was true (bank: balance-date; manual: when entered)
 * @property {keyof BASES} basis
 * @property {boolean} everyday            cash/card used for day-to-day spending
 * @property {boolean} reserve             cash that counts toward the reserve goal
 * @property {boolean} hidden              left out of everything (a closed or irrelevant account)
 * @property {number|null} apr             debts/cards: annual percentage rate, e.g. 24.99 (owner-entered, optional)
 * @property {number|null} limit           cards: credit limit, cents
 * @property {number|null} minPayment      cards: minimum monthly payment, cents
 * @property {number|null} dueDay          cards/loans: day of month the payment is due (1-31)
 * @property {number|null} quickSale       assets: fraction (0..1) of value realistically raised in a fast sale
 * @property {number|null} qty             assets slow to sell: how many this entry counts, 2 or more; null for one. `balance` and
 *           every history entry are what all of them are worth together (model/quantity.js)
 * @property {{ payment: number, assumeScheduled: boolean }|null} loan   manual loans: monthly payment, cents; when no
 *           payment is seen in the feed, assume it is made on dueDay each month
 * @property {{ day: string, balance: number, note: string, qty?: number }[]} history  manual accounts: every value the owner entered, oldest first
 * @property {string} purpose              one of PURPOSES
 * @property {string} note
 * @property {{ readAt: number, rows: number, first: string|null, last: string|null, askedFrom: string|null, askedTo: string|null, askedFromMs: number|null, askedToMs: number|null }|null} feed
 *           bank accounts: what the latest reading that included this account carried for it — when it was read (ms),
 *           how many transactions over all its windows, the days they span, and the days that were asked for
 * @property {{ need: true, step: number, done: boolean, gaveUp: boolean, tries: number, at: number|null }|null} backfill
 *           bank accounts: null (nothing to do), or the need to ask for this account's own history, decided by
 *           the merge — how many of its four 44-day windows have been had (0 to 4), whether the account is done,
 *           whether it gave up, the answers counted against it, and the time (ms) of the last attempt (see
 *           ARCHITECTURE 3.1)
 * @property {{ first: number, last: number, readings: number, cut: number|null }|null} absent
 *           bank accounts: the sound readings in a row that did not carry the account (merge.noteAbsence): when the first
 *           and the latest were made (ms), how many, and since which one (ms) every one lacked its connection too, or null
 * @property {{ at: number, since?: number }|null} gone   bank accounts the bank link no longer carries: when its balance stopped
 *           counting here (ms), and `since` when that was settled, where the two differ: on another device, or before the
 *           owner stopped counting it after all (model/carried.js)
 * @property {boolean} keep                the owner goes on counting an account that is gone, at its last balance
 * @property {number} [chose]              when they last chose that, or took it back, on this device (ms); not there until they do.
 *           By it an Undo knows whether it takes a choice back (carried.restampCarried)
 * @property {{ at: number, out: boolean }|null} back   bank accounts: the reading (ms) that brought it back after it was gone,
 *           or under a new id while it was left out (`out`)
 * @property {string|null} same            manual accounts: set aside (`hidden`) until the owner says whether it is the same thing as
 *           this account, typed on another device before the two met (model/things.js); null otherwise
 * @property {object|null} stocks          investment accounts: the stocks inside, and the account's figure a day (model/stocks.js).
 *           It stays on this device, like every balance
 */

/**
 * @typedef {Object} Tx  A move on the scoresheet.
 * @property {string} id
 * @property {'bank'|'manual'|'demo'} source   bank = from the feed; manual = a provisional move the owner tapped in
 *           before the bank reported it (or a declined purchase); demo = sample data
 * @property {{ src: string, id: string }|null} ext   provider transaction id (not stable for every bank — see fp)
 * @property {string} fp                  fingerprint used for de-duplication: account | day | signed amount | normalised description | occurrence
 * @property {string|null} accountId
 * @property {string} day                 game day it happened (transaction date when the bank gives one, else posting date)
 * @property {string|null} postedDay      day the bank posted it; null while pending
 * @property {number|null} at             timestamp it happened, when known
 * @property {boolean} pending            reported by the bank but not yet posted
 * @property {number} amount              cents > 0 (for a decline: the price not paid)
 * @property {'in'|'out'} flow            in = raises the account's signed balance; out = lowers it
 * @property {keyof TX_KINDS} kind
 * @property {string} raw                 the bank's description, untouched (untrusted text)
 * @property {string} merchant            cleaned display name ("Dunkin'")
 * @property {string} mkey                normalised merchant key used for grouping and rules ("dunkin")
 * @property {string|null} mcc            merchant category code when the feed has one
 * @property {string} category            key of CATEGORIES or FLOW_CATEGORIES
 * @property {keyof KLASSES} klass
 * @property {string} purpose             one of PURPOSES
 * @property {string[]} locks             fields the owner set by hand ('category','klass','purpose','merchant','kind','glyph');
 *           automatic re-classification must never overwrite a locked field. 'review' is a lock too: the owner
 *           has seen this move (confirmed it, or corrected "this move only"), so it is never queued for a look again
 * @property {boolean} review             classification is uncertain; shown in the (optional) review queue
 * @property {string|null} ruleId         id of the rule that classified it
 * @property {string|null} recurringId    the Book entry this charge belongs to
 * @property {string|null} streamId       the income stream this deposit belongs to
 * @property {string|null} pairId         the other leg of a transfer / card payment between linked accounts
 * @property {string|null} matchId        manual moves: the bank transaction that confirmed it (the manual one is then hidden)
 * @property {string|null} glyph          manual annotation override; null = let the annotator decide
 * @property {boolean} planned            a stop that was in the morning plan (prints bare; never ?! or ?)
 * @property {string|null} instead        declines: what the owner did instead
 * @property {{ value: number, accountId: string|null }|null} capital   equipment purchase: capitalised value added to an asset
 * @property {{ by: string, via: string, outcome: 'yes'|'notyet'|'no'|null }|null} payback   business purchase return check
 * @property {string} note
 * @property {number} loggedAt            timestamp the row was first stored
 */

/**
 * @typedef {Object} DayRecord  Stored only for days the owner touched. All fields optional.
 * @property {'work'|'off'|null} [type]   override of the weekday default (Black = workday, White = day off)
 * @property {{ container: boolean|null, breakfast: boolean|null, stops: number|null, at: number }|null} [plan]  morning preparation
 * @property {boolean} [bye]              half-point bye, declared ahead
 * @property {string} [note]
 */

/**
 * @typedef {Object} HabitSegment  The opponent. Frozen; a change starts a new segment.
 * @property {string} from                first game day this segment applies to
 * @property {number} work                cents of convenience spending on a usual workday
 * @property {number} off                 cents on a usual day off
 * @property {number} winWork             win line, cents (whole dollars): spend this or less on a workday to win
 * @property {number} winOff
 * @property {'computed'|'manual'} basis
 * @property {{ from: string, to: string, workDays: number, offDays: number }|null} window   history it was computed from
 * @property {{ score: number, rounds: number }|null} backtest   how the baseline period would have scored under these lines
 */

/**
 * @typedef {Object} Recurring  An entry in The Book — detected from the feed, editable by the owner.
 * @property {string} id
 * @property {string} name
 * @property {string} mkey                merchant key its charges are matched by
 * @property {string|null} accountId      account it is charged to
 * @property {number} amount              expected cents per occurrence (recent typical)
 * @property {boolean} variable           the amount moves (a utility bill)
 * @property {keyof CADENCES} cadence
 * @property {string} anchor              day of the most recent known charge
 * @property {string} category
 * @property {string} purpose
 * @property {boolean} essential
 * @property {'keep'|'review'|'cut'|null} verdict
 * @property {boolean} active             false = ended, lapsed or dismissed
 * @property {'detected'|'manual'} source
 * @property {number} confidence          0..1 for detected entries
 * @property {string[]} locks             fields the owner set by hand
 * @property {string|null} toAccountId    a debt this pays down (loan payment): principal is not an expense
 * @property {string|null} since          entries added by hand: the day the owner added it (nothing is scheduled or accrued before it)
 * @property {string} note
 * @property {string} [added]             a line added by hand (source 'manual'): its entry in the shared file's `flows.added`
 *                                        (model/flowsection.js), 'a' and 13 hex digits, the same on every device
 * @property {number} [addedAt]           with `added`: the stamp of the entry this device last applied (this device only, never
 *                                        written to the shared file); only a newer entry (the owner's edit) holds its amount,
 *                                        cadence or day as the owner's, and once the bank charges the line only such an entry
 *                                        moves them
 * @property {number} [addedAmt]          with `added`: the amount of the entry this device last saw (this device only); a newer
 *                                        entry that changes it is an edit, applied and locked, the line charged or not
 * @property {string} [addedCad]          with `added`: the cadence of that entry, likewise
 * @property {string} [addedDay]          with `added`: the day of that entry, likewise for the anchor
 * @property {object} [addedPast]         with `added`: per field (amount, cadence, anchor), the entry's value before each edit this
 *                                        device applied and whether the line held it then (this device only), so an Undo of an
 *                                        edit puts the line back as it was
 * @property {string} [madeFor]           a line this device made for a subscription the owner confirmed on another device,
 *                                        before detection found it: the decision's key in `flows.lines`; it goes with the
 *                                        decision, and it does not lapse (its cadence stays free for detection to correct)
 * @property {string[]} [outBy]           a line the owner took out of the Book: the keys in `flows.lines` of the decisions that
 *                                        say so (two when two devices each said it before they met), so each stays on this line
 *                                        whatever the payee's other lines are charged since (this device only); it goes when
 *                                        the line is no longer taken out
 * @property {true} [outEarly]            with outBy, while a decision made on another device waits for the first reading of the
 *                                        bank here after it (flowsection.js letEarlyBack)
 */

/**
 * @typedef {Object} Stream  An income stream — detected from deposits.
 * @property {string} id
 * @property {string} name
 * @property {string} mkey                payer key its deposits are matched by
 * @property {keyof STREAM_KINDS} kind
 * @property {string|null} accountId
 * @property {keyof CADENCES|null} cadence   null = irregular
 * @property {string|null} anchor         day of the most recent deposit
 * @property {number} amount              typical net cents per deposit
 * @property {boolean} accrue             true: counted as earned day by day (regular salary). false: counted when it arrives.
 * @property {boolean} active
 * @property {'detected'|'manual'} source
 * @property {number} confidence
 * @property {string[]} locks
 * @property {string} note
 */

/* ------------------------------------------------------------------ factories */

const ID_CHARS = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Short random id: newId('tx') -> 'tx_k3f9a2c1'. */
export function newId(prefix) {
  let s = '';
  const bytes = new Uint8Array(8);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(bytes);
  else for (let i = 0; i < 8; i++) bytes[i] = Math.floor(Math.random() * 256);
  for (let i = 0; i < 8; i++) s += ID_CHARS[bytes[i] % ID_CHARS.length];
  return prefix + '_' + s;
}

/** True for a bank account the bank link no longer carries (merge.noteAbsence): nothing more is reported for it. */
export function hasLeftFeed(account) {
  return !!account && account.source === 'bank' && !!account.gone && Number.isFinite(account.gone.at);
}

/**
 * True for an account that stopped counting because its bank link no longer carries it. Unlike an account left out by
 * hand (`hidden`), its rows stay in the days they were made: the days already played keep their results.
 */
export function isGone(account) {
  return hasLeftFeed(account) && account.keep !== true;
}

/** @returns {Account} */
export function makeAccount(fields = {}) {
  const type = fields.type || 'checking';
  return {
    id: newId('acc'), source: 'manual', ext: null, type, typeLocked: false, flip: false, flipLocked: false,
    name: '', nick: '', institution: '',
    balance: 0, available: null, asOf: 0, basis: 'estimate',
    everyday: type === 'checking' || type === 'credit_card',
    reserve: type === 'savings', hidden: false,
    apr: null, limit: null, minPayment: null, dueDay: null,
    quickSale: type === 'equipment' ? 0.5 : null, qty: null,
    loan: null, history: [], purpose: 'personal', note: '',
    feed: null, backfill: null, absent: null, gone: null, keep: false, back: null,
    same: null, stocks: null,
    ...fields,
  };
}

/** @returns {Tx} */
export function makeTx(fields = {}) {
  const category = fields.category || 'other';
  const def = CATEGORIES[category];
  return {
    id: newId('tx'), source: 'bank', ext: null, fp: '',
    accountId: null, day: '', postedDay: null, at: null, pending: false,
    amount: 0, flow: 'out', kind: 'spend',
    raw: '', merchant: '', mkey: '', mcc: null,
    category, klass: def ? def.klass : 'need', purpose: 'personal',
    locks: [], review: false, ruleId: null,
    recurringId: null, streamId: null, pairId: null, matchId: null,
    glyph: null, planned: false, instead: null, capital: null, payback: null,
    note: '', loggedAt: 0,
    ...fields,
  };
}

/** @returns {Recurring} */
export function makeRecurring(fields = {}) {
  return {
    id: newId('rec'), name: '', mkey: '', accountId: null, amount: 0, variable: false,
    cadence: 'monthly', anchor: '', category: 'subscriptions', purpose: 'personal',
    essential: false, verdict: null, active: true, source: 'detected', confidence: 0,
    locks: [], toAccountId: null, since: null, note: '',
    // a payment the owner sends themselves (model/byhand.js): on the checklist until the bank shows it or it is ticked
    byHand: false, dueDay: null, payee: null, payeeAt: 0, marks: {}, skips: {}, editedAt: 0,
    ...fields,
  };
}

/** @returns {Stream} */
export function makeStream(fields = {}) {
  return {
    id: newId('str'), name: '', mkey: '', kind: 'other', accountId: null,
    cadence: null, anchor: null, amount: 0, accrue: false, active: true,
    source: 'detected', confidence: 0, locks: [], note: '',
    ...fields,
  };
}

/**
 * An empty document with every default in place.
 * @param {number} now timestamp
 */
export function defaultState(now) {
  return {
    meta: {
      v: SCHEMA_VERSION,
      createdAt: now,
      savedAt: 0,
      /** bumped by the store on every change; lets the engine reuse its indexes within one render */
      rev: 0,
      /** 'bank' once a bank feed is linked, 'demo' for the sample game, null before either */
      origin: null,
      /** first game day of the match (set at the first successful sync): rounds count from here */
      matchStart: null,
      /** where the hero number stood when the owner last looked: { at, cents } */
      lastSeen: null,
      /** coach's notes already shown: { [noteKey]: day last shown } */
      notesSeen: {},
      /** one-time prompts the owner has answered or dismissed: { [key]: true } */
      dismissed: {},
    },
    settings: {
      /** 'auto' follows the device; 'paper' (light) or 'night' (dark) forces it */
      theme: 'auto',
      /** the words of the interface: 'chess' (Chess words) or 'finance' (Finance words); only words change (words.js) */
      words: 'chess',
      /** the stamp of the last choice of words, ms; 0 = never chosen. It travels in the shared file's prefs (prefs.js) */
      wordsAt: 0,
      /** weekdays that are workdays by default (0 = Sunday). A day's own record can override. */
      workdays: [1, 2, 3, 4, 5],
      /** the game day rolls over at this hour (0-6) */
      rolloverHour: 4,
      /** count regular pay as it is earned and bills as they are used, so net worth moves smoothly (needs a detected salary) */
      smoothing: true,
      /** include pending bank transactions in balances and rounds */
      countPending: true,
      /** half-point byes allowed per month */
      byesPerMonth: 2,
      /** monthly category targets, cents: { cafe: 20000 } */
      targets: {},
      /** the owner's own rules, shown on the candidate-move sheet */
      principles: ['Bring your own coffee.', 'Eat before you leave when you can.', 'One small coffee if you need a seat.', 'Never stack stops.'],
      /** choices offered after declining a purchase */
      insteads: ['Refilled my own', 'Ate what I brought', 'Sat somewhere free', 'Waited it out'],
      /** hide figures (bars and symbols only) — for opening the app in public */
      cover: false,
      /** which view of net worth the Board shows on this device, and the owner's switches for it (worthview.js); null = the full picture */
      worthView: null,
      /** labels for the purpose tags */
      purposes: { personal: 'Personal', work: 'Work', coaching: 'Coaching', studio: 'Studio' },
      /** merchant rules learned from the owner's corrections, applied before the built-in ones:
       *  { id, mkey, flow, category, klass, purpose, merchant } — any of the last four may be absent; `flow` ('out' or
       *  'in') is the direction the rule covers, absent on a rule made before rules had one (it covers both) */
      rules: [],
    },
    /** @type {HabitSegment[]} sorted by `from` */
    habits: [],
    /** @type {Account[]} */
    accounts: [],
    /** @type {Tx[]} */
    txs: [],
    /** @type {Object<string, DayRecord>} */
    days: {},
    /** @type {Recurring[]} */
    recurring: [],
    /** @type {Stream[]} */
    streams: [],
    /** state of the bank link (never holds the access credentials — those live in device storage only) */
    sync: {
      /** provider id: 'simplefin' | 'demo' | null */
      src: null,
      /** timestamp of the last attempt and of the last success */
      lastTry: null,
      lastOk: null,
      /** a reading of this device has completed (set where a reading ends well, never by one window of it) */
      completed: false,
      /** message from the last failure, or null */
      error: null,
      /** 'ok' | 'relink' (credentials revoked or expired) | 'error' */
      status: null,
      /** problems reported by the provider: { connId, accountId, name, message } (accountId = provider account id, '' when the problem names none) */
      problems: [],
      /** earliest day for which transactions were fetched */
      from: null,
      /** timestamps of recent requests (for the provider's daily quota) */
      requests: [],
    },
    /** kept money actually moved to the card or savings: { weekOf, amount, day, txId, via: 'auto'|'tap' } */
    sweeps: [],
    /**
     * what travels between the owner's devices: tombs[entryId] = ms a payment the owner sends was removed; and, made by
     * the modules that keep them, the device's copies of the shared sections (corrections, game, flows: the decisions on
     * money in and out, model/flowsection.js; things: what the owner typed in, model/things.js; carried: the bank accounts that
     * left the bank link, model/carried.js; with flowsSeeds, the first-run seeds, and flowsNotice / flowsNoticed, the
     * seeds another device replaced, to say once)
     */
    share: { tombs: {} },
    goals: {
      /** cash reserve target, cents */
      reserve: { target: 1000000 },
      /** annual gross income ladder, cents, and the deadline */
      income: { ladder: [10000000, 20000000, 50000000, 100000000], by: '2029-12-31' },
    },
    /** inputs of the Analysis scenarios (never results) */
    scenario: {
      monthlyImprove: 60000,
      toSavings: 15000,
      horizonMonths: 24,
      incomeGrowthPct: 15,
      cardPayment: 30000,
      /** gross-up factor used to show take-home pay as annual gross on the income ladder (e.g. 0.75 = 25% withheld) */
      takeHomeRatio: 0.75,
    },
  };
}

/* ------------------------------------------------------- validation & migration */

/**
 * Check that an object looks like a Networth document (used when restoring a backup or pairing a device).
 * @returns {string|null} a human-readable problem, or null when it is acceptable
 */
export function checkDoc(doc, opts) {
  const mode = wordsMode(isPlain(opts) ? opts.words : undefined);
  const NOT_A_COPY = 'This file is not a copy of a Networth record.';
  if (!isPlain(doc)) return NOT_A_COPY;
  if (!isPlain(doc.meta) || !Number.isInteger(doc.meta.v) || doc.meta.v < 0) return NOT_A_COPY;
  if (doc.meta.v > SCHEMA_VERSION) return 'This copy was made by a newer version of Networth.';
  const unsound = soundness(doc, 0, { nodes: 0 });
  if (unsound) return unsound;

  for (const key of ['accounts', 'txs', 'recurring', 'streams', 'habits']) {
    if (!Array.isArray(doc[key])) return 'This copy is incomplete (missing ' + key + ').';
    if (doc[key].length > (key === 'txs' ? CHECK_LIMITS.txs : CHECK_LIMITS.list)) return 'This copy is too large to be a Networth record (' + doc[key].length + ' ' + key + ').';
  }
  if (!isPlain(doc.settings)) return 'This copy is incomplete (missing settings).';

  // every top-level part has the kind of value the record keeps there
  const base = defaultState(0);
  const mismatch = sameKinds(doc, base, '');
  if (mismatch) return 'This copy has an unreadable part (' + mismatch + ').';

  const templates = { accounts: makeAccount(), txs: makeTx(), recurring: makeRecurring(), streams: makeStream() };
  const words = { accounts: 'account', txs: phrase('schema.noun.tx', mode), recurring: phrase('schema.noun.recurring', mode), streams: 'pay stream',
    habits: phrase('schema.noun.habit', mode) };
  for (const key of ['accounts', 'txs', 'recurring', 'streams', 'habits']) {
    for (const item of doc[key]) {
      const bad = 'This copy contains an unreadable ' + words[key] + '.';
      if (!isPlain(item)) return bad;
      if (key === 'habits') {
        if (!isDay(item.from)) return bad;
        continue;
      }
      if (typeof item.id !== 'string' || !item.id) return bad;
      if (sameKinds(item, templates[key], '')) return bad;
    }
  }
  // known words only (an inherited name such as "constructor" is not one), and money as whole cents of a sane size
  for (const a of doc.accounts) {
    if (a.backfill != null && !isBackfill(a.backfill)) return 'This copy contains an unreadable account.';
    if (!isSoundStocks(a.stocks)) return 'This copy contains an unreadable account.';
    if (!Object.hasOwn(ACCOUNT_TYPES, a.type) || !isCents(a.balance)) return 'This copy contains an unreadable account.';
  }
  for (const t of doc.txs) {
    if (!Object.hasOwn(TX_KINDS, t.kind) || !isCents(t.amount) || t.amount < 0 || (t.flow !== 'in' && t.flow !== 'out') || !isDay(t.day)) {
      return 'This copy contains an unreadable ' + words.txs + '.';
    }
  }
  for (const r of doc.recurring) {
    if (!Object.hasOwn(CADENCES, r.cadence) || !isCents(r.amount)) return 'This copy contains an unreadable ' + words.recurring + '.';
    if (r.dueDay != null && !(Number.isInteger(r.dueDay) && r.dueDay >= 1 && r.dueDay <= 31)) return 'This copy contains an unreadable ' + words.recurring + '.';
    if (r.payee != null && typeof r.payee !== 'string') return 'This copy contains an unreadable ' + words.recurring + '.';
    // a payment the owner sends is monthly, has its day and an anchor that is a day: without them it would be due and on no checklist
    if (r.byHand === true && (r.dueDay == null || r.cadence !== 'monthly' || !isDay(r.anchor))) return 'This copy contains an unreadable ' + words.recurring + '.';
    for (const key of ['marks', 'skips']) {
      if (r[key] != null && !Object.values(r[key]).every(isPlain)) return 'This copy contains an unreadable ' + words.recurring + '.';
    }
  }
  if (doc.share != null && doc.share.tombs != null && !Object.values(doc.share.tombs).every((x) => Number.isFinite(x))) {
    return 'This copy has an unreadable part (share.tombs).';
  }
  for (const s of doc.streams) {
    if ((s.cadence != null && !Object.hasOwn(CADENCES, s.cadence)) || !isCents(s.amount)) return 'This copy contains an unreadable pay stream.';
  }
  if (doc.sync != null) {
    const sync = doc.sync;
    if (sync.requests != null && !sync.requests.every((x) => Number.isFinite(x))) return 'This copy has an unreadable part (sync.requests).';
    if (sync.problems != null && !sync.problems.every(isPlain)) return 'This copy has an unreadable part (sync.problems).';
    for (const key of ['lastOk', 'lastTry']) {
      if (sync[key] != null && !Number.isFinite(sync[key])) return 'This copy has an unreadable part (sync.' + key + ').';
    }
  }
  if (doc.sweeps != null && !doc.sweeps.every(isPlain)) return 'This copy has an unreadable part (sweeps).';
  // the card alert moves the owner removed (merge.removeManual); older records lack the list
  if (doc.alertsRemoved != null && !(Array.isArray(doc.alertsRemoved) && doc.alertsRemoved.length <= 1000
    && doc.alertsRemoved.every((x) => isPlain(x) && typeof x.id === 'string' && Number.isFinite(x.at)))) {
    return 'This copy has an unreadable part (alertsRemoved).';
  }
  return null;
}

/** An account's history state: { need: true, step: 0..4, done, gaveUp, tries, at }. */
function isBackfill(value) {
  return isPlain(value) && value.need === true
    && Number.isInteger(value.step) && value.step >= 0 && value.step <= 4
    && typeof value.done === 'boolean' && typeof value.gaveUp === 'boolean'
    && Number.isInteger(value.tries) && value.tries >= 0
    && (value.at === null || Number.isFinite(value.at));
}

const CHECK_LIMITS = { txs: 250000, list: 5000, text: 20000, depth: 24, nodes: 4000000, cents: 1e14 };
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlain(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Whole cents no larger than a trillion dollars either way. */
function isCents(value) {
  return Number.isInteger(value) && Math.abs(value) <= CHECK_LIMITS.cents;
}

/** A real calendar day written YYYY-MM-DD. */
function isDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(5, 7));
  const d = Number(value.slice(8, 10));
  if (y < 1970 || y > 2200 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return d <= [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
}

/** Walk the whole value: only JSON kinds, finite numbers, bounded text, depth and size, and no key that names a prototype. */
function soundness(value, depth, count) {
  if (++count.nodes > CHECK_LIMITS.nodes || depth > CHECK_LIMITS.depth) return 'This copy is too large to be a Networth record.';
  if (value === null || typeof value === 'boolean') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? null : 'This copy contains a number that is not a number.';
  if (typeof value === 'string') return value.length <= CHECK_LIMITS.text ? null : 'This copy contains a text of ' + value.length + ' characters, more than a Networth record holds.';
  if (typeof value !== 'object') return 'This file is not a copy of a Networth record.';
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const problem = soundness(value[i], depth + 1, count);
      if (problem) return problem;
    }
    return null;
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) return 'This copy contains a field name (' + key + ') that a Networth record never has.';
    const problem = soundness(value[key], depth + 1, count);
    if (problem) return problem;
  }
  return null;
}

function kindOf(value) {
  return value === null || value === undefined ? 'none' : Array.isArray(value) ? 'list' : typeof value;
}

/**
 * Compare a value with the shape the record keeps: wherever the template holds a text, a number, a switch,
 * a list or a group, a value that is present must be of that kind. Missing and empty (null) fields pass:
 * migrate fills them. Returns the path of the first mismatch, or null.
 */
function sameKinds(value, template, path) {
  for (const key of Object.keys(template)) {
    const want = kindOf(template[key]);
    const got = kindOf(value[key]);
    if (want === 'none' || got === 'none') continue;
    const here = path ? path + '.' + key : key;
    if (want !== got) return here;
    if (want === 'object' && !CHECK_FREE_FORM.has(key)) {
      const inner = sameKinds(value[key], template[key], here);
      if (inner) return inner;
    }
  }
  return null;
}

const CHECK_FREE_FORM = new Set(['days', 'targets', 'notesSeen', 'dismissed', 'purposes', 'tombs', 'marks', 'skips']);

/**
 * Bring a loaded document up to the current schema: fills any missing field with its default
 * and normalises ordering. Safe to call on an already-current document.
 * @param {object} doc
 * @returns {object} the same object, upgraded in place
 */
export function migrate(doc) {
  const base = defaultState(doc.meta && doc.meta.createdAt ? doc.meta.createdAt : 0);
  // a record written before the mark existed has completed a reading if it holds the time of one
  if (isPlain(doc.sync) && typeof doc.sync.completed !== 'boolean') doc.sync.completed = Number.isFinite(doc.sync.lastOk);
  restoreBuiltIns(doc, base);
  fillDefaults(doc, base);
  doc.meta.v = SCHEMA_VERSION;
  doc.accounts = doc.accounts.map((a) => ({ ...makeAccount({ type: a.type }), ...a }));
  doc.txs = doc.txs.map((t) => ({ ...makeTx({ category: t.category }), ...t }));
  doc.recurring = doc.recurring.map((r) => {
    const entry = { ...makeRecurring(), ...r };
    for (const key of ['marks', 'skips']) if (!isPlain(entry[key])) entry[key] = {};
    return entry;
  });
  doc.streams = doc.streams.map((s) => ({ ...makeStream(), ...s }));
  doc.habits.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  return doc;
}

const FREE_FORM = new Set(['days', 'targets', 'notesSeen', 'dismissed', 'purposes', 'tombs']);

/**
 * For a few hours the published app shipped placeholders in place of the built-in rules and goals
 * (no principles, other "instead" choices, a smaller reserve, other norms). A record made or opened
 * by that build carries `settings.preps`, a list only that build wrote. Such a record gets the
 * built-in values back wherever it still holds an untouched placeholder, so that a device set up
 * during those hours needs nothing typed into it. Whatever the owner changed is left as it is. The
 * marker is removed, so this runs once per record.
 */
const PLACEHOLDER_BUILD = {
  insteads: ['Went without', 'Used what I had', 'Made it at home', 'Left it for later'],
  reserve: 500000,
  ladder: [5000000, 7500000, 10000000, 15000000],
};

function restoreBuiltIns(doc, base) {
  const settings = doc && doc.settings;
  if (!isPlain(settings) || !Array.isArray(settings.preps)) return;
  const same = (list, other) => Array.isArray(list) && list.length === other.length && list.every((item, i) => item === other[i]);
  if (Array.isArray(settings.principles) && settings.principles.length === 0) settings.principles = base.settings.principles.slice();
  if (same(settings.insteads, PLACEHOLDER_BUILD.insteads)) settings.insteads = base.settings.insteads.slice();
  const goals = doc.goals;
  if (isPlain(goals)) {
    if (isPlain(goals.reserve) && goals.reserve.target === PLACEHOLDER_BUILD.reserve) goals.reserve.target = base.goals.reserve.target;
    if (isPlain(goals.income)) {
      if (same(goals.income.ladder, PLACEHOLDER_BUILD.ladder)) goals.income.ladder = base.goals.income.ladder.slice();
      // that build set the due day to the end of the fourth year after the record was made
      const madeAt = doc.meta && Number.isFinite(doc.meta.createdAt) ? doc.meta.createdAt : null;
      const placeholderBy = madeAt === null ? null : (new Date(madeAt).getFullYear() + 4) + '-12-31';
      if (placeholderBy !== null && goals.income.by === placeholderBy) goals.income.by = base.goals.income.by;
    }
  }
  delete settings.preps;
}

function fillDefaults(target, defaults) {
  for (const key in defaults) {
    const d = defaults[key];
    if (target[key] === undefined || target[key] === null && d !== null && typeof d === 'object') {
      target[key] = d;
    } else if (d && typeof d === 'object' && !Array.isArray(d) && typeof target[key] === 'object' && !Array.isArray(target[key])) {
      if (FREE_FORM.has(key)) {
        if (key === 'purposes') for (const p in d) if (!(p in target[key])) target[key][p] = d[p];
        continue;
      }
      fillDefaults(target[key], d);
    }
  }
}

/* ------------------------------------------------------------- small lookups */

export function accountGroup(account) {
  return ACCOUNT_TYPES[account.type].group;
}

/** True for cash and card accounts — the ones daily behaviour moves. */
export function isFast(account) {
  return !!ACCOUNT_TYPES[account.type].fast;
}

/** The label to show for an account: the owner's own name for it, else the bank's (tidied), else its kind (in the words of `mode`). */
export function accountLabel(account, mode) {
  if (isNamedCash(account)) return accountTypeLabel('cash', mode);
  return account.nick || tidyName(account.name) || accountTypeLabel(account.type, mode);
}

/**
 * The physical-cash account the app made itself (income.js CASH_NAME) is named after its kind, so its name follows
 * the words of the interface; a name the owner gave it (nick) is theirs.
 */
function isNamedCash(account) {
  return !account.nick && account.type === 'cash' && account.name === ACCOUNT_TYPES.cash.label;
}

/**
 * A short name for tight places (a chip, the line under a transaction): the owner's own name, else the
 * kind of account with the last four digits the bank's name carries ("Credit card ··4321"), else the
 * bank's name.
 */
export function accountShort(account, mode) {
  if (account.nick) return account.nick;
  if (isNamedCash(account)) return accountTypeLabel('cash', mode);
  const kind = ACCOUNT_TYPES[account.type] ? accountTypeLabel(account.type, mode) : 'Account';
  const name = typeof account.name === 'string' ? account.name : '';
  const digits = /(\d{4})(?!.*\d)/.exec(name);
  return digits ? kind + ' ··' + digits[1] : tidyName(name) || kind;
}

/** A bank's name for an account without a closing "(1234)" that only repeats digits the name already holds. */
function tidyName(name) {
  if (typeof name !== 'string') return '';
  const closing = /\s*\((\d{2,})\)\s*$/.exec(name);
  if (!closing) return name;
  const head = name.slice(0, closing.index);
  return head.includes(closing[1]) ? head.trim() : name;
}

/**
 * The label of a kind of account in the words of `mode` (Chess words when absent): ACCOUNT_TYPES[type].label, but
 * for the physical-cash account in Finance words. '' for a type that is not one.
 */
export function accountTypeLabel(type, mode) {
  if (!Object.hasOwn(ACCOUNT_TYPES, type)) return '';
  return type === 'cash' ? phrase('schema.account.cash', mode) : ACCOUNT_TYPES[type].label;
}

/** The label of a spending class in the words of `mode`: KLASSES[klass].label ('The Book' / 'Recurring bills'). */
export function klassLabel(klass, mode) {
  if (!Object.hasOwn(KLASSES, klass)) return '';
  return klass === 'book' ? phrase('schema.klass.book', mode) : KLASSES[klass].label;
}

/** The short label of a spending class in the words of `mode`: KLASSES[klass].short ('Daily game' / 'Daily budget'). */
export function klassShort(klass, mode) {
  if (!Object.hasOwn(KLASSES, klass)) return '';
  if (klass === 'game') return phrase('schema.klass.game.short', mode);
  return klass === 'book' ? phrase('schema.klass.book.short', mode) : KLASSES[klass].short;
}

/** The label of a transaction kind in the words of `mode`: TX_KINDS[kind].label ('Declined' / 'Skipped'). */
export function txKindLabel(kind, mode) {
  if (!Object.hasOwn(TX_KINDS, kind)) return '';
  return kind === 'decline' ? phrase('schema.kind.decline', mode) : TX_KINDS[kind].label;
}

export function categoryLabel(key) {
  const c = CATEGORIES[key] || FLOW_CATEGORIES[key];
  return c ? c.label : 'Uncategorized';
}

/** Default class for a category key. */
export function klassOf(category) {
  return CATEGORIES[category] ? CATEGORIES[category].klass : 'need';
}

/** Signed effect of a transaction on its account's balance, in cents. Declines have none. */
export function txEffect(tx) {
  if (tx.kind === 'decline') return 0;
  return tx.flow === 'in' ? tx.amount : -tx.amount;
}

/** True when a transaction is real money movement that should be counted (not a decline, not a superseded manual move). */
export function isLive(tx) {
  return tx.kind !== 'decline' && !tx.matchId;
}
