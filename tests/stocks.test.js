/**
 * Investments (model/stocks.js, and how the feed, the merge, the ledger and the page use it): what a brokerage sends is
 * read whole, a stock is counted once, a price move is never mistaken for money put in, and what was not sent is said so.
 * Every figure is invented.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSimplefin } from '../js/model/feed.js';
import { inferAccountType } from '../js/model/classify.js';
import { mergeFeed } from '../js/model/merge.js';
import { refresh } from '../js/model/detect.js';
import { makeLedger } from '../js/model/ledger.js';
import { checkDoc, defaultState, makeAccount, migrate } from '../js/model/schema.js';
import { addDays, gameDayStartMs } from '../js/model/dates.js';
import { addDemoBrokerage, buildDemoState } from '../js/model/demo.js';
import {
  costOf, countAgain, emptyList, investmentOf, isAside, isMarked, moneyIn, namesBroker, readHoldings, rebuildTyped, setAside, settleTyped, tickerOf, typedHolding,
} from '../js/model/stocks.js';
import { makeDerived } from '../js/derive.js';
import { render as investmentsPage } from '../js/views/investments.js';
import { render as materialPage } from '../js/views/material.js';
import { chartSummary, chartSvg } from '../js/ui/charts.js';

// the sheet brings in the store, whose channel between tabs would hold this process open
globalThis.BroadcastChannel = undefined;
const { render: stockSheet } = await import('../js/views/sheet-stock.js');

const DAY = 24 * 3600 * 1000;
const DAY0 = '2026-03-02';
const at = (i, hour = 6) => gameDayStartMs(addDays(DAY0, i), 4) + (hour - 4) * 3600 * 1000;
const day = (i) => addDays(DAY0, i);
const secs = (ms) => Math.floor(ms / 1000);

/** One stock as SimpleFIN sends it for Schwab: decimals as text, cost_basis the whole position's. */
const lot = (symbol, shares, price, each, more = {}) => ({
  id: 'h-' + symbol, symbol, description: symbol + ' Fund', shares: String(shares), currency: 'USD',
  market_value: (shares * price).toFixed(2), cost_basis: (shares * each).toFixed(2), purchase_price: each.toFixed(6), created: 1760000000, ...more,
});
const tx = (id, i, amount, description) => ({ id, posted: secs(at(i, 9)), transacted_at: secs(at(i, 9)), amount: amount.toFixed(2), description });

/** An answer of the Bridge with a bank and, when given, a brokerage. */
function answer(i, { checking = '5000.00', bankTxs = [], total, holdings, txs = [], name = 'Individual ...123' } = {}) {
  const accounts = [{ id: 'chk', name: 'Everyday Checking', conn_id: 'c1', currency: 'USD', balance: checking, 'balance-date': secs(at(i)), transactions: bankTxs, holdings: [] }];
  if (total !== undefined) {
    accounts.push({ id: 'brk', name, conn_id: 'c2', currency: 'USD', balance: total, 'available-balance': total, 'balance-date': secs(at(i)), transactions: txs, ...(holdings === undefined ? {} : { holdings }) });
  }
  return { errlist: [], accounts, connections: [{ conn_id: 'c1', name: 'Harbor Bank' }, { conn_id: 'c2', name: 'Charles Schwab US', org_name: 'Charles Schwab US' }] };
}

function takeDay(state, i, opts, reading = at(i)) {
  const feed = normalizeSimplefin(answer(i, opts), { fetchedAt: reading, fromMs: at(i - 40), toMs: reading });
  feed.reading = reading;
  mergeFeed(state, feed, reading);
  refresh(state, reading);
  return state;
}

const fresh = () => { const s = defaultState(at(-10)); s.meta.origin = 'bank'; s.settings.smoothing = false; return s; };
const broker = (state) => state.accounts.find((a) => a.ext && a.ext.id === 'brk');

/** Every day's change is its result, its revaluations and its prices; and the last close is the position. */
function addsUp(state, from, to) {
  const ledger = makeLedger(state, at(to, 12));
  const closes = ledger.closes(day(from), day(to));
  for (let i = 1; i < closes.length; i++) {
    assert.equal(closes[i].smooth - closes[i - 1].smooth, closes[i].result + closes[i].reval + closes[i].market, closes[i].day);
  }
  assert.equal(closes[closes.length - 1].bank, ledger.position().bank);
  return { ledger, closes };
}

/* ------------------------------------------------------- reading the feed */

test('cost: Schwab sends the whole position’s cost, others a share’s; a zero or nothing is unknown, never $0.00', () => {
  assert.equal(costOf({ cost_basis: '10000.00', purchase_price: '10.000000' }, 1000, 1100000), 1000000, 'the total, as Schwab sends it');
  assert.equal(costOf({ cost_basis: '10.00', purchase_price: '10.00' }, 1000, 1100000), 1000000, 'a share’s cost is multiplied out');
  assert.equal(costOf({ cost_basis: '2500.00' }, 10, 260000), 250000, 'with no price a share, the reading nearer the value');
  assert.equal(costOf({ cost_basis: '250.00' }, 10, 260000), 250000);
  assert.equal(costOf({ cost_basis: '0', purchase_price: '25.5' }, 4, 11000), 10200, 'the price a share settles a zero');
  for (const raw of [{}, { cost_basis: '0.00' }, { cost_basis: null }, { cost_basis: 'n/a' }]) assert.equal(costOf(raw, 4, 11000), null);
});

test('holdings: lots of one stock are one entry, cash is no stock, and an entry that cannot be read is left out', () => {
  const list = readHoldings([
    lot('AAA', 2, 50, 40), lot('AAA', 1, 50, 45, { id: 'second' }), lot('BBB', 3, 10, 9, { cost_basis: '0', purchase_price: null }),
    { description: 'Cash & Cash Investments', market_value: '12.00', shares: '12' }, { symbol: 'CCC', shares: '4' }, null, 'x',
  ]);
  assert.deepEqual(list.map((h) => [h.symbol, h.shares, h.value, h.cost]), [['AAA', 3, 15000, 12500], ['BBB', 3, 3000, null]]);
  assert.equal(readHoldings([lot('AAA', 1, 50, 40), lot('AAA', 1, 50, 0, { cost_basis: '0', purchase_price: '0' })])[0].cost, null, 'one lot’s cost missing leaves the stock’s unknown');
  assert.equal(readHoldings(undefined), null);
  assert.deepEqual(readHoldings([]), []);
  assert.equal(tickerOf(' brk.b '), 'BRK.B');
  assert.equal(tickerOf('<b>'), '');
});

/* ---------------------------------------------------- money in, not a gain */

test('money put in is told from prices: a deposit, a purchase, a sale, a split, a dividend', () => {
  const h = (symbol, shares, price, cost) => ({ key: symbol, symbol, shares, value: Math.round(shares * price), cost });
  const before = { value: 110000, holdings: [h('A', 10, 10000, 90000)] }; // $1,000 of A and $100 cash
  assert.equal(moneyIn(before, { value: 115000, holdings: [h('A', 10, 10500, 90000)] }), 0, 'a price move');
  assert.equal(moneyIn(before, { value: 160000, holdings: [h('A', 10, 10000, 90000)] }), 50000, 'a deposit');
  assert.equal(moneyIn(before, { value: 165000, holdings: [h('A', 10, 10500, 90000)] }), 50000, 'a deposit and a price move');
  assert.equal(moneyIn(before, { value: 110200, holdings: [h('A', 10, 10000, 90000), h('B', 2, 5100, 10000)] }), 0, 'a purchase that has gained since');
  assert.equal(moneyIn(before, { value: 160000, holdings: [h('A', 15, 10000, 140000)] }), 50000, 'a deposit spent on more of the same');
  assert.equal(moneyIn(before, { value: 111000, holdings: [h('A', 4, 10000, 36000)] }), 0, 'a sale a little off the last price is no money put in');
  assert.equal(moneyIn(before, { value: 110400, holdings: [] }), 0, 'everything sold');
  assert.equal(moneyIn(before, { value: 10000, holdings: [] }), -100000, 'everything sold and taken out');
  assert.equal(moneyIn(before, { value: 111000, holdings: [h('A', 20, 5050, 90000)] }), 0, 'two for one: the cost stands');
  assert.equal(moneyIn(before, { value: 110500, holdings: [h('A', 10, 10000, 90000)] }, 500), 0, 'a dividend');
  assert.equal(moneyIn(before, { value: 110000, holdings: [h('A', 10, 10000, 90000)] }, 500), 0, 'a dividend row that arrives again changes nothing');
  assert.equal(moneyIn(before, { value: 210000, holdings: [h('A', 10, 10000, 90000), h('C', 5, 20000, 20000)] }), 100000, 'shares moved in from elsewhere come at their value');
});

/* ------------------------------------------------------ a linked brokerage */

test('a brokerage named "Individual" is filed as an investment, and its first figure is no gain', () => {
  const state = fresh();
  takeDay(state, 0, {});
  takeDay(state, 5, { total: '1500.00', holdings: [lot('AAA', 10, 110, 100), lot('BBB', 5, 60, 70)] });
  const account = broker(state);
  assert.equal(account.type, 'investment');
  assert.equal(account.everyday, false);
  assert.equal(account.institution, 'Charles Schwab US');
  assert.deepEqual(account.stocks.marks.map((m) => [m.day, m.value, m.added]), [[day(5), 150000, 145000]], 'cost of both and the cash');
  const { closes } = addsUp(state, 0, 5);
  assert.ok(closes.every((c) => c.market === 0 && c.result === 0), 'nothing reads as a gain');
  assert.ok(closes.every((c) => c.bank === 650000), 'like any account linked later, it is taken to have been there');
});

test('an account an older version filed as checking is filed again, its rows with it, unless the owner set its type', () => {
  for (const locked of [false, true]) {
    const state = fresh();
    state.accounts.push(makeAccount({ source: 'bank', ext: { src: 'simplefin', id: 'brk', conn: 'c2' }, type: 'checking', typeLocked: locked, name: 'Individual ...123', institution: 'Charles Schwab US', balance: 100000, asOf: at(0), basis: 'bank' }));
    assert.equal(broker(state).everyday, true);
    takeDay(state, 1, { total: '1000.00', holdings: [lot('AAA', 5, 100, 100)], txs: [tx('b', 1, -500, 'Bought 5 AAA')] });
    assert.equal(broker(state).type, locked ? 'checking' : 'investment');
    if (!locked) {
      assert.equal(broker(state).everyday, false);
      assert.equal(state.txs.find((t) => t.raw === 'Bought 5 AAA').kind, 'transfer', 'a purchase inside the account is no spending');
      assert.equal(makeLedger(state, at(1, 12)).position().cash, 500000);
    } else assert.equal(broker(state).stocks, null);
  }
});

test('a brokerage with only cash in it is an investment account with nothing to break down', () => {
  const state = takeDay(fresh(), 0, { total: '250.00', holdings: [] });
  assert.equal(broker(state).type, 'investment');
  assert.equal(broker(state).stocks, null);
  const bank = takeDay(fresh(), 0, { total: '250.00', holdings: [], name: 'Investor Checking' });
  assert.equal(broker(bank).type, 'checking', 'the brokerage’s own bank account stays one');
  assert.equal(inferAccountType({ name: 'Investor Savings', institution: 'Charles Schwab US', balance: 100 }), 'savings');
  assert.equal(inferAccountType({ name: 'Schwab One Investment', balance: 100 }), 'investment');
});

test('day by day: prices are market, deposits are not, a purchase moves nothing, and every day adds up', () => {
  const state = fresh();
  takeDay(state, 0, { total: '1100.00', holdings: [lot('AAA', 10, 100, 100)] });
  takeDay(state, 1, { total: '1150.00', holdings: [lot('AAA', 10, 105, 100)] });
  takeDay(state, 2, { checking: '4500.00', bankTxs: [tx('o', 2, -500, 'SCHWAB BROKERAGE MONEYLINK')], total: '1650.00', holdings: [lot('AAA', 10, 105, 100)], txs: [tx('i', 2, 500, 'MoneyLink Transfer')] });
  takeDay(state, 3, { checking: '4500.00', total: '1650.00', holdings: [lot('AAA', 15, 105, 101.666667)], txs: [tx('b', 3, -525, 'Bought 5 AAA')] });
  takeDay(state, 4, { checking: '4500.00', total: '1500.00', holdings: [lot('AAA', 15, 95, 101.666667)] });
  takeDay(state, 5, { checking: '4500.00', total: '1505.00', holdings: [lot('AAA', 15, 95, 101.666667)], txs: [tx('d', 5, 5, 'Cash Dividend AAA')] });
  assert.deepEqual(broker(state).stocks.marks.map((m) => [m.value, m.added]), [[110000, 110000], [115000, 110000], [165000, 160000], [165000, 160000], [150000, 160000], [150500, 160000]]);
  const { ledger, closes } = addsUp(state, 0, 5);
  assert.deepEqual(closes.map((c) => c.market), [0, 5000, 0, 0, -15000, 500]);
  assert.deepEqual(closes.map((c) => c.result), [0, 0, 0, 0, 0, 0], 'the transfer cancels, and no price is in a day’s result');
  assert.deepEqual(closes.map((c) => c.bank), [610000, 615000, 615000, 615000, 600000, 600500]);
  assert.deepEqual(ledger.invested(day(0), day(5)).map((r) => r.value - r.added), [0, 5000, 5000, 5000, -10000, -9500]);
});

test('one reading in several windows, or the same reading twice, counts once', () => {
  const state = fresh();
  const opts = { total: '1100.00', holdings: [lot('AAA', 10, 100, 90)], txs: [tx('d', -3, 12, 'Cash Dividend AAA')] };
  takeDay(state, 0, opts);
  const once = structuredClone(broker(state).stocks);
  takeDay(state, 0, opts);
  takeDay(state, 0, { ...opts, txs: [tx('e', -9, 7, 'Cash Dividend AAA')] });
  assert.deepEqual(broker(state).stocks, once);
});

test('a transfer made before the first figure: the money was in checking until then, and net worth never dips or doubles', () => {
  for (const both of [true, false]) {
    const state = fresh();
    takeDay(state, 0, {});
    takeDay(state, 3, { checking: '4000.00', bankTxs: [tx('o', 3, -1000, 'SCHWAB BROKERAGE MONEYLINK')] });
    takeDay(state, 8, { checking: '4000.00', total: '1000.00', holdings: [lot('AAA', 5, 100, 100)], txs: both ? [tx('i', 3, 1000, 'MoneyLink Transfer')] : [] });
    const { closes } = addsUp(state, 0, 8);
    assert.ok(closes.every((c) => c.bank === 500000), both ? 'both legs on record' : 'only the bank’s leg: it names the brokerage');
  }
});

test('a reading without the list of stocks keeps the last list and says so; the total still counts', () => {
  const state = fresh();
  takeDay(state, 0, { total: '1100.00', holdings: [lot('AAA', 10, 100, 90)] });
  takeDay(state, 1, { total: '1130.00' });
  const account = broker(state);
  assert.equal(account.stocks.missing, true);
  assert.equal(account.stocks.holdings.length, 1);
  const { ledger } = addsUp(state, 0, 1);
  assert.equal(ledger.position().investments, 113000);
  takeDay(state, 2, { total: '1140.00', holdings: [lot('AAA', 10, 104, 90)] });
  assert.equal(account.stocks.missing, false);
  addsUp(state, 0, 2);
});

test('selling everything empties the list and keeps the record; an account that leaves the feed counts through its last day', () => {
  const state = fresh();
  takeDay(state, 0, { total: '1000.00', holdings: [lot('AAA', 10, 100, 90)] });
  takeDay(state, 1, { total: '1020.00', holdings: [] });
  assert.deepEqual(broker(state).stocks.holdings, []);
  assert.deepEqual(broker(state).stocks.marks.map((m) => m.added), [90000, 90000]);
  takeDay(state, 2, { total: '1020.00', holdings: [] });
  for (const i of [3, 5, 7]) takeDay(state, i, {});
  assert.ok(broker(state).gone, 'settled that the link dropped it');
  const { ledger, closes } = addsUp(state, 0, 7);
  assert.equal(ledger.position().investments, 0);
  assert.deepEqual(closes.map((c) => c.bank), [600000, 602000, 602000, 500000, 500000, 500000, 500000, 500000]);
  assert.equal(ledger.invested(day(0), day(7)).length, 3);
});

/* ------------------------------------------------------------- typed by hand */

function typed(state, stocks, { institution = 'Charles Schwab', today = 6 } = {}) {
  const list = makeAccount({ type: 'investment', name: 'Stocks typed by hand', institution, stocks: emptyList() });
  list.stocks.list = stocks.map(([symbol, trades, prices = []], n) => ({ id: 'stk_' + n, symbol, name: '',
    trades: trades.map(([i, shares, paid], k) => ({ id: 't' + n + k, day: day(i), shares, paid })), prices: prices.map(([i, price]) => ({ day: day(i), price })) }));
  state.accounts.push(list);
  rebuildTyped(list, day(today), at(today));
  return list;
}

test('a typed list: worth nothing before the first purchase, at cost until priced, average cost on a sale', () => {
  const state = takeDay(fresh(), 0, {});
  const list = typed(state, [['AAA', [[1, 10, 100000], [3, 10, 140000], [5, -5, -75000]], [[4, 15000]]]]);
  assert.deepEqual(list.stocks.marks.map((m) => [m.day, m.value, m.added]), [[day(1), 100000, 100000], [day(3), 280000, 240000], [day(4), 300000, 240000], [day(5), 225000, 165000]]);
  const h = typedHolding(list.stocks.list[0], day(6));
  assert.deepEqual([h.shares, h.value, h.cost], [15, 225000, 180000]);
  assert.equal(list.balance, 225000);
  const { ledger, closes } = addsUp(state, 0, 6);
  assert.equal(closes[0].bank, 500000);
  assert.deepEqual(closes.map((c) => c.market), [0, 0, 0, 40000, 20000, 0, 0]);
  assert.equal(ledger.position().investments, 225000);
  assert.equal(isMarked(list), true);
});

test('a stock is counted once: when the brokerage is linked, the typed list steps aside on every day from its first figure', () => {
  const state = takeDay(fresh(), 0, {});
  const list = typed(state, [['AAA', [[1, 10, 100000]], [[3, 11000]]]], { today: 4 });
  takeDay(state, 5, { total: '1150.00', holdings: [lot('AAA', 10, 112, 100)] });
  assert.equal(isAside(list), true);
  assert.deepEqual(list.stocks.aside, { day: day(5), by: broker(state).id, diff: 5000 });
  assert.equal(list.balance, 0);
  const { ledger, closes } = addsUp(state, 0, 5);
  assert.deepEqual(closes.map((c) => c.bank), [500000, 600000, 600000, 610000, 610000, 615000], 'no day holds both');
  assert.equal(closes[5].market, 0, 'the step from typed to the brokerage’s figure is no price move');
  assert.equal(ledger.position().investments, 115000);
  assert.deepEqual(makeDerived(state, at(5, 12)).investments.map((i) => i.kind), ['linked'], 'the page shows one of them');

  countAgain(state, list, day(5), at(5));
  assert.equal(makeLedger(state, at(5, 12)).position().investments, 225000, 'held elsewhere: both count');
  takeDay(state, 6, { total: '1150.00', holdings: [lot('AAA', 10, 112, 100)] });
  assert.equal(isAside(list), false, 'and the next reading leaves the owner’s word alone');
  setAside(list, broker(state), day(6), at(6));
  assert.equal(makeLedger(state, at(6, 12)).position().investments, 115000);
});

test('stocks typed in while the brokerage is already linked never count beside it', () => {
  const state = takeDay(fresh(), 0, { total: '1150.00', holdings: [lot('AAA', 10, 112, 100)] });
  const list = typed(state, [['AAA', [[1, 10, 100000]]]], { today: 2 });
  settleTyped(state, day(2), at(2), () => true);
  assert.equal(isAside(list), true);
  const { closes } = addsUp(state, 0, 2);
  assert.ok(closes.every((c) => c.bank === 615000));
});

test('which brokerage: by its name, or by the same shares of every stock; another one’s stocks go on counting', () => {
  assert.equal(namesBroker('Charles Schwab', 'Charles Schwab US Individual ...123'), true);
  assert.equal(namesBroker('Charles Schwab', 'SCHWAB BROKERAGE MONEYLINK'), true);
  assert.equal(namesBroker('Charles Schwab', 'Fidelity Investments'), false);
  assert.equal(namesBroker('', 'Charles Schwab US'), false);
  const cases = [['Robinhood', 10, true], ['Robinhood', 4, false], ['', 10, true]];
  for (const [institution, shares, aside] of cases) {
    const state = takeDay(fresh(), 0, {});
    const list = typed(state, [['AAA', [[1, shares, shares * 10000]]]], { institution, today: 4 });
    takeDay(state, 5, { total: '1150.00', holdings: [lot('AAA', 10, 112, 100)] });
    assert.equal(isAside(list), aside, institution + ' ' + shares);
  }
});

/* ------------------------------------------------------------- the document */

test('the record: an older one opens, a sound one passes the check and a damaged one does not', () => {
  const state = takeDay(fresh(), 0, { total: '1100.00', holdings: [lot('AAA', 10, 100, 90)] });
  typed(state, [['BBB', [[0, 1, 5000]]]], { institution: 'Elsewhere', today: 0 });
  assert.equal(checkDoc(JSON.parse(JSON.stringify(state))), null);
  const old = JSON.parse(JSON.stringify(state));
  for (const a of old.accounts) delete a.stocks;
  assert.equal(checkDoc(old), null);
  assert.ok(migrate(old).accounts.every((a) => a.stocks === null));
  for (const harm of [(s) => { s.marks = 'x'; }, (s) => { s.marks[0].value = 1.5; }, (s) => { s.marks[0].day = '2026-02-31x'; }, (s) => { s.holdings[0].cost = 'free'; }, (s) => { delete s.holdings; }]) {
    const doc = JSON.parse(JSON.stringify(state));
    harm(doc.accounts.find((a) => a.source === 'bank' && a.stocks).stocks);
    assert.match(checkDoc(doc), /unreadable account/);
  }
});

/* ------------------------------------------------------------------ the page */

function contextOf(state, now, more = {}) {
  const d = makeDerived(state, now, { words: 'chess' });
  return { state, now, today: d.today, d, ui: {}, words: 'chess', wide: true, sync: { linked: true }, route: { view: 'investments', params: {}, segs: [], sheet: null }, ...more };
}
const textOf = (markup) => String(markup).replace(/<[^>]+>/g, ' ').replace(/&#39;/g, '’').replace(/\s+/g, ' ');

test('the page: labeled Investments, reached from Material, in both words, with every field on file', () => {
  const state = fresh();
  takeDay(state, 0, { total: '1100.00', holdings: [lot('AAA', 10, 100, 90)] });
  takeDay(state, 1, { total: '1200.00', holdings: [lot('AAA', 10, 110, 90)] });
  const ctx = contextOf(state, at(1, 12));
  const page = String(investmentsPage(ctx));
  const words = textOf(page);
  assert.match(page, /<h1 class="inv-title" id="inv-h">Investments<\/h1>/);
  for (const said of ['Individual ...123', 'Charles Schwab US', 'AAA', 'AAA Fund', '$1,100.00', '$900.00', '+$200.00', '+22.2%', 'Cash', '$100.00', 'Available', 'USD']) assert.ok(words.includes(said), said);
  assert.match(words, /Stock prices up or down, dividends included \+\$100\.00/);
  for (const mode of ['chess', 'finance']) {
    const material = String(materialPage({ ...ctx, words: mode }));
    assert.match(material, /<a class="seg-opt" href="#\/investments" >Investments<\/a>/, mode);
    assert.match(textOf(material), /Investments one holding/, mode);
  }
  const sheet = textOf(stockSheet(ctx, { account: broker(state).id, key: 'AAA' }));
  for (const said of ['Ticker AAA', 'Shares 10', '$110.00', '$90.00', 'Currency USD', 'Price moves since Mar 2 +$100.00', 'Oct 9, 2025']) assert.ok(sheet.includes(said), said + ' | ' + sheet);
});

test('activity on the page prints a stock’s ticker as one, whatever the case a name was tidied to', () => {
  const state = takeDay(fresh(), 0, { total: '1100.00', holdings: [lot('ZZTA', 10, 100, 90)], txs: [tx('b', 0, -500, 'BOUGHT 5 ZZTA')] });
  assert.match(textOf(investmentsPage(contextOf(state, at(0, 12)))), /Bought 5 ZZTA/);
});

test('what the feed left out is said to be missing, never shown as zero', () => {
  const state = fresh();
  takeDay(state, 0, { total: '300.00', holdings: [{ id: 'x', description: 'A Private Fund', market_value: '300.00', cost_basis: '0.00' }] });
  const ctx = contextOf(state, at(0, 12));
  const words = textOf(investmentsPage(ctx));
  assert.match(words, /What you paid was not sent, so there is no gain to show/);
  assert.match(words, /cost not sent/);
  assert.deepEqual(words.match(/\S+ \S+ \$0\.00/g), ['the stocks $0.00'], 'the one zero is a figure on file: no cash beside the fund');
  const sheet = textOf(stockSheet(ctx, { account: broker(state).id, key: 'a private fund' }));
  assert.equal((sheet.match(/not sent by SimpleFIN/g) || []).length, 6, 'ticker, shares, price, both costs and currency');
  assert.doesNotMatch(sheet, /\$0\.00/);
});

test('the first day says that nothing counts as a gain yet; no brokerage and an empty one each say what to expect', () => {
  const state = takeDay(fresh(), 0, { total: '1100.00', holdings: [lot('AAA', 10, 110, 90)] });
  assert.match(textOf(investmentsPage(contextOf(state, at(0, 12)))), /the first day your investments are on record, so nothing counts as a gain or a loss of net worth yet/);
  assert.match(textOf(investmentsPage(contextOf(takeDay(fresh(), 0, {}), at(0, 12)))), /No stock is on the record yet/);
  assert.match(textOf(investmentsPage(contextOf(takeDay(fresh(), 0, { total: '250.00', holdings: [] }), at(0, 12)))), /is linked and its total counts\. The last reading listed no stock in it/);
});

test('bank text is escaped on the page and the sheet', () => {
  const state = takeDay(fresh(), 0, { total: '1100.00', name: '<img src=x>', holdings: [lot('AAA', 10, 100, 90, { description: '<script>x</script>' })] });
  const ctx = contextOf(state, at(0, 12));
  assert.doesNotMatch(String(investmentsPage(ctx)) + stockSheet(ctx, { account: broker(state).id, key: 'AAA' }), /<script>|<img/);
});

test('the chart: two panels, the figures under cover, and a text alternative', () => {
  const days = [0, 1, 2].map((i) => ({ day: day(i), worth: 500000 + i * 1000, ...(i ? { value: 100000 + i * 500, added: 100000 } : {}) }));
  const svg = chartSvg('stocks', { days }, 640, 400);
  assert.match(svg, />NET WORTH</);
  assert.match(svg, />INVESTMENTS</);
  assert.match(svg, /nwc-money[^>]*>\$1,010\.00</);
  assert.match(chartSummary('stocks', { days }), /investments \$1,010\.00, with \$1,000\.00 put in/);
  assert.equal(chartSvg('stocks', { days: [] }, 640, 400), null);
});

test('the sample with a brokerage: every day adds up, and only deposits are money put in', () => {
  const now = new Date(2026, 5, 18, 14, 30).getTime();
  const state = buildDemoState(now, { moneyIn: true });
  addDemoBrokerage(state, now);
  const account = state.accounts.find((a) => a.name === 'Individual');
  const added = account.stocks.marks.map((m) => m.added);
  assert.deepEqual([...new Set(added)], [220000, 340000, 390000]);
  const ledger = makeLedger(state, now);
  const closes = ledger.closes('2026-04-20', '2026-06-18');
  for (let i = 1; i < closes.length; i++) assert.equal(closes[i].smooth - closes[i - 1].smooth, closes[i].result + closes[i].reval + closes[i].market, closes[i].day);
  assert.equal(checkDoc(JSON.parse(JSON.stringify(state))), null);
  const one = investmentOf(account, ledger.accountValueOn(account.id, ledger.today), ledger.today);
  assert.equal(one.held + one.cash, one.value);
});
