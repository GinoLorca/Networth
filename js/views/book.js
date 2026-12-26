/**
 * The Book — recurring bills as an opening book: what is committed each month, what is on its way,
 * the renewals being prepared for, every line with its verdict, and the income streams.
 *
 * Sections, in reading order:
 *   totals      committed each month (of which toward debts), a year, a day; by category; by purpose; verdicts
 *   upcoming    the next 30 days, with a rule in the margin on what falls before the next payday
 *   payday      what the Book draws from cash and puts on a card before payday, against cash on hand
 *   renewals    quarterly and longer charges in the next 120 days, with what has accrued toward each
 *   income      each stream and how it is counted; one passage on what that does to the net-worth figure
 *   the lines   every active entry, by cost a month, with keep · review · cut saved on tap; ended ones collapsed
 *
 * An amount is roman when it is the bank's last charge; italic with the sign when it varies, or when it
 * was entered by hand and no charge of it has arrived yet.
 *
 * Actions: book.verdict (save a verdict on tap), book.open (open an entry or a stream), book.add (a new entry).
 * The entry and stream sheets live in sheet-recurring.js and sheet-stream.js.
 */

import { html, cx, oneLine } from '../ui/dom.js';
import { store } from '../store.js';
import { context, toast } from '../runtime.js';
import { openSheet } from '../router.js';
import { fmt } from '../model/money.js';
import { addDays, diffDays, fmtDate, isYmd, monthOf, relDay } from '../model/dates.js';
import { ACCOUNT_TYPES, CADENCES, STREAM_KINDS, accountLabel, categoryLabel } from '../model/schema.js';
import { annualCost, dailyCost, idleLines, nextOccurrence } from '../model/book.js';
import { emptiedStreams } from '../model/ledger.js';
import { decideLine } from '../model/flowsection.js';
import { nowMs } from '../model/dates.js';
import { moveGlyph, timeTroubleGlyph } from '../ui/glyphs.js';
import { sayHtml } from '../ui/say.js';
import { phrase, say } from '../model/words.js';
import { money, stoppedSince } from './parts.js';
import { stoppedWords } from './sheet-stream.js';

const UPCOMING_DAYS = 30;
const RENEWAL_DAYS = 120;
/** How far ahead the next renewal is looked for when none falls inside the window (a year and a little). */
const RENEWAL_HORIZON_DAYS = 400;
/** The clock looks this far ahead when no payday is known (ARCHITECTURE 4.9). */
const NO_PAYDAY_DAYS = 14;
/** A date further off than this is printed with its year. */
const FAR_DAYS = 180;
const VERDICTS = [['keep', 'Keep'], ['review', 'Review'], ['cut', 'Cut']];

/* ------------------------------------------------------------------ helpers */

function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many || one + 's');
}

/** Whole cents a month, the way the model's totals count it. */
function monthlyCost(rec) {
  return Math.round(annualCost(rec) / 12);
}

/** A coming day: "Jul 1", with its year once it is more than half a year off ("Jun 1, 2027"). */
function comingDay(day, today) {
  return fmtDate(day, diffDays(today, day) > FAR_DAYS ? 'medium' : 'short');
}

function cadenceText(key) {
  return CADENCES[key] ? CADENCES[key].label.toLowerCase() : 'no cadence';
}

/** A figure inside a sentence: roman from the bank, italic with the sign when computed; covered by cover mode. */
/**
 * "No regular deposit from {name} since {date}." for each pay stream that stopped (ledger: lapsedPay); '' when none did. The day
 * is its last payday's, which the lapse is counted from: a later deposit that is no paycheck (a last lump) is still its
 * row's "last deposit".
 */
function lapsedNote(ctx) {
  const lapsed = Array.isArray(ctx.d.position.lapsedPay) ? ctx.d.position.lapsedPay.filter((item) => item && typeof item === 'object') : [];
  return lapsed.map((item) => 'No regular deposit from ' + (item.name || 'a payer') + ' since ' + (isYmd(item.since) ? oneLine(fmtDate(item.since, 'short')) : 'a day not on record') + '.').join(' ');
}

function inFig(cents, est) {
  return est
    ? html`<span class="est" data-fig><span class="approx">≈</span>${fmt(cents)}</span>`
    : html`<span class="bk-roman" data-fig>${fmt(cents)}</span>`;
}

function purposeLabel(ctx, key) {
  const labels = ctx.state.settings.purposes || {};
  return labels[key] || key;
}

function accountName(ctx, id) {
  const account = id == null ? null : ctx.d.account(id);
  return account ? accountLabel(account, ctx.words) : null;
}

/** True when a charge to this account lowers cash: a cash account, or no known account (ARCHITECTURE 4.9). */
function drawsOnCash(ctx, accountId) {
  const account = accountId == null ? null : ctx.d.account(accountId);
  if (!account) return true;
  const type = ACCOUNT_TYPES[account.type];
  return !account.hidden && !!type && type.group === 'cash';
}

/** The latest day a charge of each entry landed: Map<recurringId, day>. */
function lastCharges(state) {
  const last = new Map();
  for (const tx of state.txs) {
    if (!tx.recurringId || tx.kind === 'decline' || tx.matchId) continue;
    const seen = last.get(tx.recurringId);
    if (!seen || tx.day > seen) last.set(tx.recurringId, tx.day);
  }
  return last;
}

/**
 * True when an entry's amount is not a figure the bank reported as it stands: it varies, or it was
 * entered by hand and no charge of it has arrived yet. Such an amount is set in italics with the sign.
 */
function assumed(charged, rec) {
  return !!rec && (!!rec.variable || (rec.source === 'manual' && !charged.has(rec.id)));
}

/** Days on record: the first transaction's day through today, both included (R6); 0 when there is none. */
function historyDays(ctx) {
  const n = ctx.d.historyDays;
  return Number.isFinite(n) ? n : 0;
}

function historyPhrase(ctx) {
  const days = historyDays(ctx);
  return days ? plural(days, 'day') + ' on record' : 'the record so far';
}

/** Everything the screen prints, read once from the context. */
function bookModel(ctx) {
  const state = ctx.state;
  const today = ctx.today;
  const byId = new Map(state.recurring.map((rec) => [rec.id, rec]));
  const charged = lastCharges(state);
  const active = state.recurring
    .filter((rec) => rec.active)
    .map((rec) => ({ rec, perMonth: monthlyCost(rec) }))
    .sort((a, b) => b.perMonth - a.perMonth || (a.rec.name < b.rec.name ? -1 : 1));
  const inactive = state.recurring.filter((rec) => !rec.active);

  // An occurrence whose charge has already landed is not on its way any more.
  const upcoming = ctx.d.upcoming(UPCOMING_DAYS)
    .filter((row) => (byId.get(row.id) || {}).byHand || !(charged.get(row.id) >= row.day))
    .map((row) => {
      const rec = byId.get(row.id) || null;
      // every amount still to come has not posted, fixed-price or not: an estimate (R4a)
      return { ...row, rec, est: true, cash: drawsOnCash(ctx, row.accountId) };
    });

  const clock = ctx.d.clock;
  // while pay is awaited the clock's payday is today, which no line calls the next payday (R1c)
  const payday = clock.payAwaited ? null : clock.nextPayday;
  const debts = active.filter(({ rec }) => rec.toAccountId != null);
  const idle = idleLines(state, today);
  return {
    today, byId, charged, active, inactive, upcoming, clock, payday,
    totals: ctx.d.bookTotals,
    // the lines of each verdict, and why the totals leave one of them out (idleLines; null: it is counted)
    marks: Object.fromEntries(['review', 'cut'].map((verdict) => [verdict, active.filter(({ rec }) => rec.verdict === verdict).map(({ rec }) => idle(rec))])),
    debtPerMonth: debts.reduce((n, item) => n + item.perMonth, 0),
    debtCount: debts.length,
    // the owner's typed Book lines (tagged 'Entered by you'); the payments they send have their own lines (E9 F3)
    byHand: active.filter(({ rec }) => rec.source === 'manual' && !rec.byHand && !charged.has(rec.id)).length,
    pay: payRowsOf(ctx),
    sent: active.filter(({ rec }) => rec.byHand).length,
  };
}

/** The checklist's rows (derive: byHand) of each payment the owner sends: Map<entry id, rows oldest first>. */
function payRowsOf(ctx) {
  const bh = ctx.d.byHand;
  const map = new Map();
  for (const row of bh && Array.isArray(bh.rows) ? bh.rows : []) {
    if (!row || !row.entry) continue;
    if (!map.has(row.entry.id)) map.set(row.entry.id, []);
    map.get(row.entry.id).push(row);
  }
  return map;
}

const PAY_PAID = { bank: true, pending: true, hand: true };

/** Where this month's payment of a line the owner sends stands, in words with a date; '' when the month has none. */
function payWords(m, rec) {
  const rows = m.pay.get(rec.id) || [];
  const ym = monthOf(m.today);
  // an earlier month still unpaid speaks first: it is the oldest thing owed
  const row = rows.find((one) => one.status === 'overdue') || rows.find((one) => monthOf(one.day) === ym) || null;
  if (!row) return '';
  const short = (day) => (isYmd(day) ? fmtDate(day, 'short') : 'a day not on record');
  if (row.status === 'bank') return 'Paid at the bank ' + short(row.paidDay);
  if (row.status === 'pending') return 'Pending at the bank since ' + short(row.paidDay);
  if (row.status === 'hand') return 'Ticked ' + short(row.paidDay);
  if (row.status === 'overdue') return html`<span class="bk-overdue">Overdue since ${short(row.day)}</span>`;
  return 'Due ' + short(row.day);
}

/** The next day an entry is expected, today included unless today's charge has landed. */
function nextDay(m, rec) {
  if (rec.byHand) {
    // a payment the owner sends: the first day from today on that is not settled yet (the engine says which are)
    const paid = new Set((m.pay.get(rec.id) || []).filter((row) => PAY_PAID[row.status]).map((row) => row.day));
    let day = nextOccurrence(rec, addDays(m.today, -1));
    if (day && paid.has(day)) day = nextOccurrence(rec, day);
    return day;
  }
  let next = nextOccurrence(rec, addDays(m.today, -1));
  if (next && m.charged.get(rec.id) >= next) next = nextOccurrence(rec, next);
  return next;
}

/* ------------------------------------------------------------------- totals */

/** A verdict's lines, as its row counts them: those a cut would free, and, named apart, those it would not (idleLines). */
function marksNote(ctx, marks, perYear) {
  const n = (why) => marks.filter((one) => one === why).length;
  return [
    n(null) ? plural(n(null), 'line') : '',
    n(null) && perYear ? html`${inFig(perYear, true)} a year` : '',
    n('stopped') ? say('book.verdict.stopped', ctx.words, { n: n('stopped') }) : '',
    n('payment') + n('debt') ? say('book.verdict.debt', ctx.words, { n: n('payment') + n('debt') }) : '',
    n('transfer') ? say('book.verdict.transfer', ctx.words, { n: n('transfer') }) : '',
    n('game') ? say('book.verdict.game', ctx.words, { n: n('game') }) : '',
  ].filter(Boolean).map((part, i) => html`${i ? ' · ' : ''}${part}`);
}

function totalsBand(ctx, m) {
  const w = ctx.words;
  const t = m.totals;
  if (!t.count) {
    return html`<section class="band bk-total">
      <div class="sec-head"><h1 class="lab"><b>${sayHtml('book.title', w)}</b><i class="sep"></i>${sayHtml('book.titleNote', w)}</h1></div>
      <div class="empty empty-plain">
        <p class="empty-title">${sayHtml('book.empty', w)}</p>
        <p class="cap">${historyPhrase(ctx)[0].toUpperCase() + historyPhrase(ctx).slice(1)} ${historyDays(ctx) === 1 ? 'holds' : 'hold'} no repeating charge so far.
          A monthly bill is entered after its second or third charge, a yearly one after its second; nothing needs typing.</p>
      </div>
    </section>`;
  }
  const costPerMonth = t.perMonth - m.debtPerMonth;
  return html`<div class="cols">
    <section class="col col-5 bk-total">
      <div class="sec-head">
        <h1 class="lab"><b>${sayHtml('book.title', w)}</b><i class="sep"></i>${sayHtml('book.titleNote', w)}</h1>
        <span class="lab">${plural(t.count, 'line')}</span>
      </div>
      <p class="lab bk-total-lab">Committed each month</p>
      <p class="bk-total-fig">${money(t.perMonth, { est: true, size: 'xl' })}</p>
      <div class="tally tally-s tally-ruled bk-total-tally">
        <div class="tally-item"><span class="lab">Of which toward debts</span>${money(m.debtPerMonth, { est: true })}</div>
        <div class="tally-item"><span class="lab">A year</span>${money(t.perYear, { est: true })}</div>
        <div class="tally-item"><span class="lab">A day</span>${money(t.perDay, { est: true })}</div>
      </div>
      <p class="cap bk-total-note">${m.debtCount
        ? html`${plural(m.debtCount, 'payment')} toward debts ${m.debtCount === 1 ? 'leaves' : 'leave'} cash, so ${m.debtCount === 1 ? 'it is' : 'they are'} committed, but ${m.debtCount === 1 ? 'it is' : 'they are'} not a cost: ${m.debtCount === 1 ? 'it lowers' : 'they lower'} what is owed. ${sayHtml('book.withoutDebts', w, { them: m.debtCount === 1 ? 'it' : 'them', amount: inFig(costPerMonth, true) })}`
        : html`None of the ${plural(t.count, 'line')} pays down a debt: all ${inFig(t.perMonth, true)} a month is cost.`}
        ${m.byHand === t.count
          ? html`${t.count === 1 ? 'The amount is the figure' : 'Each amount is a figure'} entered by hand, taken to repeat on its cadence.`
          : m.byHand
            ? html`A fixed amount is the bank’s most recent charge; one that varies is the middle of its last 3 charges, in italics; for ${plural(m.byHand, 'line')} it is the figure entered by hand. Each is taken to repeat on its cadence.`
            : html`A fixed amount is the bank’s most recent charge; one that varies is the middle of its last 3 charges, in italics. Each is taken to repeat on its cadence.`}</p>
    </section>
    <section class="col col-4">
      <div class="sec-head"><h2 class="lab"><b>By category</b><i class="sep"></i>a month</h2></div>
      <ul class="rows">
        ${t.byCategory.map((row) => {
          const lines = m.active.filter(({ rec }) => (rec.category || 'other') === row.category).length;
          return html`<li class="row" data-key="${row.category}">
            <span class="row-label">${categoryLabel(row.category)} <em class="row-note">${plural(lines, 'line')}</em></span>
            <span class="row-value">${money(row.perMonth, { est: true })}</span>
          </li>`;
        })}
      </ul>
    </section>
    <section class="col col-3">
      <div class="sec-head"><h2 class="lab"><b>By purpose</b><i class="sep"></i>a month</h2></div>
      <ul class="rows">
        ${t.byPurpose.map((row) => html`<li class="row" data-key="${row.purpose}">
          <span class="row-label">${purposeLabel(ctx, row.purpose)}</span>
          <span class="row-value">${money(row.perMonth, { est: true })}</span>
        </li>`)}
      </ul>
      <div class="sec-head bk-sub"><h2 class="lab"><b>Verdicts</b><i class="sep"></i>a month</h2></div>
      ${m.marks.review.length || m.marks.cut.length ? html`<ul class="rows">
        ${m.marks.review.length ? html`<li class="row" data-key="review">
          <span class="row-label">Under review <em class="row-note">${marksNote(ctx, m.marks.review)}</em></span>
          ${t.review ? html`<span class="row-value">${money(t.review, { est: true })}</span>` : ''}
        </li>` : ''}
        ${m.marks.cut.length ? html`<li class="row" data-key="cut">
          <span class="row-label">Marked to cut <em class="row-note">${marksNote(ctx, m.marks.cut, t.cut * 12)}</em></span>
          ${t.cut ? html`<span class="row-value">${money(t.cut, { est: true })}</span>` : ''}
        </li>` : ''}
      </ul>` : html`<p class="cap bk-quiet">None of the ${plural(t.count, 'line')} carries a review or cut verdict. Keep, review or cut is one tap in the list below.</p>`}
    </section>
  </div>`;
}

/* ----------------------------------------------------------------- upcoming */

function entryTags(rec) {
  if (!rec) return '';
  return html`${rec.toAccountId != null ? html` <span class="bk-tag">Toward debt</span>` : ''}${rec.byHand ? html` <span class="bk-tag">You send it</span>` : ''}`;
}

function upcomingSection(ctx, m) {
  const rows = m.upcoming;
  const until = addDays(m.today, UPCOMING_DAYS - 1);
  const head = html`<div class="sec-head">
    <h2 class="lab"><b>Upcoming</b><i class="sep"></i>the next ${UPCOMING_DAYS} days</h2>
    <span class="lab">through ${fmtDate(until, 'short')}</span>
  </div>`;
  if (!rows.length) {
    return html`<section class="band">${head}
      <p class="cap bk-quiet">${m.totals.count
        ? sayHtml('book.upcoming.none', ctx.words, { date: fmtDate(until, 'short') })
        : sayHtml('book.upcoming.empty', ctx.words, { date: fmtDate(until, 'short'), days: UPCOMING_DAYS })}</p>
    </section>`;
  }
  const payday = m.payday;
  const before = payday ? rows.filter((row) => row.day < payday) : [];
  const paydayInWindow = payday && payday <= until;
  let paydayPrinted = false;
  const paydayRow = () => {
    paydayPrinted = true;
    return html`<tr class="bk-payday" data-key="payday"><td colspan="3"><span class="lab"><b>Payday</b><i class="sep"></i>${fmtDate(payday, 'dowshort')}<i class="sep"></i>${relDay(payday, m.today)}</span></td></tr>`;
  };
  const body = [];
  for (const row of rows) {
    if (paydayInWindow && !paydayPrinted && row.day >= payday) body.push(paydayRow());
    const due = payday && row.day < payday;
    const account = accountName(ctx, row.accountId);
    body.push(html`<tr class="${cx(due && 'is-due')}" data-key="${row.id + ':' + row.day}">
      <td class="bk-when">${due ? html`<span class="vh">Before payday. </span>` : ''}<span class="not-phone">${fmtDate(row.day, 'dow')}, </span>${fmtDate(row.day, 'short')}<em class="bk-rel"><span class="only-phone">${fmtDate(row.day, 'dow')} · </span>${relDay(row.day, m.today)}</em></td>
      <td><button class="bk-line" type="button" data-action="book.open" data-sheet="recurring" data-id="${row.id}">${row.name}</button>
        <em class="bk-sub-note">${account || (row.rec && row.rec.byHand ? '' : 'Account not known')}${entryTags(row.rec)}</em></td>
      <td class="${cx('num', row.est && 'est')}">${row.est ? html`<span class="approx">≈</span>` : ''}${fmt(row.amount)}</td>
    </tr>`);
  }
  if (paydayInWindow && !paydayPrinted) body.push(paydayRow());
  const awaited = typeof m.clock.payAwaited === 'string' ? m.clock.payAwaited : null;
  const stopped = ctx.d.ledger.stoppedPay();
  return html`<section class="band">${head}
    <table class="table bk-upcoming">
      <thead><tr><th>Date</th><th>Line</th><th class="num">Amount</th></tr></thead>
      <tbody>${body}</tbody>
    </table>
    <p class="cap bk-foot">${payday && payday === m.today
      ? html`Payday is today.`
      : payday
      ? before.length
        ? html`The rule in the margin marks what falls before payday, ${fmtDate(payday, 'dowshort')}: ${plural(before.length, 'charge')}.`
        : sayHtml('book.beforePayday.none', ctx.words, { day: fmtDate(payday, 'dowshort') })
      : awaited
        ? html`Pay expected ${fmtDate(awaited, 'dowshort')} is not on the bank’s record yet, so nothing is marked as falling before a payday.`
      : stopped && stopped.replaced
        ? html`The next payday is not known yet, so nothing is marked as falling before it. A paycheck is recognized after its third deposit.`
      : lapsedNote(ctx)
        ? html`No payday is expected, so nothing is marked as falling before it. ${lapsedNote(ctx)}`
        : stopped
          ? html`No payday is expected, so nothing is marked as falling before it.`
          : html`No payday is known yet, so nothing is marked as falling before it. A paycheck is recognized after its third deposit.`}
      ${rows.length ? html` An italic amount is the expected charge: none of the ${plural(rows.length, 'charge')} has posted yet.` : ''}</p>
  </section>`;
}

/* ----------------------------------------------------- before payday, renewals */

function paydayBand(ctx, m) {
  const clock = m.clock;
  const payday = m.payday;
  const stopped = ctx.d.ledger.stoppedPay();
  // pay awaited (its day passed with no deposit): the window runs through the clock's last due day (R1c)
  const awaited = typeof clock.payAwaited === 'string' ? clock.payAwaited : null;
  const dueUntil = typeof clock.dueUntil === 'string' ? clock.dueUntil : null;
  // T1: on payday itself, and in the first days pay is awaited, the window is today alone
  const dueToday = !!dueUntil && dueUntil <= m.today && (!!awaited || clock.nextPayday === m.today);
  const windowEnd = dueToday ? addDays(m.today, 1) : awaited && dueUntil ? addDays(dueUntil, 1) : payday || addDays(m.today, NO_PAYDAY_DAYS);
  const fromBook = clock.due.filter((item) => m.byId.has(item.id));
  const beyondBook = clock.due.filter((item) => !m.byId.has(item.id));
  // ledger: a Book charge whose day has passed with none posted stays due, marked overdue
  const overdue = clock.due.filter((item) => item && item.overdue);
  const onCard = m.upcoming.filter((row) => row.day < windowEnd && !row.cash);
  const cardTotal = onCard.reduce((n, row) => n + row.amount, 0);
  // an overdue charge has not posted on its day, so whether and when it lands is not known: italic, like a varying one
  // nothing due has posted yet, so every due amount, its total and what is to spare are estimates (R4a)
  const cashEst = clock.due.length > 0;
  const cardEst = onCard.length > 0;
  const window = dueToday ? html`today`
    : awaited && dueUntil
    ? html`through ${fmtDate(dueUntil, 'short')}`
    : payday ? html`before ${fmtDate(payday, 'short')}` : html`in the next ${NO_PAYDAY_DAYS} days`;
  const spare = clock.cash - clock.dueTotal;

  const awaitedNote = awaited
    ? html`<p class="cap bk-foot">Pay expected ${fmtDate(awaited, 'dowshort')} is not on the bank’s record yet.</p>`
    : html`<p class="cap bk-foot">Payday is today.</p>`;
  const head = dueToday
    ? html`<div class="sec-head"><h2 class="lab"><b>Due today</b><i class="sep"></i>${fmtDate(m.today, 'dowshort')}</h2></div>
      ${awaitedNote}`
    : awaited && dueUntil
    ? html`<div class="sec-head"><h2 class="lab"><b>Due through ${fmtDate(dueUntil, 'dowshort')}</b></h2><span class="lab">${relDay(dueUntil, m.today)}</span></div>
      ${awaitedNote}`
    : payday
    ? html`<div class="sec-head"><h2 class="lab"><b>Before payday</b><i class="sep"></i>${fmtDate(payday, 'dowshort')}</h2><span class="lab">${relDay(payday, m.today)}</span></div>`
    : html`<div class="sec-head"><h2 class="lab"><b>The next ${NO_PAYDAY_DAYS} days</b><i class="sep"></i>${!stopped ? 'no payday known' : stopped.replaced ? 'payday not known yet' : 'no payday expected'}</h2></div>`;

  return html`<section class="band bk-payday-band">${head}
    <div class="tally tally-s bk-due-tally">
      <div class="tally-item"><span class="lab">From cash</span>${money(clock.dueTotal, { est: cashEst })}<span class="cap">${plural(clock.due.length, 'charge')}</span></div>
      <div class="tally-item"><span class="lab">On a card</span>${money(cardTotal, { est: cardEst })}<span class="cap">${plural(onCard.length, 'charge')}</span></div>
      <div class="tally-item"><span class="lab">Cash on hand</span>${money(clock.cash)}<span class="cap">at the bank</span></div>
    </div>
    <p class="bk-due-line">${clock.shortfall > 0
      ? html`<span class="tt lab">${timeTroubleGlyph({ decorative: true, words: ctx.words })}${sayHtml('glyph.timeTrouble', ctx.words)}</span> Cash is short ${inFig(clock.shortfall, cashEst)} of what is due ${window}.`
      : clock.dueTotal > 0
        ? sayHtml('book.cash.spare', ctx.words, { window, amount: inFig(spare, cashEst) })
        : sayHtml('book.cash.none', ctx.words, { window })}</p>
    ${overdue.length ? html`<p class="cap bk-foot">Due and not yet charged, still counted from cash: ${overdue.map((item, i) => html`${i ? '; ' : ''}${item.name} ${inFig(item.amount, true)}, due ${fmtDate(item.day, 'short')}`)}.</p>` : ''}
    ${beyondBook.length ? html`<p class="cap bk-foot">${sayHtml('book.beyond', ctx.words, { items: beyondBook.map((item, i) => html`${i ? '; ' : ''}${item.name} ${inFig(item.amount, true)} on ${fmtDate(item.day, 'short')}`) })}</p>` : ''}
    ${clock.nextPayday !== null ? '' : html`<p class="cap bk-foot">${!stopped
      ? sayHtml('book.noPayday', ctx.words, { days: NO_PAYDAY_DAYS })
      : stopped.replaced
        ? sayHtml('book.noPayday.unknown', ctx.words, { days: NO_PAYDAY_DAYS })
        // who stopped, and since when, is said once: under the rows of Income while the ledger lists the stream, else here
        : sayHtml('book.noPayday.stopped', ctx.words, { why: lapsedNote(ctx) ? 'No payday is expected' : html`No regular deposit from ${stoppedSince(stopped, ctx.today)}`, days: NO_PAYDAY_DAYS })}</p>`}
  </section>`;
}

function renewalsBand(ctx, m) {
  const rows = ctx.d.renewals(RENEWAL_DAYS);
  const until = addDays(m.today, RENEWAL_DAYS - 1);
  const head = html`<div class="sec-head">
    <h2 class="lab"><b>Renewals</b><i class="sep"></i>the next ${RENEWAL_DAYS} days</h2>
    <span class="lab">quarterly and longer</span>
  </div>`;
  if (!rows.length) {
    const later = ctx.d.renewals(RENEWAL_HORIZON_DAYS).find((row) => row.inDays >= RENEWAL_DAYS);
    const slow = m.active.filter(({ rec }) => CADENCES[rec.cadence] && CADENCES[rec.cadence].perYear <= 4).length;
    return html`<section class="band">${head}
      <p class="cap bk-quiet">${later
        ? html`No quarterly or longer charge falls before ${fmtDate(until, 'short')}. The next is <button class="bk-line" type="button" data-action="book.open" data-sheet="recurring" data-id="${later.id}">${later.name}</button>, ${inFig(later.amount, true)} on ${fmtDate(later.day, 'medium')}${sayHtml('book.renewal.next', ctx.words, { aside: inFig(later.setAside, true) })}`
        : slow
          ? html`No quarterly or longer charge falls before ${fmtDate(until, 'short')}.`
          : sayHtml('book.renewal.none', ctx.words, { days: RENEWAL_DAYS })}</p>
    </section>`;
  }
  return html`<section class="band">${head}
    <ul class="rows bk-renewals">
      ${rows.map((row) => {
        const rec = m.byId.get(row.id);
        const est = true; // a renewal still to come has not posted (R4a)
        const share = row.amount > 0 ? Math.min(100, Math.round((row.setAside / row.amount) * 100)) : 0;
        return html`<li data-key="${row.id + ':' + row.day}">
          <button class="row" type="button" data-action="book.open" data-sheet="recurring" data-id="${row.id}">
            <span class="row-label">${row.name} <em class="row-note">${rec ? cadenceText(rec.cadence) + ' · ' : ''}${fmtDate(row.day, 'dowshort')} · ${relDay(row.day, m.today)}</em></span>
            <span class="${cx('row-value fig', est && 'est')}">${est ? html`<span class="approx">≈</span>` : ''}${fmt(row.amount)}</span>
          </button>
          <div class="bk-aside">
            <div class="bar bar-ink" style="${'--p:' + share + '%'}" role="img" aria-label="${say('book.aside.aria', ctx.words, { share })}"><i></i></div>
            <p class="cap">${sayHtml('book.aside', ctx.words, { aside: inFig(row.setAside, true), amount: inFig(row.amount, est) })}</p>
          </div>
        </li>`;
      })}
    </ul>
    <p class="cap bk-foot">${sayHtml('book.aside.foot', ctx.words)}
      ${ctx.d.position.smoothing ? sayHtml('book.aside.smoothed', ctx.words) : 'Net worth is shown as the bank reports it, so that share is not taken off the figure.'}</p>
  </section>`;
}

/* ---------------------------------------------------------------- the lines */

function verdictChips(rec) {
  return html`<div class="chips bk-verdict" role="group" aria-label="${'Verdict on ' + rec.name}">
    ${VERDICTS.map(([key, label]) => html`<button class="chip" type="button" data-action="book.verdict" data-id="${rec.id}" data-verdict="${key}" aria-pressed="${rec.verdict === key ? 'true' : 'false'}">${label}</button>`)}
  </div>`;
}

/** The name, with the only-move box kept on the line of its last word when the entry is essential. */
function nameWithMark(rec, words) {
  const name = rec.name || 'Unnamed line';
  if (!rec.essential) return name;
  const cut = name.lastIndexOf(' ') + 1;
  const tail = name.slice(cut);
  const mark = moveGlyph('□', { title: say('book.essential', words), words });
  // a long unbroken last word must stay free to wrap: only a short one is held on the line of the mark
  if (tail.length > 12) return html`${name} ${mark}`;
  return html`${name.slice(0, cut)}<span class="nowrap">${tail} ${mark}</span>`;
}

function entryRow(ctx, m, item) {
  const { rec } = item;
  const next = nextDay(m, rec);
  const account = accountName(ctx, rec.accountId);
  const debt = rec.toAccountId != null;
  const lastReported = !assumed(m.charged, rec) && m.charged.has(rec.id);
  const est = !lastReported;
  const standing = rec.byHand ? payWords(m, rec) : '';
  return html`<li class="bk-entry" data-key="${rec.id}">
    <button class="bk-open" type="button" data-action="book.open" data-sheet="recurring" data-id="${rec.id}">
      <span class="bk-name">${nameWithMark(rec, ctx.words)}</span>
      <em class="bk-note">${rec.byHand ? html`${standing || (next ? 'First due ' + comingDay(next, m.today) : 'No day on its schedule')} <span class="bk-tag">You send it</span>` : html`${categoryLabel(rec.category)}${account ? ' · ' + account : ''}${debt ? html` · pays down ${accountName(ctx, rec.toAccountId) || 'a debt'} <span class="bk-tag">Toward debt</span>` : ''}${rec.source === 'manual' ? html` <span class="bk-tag">Entered by you</span>` : ''}`}</em>
    </button>
    <span class="${cx('bk-amt fig', est && 'est')}">${est ? html`<span class="approx">≈</span>` : ''}${fmt(rec.amount)}</span>
    <span class="bk-meta">
      <span class="bk-cad">${cadenceText(rec.cadence)}${rec.variable ? ' · varies' : lastReported ? ' · as last charged' : ' · expected'}</span>
      <span class="bk-next"><span class="bk-n">next </span>${next ? comingDay(next, m.today) : '—'}${next && m.payday && next < m.payday ? html`<em class="bk-flag">before payday</em>` : ''}</span>
      <span class="bk-purpose">${purposeLabel(ctx, rec.purpose)}</span>
    </span>
    <span class="bk-day"><span class="fig est"><span class="approx">≈</span>${fmt(Math.round(dailyCost(rec)))}</span><span class="bk-n"> a day</span></span>
    ${verdictChips(rec)}
  </li>`;
}

function linesBand(ctx, m) {
  const head = html`<div class="sec-head">
    <h2 class="lab"><b>The lines</b><i class="sep"></i>by cost a month</h2>
    <button class="btn-link" type="button" data-action="book.add">Add an entry</button>
  </div>`;
  const ended = m.inactive.length ? html`<details class="bk-ended">
    <summary><span class="btn-link">Ended or dismissed</span> <span class="lab">${plural(m.inactive.length, 'line')}</span></summary>
    <ul class="rows rows-plain">
      ${m.inactive.map((rec) => {
        const dismissed = Array.isArray(rec.locks) && rec.locks.includes('active');
        return html`<li data-key="${rec.id}"><button class="row" type="button" data-action="book.open" data-sheet="recurring" data-id="${rec.id}">
          <span class="row-label">${rec.name || 'Unnamed line'} <em class="row-note">${rec.byHand ? 'A payment you send, switched off' : dismissed ? say('book.removed', ctx.words) : 'Ended'} · ${cadenceText(rec.cadence)}${rec.anchor && !rec.byHand ? ' · last charged ' + fmtDate(rec.anchor, 'medium') : ''}</em></span>
          <span class="row-value fig">${fmt(rec.amount)}</span>
        </button></li>`;
      })}
    </ul>
  </details>` : '';
  const send = html`<p class="cap bk-send">${m.sent
    ? sayHtml('book.sent.some', ctx.words, { lines: plural(m.sent, 'line'), its: m.sent === 1 ? 'its' : 'their' })
    : sayHtml('book.sent.none', ctx.words)}
    <button class="btn-link" type="button" data-action="book.pay-add">Add a payment you send</button></p>`;
  if (!m.active.length) {
    return html`<section class="band">${head}
      ${send}
      <p class="cap bk-quiet">No active line. The feed enters a bill after its second or third charge; one that has not been charged yet can be added by hand, with its amount and its next date.</p>
      ${ended}
    </section>`;
  }
  return html`<section class="band">${head}
    ${send}
    <ol class="bk-list" aria-label="${say('book.lines.aria', ctx.words)}">
      <li class="bk-entry bk-head" data-key="head" aria-hidden="true">
        <span class="lab">Line</span><span class="lab bk-amt">Amount</span>
        <span class="bk-meta"><span class="lab bk-cad">Cadence</span><span class="lab bk-next">Next</span><span class="lab bk-purpose">Purpose</span></span>
        <span class="lab bk-day">A day</span>
        <span class="lab bk-verdict">Verdict</span>
      </li>
      ${m.active.map((item) => entryRow(ctx, m, item))}
    </ol>
    <p class="cap bk-foot">${moveGlyph('□', { words: ctx.words })}${sayHtml('book.lines.foot', ctx.words)} A verdict is a note to yourself: a line marked Cut counts in the plan while cutting it would free money, and no other figure changes; tap it again to clear it.
      A line the feed has not shown yet can be added by hand, and the bank’s own charges take it over when they arrive.</p>
    ${ended}
  </section>`;
}

/* ------------------------------------------------------------------- income */

function accrues(stream) {
  return !!stream.accrue && !!stream.active && !!CADENCES[stream.cadence];
}

function streamRow(ctx, m, stream, emptied, newest, stopped) {
  const kind = STREAM_KINDS[stream.kind] ? STREAM_KINDS[stream.kind].label : 'Other income';
  const regular = !!CADENCES[stream.cadence];
  const account = accountName(ctx, stream.accountId);
  const daily = regular ? Math.round(stream.amount / CADENCES[stream.cadence].days) : 0;
  // a stream that holds no linked deposit gives no pay (ledger isScheduled): none on record, nothing counted
  const held = !emptied.has(stream.id);
  // nor is a stream counted day by day once its paychecks stopped (ledger lapsedPay): the line under the rows says so
  const daybyday = accrues(stream) && held && !stopped;
  const counted = ctx.d.position.smoothing && daybyday;
  // the newest linked deposit's day, a bonus beside the paychecks included (the anchor is the last payday)
  const lastDay = (newest && newest.get(stream.id)) || stream.anchor;
  const last = !held ? ' · no deposit on record' : lastDay ? ' · last deposit ' + fmtDate(lastDay, 'dowshort') : '';
  return html`<li data-key="${stream.id}"><button class="row" type="button" data-action="book.open" data-sheet="stream" data-id="${stream.id}">
    <span class="row-label">${stream.name || 'Unnamed stream'}
      <em class="row-note">${kind} · ${regular ? cadenceText(stream.cadence) : 'irregular'}${last}${account ? ' · ' + account : ''}${stream.active ? '' : ' · ' + stoppedWords(stream, lastDay, ctx.today)}</em>
      <em class="row-note bk-counted">${counted
        ? sayHtml('book.stream.counted', ctx.words, { amount: inFig(daily, true) })
        : daybyday
          ? sayHtml('book.stream.set', ctx.words)
          : sayHtml('book.stream.arrives', ctx.words)}</em>
    </span>
    <span class="row-value fig est"><span class="approx">≈</span>${fmt(stream.amount)}</span>
  </button></li>`;
}

function countingPassage(ctx, m) {
  const w = ctx.words;
  const position = ctx.d.position;
  // a stream that holds no deposit while its payer's are on record gives no pay (ledger emptiedStreams): the passage
  // leaves it out, as the ledger does
  const emptied = emptiedStreams(ctx.state);
  const streams = ctx.state.streams.filter((stream) => !emptied.has(stream.id));
  const settingOn = !!ctx.state.settings.smoothing;
  if (position.smoothing && position.receivables.length) {
    const main = position.receivables[0];
    const earliest = position.receivables.reduce((day, item) => (item.since < day ? item.since : day), main.since);
    const payDaily = position.receivables.reduce((n, item) => n + item.daily, 0);
    const billDaily = position.payables.reduce((n, item) => n + item.daily, 0);
    const others = streams.filter((stream) => stream.active && !accrues(stream)).length;
    return html`<p class="title title-s title-i">${sayHtml('book.count.earned', w)}</p>
      <div class="prose bk-prose">
        <p>${position.receivables.length === 1 ? html`${main.name} is` : html`${plural(position.receivables.length, 'stream')} are`}${sayHtml('book.count.daily', w, { amount: inFig(Math.round(payDaily), true) })}
          so the figure rises a little daily and does not jump on payday. ${sayHtml(position.receivables.length === 1 ? 'book.count.since' : 'book.count.sinceEach', w, { amount: inFig(Math.round(position.receivable), true), since: fmtDate(earliest, 'dowshort') })}
          the live figure carries it in italics until the deposit lands.</p>
        <p>${sayHtml('book.count.bills', w)} ${inFig(Math.round(billDaily), true)} a day comes off, so rent day is not a fall.
          ${others ? html`The other ${plural(others, 'stream')} ${others === 1 ? 'is' : 'are'} counted on the day ${others === 1 ? 'it arrives' : 'they arrive'}.` : ''}
          Net worth at the bank is never changed by this.</p>
      </div>`;
  }
  if (!settingOn) {
    return html`<p class="title title-s title-i">${streams.some(accrues) ? sayHtml('book.count.arrives', w) : 'Shown as the bank reports it.'}</p>
      <div class="prose bk-prose">
        <p>${sayHtml('book.count.off', w)}
          It rises on the day a deposit arrives and falls on the day a bill is charged${streams.some(accrues) ? sayHtml('book.count.setTo', w, { streams: plural(streams.filter(accrues).length, 'stream') }) : ''}.</p>
        <p><a class="btn-link" href="#/settings">Settings</a></p>
      </div>`;
  }
  // regular pay switched off by hand on its own sheet is still regular pay: it is counted when it arrives
  const lockedOff = streams.filter((stream) => !stream.accrue && (stream.locks || []).includes('accrue') && !!CADENCES[stream.cadence]);
  return html`<p class="title title-s title-i">${streams.some((stream) => stream.active && !!CADENCES[stream.cadence]) ? sayHtml('book.count.arrives', w) : 'Shown as the bank reports it.'}</p>
    <div class="prose bk-prose">
      <p>${streams.length
        ? sayHtml('book.count.none', w, { streams: plural(streams.length, 'stream') })
        : html`No income stream is known yet, so net worth is shown exactly as the bank reports it: it rises on the day a deposit arrives and falls on the day a bill is charged.`}</p>
      <p>${lockedOff.length
        ? sayHtml('book.count.locked', w, { streams: plural(lockedOff.length, 'stream'), names: lockedOff.map((stream) => stream.name || 'an unnamed stream').join(', ') })
        : sayHtml('book.count.regular', w, { rest: streams.length ? '; any stream can be switched by hand in its own sheet' : '' })}</p>
    </div>`;
}

function incomeBands(ctx, m) {
  const streams = ctx.state.streams.slice().sort((a, b) => Number(accrues(b)) - Number(accrues(a)) || Number(b.active) - Number(a.active) || b.amount - a.amount);
  const lapsed = (Array.isArray(ctx.d.position.lapsedPay) ? ctx.d.position.lapsedPay : []).filter((item) => item && typeof item === 'object');
  const emptied = emptiedStreams(ctx.state);
  // each stream's newest linked deposit up to today (the stream sheet's lastDepositOf, in one pass)
  const newest = new Map();
  for (const tx of ctx.state.txs) {
    if (tx.streamId == null || tx.matchId || tx.flow !== 'in' || typeof tx.day !== 'string' || tx.day > ctx.today) continue;
    if (!newest.has(tx.streamId) || tx.day > newest.get(tx.streamId)) newest.set(tx.streamId, tx.day);
  }
  return html`<section class="band">
      <div class="sec-head">
        <h2 class="lab"><b>Income</b><i class="sep"></i>${streams.length ? plural(streams.length, 'stream') : 'streams'}</h2>
        <span class="lab">typical amount</span>
      </div>
      ${streams.length
        ? html`<ul class="rows bk-streams">${streams.map((stream) => streamRow(ctx, m, stream, emptied, newest, lapsed.some((item) => item.id === stream.id)))}</ul>
          ${lapsed.map((item) => html`<p class="cap bk-foot" data-key="${'lapsed-' + item.id}">No regular deposit from ${item.name || 'a payer'} since ${isYmd(item.since) ? oneLine(fmtDate(item.since, 'short')) : 'a day not on record'}; ${(streams.find((s) => s && s.id === item.id) || {}).accrue === false ? 'it no longer sets the payday' : say('book.lapsed.earned', ctx.words)}.</p>`)}
          <p class="cap bk-foot">A stream is a payer seen at least twice. Each amount shown is the typical one, in italics: not a figure the bank has reported for the next deposit.</p>`
        : html`<p class="cap bk-quiet">No pay has been found in ${historyPhrase(ctx)}. A payer is listed after its second deposit, and a paycheck is recognized after its third.</p>`}
    </section>
    <section class="band bk-counting">
      <div class="sec-head"><h2 class="lab"><b>${sayHtml('book.counting', ctx.words)}</b><i class="sep"></i>${sayHtml('book.counting.note', ctx.words)}</h2><span class="lab">${ctx.d.position.smoothing ? 'on' : 'off'}</span></div>
      ${countingPassage(ctx, m)}
    </section>`;
}

/* ------------------------------------------------------------------- render */

export function render(ctx) {
  const m = bookModel(ctx);
  // With nothing upcoming the long table is absent, so the page is set in two even columns instead.
  const listed = m.upcoming.length > 0;
  return html`<div class="bk">
    ${totalsBand(ctx, m)}
    <div class="cols">
      <div class="${listed ? 'col col-7' : 'col col-6'}">
        ${upcomingSection(ctx, m)}
        ${listed ? '' : html`${paydayBand(ctx, m)}${renewalsBand(ctx, m)}`}
      </div>
      <div class="${listed ? 'col col-5' : 'col col-6'}">
        ${listed ? html`${paydayBand(ctx, m)}${renewalsBand(ctx, m)}` : ''}
        ${incomeBands(ctx, m)}
      </div>
    </div>
    ${linesBand(ctx, m)}
  </div>`;
}

/* ------------------------------------------------------------------ actions */

function clearFormErrors() {
  if (store.ui.recurringForm) store.setUi({ recurringForm: null });
}

export const actions = {
  /**
   * Keep, review or cut: saved on tap and locked; a second tap on the same choice clears it. The verdict travels in the
   * `flows` section (flowsection.js decideLine, a cut with its day), a payment the owner sends included, so every device
   * shows it; Undo takes it back there too.
   */
  'book.verdict': ({ data }) => {
    const { id, verdict } = data;
    if (!VERDICTS.some(([key]) => key === verdict)) return;
    const at = nowMs();
    const words = (context() || {}).words;
    const label = phrase('flows.undo.verdict', words);
    let done = null;
    store.update((s) => {
      const rec = s.recurring.find((entry) => entry.id === id);
      if (!rec) return;
      const next = rec.verdict === verdict ? null : verdict;
      done = { name: rec.name || rec.mkey || '', next };
      if (decideLine(s, rec, 'verdict', next, at)) return;
      // a line the section cannot key (no merchant): kept on this device, as before
      rec.verdict = next;
      if (!Array.isArray(rec.locks)) rec.locks = [];
      if (!rec.locks.includes('verdict')) rec.locks.push('verdict');
    }, { undo: label });
    if (!done) { if (store.undoLabel === label) store.undo(); return; }
    // the verdict travels to every device: said as the repertoire says it, with its Undo
    toast(say('flows.toast.verdict.' + (done.next || 'none'), words, { name: done.name }), {
      action: phrase('flows.undo', words),
      onAction: () => {
        const undone = store.undo();
        if (undone) toast(say('flows.undone', (context() || {}).words, { what: String(undone).replace(/[.]+$/, '') }));
      },
    });
  },
  /** Open the sheet of an entry or a stream. */
  'book.open': ({ data }) => {
    if (!data.id || (data.sheet !== 'recurring' && data.sheet !== 'stream')) return;
    clearFormErrors();
    openSheet(data.sheet, { id: data.id });
  },
  /** Open the entry sheet empty, for a payment the owner sends each month. */
  'book.pay-add': () => {
    clearFormErrors();
    if (store.ui.payForm) store.setUi({ payForm: null });
    openSheet('recurring', { pay: 'new' });
  },
  /** Open the entry sheet empty, to add a line the feed has not shown yet. */
  'book.add': () => {
    clearFormErrors();
    openSheet('recurring');
  },
};
