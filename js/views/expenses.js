/**
 * Expenses: the first section of money in and out (views/flows.js), and its block under net worth on the Board.
 *
 * By month, the way it opens: a calendar month and one day of it side by side, by category, in two halves: Fixed, what has to
 * be paid as it is (each line with the bills it holds, paid or still due), and Flexible, what can be tightened (each line with
 * its plan, an amount and how often, and what is left of it; transportation, eating out and recreation each one figure, with
 * its parts named under it). The owner moves a line from one half to the other in the line itself. Then one-off purchases and
 * what has no category yet; the bills still to come, the month in all, what the figures leave out and every day of the month.
 * A payment ticked by hand that the bank may already show is asked about above them (model/handpaid.js). Over 30, 90 or 365 days it is "Where it went" as before, with its comparisons (views/flows.js).
 *
 * A row opens the purchases in it; a purchase opens its own sheet, where its category is changed. "+ Mark an expense" opens
 * the purchase sheet, for one the bank has not sent yet.
 *
 * Honesty: a bank sum is roman; a figure that holds a move not yet posted, or a bill still to come, is italic with ≈.
 * Cover mode covers every amount. The month and the day are the address's `day` (#/flows?day=2026-11-30); the days are its
 * `by=days` with the page's period `p`.
 *
 * Actions: flows.scope (By month, 30, 90 or 365 days; views/flows.js) · flows.kind (a line to Fixed or to Flexible) ·
 *          flows.ex-plan* (the form of a plan) · flows.paid (how a ticked payment was paid) · flows.paid-ask (ask it again) ·
 *          flows.unpaid (its tick taken back)
 */

import { html, attrs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { store } from '../store.js';
import { context, toast } from '../runtime.js';
import { fmtDate, fmtMonth, monthOf, addDays, nowMs } from '../model/dates.js';
import { fmtPlain } from '../model/money.js';
import { CATEGORIES, categoryLabel, klassLabel, klassOf } from '../model/schema.js';
import { KLASS_ORDER, PERIODS, UNFILED } from '../model/flows.js';
import { goalCents } from '../model/inlets.js';
import { tickByHand } from '../model/byhand.js';
import { paidByHand } from '../model/handpaid.js';
import { EVERY, paidSaid, planFor, setKind, setPaid, setPlan } from '../model/spending.js';
import { BUNDLES, dayExpenses, groupOfRow, monthExpenses, usualEvery, usualOf } from '../model/expenses.js';
import { phrase, say } from '../model/words.js';
import { sayHtml } from '../ui/say.js';
import { inlineMoney, money, recentList } from './parts.js';

/** Whether the section shows the days before today (30, 90 or 365) in place of a calendar month. */
export function overDays(ctx) {
  return !!ctx.route.params && ctx.route.params.by === 'days';
}

/** The page's address with another day beside its month; today needs none. */
function dayHref(ctx, day) {
  const q = [];
  if (ctx.route.params && ctx.route.params.p) q.push('p=' + encodeURIComponent(ctx.route.params.p));
  if (day !== ctx.today) q.push('day=' + day);
  return '#/flows' + (q.length ? '?' + q.join('&') : '');
}

/** The one control of the section: a calendar month, or the last 30, 90 or 365 days. */
export function scopeSwitch(ctx, days) {
  const on = overDays(ctx);
  const opt = (value, checked, text) => html`<label class="seg-opt"><input type="radio" name="exp-scope" value="${value}" ${checked ? html`checked` : ''}><span>${text}</span></label>`;
  return html`<div class="seg seg-block exp-scope" role="radiogroup" aria-label="${say('exp.scope.aria', ctx.words)}" data-change="flows.scope">
    ${opt('month', !on, phrase('exp.scope.month', ctx.words))}${PERIODS.map((n) => opt(n, on && n === days, say('exp.scope.days', ctx.words, { days: n })))}
  </div>`;
}

function rowName(key, words) {
  return BUNDLES[key] ? phrase('exp.row.' + key, words) : categoryLabel(key);
}

/** The two figures of a line: the day's and the month's. A day with nothing reads as a dash, a month as $0.00. */
function figures(day, dayEst, cents, est) {
  return html`${day === 0 ? html`<span class="fig exp-day is-none">—</span>` : money(day, { est: dayEst, cls: 'exp-day', fit: true })}${money(cents, { est, cls: 'exp-month', fit: true })}`;
}

/** At most this many of a line's bills are named under it. */
const BILLS_SHOWN = 4;
const typed = (cents) => inlineMoney(cents, { decimals: cents % 100 === 0 ? 0 : 2 });
const about = (cents, est) => inlineMoney(cents, { est, decimals: cents % 100 === 0 ? 0 : 2 });

/** What a line holds of the recurring bills, one a line: paid, ticked, or due with its amount. */
function billNotes(ctx, one, fixed) {
  const list = fixed ? one.bills : one.bills.filter((bill) => bill.state !== 'paid');
  const notes = list.slice(0, BILLS_SHOWN).map((bill) => html`<em class="row-note exp-bill" data-state="${bill.state}">${sayHtml('exp.bill.' + bill.state, ctx.words, { name: bill.name, date: fmtDate(bill.day, 'short'), amount: about(bill.cents, bill.state !== 'paid' && !bill.byHand) })}</em>`);
  return list.length > BILLS_SHOWN ? [...notes, html`<em class="row-note exp-bill">${say('exp.bill.more', ctx.words, { n: list.length - BILLS_SHOWN })}</em>`] : notes;
}

/** "$90 every 2 weeks, 3 times in January"; '' for a plan that is an amount a month already. */
function rhythm(ctx, m, part, many) {
  if (part.every === 'monthly') return many ? html`${categoryLabel(part.category)}: ${typed(part.cents)}` : '';
  const text = sayHtml('exp.plan.times' + (part.times === 1 ? '.one' : ''), ctx.words, { amount: typed(part.amount), every: phrase('exp.every.' + part.every, ctx.words), n: part.times, month: fmtMonth(m.ym, 'name') });
  return many ? html`${categoryLabel(part.category)}: ${text}` : text;
}

/** A line's plan: how much of it is used, what is left or how far past it is, and how the month's figure comes about. */
function planLine(ctx, m, one) {
  const { plan } = one;
  if (!plan || plan.from === 'bills') return '';
  const over = plan.left < 0;
  const share = plan.cents > 0 ? Math.max(0, Math.min(1, plan.spent / plan.cents)) : 1;
  const notes = plan.from === 'daily' ? [say('exp.plan.daily', ctx.words)] : plan.parts.map((part) => rhythm(ctx, m, part, BUNDLES[one.key])).filter(Boolean);
  return html`<span class="exp-plan${over ? ' is-over' : ''}">
    <span class="bar bar-ink" style="${'--p:' + (share * 100).toFixed(1) + '%'}" aria-hidden="true">${share > 0 ? html`<i></i>` : ''}</span>
    <span class="exp-plan-text">${sayHtml(over ? 'exp.plan.over' : 'exp.plan.left', ctx.words, { left: html`<b>${about(Math.abs(plan.left), plan.est)}</b>`, plan: typed(plan.cents) })}</span>
    ${notes.map((note) => html`<em class="row-note">${note}</em>`)}
  </span>`;
}

/** The categories of a line that can have a plan: every one but the daily budget's and what has none yet. */
const planned = (key) => (BUNDLES[key] || [key]).filter((category) => category !== UNFILED && CATEGORIES[category] && klassOf(category) !== 'game');

function row(ctx, m, one) {
  const name = rowName(one.key, ctx.words);
  const accounts = new Map(ctx.state.accounts.map((account) => [account.id, account]));
  const month = fmtMonth(m.ym, 'name');
  const group = groupOfRow(ctx.state, one.key);
  const fixed = group === 'bills';
  const ticked = one.txs.filter((tx) => tx.hand);
  const seen = one.txs.filter((tx) => !tx.hand);
  const cut = seen.reduce((n, tx) => n + (tx.cut || 0), 0);
  const plans = m.current ? planned(one.key) : [];
  // what another device counted beyond the purchases listed here (model/months.js)
  const away = one.away ? html`<p class="cap exp-away">${sayHtml(one.away > 0 ? 'exp.away.row' : 'exp.away.row.less', ctx.words, { amount: inlineMoney(Math.abs(one.away)) })}</p>` : '';
  return html`<details class="exp-row" data-key="${one.key}">
    <summary>
      <span class="exp-line"><span class="exp-name">${name}</span>${figures(one.day, one.dayEst, one.cents, one.est)}</span>
      ${BUNDLES[one.key] && one.parts.length ? one.parts.map((part) => html`<em class="row-note">${categoryLabel(part.category)} ${inlineMoney(part.cents, { est: part.est })}</em>`) : ''}${billNotes(ctx, one, fixed)}
      ${planLine(ctx, m, one)}
    </summary>
    <div class="exp-open">
      ${away}
      ${ticked.length ? html`<ul class="rows rows-plain exp-ticked">${ticked.map((tx) => html`<li class="row" data-key="${tx.id}"><span class="row-label">${tx.merchant}<em class="row-note">${say('exp.ticked.on', ctx.words, { due: fmtDate(tx.due, 'short'), date: fmtDate(tx.day, 'dowshort') })}</em>${one.key === UNFILED ? html`<button class="btn-link" type="button" data-action="app.sheet" data-sheet="recurring" data-id="${tx.recurringId}">${sayHtml('exp.ticked.file', ctx.words)}</button> ` : ''}<button class="btn-link" type="button" data-action="flows.unpaid" data-id="${tx.recurringId}" data-day="${tx.due}">${sayHtml('exp.ticked.undo', ctx.words)}</button></span>${money(tx.amount, { est: true, cls: 'row-value' })}</li>`)}</ul>` : ''}
      ${seen.length ? html`${recentList(ctx, seen.map((tx) => ({
        tx, account: accounts.get(tx.accountId) || null, isNew: false, provisional: tx.source === 'manual' && tx.inBalance !== true,
      })), { cls: 'exp-list', label: say('exp.row.list', ctx.words, { name, month }) })}
      <p class="cap">${sayHtml('exp.row.fix', ctx.words)}</p>` : ticked.length || away ? '' : html`<p class="cap">${say(m.current ? 'exp.row.none' : 'exp.row.none.whole', ctx.words, { month })}</p>`}
      ${cut ? html`<p class="cap">${sayHtml('exp.row.cut', ctx.words, { amount: about(cut, true) })}</p>` : ''}
      ${one.bills.filter((bill) => bill.said).map((bill) => html`<p class="cap">${say('exp.how.' + (bill.how === 'cash' || bill.how === 'own' ? bill.how : 'row'), ctx.words, { name: bill.name })}
        <button class="btn-link" type="button" data-action="flows.paid-ask" data-id="${bill.id}" data-day="${bill.due}">${sayHtml('exp.how.change', ctx.words)}</button></p>`)}
      <p class="exp-acts">${plans.map((category) => html`<button class="btn-link" type="button" data-action="flows.ex-plan" data-cat="${category}">${say(planFor(ctx.state, category) ? 'exp.plan.change' : 'exp.plan.set', ctx.words, { category: categoryLabel(category) })}</button>`)}
        ${one.key === UNFILED ? '' : html`<button class="btn-link" type="button" data-action="flows.kind" data-row="${one.key}" data-to="${fixed ? 'flexible' : 'fixed'}">${sayHtml(fixed ? 'exp.kind.flexible' : 'exp.kind.fixed', ctx.words)}</button>`}</p>
    </div>
  </details>`;
}

function columns(ctx, m) {
  const step = (to, dir) => (to
    ? html`<a class="exp-step" href="${dayHref(ctx, to)}" aria-label="${say('exp.day.prev', ctx.words, { day: fmtDate(to, 'dowshort') })}">${icon('chevron-' + dir)}</a>` : html`<span class="exp-step"></span>`);
  return html`<p class="exp-line exp-cols">
      <span class="lab">${sayHtml('exp.col.what', ctx.words)}</span>
      <span class="lab exp-pick">${step(m.dayPrev, 'left')}<b>${m.day === m.today ? phrase('exp.today', ctx.words) : fmtDate(m.day, 'short')}</b>${step(m.dayNext, 'right')}</span>
      <span class="lab exp-month"><b>${fmtMonth(m.ym, 'name')}</b></span>
    </p>`;
}

function groupBlock(ctx, m, group) {
  const bills = group.key === 'bills';
  const flexible = group.key === 'everyday';
  const unfiled = group.key === 'unfiled';
  if (!group.rows.length && !bills && !flexible) return '';
  return html`<div class="exp-group" data-key="${group.key}">
    ${bills || flexible ? columns(ctx, m) : ''}
    <p class="exp-line exp-head">
      <span class="lab"><b>${unfiled ? sayHtml('flows.went.unfiled', ctx.words) : sayHtml('exp.group.' + group.key, ctx.words)}</b>${unfiled
        ? html` <button class="btn-link" type="button" data-action="flows.queue" data-open="1">${sayHtml('flows.went.file', ctx.words)} ↓</button>` : ''}</span>
      ${figures(group.day, group.dayEst, group.cents, group.est)}
    </p>
    ${bills || flexible ? html`<p class="cap exp-under">${flexible && m.plan
      ? sayHtml(m.plan.left < 0 ? 'exp.plans.over' : 'exp.plans.left', ctx.words, { left: about(Math.abs(m.plan.left), m.plan.est), plan: typed(m.plan.cents) })
      : sayHtml('exp.group.' + group.key + '.note', ctx.words)}</p>` : ''}
    ${group.rows.map((one) => row(ctx, m, one))}
    ${bills ? html`<p class="cap exp-under">${group.rows.length ? '' : html`${say('exp.group.bills.none', ctx.words, { month: fmtMonth(m.ym, 'name') })} `}<a class="btn-link" href="#/book">${sayHtml('exp.group.bills.link', ctx.words)}</a></p>` : ''}
    ${flexible && m.current ? html`<p class="exp-under"><button class="btn-link" id="exp-plan-add" type="button" data-action="flows.ex-plan" data-toggle="1" aria-expanded="${ctx.ui.exPlan ? 'true' : 'false'}">+ ${sayHtml('exp.plan.add', ctx.words)}</button></p>
    ${planForm(ctx)}` : ''}
  </div>`;
}

/* ----------------------------------------------------------------- the plan */

/** The form of a flexible plan: what for, how much, how often and from which day, with what it has cost lately to go by. */
function planForm(ctx) {
  const draft = ctx.ui.exPlan;
  if (!draft) return '';
  const { cat, every } = draft;
  const held = planFor(ctx.state, cat);
  const usual = usualOf(ctx.d.ledger, cat);
  const often = phrase('exp.every.' + every, ctx.words);
  const groups = KLASS_ORDER.filter((klass) => klass !== 'game').map((klass) => ({ klass, keys: Object.keys(CATEGORIES).filter((key) => key !== UNFILED && klassOf(key) === klass) }));
  return html`<form class="fl-new exp-form" id="exp-plan-form" data-submit="flows.ex-plan-save" novalidate>
    <label class="field">
      <span class="field-label lab">${sayHtml('exp.form.what', ctx.words)}</span>
      <span class="select"><select name="category" data-change="flows.ex-plan-cat">${groups.map((group) => html`<optgroup label="${klassLabel(group.klass, ctx.words)}">
        ${group.keys.map((key) => html`<option value="${key}" ${key === cat ? html`selected` : ''}>${categoryLabel(key)}</option>`)}
      </optgroup>`)}</select></span>
    </label>
    <div class="field-row">
      <label class="field">
        <span class="field-label lab">${sayHtml('exp.form.amount', ctx.words)}</span>
        <input class="input input-fig" type="text" inputmode="decimal" name="amount" value="${draft.amount || ''}" placeholder="0.00" autocomplete="off" enterkeyhint="done" data-fig data-input="flows.ex-plan-amount">
      </label>
      <label class="field">
        <span class="field-label lab">${sayHtml('exp.form.every', ctx.words)}</span>
        <span class="select"><select name="every" data-change="flows.ex-plan-every">${EVERY.map((key) => html`<option value="${key}" ${key === every ? html`selected` : ''}>${phrase('exp.every.' + key, ctx.words)}</option>`)}</select></span>
      </label>
    </div>
    <p class="cap exp-under">${usual ? html`${sayHtml('exp.form.usual', ctx.words, { amount: inlineMoney(usual.month, { est: true, decimals: 0 }), days: usual.days })}
      <button class="btn-link" type="button" data-action="flows.ex-plan-use" data-cents="${usualEvery(usual.month, every)}">${sayHtml('exp.form.use', ctx.words, { amount: inlineMoney(usualEvery(usual.month, every), { decimals: 0 }), every: often })}</button>`
      : say('exp.form.usual.none', ctx.words, { category: categoryLabel(cat) })}</p>
    ${every === 'monthly' ? '' : html`<label class="field">
      <span class="field-label lab">${sayHtml('exp.form.from', ctx.words)}</span>
      <input class="input" type="date" name="from" value="${draft.from || ctx.today}" data-change="flows.ex-plan-from">
    </label>`}
    <div class="fl-new-acts">
      <button class="btn btn-solid" type="submit">${sayHtml('exp.form.save', ctx.words)}</button>
      <button class="btn" type="button" data-action="flows.ex-plan-close">${sayHtml('flows.plan.form.cancel', ctx.words)}</button>
      ${held ? html`<button class="btn" type="button" data-action="flows.ex-plan-clear" data-cat="${cat}">${sayHtml('exp.form.clear', ctx.words)}</button>` : ''}
    </div>
  </form>`;
}

/* ------------------------------------------------------ what a month may lack */

/** A payment ticked by hand that the bank may already show: one tap says which it was, and nothing is guessed. */
function askBlock(ctx, m) {
  const again = ctx.ui.exAsk;
  const asks = again && !m.asks.some((one) => one.id === again.id && one.day === again.day) ? [...m.asks, ...askAgain(ctx, again)] : m.asks;
  if (!asks.length) return '';
  const act = (one, how, label) => html`<button class="btn" type="button" data-action="flows.paid" data-id="${one.id}" data-day="${one.day}" data-how="${how}">${label}</button>`;
  return html`<div class="exp-asks" role="group" aria-labelledby="exp-asks-h">
    <h3 class="lab" id="exp-asks-h"><b>${say(asks.length === 1 ? 'exp.ask.one' : 'exp.ask', ctx.words, { n: asks.length })}</b></h3>
    <p class="cap">${sayHtml('exp.ask.why', ctx.words)}</p>
    ${asks.map((one) => html`<div class="exp-ask" data-key="${one.id + one.day}">
      <p>${sayHtml('exp.ask.what', ctx.words, { name: html`<b>${one.name}</b>`, amount: typed(one.cents), date: fmtDate(one.day, 'short') })}</p>
      <div class="exp-ask-acts">
        ${one.rows.map(({ tx, key }) => act(one, key, html`${tx.merchant || tx.desc || categoryLabel(tx.category)}, ${inlineMoney(tx.amount)}, ${fmtDate(tx.day, 'short')}`))}
        ${one.cash ? act(one, 'cash', sayHtml('exp.ask.cash', ctx.words)) : ''}
        ${act(one, 'own', sayHtml('exp.ask.own', ctx.words))}
      </div>
    </div>`)}
  </div>`;
}

/** The question put again for a payment already answered, with everything it could have been. */
function askAgain(ctx, again) {
  const entry = ctx.state.recurring.find((one) => one && one.id === again.id);
  if (!entry) return [];
  const { asks, ticks } = paidByHand(ctx.state, ctx.today, ctx.state.settings.rolloverHour || 0, again);
  const is = (one) => one.id === again.id && one.day === again.day;
  const tick = ticks.find(is);
  return asks.some(is) ? asks.filter(is) : tick ? [{ ...tick, cash: true, rows: [] }] : [];
}

/** Beside the total: a payment the month may lack, so the figure never passes for whole. */
function gapLines(ctx, m) {
  const month = fmtMonth(m.ym, 'name');
  const before = m.gaps.filter((one) => one.kind === 'before');
  // in the month under way a payment past its day is among the bills still to come
  const rest = m.gaps.filter((one) => one.kind !== 'before' && !(m.current && one.kind === 'none'));
  const lines = [
    ...rest.map((one) => sayHtml('exp.gap.' + one.kind, ctx.words, { name: one.name, amount: typed(one.cents), date: fmtDate(one.day, 'short'), month, on: one.on ? fmtDate(one.on, 'short') : '', other: one.on ? fmtMonth(monthOf(one.on), 'name') : '' })),
    before.length ? say('exp.gap.before', ctx.words, { names: before.map((one) => one.name).join(' · '), month }) : '',
  ].filter(Boolean);
  return lines.length ? html`<ul class="exp-gaps" role="note">${lines.map((line) => html`<li>${line}</li>`)}</ul>` : '';
}

/** The month above its table: what it cost so far, the day beside it, and what an ordinary day comes to. */
function summary(ctx, m) {
  const month = fmtMonth(m.ym, 'name');
  const status = (one) => phrase('exp.day.' + (one || 'awaiting'), ctx.words);
  const yesterday = dayExpenses(ctx.d.ledger, addDays(m.today, -1));
  const today = dayExpenses(ctx.d.ledger, m.today);
  const day = (label, one) => html`<div class="tally-item"><span class="lab">${label}</span>${money(one.cents, { est: one.est })}<span class="cap">${status(one.status)}</span></div>`;
  return html`<nav class="exp-months" aria-label="${fmtMonth(m.ym)}">
      ${m.prev ? html`<a class="btn-link" href="${dayHref(ctx, m.prev)}" aria-label="${say('exp.month.prev', ctx.words, { month: fmtMonth(monthOf(m.prev)) })}">${icon('chevron-left')}${fmtMonth(monthOf(m.prev), 'short')}</a>` : html`<span></span>`}
      <span class="title exp-title">${m.current ? say('exp.sofar', ctx.words, { month }) : fmtMonth(m.ym)}</span>
      ${m.next ? html`<a class="btn-link" href="${dayHref(ctx, m.next)}" aria-label="${say('exp.month.prev', ctx.words, { month: fmtMonth(monthOf(m.next)) })}">${fmtMonth(monthOf(m.next), 'short')}${icon('chevron-right')}</a>` : html`<span></span>`}
    </nav>
    <div class="exp-sum">
      <p><span class="lab"><b>${m.current ? sayHtml('exp.spent', ctx.words) : say('exp.spent.whole', ctx.words, { month })}</b></span>${money(m.total, { est: m.est, size: 'xl' })}</p>
      ${m.elsewhere ? html`<p class="cap exp-away" role="note">${m.away > 0 ? sayHtml('exp.away.month', ctx.words, { amount: inlineMoney(m.away), month }) : say('exp.away.month.less', ctx.words, { month })}</p>` : ''}
      ${gapLines(ctx, m)}
      <div class="tally tally-s">
        ${m.current ? html`${day(phrase('exp.today', ctx.words), today)}${day(phrase('exp.yesterday', ctx.words), yesterday)}` : ''}
        <div class="tally-item"><span class="lab">${sayHtml('exp.perDay', ctx.words)}</span>${money(m.perDay, { est: true })}<span class="cap">${m.daysIn === 1 ? say('exp.perDay.note.one', ctx.words) : say('exp.perDay.note', ctx.words, { days: m.daysIn })}</span></div>
      </div>
      <p class="exp-mark"><button class="btn" type="button" data-action="app.move"><span class="plus">+</span> ${sayHtml('exp.mark', ctx.words)}</button></p>
    </div>`;
}

function table(ctx, m) {
  const [halves, rest] = [m.groups.slice(0, 2), m.groups.slice(2)];
  return html`<div class="exp-table">
    <div class="exp-halves">${halves.map((group) => groupBlock(ctx, m, group))}</div>
    ${rest.map((group) => groupBlock(ctx, m, group))}
    <p class="exp-line exp-total">
      <span class="lab"><b>${sayHtml('exp.total', ctx.words)}</b></span>${figures(m.dayCents, m.dayEst, m.total, m.est)}
    </p>
  </div>`;
}

/** The bills the month still holds, and what the month comes to with them. Only for the month under way. */
function comingBlock(ctx, m) {
  if (!m.current) return '';
  const month = fmtMonth(m.ym, 'name');
  return html`<div class="exp-coming">
    <div class="sec-head"><h3 class="lab"><b>${sayHtml('exp.due', ctx.words)}</b><i class="sep"></i>${say('exp.due.by', ctx.words, { date: fmtDate(m.end, 'short') })}</h3>${m.due.length ? money(m.dueCents, { est: true }) : ''}</div>
    ${m.due.length ? html`<ul class="rows rows-plain">
      ${m.due.map((one) => html`<li class="row" data-key="${one.id + one.day}"><span class="row-label">${one.name}<em class="row-note">${say(one.overdue ? 'exp.due.late' : 'exp.due.on', ctx.words, { date: fmtDate(one.day, 'dowshort') })}</em></span>${money(one.amount, { est: true, cls: 'row-value' })}</li>`)}
    </ul>
    <p class="row row-total"><span class="row-label"><b>${say('exp.full', ctx.words, { month })}</b></span>${money(m.full, { est: true, cls: 'row-value' })}</p>`
      : html`<p class="cap exp-under">${say('exp.due.none', ctx.words, { month })}</p>`}
  </div>`;
}

function notesBlock(ctx, m) {
  const unfiled = m.groups.find((group) => group.key === 'unfiled');
  const notes = [
    m.late && sayHtml('exp.note.late', ctx.words, { date: fmtDate(m.late, 'dowshort') }),
    m.unposted.count > 0 && sayHtml('exp.note.unposted', ctx.words, { amount: inlineMoney(m.unposted.cents, { est: true }) }),
    unfiled.cents > 0 && sayHtml('exp.note.unfiled', ctx.words, { amount: inlineMoney(unfiled.cents, { est: unfiled.est }) }),
    m.hand.count > 0 && sayHtml('exp.note.hand', ctx.words, { amount: inlineMoney(m.hand.cents, { est: true }) }),
    m.cash > 0 && sayHtml('exp.note.cash', ctx.words, { amount: inlineMoney(m.cash) }),
    m.back > 0 && sayHtml('exp.note.back', ctx.words, { amount: inlineMoney(m.back) }),
    m.partial && say('exp.note.partial', ctx.words, { date: fmtDate(m.from, 'medium') }),
    m.current && m.plan && phrase('exp.note.plan', ctx.words),
    phrase('exp.note.always', ctx.words),
  ].filter(Boolean);
  return html`<div class="exp-notes">
    <div class="sec-head"><h3 class="lab"><b>${sayHtml('exp.notes', ctx.words)}</b></h3></div>
    <ul>${notes.map((note) => html`<li>${note}</li>`)}</ul>
  </div>`;
}

function daysBlock(ctx, m) {
  return html`<details class="exp-days">
    <summary class="btn-link">${sayHtml('exp.days', ctx.words)}</summary>
    ${m.elsewhere ? html`<p class="cap exp-away">${say('exp.away.days', ctx.words, { month: fmtMonth(m.ym, 'name') })}</p>` : ''}
    <ul class="rows rows-plain">
      ${m.days.map((one) => html`<li data-key="${one.day}"><a class="row" href="${dayHref(ctx, one.day)}"${attrs({ 'aria-current': one.day === m.day ? 'date' : null })}>
        <span class="row-label">${fmtDate(one.day, 'dowshort')}${one.bills > 0 ? html`<em class="row-note">${sayHtml('exp.days.bills', ctx.words, { amount: inlineMoney(one.bills) })}</em>` : ''}${one.status === 'awaiting' ? html`<em class="row-note">${sayHtml('exp.day.awaiting', ctx.words)}</em>` : ''}</span>
        ${money(one.cents, { est: one.est, cls: 'row-value' })}
      </a></li>`)}
    </ul>
  </details>`;
}

/** The head both ways of reading share: the name and the switch. */
export function expensesHead(ctx, days) {
  return html`<div class="sec-head">
      <h2 class="lab" id="fl-went-h" tabindex="-1"><b>${sayHtml('exp.head', ctx.words)}</b><i class="sep"></i>${sayHtml(overDays(ctx) ? 'flows.went.note' : 'exp.head.note', ctx.words)}</h2>
    </div>
    ${scopeSwitch(ctx, days)}`;
}

/**
 * The section by month.
 * @param {object} ctx
 * @param {number} days  the page's period, for the switch
 */
export function monthSection(ctx, days) {
  const m = monthExpenses(ctx.state, ctx.now, { ledger: ctx.d.ledger, day: ctx.route.params && ctx.route.params.day });
  return html`<section class="band fl-went exp" aria-labelledby="fl-went-h" data-area="spend">${expensesHead(ctx, days)}
    ${summary(ctx, m)}
    ${askBlock(ctx, m)}
    <div class="exp-parts">
      ${table(ctx, m)}
      <div class="exp-side">${comingBlock(ctx, m)}${notesBlock(ctx, m)}${daysBlock(ctx, m)}</div>
    </div>
  </section>`;
}

/** The Board's block: today, yesterday, this month, and the month's two halves with the bills still to come. */
export function boardExpenses(ctx) {
  const m = monthExpenses(ctx.state, ctx.now, { ledger: ctx.d.ledger });
  const status = (one) => phrase('exp.day.' + (one || 'awaiting'), ctx.words);
  const group = (key) => m.groups.find((one) => one.key === key);
  const day = (label, one) => html`<div class="tally-item"><span class="lab">${label}</span>${money(one.cents, { est: one.est })}<span class="cap">${status(one.status)}</span></div>`;
  const line = (label, cents, est, note) => html`<li class="row"><span class="row-label">${label}${note ? html` <em class="row-note">${note}</em>` : ''}</span>${money(cents, { est, cls: 'row-value' })}</li>`;
  const extra = ['oneoff', 'unfiled'].map(group).filter((one) => one.cents !== 0);
  const name = (key) => (key === 'unfiled' ? phrase('flows.went.unfiled', ctx.words) : phrase('exp.group.' + key, ctx.words));
  return html`<div class="sec-head">
      <h2 class="lab" id="b-exp"><b>${sayHtml('exp.head', ctx.words)}</b><i class="sep"></i>${fmtMonth(m.ym, 'name')}</h2>
      <a class="btn-link" href="#/flows">${sayHtml('exp.board.all', ctx.words)} ›</a>
    </div>
    <div class="exp-board">
      <div class="tally tally-s">${day(phrase('exp.today', ctx.words), { cents: m.dayCents, est: m.dayEst, status: m.dayStatus })}${day(phrase('exp.yesterday', ctx.words), dayExpenses(ctx.d.ledger, addDays(m.today, -1)))}<div class="tally-item"><span class="lab"><b>${sayHtml('exp.thisMonth', ctx.words)}</b></span>${money(m.total, { est: m.est })}</div></div>
      <ul class="rows rows-plain">
        ${line(name('bills'), group('bills').cents, group('bills').est, m.due.length ? sayHtml('exp.board.due', ctx.words, { amount: inlineMoney(m.dueCents, { est: true }), date: fmtDate(m.end, 'short') }) : '')}
        ${line(name('everyday'), group('everyday').cents, group('everyday').est, m.plan ? sayHtml(m.plan.left < 0 ? 'exp.plans.over' : 'exp.plans.left', ctx.words, { left: about(Math.abs(m.plan.left), m.plan.est), plan: typed(m.plan.cents) }) : '')}
        ${group('everyday').rows.filter((one) => one.plan && one.plan.from === 'set').map((one) => html`<li class="row exp-board-plan" data-key="${one.key}"><span class="row-label">${rowName(one.key, ctx.words)}<em class="row-note">${sayHtml(one.plan.left < 0 ? 'exp.plan.over' : 'exp.plan.left', ctx.words, { left: about(Math.abs(one.plan.left), one.plan.est), plan: typed(one.plan.cents) })}</em></span>${money(one.cents, { est: one.est, cls: 'row-value' })}</li>`)}
        ${extra.map((one) => line(name(one.key), one.cents, one.est))}
      </ul>
    </div>
    <p class="exp-mark"><button class="btn" type="button" data-action="app.move"><span class="plus">+</span> ${sayHtml('exp.mark', ctx.words)}</button></p>`;
}

/* ----------------------------------------------------------------- actions */

function undoLast() {
  const label = store.undo();
  if (label) toast(say('flows.undone', (context() || {}).words, { what: String(label).replace(/[.]+$/, '') }));
}

/** One undoable change, and its toast with Undo (never an amount). */
function change(ctx, undo, text, fn) {
  let done = false;
  store.update((s) => { done = !!fn(s); }, { undo });
  if (!done) { if (store.undoLabel === undo) store.undo(); return false; }
  toast(text, { action: phrase('flows.undo', ctx.words), onAction: undoLast });
  return true;
}

function whenDrawn(id, fn) {
  if (typeof document === 'undefined') return;
  const go = () => { const el = document.getElementById(id); if (el) fn(el); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go)); else go();
}

/** The form's content for a category: its plan, or an empty amount every 2 weeks. */
function draftOf(state, cat, today) {
  const held = planFor(state, cat);
  return held ? { cat, amount: fmtPlain(held.cents, { decimals: held.cents % 100 === 0 ? 0 : 2 }), every: held.every, from: held.from || today } : { cat, amount: '', every: 'biweekly', from: today };
}

const canPlan = (cat) => Object.hasOwn(CATEGORIES, cat || '') && cat !== UNFILED && klassOf(cat) !== 'game';

export const expenseActions = {
  /** A line of the table to the other half: Fixed or Flexible, on every device. */
  'flows.kind': ({ data }) => {
    const ctx = context();
    if (!ctx || !data || !data.row || !(BUNDLES[data.row] || CATEGORIES[data.row])) return;
    const name = rowName(data.row, ctx.words);
    change(ctx, phrase('exp.undo.kind', ctx.words), say('exp.toast.' + (data.to === 'fixed' ? 'fixed' : 'flexible'), ctx.words, { name }), (s) => setKind(s, data.row, data.to, nowMs()));
  },
  /** "+ Plan a flexible expense", or a line's own "Set a plan": the form, on that category. The button above it closes it again. */
  'flows.ex-plan': ({ data }) => {
    const ctx = context();
    if (!ctx) return;
    if (data && data.toggle && store.ui.exPlan) { store.setUi({ exPlan: null }); return; }
    const free = ['groceries', 'laundry', 'transit', 'household'].find((key) => !planFor(ctx.state, key)) || 'groceries';
    const cat = data && canPlan(data.cat) ? data.cat : free;
    store.setUi({ exPlan: draftOf(ctx.state, cat, ctx.today) });
    whenDrawn('exp-plan-form', (form) => {
      if (typeof form.scrollIntoView === 'function') form.scrollIntoView({ block: 'center' });
      const amount = typeof form.querySelector === 'function' ? form.querySelector('input[name="amount"]') : null;
      if (amount) amount.focus({ preventScroll: true });
    });
  },
  'flows.ex-plan-cat': ({ el }) => { const ctx = context(); if (ctx && store.ui.exPlan && canPlan(el.value)) store.setUi({ exPlan: draftOf(ctx.state, el.value, ctx.today) }); },
  'flows.ex-plan-every': ({ el }) => { if (store.ui.exPlan && EVERY.includes(el.value)) store.setUi({ exPlan: { ...store.ui.exPlan, every: el.value } }); },
  'flows.ex-plan-from': ({ el }) => { if (store.ui.exPlan) store.ui.exPlan = { ...store.ui.exPlan, from: el.value }; },
  /** The amount being typed: held as it is typed, and drawn again only with the next redraw. */
  'flows.ex-plan-amount': ({ el }) => { if (store.ui.exPlan) store.ui.exPlan = { ...store.ui.exPlan, amount: el.value }; },
  /** What it has cost lately, taken into the field; nothing is saved until Save. */
  'flows.ex-plan-use': ({ data }) => {
    const cents = Number(data && data.cents);
    if (store.ui.exPlan && cents > 0) store.setUi({ exPlan: { ...store.ui.exPlan, amount: fmtPlain(cents, { decimals: 0 }) } });
  },
  'flows.ex-plan-close': () => { store.setUi({ exPlan: null }); whenDrawn('exp-plan-add', (el) => el.focus()); },
  'flows.ex-plan-clear': ({ data }) => {
    const ctx = context();
    if (!ctx || !data || !canPlan(data.cat)) return;
    store.setUi({ exPlan: null });
    change(ctx, phrase('exp.undo.plan', ctx.words), say('exp.toast.plan.clear', ctx.words, { category: categoryLabel(data.cat) }), (s) => setPlan(s, data.cat, null, ctx.today, nowMs()));
  },
  'flows.ex-plan-save': ({ el, values }) => {
    const ctx = context();
    if (!ctx || !values) return;
    const cents = goalCents(values.amount);
    if (!canPlan(values.category) || !(cents > 0) || !EVERY.includes(values.every)) {
      toast(say('exp.toast.plan.bad', ctx.words));
      const amount = el && typeof el.querySelector === 'function' ? el.querySelector('input[name="amount"]') : null;
      if (amount) amount.focus();
      return;
    }
    store.setUi({ exPlan: null });
    change(ctx, phrase('exp.undo.plan', ctx.words), say('exp.toast.plan.set', ctx.words, { category: categoryLabel(values.category) }),
      (s) => setPlan(s, values.category, { cents, every: values.every, from: values.from }, ctx.today, nowMs()));
    whenDrawn('exp-plan-add', (one) => one.focus({ preventScroll: true }));
  },
  /** How a ticked payment was paid: the bank's row named, cash taken out, or neither. */
  'flows.paid': ({ data }) => {
    const ctx = context();
    if (!ctx || !data || !data.id || !data.day || !data.how) return;
    const entry = ctx.state.recurring.find((one) => one && one.id === data.id && one.byHand === true);
    if (!entry) return;
    if (store.ui.exAsk) store.setUi({ exAsk: null });
    change(ctx, phrase('exp.undo.paid', ctx.words), say('exp.toast.paid', ctx.words, { name: entry.name }),
      (s) => setPaid(s, data.id, data.day, data.how, paidSaid(s, data.id, data.day).cents || entry.amount, nowMs()));
  },
  /** The tick taken back, of any month (the checklist shows an earlier month's payment only while it is unpaid). */
  'flows.unpaid': ({ data }) => {
    const ctx = context();
    const entry = ctx && data ? ctx.state.recurring.find((one) => one && one.id === data.id && one.byHand === true) : null;
    if (!entry || !data.day) return;
    change(ctx, phrase('exp.undo.unpaid', ctx.words), say('exp.toast.unpaid', ctx.words, { name: entry.name, date: fmtDate(data.day, 'short') }), (s) => tickByHand(s, data.id, data.day, false, nowMs()));
  },
  /** Ask again how a payment was paid. Nothing changes until it is answered. */
  'flows.paid-ask': ({ data }) => {
    const ctx = context();
    if (!ctx || !data || !data.id || !data.day) return;
    store.setUi({ exAsk: { id: data.id, day: data.day } });
    whenDrawn('exp-asks-h', (el) => { if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center' }); });
  },
};
