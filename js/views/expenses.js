/**
 * Expenses: the first section of money in and out (views/flows.js), and its block under net worth on the Board.
 *
 * By month, the way it opens: a calendar month and one day of it side by side, by category: the necessities and bills, the
 * everyday spending (transportation, eating out and recreation each one figure, with its parts named under it), one-off
 * purchases and what has no category yet; then the bills still to come, the month in all, what the figures leave out and
 * every day of the month. Over 30, 90 or 365 days it is "Where it went" as before, with its comparisons (views/flows.js).
 *
 * A row opens the purchases in it; a purchase opens its own sheet, where its category is changed. "+ Mark an expense" opens
 * the purchase sheet, for one the bank has not sent yet.
 *
 * Honesty: a bank sum is roman; a figure that holds a move not yet posted, or a bill still to come, is italic with ≈.
 * Cover mode covers every amount. The month and the day are the address's `day` (#/flows?day=2026-11-30); the days are its
 * `by=days` with the page's period `p`.
 *
 * Actions: flows.scope (By month, 30, 90 or 365 days)
 */

import { html, attrs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { fmtDate, fmtMonth, monthOf, addDays } from '../model/dates.js';
import { categoryLabel } from '../model/schema.js';
import { PERIODS } from '../model/flows.js';
import { BUNDLES, dayExpenses, monthExpenses } from '../model/expenses.js';
import { phrase, say } from '../model/words.js';
import { sayHtml } from '../ui/say.js';
import { inlineMoney, money, recentList } from './parts.js';
import { targetLink } from './flowplan.js';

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

function row(ctx, m, one, targets) {
  const name = rowName(one.key, ctx.words);
  const accounts = new Map(ctx.state.accounts.map((account) => [account.id, account]));
  const month = fmtMonth(m.ym, 'name');
  const single = BUNDLES[one.key] ? null : one.key;
  return html`<details class="exp-row" data-key="${one.key}">
    <summary class="exp-line">
      <span class="exp-name">${name}${BUNDLES[one.key] && one.parts.length
        ? one.parts.map((part) => html`<em class="row-note">${categoryLabel(part.category)} ${inlineMoney(part.cents, { est: part.est })}</em>`) : ''}</span>
      ${figures(one.day, one.dayEst, one.cents, one.est)}
    </summary>
    <div class="exp-open">
      ${one.txs.length ? html`${recentList(ctx, one.txs.map((tx) => ({
        tx, account: accounts.get(tx.accountId) || null, isNew: false, provisional: tx.source === 'manual' && tx.inBalance !== true,
      })), { cls: 'exp-list', label: say('exp.row.list', ctx.words, { name, month }) })}
      <p class="cap">${sayHtml('exp.row.fix', ctx.words)}</p>` : html`<p class="cap">${say(m.current ? 'exp.row.none' : 'exp.row.none.whole', ctx.words, { month })}</p>`}
      ${single ? targetLink(ctx, single, targets.get(single) || null) : ''}
    </div>
  </details>`;
}

function groupBlock(ctx, m, group, targets) {
  const bills = group.key === 'bills';
  const unfiled = group.key === 'unfiled';
  if (!group.rows.length && !bills) return '';
  return html`<div class="exp-group" data-key="${group.key}">
    <p class="exp-line exp-head">
      <span class="lab"><b>${unfiled ? sayHtml('flows.went.unfiled', ctx.words) : sayHtml('exp.group.' + group.key, ctx.words)}</b>${unfiled
        ? html` <button class="btn-link" type="button" data-action="flows.queue" data-open="1">${sayHtml('flows.went.file', ctx.words)} ↓</button>` : ''}</span>
      ${figures(group.day, group.dayEst, group.cents, group.est)}
    </p>
    ${group.rows.map((one) => row(ctx, m, one, targets))}
    ${bills ? html`<p class="cap exp-under">${group.rows.length ? '' : html`${say('exp.group.bills.none', ctx.words, { month: fmtMonth(m.ym, 'name') })} `}<a class="btn-link" href="#/book">${sayHtml('exp.group.bills.link', ctx.words)}</a></p>` : ''}
  </div>`;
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
      <div class="tally tally-s">
        ${m.current ? html`${day(phrase('exp.today', ctx.words), today)}${day(phrase('exp.yesterday', ctx.words), yesterday)}` : ''}
        <div class="tally-item"><span class="lab">${sayHtml('exp.perDay', ctx.words)}</span>${money(m.perDay, { est: true })}<span class="cap">${m.daysIn === 1 ? say('exp.perDay.note.one', ctx.words) : say('exp.perDay.note', ctx.words, { days: m.daysIn })}</span></div>
      </div>
      <p class="exp-mark"><button class="btn" type="button" data-action="app.move"><span class="plus">+</span> ${sayHtml('exp.mark', ctx.words)}</button></p>
    </div>`;
}

function table(ctx, m, targets) {
  const step = (to, dir) => (to
    ? html`<a class="exp-step" href="${dayHref(ctx, to)}" aria-label="${say('exp.day.prev', ctx.words, { day: fmtDate(to, 'dowshort') })}">${icon('chevron-' + dir)}</a>` : html`<span class="exp-step"></span>`);
  return html`<div class="exp-table">
    <p class="exp-line exp-cols">
      <span class="lab">${sayHtml('exp.col.what', ctx.words)}</span>
      <span class="lab exp-pick">${step(m.dayPrev, 'left')}<b>${m.day === m.today ? phrase('exp.today', ctx.words) : fmtDate(m.day, 'short')}</b>${step(m.dayNext, 'right')}</span>
      <span class="lab exp-month"><b>${fmtMonth(m.ym, 'name')}</b></span>
    </p>
    ${m.groups.map((group) => groupBlock(ctx, m, group, targets))}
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
    m.cash > 0 && sayHtml('exp.note.cash', ctx.words, { amount: inlineMoney(m.cash) }),
    m.back > 0 && sayHtml('exp.note.back', ctx.words, { amount: inlineMoney(m.back) }),
    m.partial && say('exp.note.partial', ctx.words, { date: fmtDate(m.from, 'medium') }),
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
 * @param {{ targets: { category: string }[] }} plan  flowplan.flowPlan: the targets a category's row leads to
 */
export function monthSection(ctx, days, plan) {
  const m = monthExpenses(ctx.state, ctx.now, { ledger: ctx.d.ledger, day: ctx.route.params && ctx.route.params.day });
  const targets = new Map(plan.targets.map((one) => [one.category, one]));
  return html`<section class="band fl-went exp" aria-labelledby="fl-went-h" data-area="spend">${expensesHead(ctx, days)}
    ${summary(ctx, m)}
    <div class="exp-parts">
      ${table(ctx, m, targets)}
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
        ${line(name('bills'), group('bills').cents, group('bills').est)}
        ${line(name('everyday'), group('everyday').cents, group('everyday').est)}
        ${extra.map((one) => line(name(one.key), one.cents, one.est))}
        ${m.due.length ? line(phrase('exp.due', ctx.words), m.dueCents, true, say('exp.due.by', ctx.words, { date: fmtDate(m.end, 'short') })) : ''}
      </ul>
    </div>
    <p class="exp-mark"><button class="btn" type="button" data-action="app.move"><span class="plus">+</span> ${sayHtml('exp.mark', ctx.words)}</button></p>`;
}
