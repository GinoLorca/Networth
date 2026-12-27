/**
 * Investments: the stocks inside an investment account, what they are worth day by day, and how much of a change came
 * from prices and how much from money put in.
 *
 * Everything lives in one field of an account, `account.stocks` (null on every other account; schema.Account):
 *   a linked brokerage (source 'bank')
 *     holdings  what the last reading of the bank link carried, one entry a stock (readHoldings): { key, symbol, name,
 *               shares, value, cost, each, currency, since }, amounts in cents, null for what the feed did not send
 *     at        the time (ms) of the balance those holdings came with
 *     marks     one figure a day, oldest first: { day, value, added, p } — the whole account's value, the money put in so
 *               far (net of what was taken out), and each stock's price that day in cents, by key (the newest PRICE_DAYS)
 *     after     true when a typed list was counted before this account: it is worth nothing before its first mark
 *     missing   true when the last reading carried the account without a list of stocks
 *   a list typed by the owner (source 'manual')
 *     list      [{ id, symbol, name, trades: [{ id, day, shares, paid }], prices: [{ day, price }] }]; a sale is a trade
 *               with both figures negative; prices are cents a share
 *     marks     worked out from the list after every change (rebuildTyped), never edited
 *     aside     { day, by, diff } once a linked brokerage carries the same stocks: from that day the list counts for
 *               nothing. diff = what the brokerage reported more than the list held
 *     apart     the owner said the list is held somewhere else: it goes on counting
 *
 * How money put in is told from a price move (moneyIn): between two readings, each stock held through both moved by its
 * shares times the change of its price; a purchase or a sale only swaps cash for shares. What is left of the change in
 * the account's value is money that came in or went out. Dividends and interest are not money put in.
 *
 * Pure: no clock, no DOM, no network. Imports dates and money only, so that ledger.js and merge.js may import it.
 */

import { isYmd } from './dates.js';
import { roundCents, toCents } from './money.js';

/** Prices by stock are kept on this many of the newest marks; the marks themselves are kept for good. */
export const PRICE_DAYS = 400;
const MAX_HOLDINGS = 500;
const MAX_TEXT = 120;
const MAX_CENTS = 1e13;
const MAX_SHARES = 1e10;
/** What is left over in a reading with a purchase or a sale is rounding and price moves within the day, up to this share of the trade. */
const TRADE_NOISE = 0.03;
/** The gain on a stock bought since the last reading is read from its cost only when cost and value are this close. */
const FRESH_GAIN = 0.2;
/** A cost this close to value of what the shares cost each is the same cost. */
const SAME = 0.005;
/** Money sent to the brokerage this few days before its first figure may still be on its way. */
const IN_TRANSIT_DAYS = 1;
const CASH_NAME = /^(cash|cash (&|and) (cash )?(investments|equivalents)|usd|us dollars?|u\.s\. dollars?)$/i;
const DIVIDEND = /\bdividends?\b|\bdiv\b|\binterest\b|\bcapital gains? dist/i;
/** Words of a brokerage's name that say nothing about which one it is. */
const COMMON = new Set(['the', 'and', 'inc', 'llc', 'corp', 'company', 'group', 'bank', 'usa', 'brokerage', 'securities', 'investments',
  'investment', 'investing', 'invest', 'financial', 'services', 'account', 'advisors', 'capital', 'markets', 'individual', 'trading', 'my']);

/* ----------------------------------------------------------------- helpers */

function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function textOf(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT) : '';
}

function centsOf(value) {
  const cents = typeof value === 'string' || typeof value === 'number' ? toCents(value) : null;
  return Number.isSafeInteger(cents) && Math.abs(cents) <= MAX_CENTS ? cents : null;
}

/** A plain decimal ("12.3456", 12.5) as a number, or null. */
function numberOf(value) {
  const n = typeof value === 'string' && /^\s*[-+]?(\d+\.?\d*|\.\d+)\s*$/.test(value) ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= MAX_SHARES ? n : null;
}

/** A ticker as it is printed: capitals, no spaces. '' for anything else. */
export function tickerOf(value) {
  const s = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return /^[A-Z0-9][A-Z0-9.\-/]{0,11}$/.test(s) ? s : '';
}

/** Whole numbers stay whole and a fraction keeps at most six places: shares as they are stored. */
export function shareCount(n) {
  return Math.round(n * 1e6) / 1e6;
}

function near(a, b, tolerance) {
  return Math.abs(a - b) <= tolerance * Math.max(Math.abs(a), Math.abs(b), 1);
}

export function stocksOf(account) {
  return isRecord(account) && isRecord(account.stocks) ? account.stocks : null;
}

/** An account whose value by day is read from its marks. */
export function isMarked(account) {
  const stocks = stocksOf(account);
  return !!stocks && account.type === 'investment' && listOf(stocks.marks).length > 0;
}

/** The list of stocks the owner types (there is one). */
export function isTypedList(account) {
  const stocks = stocksOf(account);
  return !!stocks && account.source !== 'bank' && Array.isArray(stocks.list);
}

/** A typed list that no longer counts, a linked brokerage carrying its stocks. */
export function isAside(account) {
  return isTypedList(account) && isRecord(account.stocks.aside);
}

/* ------------------------------------------------------- reading the feed */

/**
 * What the whole position cost, in cents, or null when the feed does not say. `purchase_price` is what a share cost.
 * `cost_basis` is documented as a share's cost, and most brokerages (Schwab among them) send the whole position's: the
 * price a share settles it when it is there, else the reading that lies closer to what the position is worth.
 * A zero is a brokerage that does not know.
 */
export function costOf(raw, shares, value) {
  const basis = centsOf(raw.cost_basis);
  const each = numberOf(raw.purchase_price);
  if (each !== null && each > 0 && shares) {
    const whole = roundCents(each * shares * 100);
    return basis && near(basis, whole, SAME) ? basis : whole;
  }
  if (!basis || basis < 0 || !shares) return null;
  const perShare = roundCents(basis * Math.abs(shares));
  if (!value || Math.abs(shares) === 1) return basis;
  const off = (cost) => Math.abs(Math.log(Math.abs(cost / value)));
  return off(basis) <= off(perShare) ? basis : perShare;
}

/**
 * The stocks of one feed account, from SimpleFIN's `holdings` (undocumented: id, symbol, description, shares,
 * market_value, cost_basis, purchase_price, currency, created; every number a decimal string). A brokerage may send a
 * stock as several lots: they are one entry here, and its cost is known only when every lot's is. An entry with no
 * value or no name is left out, never guessed; the brokerage's own cash line is cash, not a stock.
 * @param {*} raw
 * @returns {object[]|null} null when the feed carries no list
 */
export function readHoldings(raw) {
  if (!Array.isArray(raw)) return null;
  const byKey = new Map();
  for (const item of raw.slice(0, MAX_HOLDINGS)) {
    if (!isRecord(item)) continue;
    const symbol = tickerOf(item.symbol);
    const name = textOf(item.description);
    const value = centsOf(item.market_value);
    const shares = numberOf(item.shares);
    if (value === null || (!symbol && !name) || (!value && !shares) || CASH_NAME.test(name || symbol)) continue;
    const key = symbol || name.toLowerCase();
    const cost = costOf(item, shares, value);
    const created = numberOf(item.created);
    const since = created && created > 0 ? Math.floor(created > 1e11 ? created / 1000 : created) : null;
    const held = byKey.get(key);
    if (!held) {
      byKey.set(key, { key, symbol, name, shares, value, cost, currency: textOf(item.currency).toUpperCase(), since });
      continue;
    }
    held.shares = held.shares === null || shares === null ? null : shareCount(held.shares + shares);
    held.value += value;
    held.cost = held.cost === null || cost === null ? null : held.cost + cost;
    held.since = held.since === null || since === null ? held.since || since : Math.min(held.since, since);
    if (!held.name) held.name = name;
  }
  return [...byKey.values()].sort((a, b) => b.value - a.value);
}

/** A feed's stocks, checked again where they enter the document. */
function soundHoldings(list) {
  if (!Array.isArray(list)) return null;
  return list.filter((h) => isRecord(h) && typeof h.key === 'string' && h.key && Number.isSafeInteger(h.value)).slice(0, MAX_HOLDINGS);
}

/* ------------------------------------------------------------ money put in */

function priceOf(holding) {
  return holding.shares ? holding.value / holding.shares : null;
}

function pricesOf(holdings) {
  const out = {};
  for (const h of holdings) {
    const price = priceOf(h);
    if (price !== null) out[h.key] = Math.round(price * 100) / 100;
  }
  return out;
}

/** The same cost, before and after: a split, which changes the shares and not what was paid. */
function isSplit(before, after) {
  return before.cost !== null && after.cost !== null && before.cost > 0 && near(before.cost, after.cost, 0.001);
}

/**
 * The money that came into an account between two readings (negative: taken out).
 * @param {{ value: number, holdings: object[] }} before
 * @param {{ value: number, holdings: object[] }} after
 * @param {number} yielded  dividends and interest credited, less fees, that this reading brought: neither money put in nor
 *   a price. Taken off only where that much is left over, so a row that arrives late, or again, changes nothing
 * @returns {number} cents
 */
export function moneyIn(before, after, yielded = 0) {
  const now = new Map(after.holdings.map((h) => [h.key, h]));
  let moved = 0;
  let traded = 0;
  for (const p of before.holdings) {
    const q = now.get(p.key);
    now.delete(p.key);
    if (!q || !q.value) { traded += Math.abs(p.value); continue; }
    if (!p.shares || !q.shares || Math.abs(p.shares - q.shares) < 1e-6 || isSplit(p, q)) { moved += q.value - p.value; continue; }
    const price = priceOf(q);
    const bought = q.shares - p.shares;
    moved += p.shares * (price - priceOf(p));
    traded += Math.abs(bought * price);
    if (bought > 0 && p.cost !== null && q.cost !== null) moved += freshGain(bought * price, q.cost - p.cost);
  }
  for (const q of now.values()) {
    traded += Math.abs(q.value);
    if (q.cost !== null) moved += freshGain(q.value, q.cost);
  }
  let left = roundCents(after.value - before.value - moved);
  if (yielded && Math.sign(left) === Math.sign(yielded) && Math.abs(left) >= Math.abs(yielded) - 1) left -= yielded;
  return traded > 0 && Math.abs(left) <= TRADE_NOISE * traded ? 0 : left;
}

/** What a purchase since the last reading has already gained; 0 for shares moved in from elsewhere, held long before. */
function freshGain(value, cost) {
  return cost > 0 && near(value, cost, FRESH_GAIN) ? value - cost : 0;
}

/* --------------------------------------------------- folding a reading in */

/** The money that went into what is held at a first reading: each stock's cost, its value where no cost is sent, and the cash. */
function putInAtFirst(value, holdings) {
  return value + holdings.reduce((n, h) => n + (h.cost === null ? 0 : h.cost - h.value), 0);
}

/**
 * Dividends, interest and fees among rows just stored: what changed the account without being money put in.
 * @param {object[]} rows  this account's rows inserted by the merge
 */
function yieldOf(rows) {
  let total = 0;
  for (const tx of rows) {
    if (tx.pending) continue;
    if (tx.kind === 'income' || (tx.flow === 'in' && DIVIDEND.test(tx.raw || ''))) total += tx.amount;
    else if (tx.kind === 'spend') total -= tx.amount;
  }
  return total;
}

/**
 * Take what a reading carried for an investment account: its stocks, and the figure of its day.
 * @param {object} account   the document's account (mutated); its balance is already the reading's
 * @param {object[]|null} holdings   null when the feed sent no list
 * @param {{ day: string, asOf: number, rows: object[] }} reading   day = the game day of the balance
 */
export function takeReading(account, holdings, reading) {
  const list = soundHoldings(holdings);
  const kept = stocksOf(account);
  if (!kept && (!list || !list.length)) return;
  if (!list) { kept.missing = true; return; }
  if (kept && Number.isFinite(kept.at) && reading.asOf < kept.at) return;
  const value = account.balance;
  const stocks = kept || (account.stocks = { holdings: [], at: null, marks: [], after: false, missing: false });
  const last = stocks.marks[stocks.marks.length - 1] || null;
  const added = last
    ? last.added + moneyIn({ value: last.value, holdings: stocks.holdings }, { value, holdings: list }, yieldOf(reading.rows))
    : putInAtFirst(value, list);
  const day = last && last.day > reading.day ? last.day : reading.day;
  const mark = { day, value, added, p: pricesOf(list) };
  if (last && last.day === day) stocks.marks[stocks.marks.length - 1] = mark;
  else stocks.marks.push(mark);
  const old = stocks.marks[stocks.marks.length - 1 - PRICE_DAYS];
  if (old) delete old.p;
  stocks.holdings = list;
  stocks.at = reading.asOf;
  stocks.missing = false;
}

/* ------------------------------------------------------------- a typed list */

/** An empty typed list, for a new account (schema.makeAccount). */
export function emptyList() {
  return { list: [], marks: [], aside: null, apart: false };
}

function tradesUpTo(stock, day) {
  return listOf(stock.trades).filter((t) => t.day <= day);
}

/** What a share of a typed stock was worth on a day, in cents: the latest price typed by then, or paid in a trade since. */
function typedPrice(stock, day) {
  let best = null;
  for (const t of listOf(stock.trades)) {
    if (t.day <= day && t.shares && (!best || t.day >= best.day)) best = { day: t.day, price: t.paid / t.shares };
  }
  for (const p of listOf(stock.prices)) if (p.day <= day && (!best || p.day >= best.day)) best = { day: p.day, price: p.price };
  return best;
}

/**
 * A typed stock as it stands on a day, in the shape of a reading's: a sale takes its share of the cost out at the average.
 * `priceDay` is the day its price was typed (or paid).
 */
export function typedHolding(stock, day) {
  let shares = 0;
  let cost = 0;
  for (const t of tradesUpTo(stock, day).slice().sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
    if (t.shares > 0) { shares += t.shares; cost += t.paid; continue; }
    const share = shares > 0 ? Math.min(1, -t.shares / shares) : 1;
    cost -= cost * share;
    shares += t.shares;
  }
  shares = shareCount(Math.max(0, shares));
  const price = typedPrice(stock, day);
  return {
    key: stock.id, id: stock.id, symbol: stock.symbol, name: stock.name || '', shares,
    value: price ? roundCents(shares * price.price) : 0, cost: shares ? roundCents(cost) : 0,
    currency: 'USD', since: null, priceDay: price ? price.day : null,
  };
}

/**
 * Work a typed list out again after a change: a mark for every day something was bought, sold or priced, the account's
 * balance, and the one history entry the statement dates its figure by. Before the first purchase the list is worth
 * nothing: the money was still where it came from.
 */
export function rebuildTyped(account, today, nowMs) {
  if (!isTypedList(account)) return;
  const { stocks } = account;
  const days = new Set();
  for (const stock of stocks.list) {
    for (const item of [...listOf(stock.trades), ...listOf(stock.prices)]) if (isYmd(item.day) && item.day <= today) days.add(item.day);
  }
  const cut = isRecord(stocks.aside) ? stocks.aside.day : null;
  stocks.marks = [...days].sort().filter((day) => !cut || day < cut).map((day) => ({
    day,
    value: stocks.list.reduce((n, stock) => n + typedHolding(stock, day).value, 0),
    added: stocks.list.reduce((n, stock) => n + tradesUpTo(stock, day).reduce((m, t) => m + t.paid, 0), 0),
  }));
  if (cut) stocks.marks.push({ day: cut, value: 0, added: 0 });
  const last = stocks.marks[stocks.marks.length - 1];
  account.balance = last ? last.value : 0;
  account.asOf = nowMs;
  account.basis = 'estimate';
  account.history = last ? [{ day: last.day, balance: last.value, note: '' }] : [];
}

/* ----------------------------------- a typed list and a linked brokerage */

function brokerWords(text) {
  return String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !COMMON.has(w));
}

/** Whether a bank text names the brokerage `name` ("Charles Schwab" in "SCHWAB BROKERAGE MONEYLINK"). */
export function namesBroker(name, text) {
  const words = new Set(brokerWords(text));
  return brokerWords(name).some((w) => words.has(w));
}

/** The typed list and a linked account hold the same stocks: every one, share for share. */
function sameStocks(typed, linked, today) {
  const held = typed.stocks.list.map((stock) => typedHolding(stock, today)).filter((h) => h.shares > 0);
  return held.length > 0 && held.every((h) => linked.stocks.holdings.some((o) => o.symbol && o.symbol === h.symbol && o.shares !== null && near(o.shares, h.shares, 0.001)));
}

/**
 * A stock is counted once. When a linked brokerage carries stocks and is the one the typed list is held at (or holds the
 * same stocks, share for share), the list stops counting from the day of the brokerage's first figure. Runs after every
 * reading and after every change of the list; a list the owner said is held elsewhere (`apart`) is left alone.
 * @param {object} state
 * @param {string} today
 * @param {number} nowMs
 * @param {(account: object) => boolean} counts   whether a linked account counts (not left out, not gone)
 */
export function settleTyped(state, today, nowMs, counts) {
  const linked = listOf(state.accounts).filter((a) => isRecord(a) && a.source === 'bank' && isMarked(a) && counts(a));
  for (const typed of listOf(state.accounts)) {
    if (!isTypedList(typed) || typed.stocks.apart || isAside(typed) || !typed.stocks.list.length) continue;
    const by = linked.find((a) => namesBroker(typed.institution, a.institution + ' ' + a.name) || sameStocks(typed, a, today));
    if (by) setAside(typed, by, today, nowMs);
  }
}

/** The typed list stops counting: the linked account `by` holds its stocks from its first figure on. */
export function setAside(typed, by, today, nowMs) {
  const { marks } = typed.stocks;
  const first = by.stocks.marks[0];
  const counted = marks.filter((m) => m.day < first.day);
  const held = counted.length ? counted[counted.length - 1].value : 0;
  typed.stocks.aside = { day: first.day, by: by.id, diff: counted.length ? first.value - held : 0 };
  if (counted.length) by.stocks.after = true;
  rebuildTyped(typed, today, nowMs);
}

/** The owner says the typed list is held somewhere else: it counts again, and is not set aside by itself any more. */
export function countAgain(state, typed, today, nowMs) {
  const by = isAside(typed) ? listOf(state.accounts).find((a) => isRecord(a) && a.id === typed.stocks.aside.by) : null;
  if (by && stocksOf(by)) by.stocks.after = false;
  typed.stocks.aside = null;
  typed.stocks.apart = true;
  rebuildTyped(typed, today, nowMs);
}

/* ------------------------------------------------------------ for the ledger */

/**
 * Money that reached a linked account by transfer up to its first figure, as [day, cents]: the rows whose other leg is on
 * the record, and transfers out of the owner's other accounts that name the brokerage and met no row of it.
 */
export function transfersBefore(account, txs, first, addDay) {
  const latest = addDay(first, -IN_TRANSIT_DAYS);
  const found = [];
  for (const tx of listOf(txs)) {
    if (!isRecord(tx) || tx.source !== 'bank' || tx.kind !== 'transfer' || tx.pending || !isYmd(tx.day) || tx.day > first) continue;
    const signed = tx.flow === 'in' ? tx.amount : -tx.amount;
    if (tx.accountId === account.id) {
      if (tx.pairId) found.push([tx.day, signed]);
    } else if (!tx.pairId && tx.day <= latest && namesBroker(account.institution, tx.raw)) {
      found.push([tx.day, -signed]);
    }
  }
  return found.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

/* --------------------------------------------------------- the investments page */

/** The gain on a cost, as a fraction; null when there is no cost to measure it by. */
export function gainShare(gain, cost) {
  return gain === null || !cost || cost <= 0 ? null : gain / cost;
}

/** What each stock's price did since the figure of an earlier day: { day, cents } or null. */
function priceMove(holding, marks, today) {
  const price = priceOf(holding);
  if (price === null) return null;
  for (let i = marks.length - 1; i >= 0; i--) {
    const mark = marks[i];
    if (mark.day >= today || !isRecord(mark.p)) continue;
    const before = mark.p[holding.key];
    return Number.isFinite(before) ? { day: mark.day, cents: roundCents((price - before) * holding.shares) } : null;
  }
  return null;
}

/**
 * One investment account as the page shows it.
 *   kind     'linked' (a brokerage that sends its stocks) · 'typed' · 'total' (only a total is known)
 *   holdings the stocks held now, the largest first, each with { gain, gainShare, price, average, weight, move }
 *   cash     what the account holds beside its stocks; null when it cannot be told
 *   cost, gain  over the stocks whose cost is known; `unknown` counts the others
 */
export function investmentOf(account, value, today) {
  const stocks = stocksOf(account);
  const typed = isTypedList(account);
  const raw = typed ? stocks.list.map((s) => typedHolding(s, today)).filter((h) => h.shares > 0) : stocks ? listOf(stocks.holdings) : [];
  const last = stocks && listOf(stocks.marks).length ? stocks.marks[stocks.marks.length - 1].day : null;
  const held = raw.reduce((n, h) => n + h.value, 0);
  const holdings = raw.map((h) => {
    const gain = h.cost === null ? null : h.value - h.cost;
    return {
      ...h, gain, gainShare: gainShare(gain, h.cost), price: priceOf(h),
      average: h.cost === null || !h.shares ? null : h.cost / h.shares,
      weight: value > 0 ? h.value / value : null,
      move: typed || !last ? null : priceMove(h, stocks.marks, last),
    };
  }).sort((a, b) => b.value - a.value);
  const known = holdings.filter((h) => h.cost !== null);
  const cost = known.reduce((n, h) => n + h.cost, 0);
  return {
    account, value, holdings, kind: typed ? 'typed' : stocks ? 'linked' : 'total',
    held, cash: typed || !stocks ? null : value - held,
    cost: known.length ? cost : null, gain: known.length ? known.reduce((n, h) => n + h.gain, 0) : null,
    known: known.length, unknown: holdings.length - known.length,
    missing: !typed && !!stocks && stocks.missing === true,
  };
}

/* ------------------------------------------------------------- the document */

const isWhole = (n) => Number.isSafeInteger(n) && Math.abs(n) <= MAX_CENTS * 10;

function isMark(mark) {
  return isRecord(mark) && isYmd(mark.day) && isWhole(mark.value) && isWhole(mark.added)
    && (mark.p === undefined || (isRecord(mark.p) && Object.values(mark.p).every(Number.isFinite)));
}

function isHolding(h) {
  return isRecord(h) && typeof h.key === 'string' && typeof h.symbol === 'string' && typeof h.name === 'string' && isWhole(h.value)
    && (h.cost === null || isWhole(h.cost)) && (h.shares === null || Number.isFinite(h.shares));
}

function isTyped(stock) {
  return isRecord(stock) && typeof stock.id === 'string' && !!stock.id && typeof stock.symbol === 'string'
    && Array.isArray(stock.trades) && stock.trades.every((t) => isRecord(t) && isYmd(t.day) && Number.isFinite(t.shares) && isWhole(t.paid))
    && Array.isArray(stock.prices) && stock.prices.every((p) => isRecord(p) && isYmd(p.day) && Number.isFinite(p.price) && p.price >= 0);
}

/** Whether an account's `stocks` can be read (schema.checkDoc). Absent and null pass. */
export function isSoundStocks(stocks) {
  if (stocks == null) return true;
  if (!isRecord(stocks) || !Array.isArray(stocks.marks) || !stocks.marks.every(isMark)) return false;
  if (stocks.list !== undefined) {
    return Array.isArray(stocks.list) && stocks.list.every(isTyped)
      && (stocks.aside == null || (isRecord(stocks.aside) && isYmd(stocks.aside.day) && isWhole(stocks.aside.diff)));
  }
  return Array.isArray(stocks.holdings) && stocks.holdings.every(isHolding);
}
