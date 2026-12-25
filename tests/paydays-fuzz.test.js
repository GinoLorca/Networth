/**
 * The property fuzz of PAYDAYS section 8, as step 3b reads it (PAYDAYS (b) to (e) on the payday rule of PAYDAYS-3B, which
 * replaces PAYDAYS (a), "every linked deposit is a payday"). Random invented records (30 to 400 days, some over two years; payrolls of every cadence with raises,
 * stops and late starts, split payrolls, paychecks replaced on their payday and payrolls paid by the hour, bonuses,
 * corrections and refunds worded as the payroll, benefits a built-in rule files to Windfalls, reporting-app payers paid by
 * Zelle 0 to 5 days late, some waiting and some in cash, cash-outs and cheques fixed or varying by up to half, payouts,
 * Zelle and payment-app clients, interest, one-off deposits; for some, a second device 60 to 120 days shallower on the
 * same floor), then 10 to 20 random owner actions each (queue taps to sources of every kind, Windfalls and Leave it; This
 * deposit only, All from this payer or app; a source's kind, a removal, an accrue lock, Undo, a sharing round, a deposit
 * moved between rows). After every action, at 30, 90 and 365 days:
 * - I1 (restated, PAYDAYS-3B section 3): In and out is the rule's arithmetic, written apart here (a payday a day with a
 *   payday deposit of a pay stream, like with like stream by stream at the mean of the payday deposits, a stream new in
 *   the period leaving nothing out), on the pay set of PAYDAYS (b) and the ledger's reading of which deposits are
 *   paydays (the labelled fuzz at the end of this file checks that reading against the generator's labels). And
 *   whenever the pay set is f414276's and the rule leaves the period alone (every deposit of a pay stream in its two
 *   windows a payday, no new pay), In and out is f414276's own inAndOut (its `js/` from `git archive f414276`), the
 *   whole result deep-equal, but for the account a split pay's streams carry;
 * - I2: the rows and Not yet filed add up to All earned, and All earned and Windfalls to In and out's Money in;
 * - I4: All earned's change + Windfalls' change = In and out's change, except beyond the queue with deposits filed to
 *   Windfalls one at a time, where All earned reads "—" (round 11, D6);
 * - Windfalls' change: its money's change less the like with like of the pay streams a built-in rule files there, over all
 *   their deposits wherever filed (round 11); beyond the queue its deposits filed one at a time are left out;
 * - I5: every Steady pay row's change is the oracle's arithmetic on its own rows (beyond the queue, its deposits filed
 *   one at a time left out; none left: no change), and a row holding exactly one stream reads In and out's figure for it;
 * - I6: a deposit moved between two rows that compare, the pay set unchanged, moves those two by its cents and nothing
 *   else; All earned and Windfalls move by its cents when it crosses between them; a payday moved out of a Steady row
 *   counts once more in other rows, and a deposit of a pay stream that the rule reads as money moves as money does;
 * - I7: the streams that are no pay are the oracle's (the app's say by half, the payer's, a catch-all key's own deposits
 *   by at least two and a majority, per key and account); one filing on its own never changes pay; a lock wins; Undo
 *   puts the pay back;
 * - two devices of one floor read the same figures after a round, when their detection agrees;
 * - detection: with nothing filed, every stream whose deposits the rule reads as paydays, every one, reads as
 *   f414276's detection reads it (detect.js is f414276's but the pay fix's one condition, which nothing filed never
 *   meets, and the payday rule, which reads such a stream as f414276 does).
 * The counts of what was exercised are asserted, so the fuzz fails if it stops reaching a case. Fixed seeds.
 *
 * Step 3b (PAYDAYS-3B sections 3 and 9) adds its own property fuzz at the end of this file: one payer's records with
 * labels (paycheck or extra) from tests/helpers/paydays-gen.mjs, which holds the generator, the oracle and the
 * invariants apart from the rule, read through the adapter below the imports.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { addDays, addMonthsYm, monthOf } from '../js/model/dates.js';
import { inAndOut, windowsOf } from '../js/model/flows.js';
import { makeLedger } from '../js/model/ledger.js';
import { readStream } from '../js/model/payrule.js';
import { merchantKeyOf } from '../js/model/corrections.js';
import { floorOf, notPayKeys, storedFlows } from '../js/model/flowsection.js';
import { payeeKey } from '../js/model/byhand.js';
import {
  LEAVE, WINDFALL, acceptOffer, appKey, attribute, depositQueue, editInlet, fileDeposit, fileQueueItem, filingOf, isCatchAllIn, keysOf, latestReal,
  lookOf, makeInlet, moneyInBySource, queueFrom, suggestions,
} from '../js/model/inlets.js';
import { MIN, NOW, PAYROLL, TODAY, at, bankRecord, deviceOf, item, memory, refresh, reportIn, row, settle } from './helpers/inlets-fixture.mjs';
import { CADENCES } from '../js/model/schema.js';
import * as gen from './helpers/paydays-gen.mjs';

/* ------------------------------------------------------------------ step 3b: the adapter */

/**
 * Every call step 3b's fuzz (the tests at the end of this file) makes into the app, in one place. PAYDAYS-3B section 8:
 *  - `makeLedger(state, nowMs).paydays()`: Map<streamId, { paydays: Set<txId>, ... }>, payrule.js' streamPaydays at the
 *    ledger's game day (a linked bank deposit on or after the floor is a payday when its stream's set holds its id);
 *  - `flows.inAndOut(state, nowMs, days)`: `in.change`, `paydays.now`, `paydays.before` (new pay and the account are
 *    its `paydays.streams`' `fresh` and `accountId`);
 *  - `floorOf(state)`, the ledger's `payStreams()`, `payMain()`, `position()`, `clock()` and `edge()` and
 *    `detect.refresh`: as step 3 has them.
 * `ruleOf(ledger)` is the one place the rule's paydays are read. `appRead(mods)` answers the fuzz's question (one
 * payer's bank deposits and a floor in; each deposit's kind, the pay stream, the clock and In and out out) on the
 * app's modules, or on f414276's own (`rule: false`: every linked deposit of a pay stream is a payday).
 */
const APP = { detect: { refresh }, ledger: { makeLedger }, flows: { inAndOut }, rule: true };
const PAYER_3B = 'LANTERN MILL PAYROLL PPD ID: 3141';
const ACCOUNT_3B = { chk: 'acc_chk', sav: 'acc_sav' };
const noonOf = (day) => { const [y, m, d] = day.split('-').map(Number); return at(y, m, d, 12); };

function ruleOf(ledger) {
  if (typeof ledger.paydays !== 'function') throw new Error('step 3b: the ledger has no paydays() yet (PAYDAYS-3B section 8)');
  return ledger.paydays();
}

/** One payer's deposits as a device's record on the read day, detected; its first day on record is the floor. */
function recordFor(deposits, ctx, detect) {
  const nowMs = noonOf(ctx.today);
  const s = bankRecord();
  for (const account of s.accounts) account.asOf = nowMs;
  row(s, deposits.length && deposits[0].day < ctx.floor ? deposits[0].day : ctx.floor, -500, 'CORNER MARKET 0042', { account: 'acc_card', id: 'floor-mark' });
  // a deeper device: its rows before the floor stay, and the shared copy says where the floor is
  if (deposits.length && deposits[0].day < ctx.floor) s.share = { ...(s.share || {}), flows: { ...((s.share && s.share.flows) || {}), since: ctx.floor } };
  for (const d of deposits) row(s, d.day, d.cents, PAYER_3B, { account: ACCOUNT_3B[d.account], id: d.id, ext: 'ext-' + d.id });
  detect(s, nowMs);
  if (floorOf(s) !== ctx.floor) throw new Error('step 3b adapter: the record\'s floor is ' + floorOf(s) + ', not ' + ctx.floor);
  return { s, nowMs };
}

function appRead(mods) {
  return (deposits, ctx) => {
    const { s, nowMs } = recordFor(deposits, ctx, mods.detect.refresh);
    const L = mods.ledger.makeLedger(s, nowMs);
    const payIds = new Set(L.payStreams().map((x) => x.id));
    const streamOf = new Map(s.txs.map((tx) => [tx.id, tx.streamId]));
    const reads = mods.rule ? ruleOf(L) : null;
    const kinds = {};
    const steadyBy = {};
    for (const d of deposits) {
      const id = streamOf.get(d.id);
      const read = reads && id != null ? reads.get(id) : null;
      kinds[d.id] = (reads ? !!read && read.paydays.has(d.id) : id != null && payIds.has(id)) ? 'payday' : 'money';
      if (id != null && payIds.has(id)) steadyBy[d.account] = true;
    }
    // the main pay stream (f414276's ledger has no payMain: there, the pay stream that brings the most)
    const brings = (id) => deposits.reduce((n, d) => n + (streamOf.get(d.id) === id ? d.cents : 0), 0);
    const mainId = (typeof L.payMain === 'function' && L.payMain()) || [...payIds].filter((id) => brings(id) > 0).sort((x, y) => brings(y) - brings(x))[0] || null;
    const main = mainId ? s.streams.find((x) => x.id === mainId) : null;
    const steady = !!main && payIds.has(mainId);
    let lastPayday = null;
    if (steady) {
      const line = L.position().receivables.find((x) => x.id === mainId);
      lastPayday = line ? line.since : deposits.filter((d) => streamOf.get(d.id) === mainId && kinds[d.id] === 'payday').map((d) => d.day).sort().pop() || null;
    }
    const io = {};
    for (const days of [30, 90]) {
      const r = mods.flows.inAndOut(s, nowMs, days);
      io[days] = r.in.change === null ? null : { change: r.in.change, now: r.paydays.now, before: r.paydays.before };
    }
    return { kinds, steady, steadyBy, cadenceDays: main && CADENCES[main.cadence] ? CADENCES[main.cadence].days : null, lastPayday, nextPayday: steady ? L.clock().nextPayday : null, io };
  };
}

const SEEDS = Array.from({ length: 32 }, (_, k) => 11 + 18 * k);
const PERIODS = [30, 90, 365];
const KINDS = ['steady', 'job', 'backend', 'oneoff'];

/** mulberry32: a seeded draw in [0, 1). */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ the records */

const OTHER = 'HARBOR LIGHT CAFE PAYROLL PPD ID: 7781';
const CASHOUT = 'VENMO CASHOUT PPD ID: 5264681992';
const CHEQUE = 'MOBILE CHECK DEPOSIT';
const PAYOUT = 'STRIPE TRANSFER ST-8812';
const BENEFITS = 'NYS DOL UI DD BENEFITS';
const WALLET = 'VENMO PAYMENT FROM ORLA QUINN';
const LARK = 'Zelle payment from LARK FENN 31007';
const ROOK = 'Zelle payment from ROOK ABARA 31008';
const CLIENTS = ['Zelle payment from TAMSIN OKORO 55120', 'Zelle payment from IVO MARSH 55121'];

/** A record drawn from `draw`, `depth` days deep; the same draw and a smaller depth give a shallower device of it. */
function recordOf(spec, depth, detect = refresh) {
  const s = bankRecord();
  const start = addDays(TODAY, -depth);
  const on = (d, cents, raw, opts) => { if (d >= start && d <= TODAY) row(s, d, Math.round(cents), raw, opts); };
  // payrolls
  for (const p of spec.payrolls) {
    let k = 0;
    const days = [];
    if (p.cadence === 'semimonthly') {
      for (let m = 0; m < 15; m++) for (const dom of ['01', '15']) days.push(addMonthsYm(monthOf(TODAY), -m) + '-' + dom);
    } else for (let d = addDays(TODAY, -p.latest); d >= addDays(TODAY, -420); d = addDays(d, -p.step)) days.push(d);
    for (const d of days.sort().reverse()) {
      if (d > addDays(TODAY, -p.latest) || d < addDays(TODAY, -p.first)) { k++; continue; }
      let cents = d >= p.raiseFrom ? p.cents * p.raise : p.cents;
      // round 10: a paycheck replaced (short, or with a bonus in it), or the hours of each week
      if (p.swap && Object.hasOwn(p.swap, k)) cents *= p.swap[k];
      if (p.hours) cents *= p.hours[k % p.hours.length];
      on(d, cents, p.raw);
      if (p.split) on(d, d >= p.raiseFrom ? p.split * p.splitTo : p.split, p.raw, { account: 'acc_sav', n: 1 });
      k++;
    }
  }
  for (const o of spec.odd) on(o.day, o.cents, o.raw, { n: 2 });
  if (spec.benefits) for (let d = addDays(TODAY, -2); d >= start; d = addDays(d, -14)) on(d, 45000, BENEFITS);
  for (const c of spec.catchAlls) {
    let k = 0;
    for (let d = addDays(TODAY, -c.latest); d >= start; d = addDays(d, -c.step)) on(d, c.amounts[(k++) % c.amounts.length], c.raw, c.account ? { account: c.account } : {});
  }
  for (const z of spec.clients) for (let d = addDays(TODAY, -z.latest); d >= start; d = addDays(d, -z.step)) on(d, z.cents, z.raw);
  for (const d of spec.wallet) on(d, 6000, WALLET);
  for (let d = addDays(TODAY, -5); d >= start; d = addDays(d, -30)) on(d, 37, 'INTEREST PAID', { account: 'acc_sav' });
  for (const o of spec.oneOffs) on(o.day, o.cents, o.raw);
  // reporting-app payers paid by Zelle 0 to 5 days late (a payment's deposit), some in cash (no deposit), some waiting.
  // The app's file is one for every device: its payments are drawn over the deepest record, and a device holds the
  // deposits from its own first day
  const items = [];
  for (const a of spec.app) {
    let k = 0;
    for (let d = addDays(TODAY, -a.latest); d >= addDays(TODAY, -spec.depth); d = addDays(d, -7)) {
      const id = a.payer + '-' + k++;
      if (!a.cash.includes(k)) on(addDays(d, a.lag), a.cents, a.raw, { n: k });
      // the app reports the newest weeks only when it came after the payer did (deposits from before it stay unpaired)
      if (!(a.waiting && k === 1) && !(a.preApp && k > a.preApp)) items.push(item(id, a.payer, a.cents, d));
    }
  }
  detect(s, NOW);
  if (items.length) { reportIn(s, items, NOW); detect(s, NOW); }
  return s;
}

function specOf(draw) {
  const pick = (list) => list[Math.floor(draw() * list.length)];
  const between = (a, b) => a + Math.floor(draw() * (b - a + 1));
  // most records 30 to 400 days deep; some over two years, so the year before is compared (and lies beyond the queue)
  const depth = draw() < 0.2 ? between(740, 800) : between(30, 400);
  const payrolls = [];
  const n = draw() < 0.85 ? (draw() < 0.25 ? 2 : 1) : 0;
  for (let k = 0; k < n; k++) {
    const cadence = pick(['weekly', 'biweekly', 'biweekly', 'semimonthly', 'monthly']);
    const step = { weekly: 7, biweekly: 14, semimonthly: 15, monthly: 30 }[cadence];
    const stop = draw() < 0.15;
    const late = draw() < 0.2;
    payrolls.push({
      raw: k ? OTHER : PAYROLL, cadence, step, cents: between(150000, 300000),
      latest: stop ? between(20, 80) : between(0, step - 1), first: late ? between(20, 90) : 999,
      raise: draw() < 0.25 ? (draw() < 0.35 ? 2 + between(10, 80) / 100 : 1 + between(5, 90) / 100) : 1, raiseFrom: addDays(TODAY, -between(10, 120)),
      split: draw() < 0.2 ? between(20000, 60000) : 0, splitTo: draw() < 0.4 ? pick([2.2, 2.6, 0.4]) : 1,
    });
  }
  const odd = [];
  // bonuses, corrections and refunds worded as the payroll, some near the band's edges (half and twice the median)
  if (payrolls.length && draw() < 0.6) {
    for (let k = between(1, 2); k > 0; k--) {
      const cents = draw() < 0.4 ? pick([500000, 15000, 8000, 300000]) : payrolls[0].cents * pick([0.04, 0.3, 0.45, 0.55, 1.9, 2.1, 2.6, 3.3]);
      odd.push({ day: addDays(TODAY, -between(3, Math.min(depth, 200))), cents, raw: payrolls[0].raw });
    }
  }
  const catchAlls = [];
  for (const raw of [CASHOUT, CHEQUE, PAYOUT]) {
    if (draw() > 0.45) continue;
    const base = between(150, 450) * 100;
    const vary = draw() < 0.5;
    const amounts = vary ? [1, 0.6, 1.4, 0.8, 1.2, 0.5, 1.5].map((x) => Math.round(base * x)) : [base];
    catchAlls.push({ raw, step: raw === PAYOUT ? 30 : pick([7, 14]), latest: between(0, 6), amounts, vary, account: raw === CASHOUT && draw() < 0.2 ? 'acc_sav' : null });
  }
  const clients = draw() < 0.5 ? [{ raw: pick(CLIENTS), step: 7, latest: between(0, 6), cents: between(80, 200) * 100 }] : [];
  const wallet = draw() < 0.3 ? [addDays(TODAY, -between(1, 60)), addDays(TODAY, -between(61, 120))] : [];
  const oneOffs = draw() < 0.5 ? [{ day: addDays(TODAY, -between(1, Math.max(1, depth - 1))), cents: between(100, 900) * 100, raw: 'Zelle payment from WEDDING PARTY 5' }] : [];
  const app = draw() < 0.45 ? [
    { payer: 'p-lark', raw: LARK, cents: 9500, latest: between(1, 6), lag: between(0, 5), cash: [3, 7], waiting: draw() < 0.5, preApp: draw() < 0.5 ? between(4, 12) : 0 },
    { payer: 'p-rook', raw: ROOK, cents: 12000, latest: between(1, 6), lag: between(0, 5), cash: [2], waiting: draw() < 0.5, preApp: draw() < 0.5 ? between(4, 12) : 0 },
  ] : [];
  return { depth, payrolls, odd, benefits: draw() < 0.25, catchAlls, clients, wallet, oneOffs, app, shallow: draw() < 0.35 ? between(60, 120) : 0 };
}

/**
 * Round 10's draws, from a draw of their own so the records of rounds 7 to 9 keep theirs: some paychecks replaced on their
 * own payday (a short one, one with a bonus or retro pay in it), and some payrolls paid by the hour (each paycheck its
 * week's hours, a slow week below half the usual). Step 3 reads them as f414276 does (their band is step 3b's).
 */
function round10(spec, draw) {
  const pick = (list) => list[Math.floor(draw() * list.length)];
  for (const p of spec.payrolls) {
    const r = draw();
    if (r < 0.45) {
      p.swap = {};
      for (let n = 1 + Math.floor(draw() * 3); n > 0; n--) p.swap[Math.floor(draw() * 13)] = pick([0.3, 0.4, 0.45, 2.2, 2.4, 3.4]);
    } else if (r < 0.65) p.hours = [1, 0.35, 1.25, 0.9, 1.5, 0.3, 1.1, 0.8, 1.6, 0.4, 1, 1.3, 0.7].slice(Math.floor(draw() * 5));
  }
  return spec;
}

/* ------------------------------------------------------------------ the oracles */

const real = (look, cell) => !!cell && !cell.deleted && (cell.v === WINDFALL || (look.inlets.has(cell.v) && !look.inlets.get(cell.v).removed));
/** The owner's say in a filing: 'not' (Windfalls, a source that is not Steady pay), 'pay' (Steady pay), or null. */
function sayOf(look, cell) {
  if (!real(look, cell)) return null;
  return cell.v === WINDFALL || look.inlets.get(cell.v).kind !== 'steady' ? 'not' : 'pay';
}

/** PAYDAYS (b), written from the rule: the keys of the streams the owner said are not pay. */
function oracleNotPay(s) {
  const look = lookOf(s);
  const floor = floorOf(s);
  const out = new Set();
  const deposits = s.txs.filter((tx) => tx.source !== 'manual' && tx.flow === 'in' && tx.kind === 'income' && !tx.pending && !tx.pairId && tx.mkey
    && !(floor && tx.day < floor));
  const payers = new Map();
  for (const tx of deposits) {
    const p = payeeKey(tx.mkey);
    if (!payers.has(p)) payers.set(p, []);
    payers.get(p).push(tx);
  }
  for (const [p, txs] of payers) {
    // 1. the app most of whose payments pair with the payer's deposits, when it holds a say and at least half are paired
    const byApp = new Map();
    for (const tx of txs) for (const key of look.paired.get(tx.id) || []) {
      const app = appKey(key.slice(0, key.indexOf('/')));
      if (!sayOf(look, look.into[app])) continue;
      if (!byApp.has(app)) byApp.set(app, new Set());
      byApp.get(app).add(tx.id);
    }
    let best = null;
    for (const [app, rows] of byApp) {
      const at = look.into[app].at;
      if (!best || rows.size > best.n || (rows.size === best.n && (at > best.at || (at === best.at && app < best.app)))) best = { app, n: rows.size, at };
    }
    let say = best && 2 * best.n >= txs.length ? sayOf(look, look.into[best.app]) : null;
    if (!say) say = sayOf(look, look.into[p]);
    if (say === 'not') out.add(p);
    if (say) continue;
    // 3. a catch-all key's own deposits, per account
    const accounts = new Map();
    for (const tx of txs) if (isCatchAllIn(tx)) { if (!accounts.has(tx.accountId)) accounts.set(tx.accountId, []); accounts.get(tx.accountId).push(tx); }
    for (const [account, rows] of accounts) {
      let filed = 0;
      let away = 0;
      for (const tx of rows) {
        const own = latestReal(look, keysOf(look, tx).own);
        if (!own) continue;
        filed++;
        if (sayOf(look, own.cell) === 'not') away++;
      }
      if (away >= 2 && away * 2 > filed) out.add(p + '|' + account);
    }
  }
  for (const key of Object.keys(look.into)) if (key[0] === 'p' && !payers.has(key) && sayOf(look, look.into[key]) === 'not') out.add(key);
  return out;
}

/** A new pay stream's first payday comes at least this many of its periods after the shared floor (PAYDAYS-3B section 2). */
const NEW_PAY_AFTER = 1.6;

/**
 * What the rule's arithmetic reads besides the rows (PAYDAYS-3B section 2), from the ledger's reading of which deposits
 * are paydays: `paid(tx)`, whether a bank deposit linked to a pay stream is one of its paydays; `fresh`, the pay
 * streams new in the period that begins on `from` (the first payday on or after the floor falls inside the period, at
 * least 1.6 of the stream's periods after the floor), worked out here from the record's own rows.
 */
function kindsOf(s, L, from) {
  const reads = ruleOf(L);
  const paid = (tx) => { const read = reads.get(tx.streamId); return !!read && read.paydays.has(tx.id); };
  const floor = floorOf(s);
  const fresh = new Set();
  for (const stream of L.payStreams()) {
    const days = s.txs.filter((tx) => tx.streamId === stream.id && tx.source !== 'manual' && tx.flow === 'in' && tx.kind === 'income' && !tx.matchId
      && tx.day >= floor && tx.day <= L.today && paid(tx)).map((tx) => tx.day).sort();
    if (!days.length || days[0] < from) continue;
    const after = Math.round((Date.parse(days[0]) - Date.parse(floor)) / 86400000);
    if (after >= NEW_PAY_AFTER * CADENCES[stream.cadence].days) fresh.add(stream.id);
  }
  return { paid, fresh };
}

/**
 * The rule's like with like, stream by stream, on these rows, written apart from the code: a payday is a day with a
 * payday deposit of a pay stream (`kinds.paid`); a stream with more paydays than in the window before, or fewer,
 * leaves out its extra count times its mean a payday (this window's payday deposits over its paydays, else the window
 * before's); a stream new in the period (`kinds.fresh`) leaves nothing out.
 */
function likeWithLike(nowRows, beforeRows, order, kinds) {
  const group = (rows) => {
    const g = new Map();
    for (const { tx, how } of rows) {
      if (how !== 'bank' || tx.streamId == null || !order.includes(tx.streamId) || !kinds.paid(tx)) continue;
      const one = g.get(tx.streamId) || { days: new Set(), cents: 0 };
      one.days.add(tx.day);
      one.cents += Math.round(tx.amount);
      g.set(tx.streamId, one);
    }
    return g;
  };
  const a = group(nowRows);
  const b = group(beforeRows);
  const out = [];
  for (const id of order) {
    const n = a.get(id);
    const m = b.get(id);
    const now = n ? n.days.size : 0;
    const before = m ? m.days.size : 0;
    if (!now && !before) continue;
    const mean = now ? n.cents / now : m.cents / before;
    const fresh = kinds.fresh.has(id);
    out.push({ id, now, before, left: fresh ? 0 : Math.round((now - before) * mean), fresh });
  }
  return out;
}
const sum = (rows) => rows.reduce((n, { tx }) => n + Math.round(tx.amount), 0);

/** In and out under the rule: its arithmetic on the pay set of PAYDAYS (b) and the rule's paydays. */
function oracleIO(s, days) {
  const L = makeLedger(s, NOW);
  const floor = floorOf(s);
  const w = windowsOf(L.today, days, floor);
  const now = L.moneyIn(w.from, w.to);
  const order = L.payStreams().map((x) => x.id);
  const kinds = kindsOf(s, L, w.from);
  const out = { cents: now.total, change: null, streams: null, w, L, order, kinds, now, before: null, ll: null };
  if (!w.comparable) return out;
  const before = L.moneyIn(w.prevFrom, w.prevTo);
  const ll = likeWithLike(now.rows, before.rows, order, kinds);
  out.change = now.total - before.total - ll.reduce((n, x) => n + x.left, 0);
  out.streams = ll.map((x) => x.id + ' ' + x.now + '/' + x.before);
  out.before = before;
  out.ll = ll;
  return out;
}

/* ------------------------------------------------------------------ f414276 */

async function f414276(t) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  let dir = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'networth-f414276-'));
    const tar = execFileSync('git', ['archive', '--format=tar', 'f414276', 'js'], { cwd: root, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
    writeFileSync(join(dir, 'old.tar'), tar);
    execFileSync('tar', ['-xf', join(dir, 'old.tar'), '-C', dir]);
    const flows = await import(pathToFileURL(join(dir, 'js', 'model', 'flows.js')).href);
    const ledger = await import(pathToFileURL(join(dir, 'js', 'model', 'ledger.js')).href);
    const detect = await import(pathToFileURL(join(dir, 'js', 'model', 'detect.js')).href);
    return { flows, ledger, detect, dir };
  } catch {
    if (dir) rmSync(dir, { recursive: true, force: true });
    t.skip('no git, or a copy without f414276');
    return null;
  }
}

/* ------------------------------------------------------------------ the fuzz */

test('paydays fuzz (PAYDAYS section 8): In and out, the rows, All earned, Windfalls and pay under random records and owner actions', async (t) => {
  const old = await f414276(t);
  if (!old) return;
  const started = Date.now();
  const count = { actions: 0, checks: 0, payEqual: 0, payChanged: 0, endedByB3: 0, i5Rows: 0, i5Stream: 0, moves: 0, crossings: 0, elsewhere: 0,
    varying: 0, rounds: 0, devicesCompared: 0, undos: 0, locks: 0, beyond: 0, oneFilingKept: 0, adds: 0, leftOut: 0, odd: 0, detectSame: 0,
    replaced: 0, windBeyond: 0, earnedDash: 0, ruleMoved: 0, money: 0, ruled: 0, newPay: 0, splitPay: 0, detectStreams: 0, detectRuled: 0, rowsNewPay: 0, movedMoney: 0 };
  const fail = (msg, ctx) => assert.fail(msg + ' — ' + JSON.stringify(ctx));
  try {
    for (const seed of SEEDS) {
      const draw = rng(seed);
      const spec = round10(specOf(draw), rng(seed * 31 + 7));
      if (spec.catchAlls.some((c) => c.vary)) count.varying++;
      if (spec.payrolls.some((p) => p.swap || p.hours)) count.replaced++;
      // detection with nothing filed, against f414276's own on the same record: the same streams, and every stream whose
      // deposits the rule reads as paydays, every one, alike (detect.js is f414276's but the pay fix's one condition,
      // which nothing filed never meets, and the payday rule: a stream holding a deposit it reads as money is fitted on
      // its paydays, which is the fix)
      {
        const mine = recordOf(spec, spec.depth);
        const theirs = recordOf(spec, spec.depth, old.detect.refresh);
        const lineOf = (x) => [x.name, x.accountId, x.cadence, x.anchor, x.amount, x.accrue, x.active, x.kind].join('|');
        const keyOf = (x) => x.name + '|' + x.accountId;
        if (mine.streams.map(keyOf).sort().join('\n') !== theirs.streams.map(keyOf).sort().join('\n')) fail('detection: f414276\'s streams', { seed, mine: mine.streams.map(keyOf).sort(), f414276: theirs.streams.map(keyOf).sort() });
        const reads = ruleOf(makeLedger(mine, NOW));
        const was = new Map(theirs.streams.map((x) => [keyOf(x), lineOf(x)]));
        let ruled = 0;
        for (const stream of mine.streams) {
          const read = reads.get(stream.id);
          const money = mine.txs.some((tx) => tx.streamId === stream.id && tx.source !== 'manual' && tx.flow === 'in' && tx.kind === 'income' && !tx.matchId && !(read && read.paydays.has(tx.id)));
          if (money) { ruled++; count.detectRuled++; continue; }
          if (lineOf(stream) !== was.get(keyOf(stream))) fail('detection: as f414276\'s with nothing filed, where every deposit is a payday', { seed, mine: lineOf(stream), f414276: was.get(keyOf(stream)) });
          count.detectStreams++;
        }
        if (!ruled) count.detectSame++;
      }
      const a = deviceOf(recordOf(spec, spec.depth), () => NOW);
      const devices = [a];
      const repo = memory();
      if (spec.shallow && spec.depth - spec.shallow >= 150) {
        devices.push(deviceOf(recordOf(spec, spec.depth - spec.shallow), () => NOW + MIN));
        await settle(devices, repo);
      }
      let clock = NOW + 2 * MIN;
      const tick = () => (clock += MIN);
      const sources = [];
      const label = (step, what) => 'seed ' + seed + ' step ' + step + ' (' + what + ')';
      // for about half the records, the owner's first run: every suggestion added (the payroll as Steady pay, the app as
      // By the job, a royalty payer as Back-end), so Steady pay rows hold their pay from the start
      if (draw() < 0.5) {
        for (const offer of suggestions(a.state, NOW).shown) {
          const id = 'n' + (0x3000000000000 + seed * 1000 + 900 + sources.length).toString(16).slice(-13);
          let made = null;
          a.update((st) => { made = acceptOffer(st, offer, tick(), id); }, { undo: 'add' });
          if (made) { sources.push(made); count.adds++; }
        }
      }
      const steps = 10 + Math.floor(draw() * 11);
      for (let step = 0; step < steps; step++) {
        const s = a.state;
        const look = lookOf(s);
        const payBefore = makeLedger(s, NOW).payStreams().map((x) => x.id).sort().join();
        const b3Before = [...notPayKeys(s)].filter((key) => key.includes('|')).sort().join();
        const deposits = s.txs.filter((tx) => tx.flow === 'in' && tx.kind === 'income' && !tx.pending && tx.day >= floorOf(s));
        const pickOf = (list) => list[Math.floor(draw() * list.length)];
        const target = () => {
          const r = draw();
          if (r < 0.12 || !sources.length) {
            const id = 'n' + (0x3000000000000 + seed * 1000 + step * 10 + sources.length).toString(16).slice(-13);
            const kind = pickOf(KINDS);
            a.update((st) => makeInlet(st, { name: 'Source ' + sources.length, kind }, tick(), id), { undo: 'made' });
            sources.push(id);
            return id;
          }
          if (r < 0.2) return WINDFALL;
          return pickOf(sources);
        };
        const r = draw();
        let what = '';
        let moved = null;
        let ownOnly = false;
        const payIds = new Set(makeLedger(s, NOW).payStreams().map((x) => x.id));
        const steadyPay = deposits.filter((tx) => {
          if (tx.streamId == null || tx.source === 'manual' || !payIds.has(tx.streamId)) return false;
          const f = filingOf(look, tx);
          return !!f.to && look.inlets.has(f.to) && look.inlets.get(f.to).kind === 'steady';
        });
        if (r < 0.1 && steadyPay.length) {
          // a paycheck moved on its own out of its Steady pay source (This deposit only), in the period when one is
          const recent = steadyPay.filter((tx) => tx.day >= addDays(TODAY, -29));
          const tx = pickOf(recent.length ? recent : steadyPay);
          const from = filingOf(look, tx).to;
          let to = target();
          if (to === from) to = WINDFALL;
          const pre = JSON.parse(JSON.stringify(a.state));
          what = 'payday out ' + tx.raw + ' ' + tx.day + ' to ' + to;
          ownOnly = true;
          let done = false;
          a.update((st) => { done = fileDeposit(st, tx.id, to, 'one', tick()); }, { undo: 'one' });
          if (done) moved = { tx, pre };
        } else if (r < 0.32) {
          const items = depositQueue(s, NOW).items;
          if (!items.length) continue;
          const one = pickOf(items);
          const to = draw() < 0.12 ? LEAVE : target();
          what = 'queue ' + one.kind + ' to ' + to;
          ownOnly = one.kind === 'one';
          a.update((st) => fileQueueItem(st, one, to, tick()), { undo: 'file' });
        } else if (r < 0.52) {
          if (!deposits.length) continue;
          const tx = pickOf(deposits);
          const to = target();
          const pre = JSON.parse(JSON.stringify(a.state));
          what = 'one ' + tx.raw + ' ' + tx.day + ' to ' + to;
          ownOnly = true;
          let done = false;
          a.update((st) => { done = fileDeposit(st, tx.id, to, 'one', tick()); }, { undo: 'one' });
          if (done) moved = { tx, pre };
        } else if (r < 0.62) {
          if (!deposits.length) continue;
          const tx = pickOf(deposits);
          const to = target();
          what = 'all ' + tx.raw + ' to ' + to;
          a.update((st) => fileDeposit(st, tx.id, to, 'all', tick()), { undo: 'all' });
        } else if (r < 0.7 && sources.length) {
          const id = pickOf(sources);
          const kind = pickOf(KINDS);
          what = 'kind ' + id + ' ' + kind;
          a.update((st) => editInlet(st, id, { kind }, tick()), { undo: 'kind' });
        } else if (r < 0.74 && sources.length) {
          const id = pickOf(sources);
          what = 'remove ' + id;
          a.update((st) => editInlet(st, id, { removed: true }, tick()), { undo: 'removed' });
        } else if (r < 0.8) {
          what = 'undo';
          if (!a.undo()) continue;
          count.undos++;
        } else if (r < 0.84) {
          // an accrue lock set by hand on a stream (every device: corrections travel)
          const stream = pickOf(s.streams.filter((x) => x.mkey));
          if (!stream) continue;
          what = 'lock ' + stream.name;
          for (const d of devices) for (const one of d.state.streams) if (one.mkey === stream.mkey && one.accountId === stream.accountId) { one.locks = [...new Set([...(one.locks || []), 'accrue'])]; one.accrue = true; }
          count.locks++;
        } else if (devices.length > 1) {
          what = 'round';
          await settle(devices, repo);
          count.rounds++;
        } else continue;
        count.actions++;
        const st = a.state;
        const lk = lookOf(st);
        const L = makeLedger(st, NOW);
        const payNow = L.payStreams().map((x) => x.id).sort().join();
        // I7: the streams that are no pay are the oracle's
        const want = [...oracleNotPay(st)].sort();
        const got = [...notPayKeys(st)].sort();
        if (want.join() !== got.join()) fail('I7: notPayKeys', { at: label(step, what), want, got });
        for (const stream of L.payStreams()) {
          const p = payeeKey(stream.mkey);
          const not = want.includes(p) || want.includes(p + '|' + stream.accountId);
          const locked = Array.isArray(stream.locks) && stream.locks.includes('accrue') && stream.accrue;
          if (not && !locked) fail('I7: a stream said not pay is pay', { at: label(step, what), stream: stream.name });
        }
        const b3Now = want.filter((key) => key.includes('|')).sort().join();
        if (b3Now !== b3Before && b3Now.length > b3Before.length) count.endedByB3++;
        // a filing on its own changes pay only through a catch-all key's own deposits ((b)3: the second agreeing one)
        if (ownOnly && payNow !== payBefore) {
          if (b3Now === b3Before) fail('I7: an own filing changed pay', { at: label(step, what) });
        } else if (ownOnly) count.oneFilingKept++;
        for (const days of PERIODS) {
          count.checks++;
          const io = inAndOut(st, NOW, days);
          const o = oracleIO(st, days);
          // I1: the oracle
          if (io.in.cents !== o.cents || io.in.change !== o.change) fail('I1: In and out against the oracle', { at: label(step, what), days, io: [io.in.cents, io.in.change], oracle: [o.cents, o.change] });
          if (o.streams && io.paydays.streams.map((x) => x.id + ' ' + x.now + '/' + x.before).join() !== o.streams.join()) fail('I1: the caption', { at: label(step, what), days });
          // the deposits of pay streams in the period's two windows: the ones the rule reads as money (a bonus, a correction
          // or a refund beside the paychecks: f414276 read each as a payday), and the paydays outside half to twice the
          // stream's usual paycheck (a short paycheck, one with a bonus in it, a slow week: paydays at any amount)
          const ofPay = [...o.now.rows, ...(o.before ? o.before.rows : [])].filter(({ tx, how }) => how === 'bank' && tx.streamId != null && o.order.includes(tx.streamId));
          const money = ofPay.some(({ tx }) => !o.kinds.paid(tx));
          if (money) count.money++;
          if (o.ll && o.ll.some((x) => x.fresh)) count.newPay++;
          if (o.streams && ofPay.some(({ tx }) => {
            const usual = (L.payStreams().find((x) => x.id === tx.streamId) || {}).amount;
            return o.kinds.paid(tx) && usual > 0 && (tx.amount * 2 < usual || tx.amount > 2 * usual);
          })) count.odd++;
          // new pay and the account, as the result carries them: `fresh: true` on a stream new in the period and on no
          // other, `accountId` on the streams of a payer with pay streams in two accounts and on no other
          for (const x of io.paydays.streams) {
            const stream = L.payStreams().find((y) => y.id === x.id);
            const two = L.payStreams().some((y) => y.mkey === stream.mkey && y.accountId !== stream.accountId);
            if (('fresh' in x ? x.fresh : false) !== o.kinds.fresh.has(x.id) || ('fresh' in x && x.fresh !== true)) fail('I1: new pay', { at: label(step, what), days, stream: x });
            if (('accountId' in x) !== two || (two && x.accountId !== stream.accountId)) fail('I1: the account of a split pay', { at: label(step, what), days, stream: x });
            if (x.fresh && (x.left !== 0 || x.before !== 0 || x.extra !== x.now)) fail('I1: new pay leaves nothing out', { at: label(step, what), days, stream: x });
          }
          // I1: f414276 itself, whenever its pay set is this one and the rule leaves the period alone (no deposit of a pay
          // stream read as money in its two windows, no new pay): the whole result, exactly, but for the account a split
          // pay's streams carry
          const oldL = old.ledger.makeLedger(st, NOW);
          const oldPay = oldL.payStreams().map((x) => x.id).sort().join();
          if (oldPay !== payNow) count.payChanged++;
          else if (money || (o.ll && o.ll.some((x) => x.fresh))) count.ruled++;
          else {
            const was = old.flows.inAndOut(st, NOW, days, { ledger: oldL });
            const split = io.paydays.streams.some((x) => 'accountId' in x);
            if (split) count.splitPay++;
            const mine = split ? { ...io, paydays: { ...io.paydays, streams: io.paydays.streams.map(({ accountId, ...rest }) => rest) } } : io;
            if (JSON.stringify(was) !== JSON.stringify(mine)) fail('I1: f414276', { at: label(step, what), days, was: [was.in, was.paydays], now: [io.in, io.paydays] });
            count.payEqual++;
          }
          const sec = moneyInBySource(st, NOW, days, { io });
          // I2
          const rowsCents = sec.rows.reduce((n, x) => n + x.cents, 0);
          if (rowsCents + sec.unfiled.cents !== sec.earned.cents) fail('I2: rows + Not yet filed = All earned', { at: label(step, what), days });
          if (sec.earned.cents + sec.windfalls.cents !== io.in.cents) fail('I2: All earned + Windfalls = Money in', { at: label(step, what), days });
          const shares = [...sec.rows.map((x) => x.share), sec.unfiled.share].filter((x) => x != null).reduce((n, x) => n + x, 0);
          if (sec.earned.cents > 0 && Math.abs(shares - 1) > 1e-9) fail('I3: the shares make the whole', { at: label(step, what), days, shares });
          // I4
          if (io.in.change != null && sec.earned.change != null && sec.earned.change + sec.windfalls.change !== inAndOut(st, NOW, days).in.change) fail('I4', { at: label(step, what), days });
          if (!o.w.comparable) continue;
          // I5: each Steady pay row, and the beyond-the-queue rule for Steady pay and By the job
          const an = attribute(lk, o.now.rows);
          const ab = attribute(lk, o.before.rows);
          const beyond = o.w.prevFrom < queueFrom(o.L.today, floorOf(st));
          // Windfalls' change (round 10): its money's change less a rule's pay deposits' like with like; beyond the queue
          // its deposits filed one at a time left out of both windows, as a Steady pay or By the job row's are.
          // Round 11: the like with like of a rule's pay streams reads all their deposits, wherever filed; beyond the queue,
          // with deposits filed to Windfalls one at a time in either window, All earned has no change and Windfalls "—" when
          // nothing else is left (D6)
          {
            const wk = (rows) => (beyond ? rows.filter((one) => one.filing.how !== 'deposit') : rows);
            const ruleIds = new Set([...an.windfalls.rows, ...ab.windfalls.rows].filter((one) => one.filing.how === 'rule' && one.how === 'bank' && one.tx.streamId != null && o.order.includes(one.tx.streamId)).map((one) => one.tx.streamId));
            const ofRule = (rows) => rows.filter(({ tx, how }) => how === 'bank' && ruleIds.has(tx.streamId));
            if ([...o.now.rows, ...o.before.rows].some((one) => one.how === 'bank' && ruleIds.has(one.tx.streamId) && filingOf(lk, one.tx).how !== 'rule')) count.ruleMoved++;
            const oneByOne = beyond && [...an.windfalls.rows, ...ab.windfalls.rows].some((one) => one.filing.how === 'deposit');
            const nothing = oneByOne && !wk(an.windfalls.rows).length && !wk(ab.windfalls.rows).length;
            const wantW = nothing ? null : sum(wk(an.windfalls.rows)) - sum(wk(ab.windfalls.rows))
              - likeWithLike(ofRule(o.now.rows), ofRule(o.before.rows), o.order, o.kinds).reduce((n, one) => n + one.left, 0);
            if (sec.windfalls.change !== wantW || !!sec.windfalls.oneAtATime !== nothing) fail('Windfalls\' change', { at: label(step, what), days, got: sec.windfalls.change, want: wantW });
            if (oneByOne) {
              count.windBeyond++;
              if (sec.earned.change !== null || !sec.earned.oneAtATime) fail('D6: All earned beyond the queue, Windfalls filed one at a time', { at: label(step, what), days, got: sec.earned.change });
              count.earnedDash++;
            } else if (io.in.change != null && sec.earned.change !== io.in.change - sec.windfalls.change) fail('All earned = In and out less Windfalls', { at: label(step, what), days });
          }
          for (const x of sec.rows) {
            if (x.kind !== 'steady' && x.kind !== 'job') continue;
            const keep = (rows) => (beyond ? rows.filter((one) => one.filing.how !== 'deposit') : rows);
            const all = { now: (an.sources.get(x.id) || { rows: [] }).rows, before: (ab.sources.get(x.id) || { rows: [] }).rows };
            const hn = keep(all.now);
            const hb = keep(all.before);
            if (beyond && !hn.length && !hb.length && all.now.length + all.before.length > 0) {
              count.beyond++;
              if (x.change !== null || !x.oneAtATime) fail('beyond the queue: "—"', { at: label(step, what), days, row: x.name });
              continue;
            }
            // beyond the queue, a row that compares what is left counts the deposits it left out, for its caption
            const leftOut = beyond ? all.now.length - hn.length + all.before.length - hb.length : 0;
            if (x.leftOneAtATime !== leftOut) fail('beyond the queue: what a row left out', { at: label(step, what), days, row: x.name, got: x.leftOneAtATime, want: leftOut });
            if (leftOut) count.leftOut++;
            const ll = x.kind === 'steady' ? likeWithLike(hn, hb, o.order, o.kinds) : [];
            const want5 = sum(hn) - sum(hb) - ll.reduce((n, one) => n + one.left, 0);
            if (x.change !== want5) fail('I5: a row\'s change', { at: label(step, what), days, row: x.name, kind: x.kind, got: x.change, want: want5 });
            if (x.kind === 'steady') {
              count.i5Rows++;
              // the row's own counts: the paydays it compares, and those of its new pay apart (none left out)
              const counts = (list) => [list.reduce((n, one) => n + one.now, 0), list.reduce((n, one) => n + one.before, 0)];
              const [nowN, beforeN] = counts(ll.filter((one) => !one.fresh));
              const freshN = counts(ll.filter((one) => one.fresh))[0];
              const got = x.paydays ? [x.paydays.now, x.paydays.before, x.paydays.fresh] : [0, 0, 0];
              if (got.join() !== [nowN, beforeN, freshN].join()) fail('I5: a row\'s paydays', { at: label(step, what), days, row: x.name, got, want: [nowN, beforeN, freshN] });
              if (freshN) count.rowsNewPay++;
            }
            // a row holding exactly one pay stream's bank deposits, all of them, and nothing else: In and out's figure
            if (x.kind === 'steady' && !beyond) {
              const ids = new Set([...hn, ...hb].map((one) => one.tx.streamId));
              const id = [...ids][0];
              const of = (rows) => rows.filter((one) => one.how === 'bank' && one.tx.streamId === id);
              if (ids.size === 1 && id != null && o.order.includes(id) && [...hn, ...hb].every((one) => one.how === 'bank')
                && of(o.now.rows).length === hn.length && of(o.before.rows).length === hb.length) {
                const one = io.paydays.streams.find((z) => z.id === id);
                const money = sum(of(o.now.rows)) - sum(of(o.before.rows));
                if (x.change !== money - (one ? one.left : 0)) fail('I5: one stream\'s row reads In and out', { at: label(step, what), days });
                count.i5Stream++;
              }
            }
          }
        }
        // I6: a deposit moved on its own, the pay set unchanged (30 and 90 days; the year beyond the queue reads apart)
        if (moved && payNow === payBefore) checkMove(moved, st, count, label(step, what), fail);
        // devices of one floor read alike after a round, when their detection agrees
        if (what === 'round') {
          for (const days of PERIODS) {
            const read = (d) => {
              const io = inAndOut(d.state, NOW + 3 * MIN, days);
              const sec = moneyInBySource(d.state, NOW + 3 * MIN, days, { io });
              return { pay: makeLedger(d.state, NOW + 3 * MIN).payStreams().map((x) => x.name + '|' + x.accountId).sort(), in: [io.in.cents, io.in.change],
                caption: io.paydays.streams.map((x) => x.name + ' ' + x.now + '/' + x.before), rows: sec.rows.map((x) => x.id + ' ' + x.cents + ' ' + x.change), earned: [sec.earned.cents, sec.earned.change] };
            };
            const ra = read(devices[0]);
            const rb = read(devices[1]);
            if (ra.pay.join() !== rb.pay.join()) continue;
            count.devicesCompared++;
            assert.deepEqual(rb, ra, label(step, what) + ': two devices at ' + days + ' days');
          }
        }
      }
    }
  } finally {
    rmSync(old.dir, { recursive: true, force: true });
  }
  const ms = Date.now() - started;
  t.diagnostic(JSON.stringify({ ...count, ms }));
  // what the fuzz must keep reaching
  assert.ok(count.actions >= 150, 'actions: ' + count.actions);
  assert.ok(count.payEqual >= 100, 'periods compared with f414276 itself: ' + count.payEqual);
  assert.ok(count.payChanged >= 10, 'periods with a pay set the owner changed: ' + count.payChanged);
  assert.ok(count.endedByB3 >= 3, 'streams ended by a catch-all\'s own deposits: ' + count.endedByB3);
  assert.ok(count.i5Rows >= 100, 'Steady pay rows read by the oracle: ' + count.i5Rows);
  assert.ok(count.moves >= 30 && count.crossings >= 8, 'deposits moved, and across Windfalls: ' + count.moves + ', ' + count.crossings);
  assert.ok(count.varying >= 3, 'records with a varying catch-all stream: ' + count.varying);
  assert.ok(count.odd >= 50, 'periods holding a payday outside half to twice its stream\'s usual paycheck: ' + count.odd);
  assert.ok(count.money >= 100 && count.ruled >= 40, 'periods holding a deposit of a pay stream that the rule reads as money, and those of them on f414276\'s pay set: ' + count.money + ', ' + count.ruled);
  assert.ok(count.newPay >= 5 && count.rowsNewPay >= 3, 'periods with new pay, and Steady pay rows holding some: ' + count.newPay + ', ' + count.rowsNewPay);
  assert.ok(count.splitPay >= 10, 'periods compared with f414276 itself that hold a split pay (its streams carry the account): ' + count.splitPay);
  assert.ok(count.movedMoney >= 1, 'deposits of a pay stream read as money, moved on their own: ' + count.movedMoney);
  assert.ok(count.replaced >= 8, 'records with payrolls replaced or by the hour: ' + count.replaced);
  assert.ok(count.detectSame >= 10 && count.detectStreams >= 100 && count.detectRuled >= 5, 'records whose every stream is detected as f414276 detects it, streams compared, and streams holding a deposit read as money: '
    + count.detectSame + ', ' + count.detectStreams + ', ' + count.detectRuled);
  assert.ok(count.rounds >= 3 && count.devicesCompared >= 3, 'rounds and devices compared: ' + count.rounds + ', ' + count.devicesCompared);
  assert.ok(count.beyond >= 3, 'rows beyond the queue read "—": ' + count.beyond);
  assert.ok(count.windBeyond >= 3 && count.earnedDash >= 3, 'Windfalls beyond the queue, with deposits filed to it one at a time (rounds 10, 11): ' + count.windBeyond);
  assert.ok(count.ruleMoved >= 3, 'periods with a rule\'s pay deposit filed away from Windfalls (round 11): ' + count.ruleMoved);
  assert.ok(count.leftOut >= 3, 'rows beyond the queue that compare what is left: ' + count.leftOut);
  assert.ok(count.elsewhere >= 8, 'paydays moved out of a Steady pay row: ' + count.elsewhere);
  assert.ok(count.undos >= 10 && count.locks >= 5, 'Undos and locks: ' + count.undos + ', ' + count.locks);
  assert.ok(count.i5Stream >= 15, 'rows of one stream read as In and out: ' + count.i5Stream);
  assert.ok(count.adds >= 10, 'suggestions added on a first run: ' + count.adds);
  // about 20 s on a Mac; the bound leaves room for a busy machine running the suite's files side by side
  assert.ok(ms < 60000, 'time: ' + ms + ' ms');
});

/**
 * I6 for one deposit moved on its own (This deposit only), the pay set unchanged: the section before the move (`pre`)
 * against after, at 30 and 90 days.
 */
function checkMove(moved, after, count, at, fail) {
  const before = moved.pre;
  const tx = moved.tx;
  const cents = Math.round(tx.amount);
  const was = filingOf(lookOf(before), before.txs.find((x) => x.id === tx.id));
  const wasTo = was.to;
  const nowTo = filingOf(lookOf(after), after.txs.find((x) => x.id === tx.id)).to;
  if (wasTo === nowTo) return;
  const L = makeLedger(after, NOW);
  const linked = tx.streamId != null && L.payStreams().some((x) => x.id === tx.streamId);
  // the rule's reading, which no filing changes: a deposit of a pay stream is one of its paydays, or money
  const reads = ruleOf(L);
  const paid = (x) => { const read = reads.get(x.streamId); return !!read && read.paydays.has(x.id); };
  const payday = linked && paid(tx);
  if (linked && !payday) count.movedMoney++;
  for (const days of [30, 90]) {
    const A = moneyInBySource(before, NOW, days);
    const B = moneyInBySource(after, NOW, days);
    if (!A.window.comparable) continue;
    const w = A.window;
    const sign = tx.day >= w.from && tx.day <= w.to ? 1 : tx.day >= w.prevFrom && tx.day <= w.prevTo ? -1 : 0;
    if (!sign) continue;
    count.moves++;
    const rowOf = (sec, id) => sec.rows.find((x) => x.id === id);
    const earnedSide = (to) => to !== WINDFALL;
    // All earned and Windfalls move by its cents when an owner-filed deposit crosses between them, and stay when it does
    // not (a payday a built-in rule files to Windfalls is compared payday for payday there, as In and out compares it)
    if (linked && was.how === 'rule') continue;
    if (earnedSide(wasTo) !== earnedSide(nowTo)) {
      count.crossings++;
      const d = earnedSide(nowTo) ? 1 : -1;
      if (B.earned.change - A.earned.change !== d * sign * cents) fail('I6: All earned across Windfalls', { at, days, by: B.earned.change - A.earned.change, want: d * sign * cents });
      if (B.windfalls.change - A.windfalls.change !== -d * sign * cents) fail('I6: Windfalls across', { at, days });
    } else if (B.earned.change !== A.earned.change || B.windfalls.change !== A.windfalls.change) fail('I6: All earned and Windfalls stay', { at, days });
    if (payday) {
      // a payday (a day with a payday deposit of a pay stream, the rule's) moved out of a Steady pay row in the period
      // counts once more in its other rows, while the row still holds a payday of its stream in either window (else the
      // stream is no longer one of the row's), unless its day stays a payday of the row or was one in another row already
      const was = rowOf(A, wasTo);
      const now = rowOf(B, wasTo);
      const look = lookOf(after);
      const lookBefore = lookOf(before);
      const ofStream = (st, lk, x) => x.id !== tx.id && x.streamId === tx.streamId && x.source !== 'manual' && !x.pending && x.flow === 'in' && x.kind === 'income' && paid(x);
      const holds = after.txs.some((x) => ofStream(after, look, x) && x.day >= w.prevFrom && x.day <= w.to && filingOf(look, x).to === wasTo);
      if (holds && was && now && was.kind === 'steady' && sign === 1) {
        const by = ((now.paydays && now.paydays.elsewhere) || 0) - ((was.paydays && was.paydays.elsewhere) || 0);
        const sameDay = before.txs.some((x) => ofStream(before, lookBefore, x) && x.day === tx.day);
        const want = sameDay ? by : 1;
        if (!sameDay) count.elsewhere++;
        if (by !== want) fail('I6: elsewhere', { at, days, by, want });
      }
      continue;
    }
    // a deposit linked to no pay stream, or one of a pay stream that the rule reads as money (a bonus, a correction): the
    // two rows that compare move by its cents, every other row stays
    for (const x of B.rows) {
      const y = rowOf(A, x.id);
      if (!y || x.change == null || y.change == null) continue;
      const d = x.id === nowTo ? sign * cents : x.id === wasTo ? -sign * cents : 0;
      if (x.change - y.change !== d) fail('I6: a row moved by other than the deposit', { at, days, row: x.name, by: x.change - y.change, want: d });
    }
  }
}

/* ------------------------------------------------------------------ step 3b: the property fuzz */

/**
 * PAYDAYS-3B sections 3 and 9. The generator, the labels, the oracle and the invariants are tests/helpers/paydays-gen.mjs,
 * written apart from the rule (it imports nothing from js/); the app is reached through the adapter at the top of this
 * file. Three seed sets, two floors 120 days apart, the eventful days of the last 60.
 */
const SETS_3B = [1, 1001, 5001];
const RECORDS_3B = 32;
// The named readings are rare, so these weekly and every-14-days seeds are read too: on each the reference prototype
// reads test N2's stand-in (85, 130, 192, 1244), O1's stand-in (5129, 5230), a holiday wait (222, 1040, 1106) or a
// wait to the slot's end (168, 1063), and nothing against its label otherwise. And four the rule once read wrong or the
// oracle did not name: weekly paychecks moved in their slots, read as every 14 days (236, 247), and two deposits in one
// slot that may trade places (172: after a raise, an extra near the old paycheck; 1226: an extra on the usual day, the
// paycheck on a day it had landed on once in 13; 77117: such a slot among the first 13 paydays, which later ones settle).
const NAMED_3B = [85, 130, 192, 1244, 5129, 5230, 222, 1040, 1106, 168, 1063, 236, 247, 172, 1226, 77117];
const recordsOf = (first, keep) => Array.from({ length: RECORDS_3B }, (_, k) => gen.recordOf(first + k)).filter(keep);
const fixedStep = (rec) => rec.step !== null;

test('step 3b fuzz: the generator reaches every shape section 9 names (labels by construction)', () => {
  const count = { records: 0, plain: 0, weekly: 0, biweekly: 0, semimonthly: 0, monthly: 0, hourly: 0, split: 0, twoPart: 0, newStreams: 0, paychecks: 0,
    extras: 0, between: 0, before: 0, onPayday: 0, holiday: 0, odd: 0, weekend: 0, p9: 0 };
  for (const first of SETS_3B) {
    for (const rec of recordsOf(first, () => true)) {
      count.records++;
      count[rec.cadence]++;
      if (rec.plain) count.plain++;
      if (rec.hourly) count.hourly++;
      if (rec.split) count.split++;
      if (rec.parts) count.twoPart++;
      if (rec.lateStart) count.newStreams++;
      // the same seed draws the same record, and its deposits come sorted by day then id
      assert.deepEqual(gen.recordOf(rec.seed), rec, 'seed ' + rec.seed + ': the record is drawn the same twice');
      assert.deepEqual(rec.deposits.map((d) => d.id), [...rec.deposits].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id < b.id ? -1 : 1)).map((d) => d.id));
      for (const d of rec.deposits) {
        assert.ok(d.day >= rec.floors[0] && d.day <= rec.today && Number.isInteger(d.cents) && d.cents > 0, 'seed ' + rec.seed + ': a deposit on record, in cents');
        if (d.label === 'paycheck') {
          count.paychecks++;
          if (d.early) count.holiday++;
          if (d.odd) count.odd++;
          if (d.moved) count.weekend++;
        } else {
          count.extras++;
          const next = rec.periods[d.period];
          if (d.role === 'bonus-on-payday') count.onPayday++;
          else if (next && d.n >= next.first - gen.SLOT_DAYS && d.n < next.pay) count.before++;
          else count.between++;
        }
      }
      const newest = rec.deposits.filter((d) => d.account === 'chk').slice(-13).filter((d) => d.label === 'extra').length;
      if (!rec.hourly && newest >= 2 && newest <= 3) count.p9++;
      // a plain record has nothing but paychecks, one a payday, in one account
      if (rec.plain) assert.ok(rec.deposits.every((d) => d.label === 'paycheck' && !d.early && !d.odd && d.account === 'chk'), 'seed ' + rec.seed + ': plain');
    }
  }
  const floors = { plain: 30, weekly: 12, biweekly: 30, semimonthly: 12, monthly: 12, hourly: 15, split: 4, twoPart: 4, newStreams: 4, paychecks: 3000,
    extras: 200, between: 100, before: 50, onPayday: 15, holiday: 30, odd: 20, weekend: 150, p9: 4 };
  for (const [key, floor] of Object.entries(floors)) assert.ok(count[key] >= floor, 'the generator reaches ' + key + ': ' + count[key] + ' of at least ' + floor + ' — ' + JSON.stringify(count));
});

test('step 3b fuzz: the oracle bites (f414276\'s every-linked-deposit reading fails P2 on these records)', () => {
  const counts = gen.newCounts();
  const fails = [];
  for (const rec of recordsOf(SETS_3B[0], (r) => fixedStep(r) && !r.plain).slice(0, 6)) fails.push(...gen.checkRecord(rec, appRead({ ...APP, rule: false }), counts, { days: gen.eventful, fresh: true }));
  assert.ok(counts.reads > 100 && counts.extras >= 5, 'records with extras were read: ' + JSON.stringify(counts));
  assert.ok(fails.some((f) => f.startsWith('P2')), 'an extra between paychecks read as a payday is caught');
});

/**
 * Section 3's invariants on the app, for the records `keep` picks of the three seed sets and the records of `seeds`;
 * the count floors are section 9's. `days`: the read days of the last 60 (the eventful ones; null for every day).
 */
function fuzz3b(t, old, keep, floors, seeds = [], days = gen.eventful) {
  const counts = gen.newCounts();
  const fails = [];
  const theirs = old ? appRead({ detect: old.detect, ledger: old.ledger, flows: old.flows, rule: false }) : null;
  // P5: the next payday f414276's own code reads for the same paydays (a record of the paychecks alone)
  const nextOf = theirs ? (paychecks, ctx) => { const o = theirs(paychecks, ctx); return o.steady ? o.nextPayday : undefined; } : undefined;
  const records = [...SETS_3B.flatMap((first) => recordsOf(first, keep)), ...seeds.map((seed) => gen.recordOf(seed))];
  for (const rec of records) fails.push(...gen.checkRecord(rec, appRead(APP), counts, { days, fresh: true, nextOf }));
  t.diagnostic('step 3b fuzz counts: ' + JSON.stringify(counts));
  assert.equal(fails.length, 0, fails.length + ' failures; the first: ' + fails.slice(0, 5).join(' ;; ') + ' — ' + JSON.stringify(counts));
  for (const [key, floor] of Object.entries(floors)) assert.ok(counts[key] >= floor, 'the fuzz reaches ' + key + ': ' + counts[key] + ' of at least ' + floor + ' — ' + JSON.stringify(counts));
}

test('step 3b fuzz (PAYDAYS-3B section 3): P1 to P8 on weekly and every-14-days payers, three seed sets, two floors', async (t) => {
  const old = await f414276(t);
  if (!old) return;
  try {
    // the shapes the records hold (whatever a reader makes of them), then the checks made
    fuzz3b(t, old, fixedStep, { records: 45, plain: 12, paychecks: 2000, extras: 120, extrasBetween: 70, extrasBefore: 40, extrasOnPayday: 10,
      holidayPaychecks: 15, holidayAtOnce: 8, holidayMayWait: 4, twoOddShapes: 10, twoPart: 3, splitRecords: 2, newStreams: 3, p9Shapes: 250,
      reads: 2500, payKept: 1200, payInParts: 200, payOwnMisfit: 50, clockLast: 1200, clockNext: 1200, prefixChecks: 1500, depthChecks: 1000, depthKinds: 12000, depthClock: 600,
      beforeFloor: 45, ioChecks: 3000,
      // the named readings (section 3: counted): the two stand-ins and the waits, each reached at least once
      standInLanding: 1, standInUsual: 1, holidayWaits: 1, slotWaits: 1 }, NAMED_3B);
  } finally { rmSync(old.dir, { recursive: true, force: true }); }
});

// The calendar half on the three seed sets.
test('step 3b fuzz (PAYDAYS-3B section 3): P1 to P8 on twice-a-month and monthly payers (calendar weekend days), three seed sets, two floors', async (t) => {
  const old = await f414276(t);
  if (!old) return;
  try {
    fuzz3b(t, old, (rec) => !fixedStep(rec), { records: 25, plain: 10, paychecks: 600, extras: 40, calendarWeekend: 150, calendarMayWait: 40, reads: 800,
      payKept: 400, clockLast: 500, clockNext: 500, prefixChecks: 600, depthChecks: 400, depthKinds: 1500, depthClock: 200, beforeFloor: 25, ioChecks: 1200 });
  } finally { rmSync(old.dir, { recursive: true, force: true }); }
});

// The calendar records the rule once read against their labels; the three seed sets are too few to reach them (they are
// from 300 records a set), so they are read here on every day of the last 60: a schedule read a day off, so that a
// deposit 3 or 4 days from payday in an old period changed kind as later deposits arrived (91, 112, 177, 246, 1033, 5226);
// twice a month read as monthly (1075, 5039), or as every 14 days after an extra split a gap (291); a salary paid the day
// before with one holiday paycheck, no pay for a month (5210); a new monthly job with as many extras as paychecks, read
// with an extra as its payday (5137: no pay on those days now, as on f414276); an extra of a twice-a-month pay read as the
// payday of its period (30243, 40027); an hourly pay by the month whose first shared slots later paydays settle (77385).
// Known limits, left out and never allowed for: seed 206 (twice a month on the 15th and the last day: the 14th and the
// last day gather as many of its newest 26 days, and an extra 3 days before the 16th is that period's payday, its paycheck
// money, on 58 of the 60 days); seed 7 on one day, 2026-10-13, which is not among the eventful days the first test reads
// (a weekly paycheck 2 days early and under a third of the usual one waits as money to the end of its slot, and on the
// last day of the wait more than 1.6 periods have passed since the payday before it: no pay for that day).
const NAMED_CALENDAR_3B = [91, 112, 177, 246, 291, 1033, 1075, 5039, 5137, 5210, 5226, 30243, 40027, 77385];
test('step 3b fuzz (PAYDAYS-3B section 3): P1 to P8 on the calendar records named for what they reach, on every day of the last 60', async (t) => {
  const old = await f414276(t);
  if (!old) return;
  try {
    fuzz3b(t, old, () => false, { records: NAMED_CALENDAR_3B.length, reads: 1200, payKept: 700, payOwnMisfit: 20, clockLast: 900, clockNext: 900, depthKinds: 2000 }, NAMED_CALENDAR_3B, null);
  } finally { rmSync(old.dir, { recursive: true, force: true }); }
});

test('step 3b fuzz: a payer that deposits often on no rhythm is no pay: at most 1 reading in 30 finds one, and none in payouts every weekday or on 3 days in 7', () => {
  // the search for a cadence is given whatever a payer deposits: without a bound on what it may leave as money it found a
  // pay in nearly every reading of these (f414276's fit on every deposit day finds one in none)
  const count = { reads: 0, pay: 0 };
  const some = (r) => 8000 + Math.floor(r() * 22000);
  const wide = (r) => Math.round(2000 * Math.pow(100, r())); // $20 to $2,000
  const weekday = (day) => ![0, 6].includes(new Date(day + 'T12:00:00Z').getUTCDay());
  for (const [name, often, cents, keep, most] of [
    ['every weekday', 1, some, weekday, 0], ['every weekday, any size', 1, wide, weekday, 0], ['3 days in 7', 3 / 7, some, null, 0],
    ['2 days in 7', 2 / 7, some, null, 1 / 30], ['2 days in 7, one price', 2 / 7, () => 9500, null, 1 / 30], ['1 day in 5, any size', 1 / 5, wide, null, 1 / 30], ['1 day in 10', 1 / 10, some, null, 1 / 30]]) {
    let reads = 0;
    let pay = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const draw = rng(seed * 7919 + 13);
      const rows = [];
      for (let k = 0; k < 420; k++) {
        const day = addDays(TODAY, -k);
        if ((!keep || keep(day)) && draw() < often) rows.push({ id: 't' + k, day, amount: cents(draw) });
      }
      for (const back of [0, 1, 3, 8, 21]) {
        reads++;
        if (readStream(rows, { floor: addDays(TODAY, -420), today: addDays(TODAY, -back) }).fit) pay++;
      }
    }
    assert.ok(pay <= most * reads, name + ': ' + pay + ' of ' + reads + ' readings find a pay');
    count.reads += reads;
    count.pay += pay;
  }
  assert.equal(count.reads, 1400);
});

test('step 3b fuzz, I1: a plain record reads every deposit as a payday and deep-equals f414276 (its own code, and its own detection)', async (t) => {
  const old = await f414276(t);
  if (!old) return;
  const count = { records: 0, reads: 0, calendar: 0, weekend: 0, twoFloors: 0, io: 0 };
  const streamsOf = (st) => st.streams.map((x) => [x.name, x.accountId, x.cadence, x.anchor, x.amount, x.accrue, x.active, x.kind].join('|')).sort();
  // the clock less the later paydays the glance file lists (3.12), which came after those builds (glance.test.js has them)
  const clockThen = (L) => { const { laterPaydays, ...clock } = L.clock(); return clock; };
  const live = (L) => JSON.stringify([clockThen(L), L.edge()]);
  try {
    for (const first of SETS_3B) {
      for (const rec of recordsOf(first, (r) => r.plain && !r.parts)) {
        count.records++;
        if (!rec.step) count.calendar++;
        if (rec.deposits.some((d) => d.moved)) count.weekend++;
        const T = gen.num(rec.today);
        for (const [fi, shift] of [[0, 0], [0, -3], [0, -9], [1, 0]]) {
          const ctx = { today: gen.ymd(T + shift), floor: rec.floors[fi] };
          const vis = gen.bare(gen.visibleOn(rec, ctx.floor, ctx.today));
          if (new Set(vis.map((d) => d.day)).size < 3) continue;
          count.reads++;
          if (fi) count.twoFloors++;
          const at3b = { seed: rec.seed, cadence: rec.cadence, habit: rec.habit, ...ctx };
          const { s, nowMs } = recordFor(vis, ctx, refresh);
          const L = makeLedger(s, nowMs);
          // every linked deposit is a payday
          const reads = ruleOf(L);
          for (const d of vis) {
            const tx = s.txs.find((x) => x.id === d.id);
            assert.ok(tx.streamId != null && reads.get(tx.streamId) && reads.get(tx.streamId).paydays.has(d.id), 'I1: a paycheck of a plain record is a payday — ' + JSON.stringify({ ...at3b, id: d.id, day: d.day }));
          }
          // f414276's own code on the same record, then on a copy its own detection read (r10-logic-a-io-own's way)
          const copy = recordFor(vis, ctx, old.detect.refresh).s;
          assert.deepEqual(streamsOf(s), streamsOf(copy), 'I1: detection\'s streams are f414276\'s — ' + JSON.stringify(at3b));
          for (const [name, theirs] of [['its own code', s], ['its own detection', copy]]) {
            const L0 = old.ledger.makeLedger(theirs, nowMs);
            assert.equal(L.payStreams().length, L0.payStreams().length, 'I1: as many pay streams as f414276 reads (' + name + ') — ' + JSON.stringify(at3b));
            for (const days of PERIODS) {
              // the same detected record: the whole result; the copy has its own stream ids, so the figures
              const mine = inAndOut(s, nowMs, days, { ledger: L });
              const was = old.flows.inAndOut(theirs, nowMs, days, { ledger: L0 });
              const strip = (r) => (theirs === s ? r : { ...r, paydays: { ...r.paydays, streams: r.paydays.streams.map((x) => ({ ...x, id: null })) } });
              assert.deepEqual(JSON.parse(JSON.stringify(strip(mine))), JSON.parse(JSON.stringify(strip(was))), 'I1: In and out is f414276\'s (' + name + ', ' + days + ' days) — ' + JSON.stringify(at3b));
              count.io++;
            }
            if (theirs === s) assert.equal(live(L), live(L0), 'I1: the clock and the live number are f414276\'s (' + name + ') — ' + JSON.stringify(at3b));
            else assert.equal(JSON.stringify(clockThen(L)), JSON.stringify(clockThen(L0)), 'I1: the clock is f414276\'s (' + name + ') — ' + JSON.stringify(at3b));
          }
        }
      }
    }
  } finally { rmSync(old.dir, { recursive: true, force: true }); }
  t.diagnostic('step 3b I1 counts: ' + JSON.stringify(count));
  const floors = { records: 25, reads: 100, calendar: 8, weekend: 6, twoFloors: 25, io: 600 };
  for (const [key, floor] of Object.entries(floors)) assert.ok(count[key] >= floor, 'I1 reaches ' + key + ': ' + count[key] + ' of at least ' + floor + ' — ' + JSON.stringify(count));
});
