/**
 * Imbalances (Chess words) / Cash flow (Finance words): money in and out, the first face of the Analysis cell.
 * The second face is today's Analysis (views/analysis.js); a two-option switch at the top of both moves between them.
 *
 * Sections, top to bottom (one column; from 1100px two, in and out and the queue beside the leaks and the bills):
 *   the face switch · the head and the contents line: Out, In, Plan
 *   expenses        by calendar month, with one day beside it (views/expenses.js), or over the page's period: by class, then
 *                   category, each with its share and change; a category opens its merchants and, outside the daily game,
 *                   the way to its target in the plan; top merchants; the cash caption
 *   the period      30, 90 or 365 days, each against the window of the same length before
 *   in and out      the split bar, money out and money in with their changes, paydays like with like, "Filed by you"
 *   the queue       the moves to file (model/flows.js moveQueue): one line that opens in place under 720px; from
 *                   720px three items and "+ All n". One tap files (the transaction sheet's own save sequence).
 *   leaks           fees and interest, the daily game, small and often, doubled, price rises, still charging after a
 *                   cut; never added up
 *   the Book's bills  the lines that are not subscriptions, by cost a month, and "Open the Book"
 *   subscriptions   Repertoire / Subscriptions (model/flows.js repertoire): on the list, possible (Add, Not one, the
 *                   cadence when it is not known), added by you, "+ Dismissed · n" collapsed, "+ Add a subscription";
 *                   Keep · Review · Cut on every line. Every decision travels in the `flows` section (flowsection.js).
 *   money in        by source, the suggestions, Fig. 1; Development / Prospects (views/inflows.js)
 *   the plan        under both columns (views/flowplan.js): the cuts, the daily game's win line and the category targets
 *                   with what they would free a month, a goal per source, what that is worth in money in, and the
 *                   income ladder as one line; with nothing set, an invitation
 *
 * Honesty: a bank sum is roman; any figure holding a move not yet posted, a reported payment, or a figure scaled to a
 * month or a year is italic with ≈. Cover mode covers every amount (.fig, .row-value, data-fig); counts and shares
 * carry data-cover-keep. The route is #/flows; the period is its view parameter `p` (#/flows?p=90).
 *
 * Actions: flows.period · flows.queue (open the queue in place) · flows.queue-all · flows.file (one tap) ·
 *          flows.sub (Add, Not one, Take off, Restore) · flows.verdict (Keep, Review, Cut) · flows.cad (a suggestion's
 *          cadence) · flows.sub-new (+ Add a subscription) · flows.notice (the notice read) · the plan's (flowplan.js)
 */

import { html, cx } from '../ui/dom.js';
import { store } from '../store.js';
import { context, toast } from '../runtime.js';
import { navigate, setParams } from '../router.js';
import { fmt, fmtSigned, fmtPct } from '../model/money.js';
import { fmtDate, fmtMonth, nowMs } from '../model/dates.js';
import { CADENCES, CATEGORIES, accountLabel, categoryLabel, klassLabel } from '../model/schema.js';
import { correctionReach } from '../model/classify.js';
import { PERIODS, STRAY, UNFILED, bookBills, fileItem, inAndOut, leaks, moveQueue, periodOf, repertoire, whereItWent } from '../model/flows.js';
import { closeNotice, decideLine, decisionsFor, lineHistory, storedFlows } from '../model/flowsection.js';
import { openSheet } from '../router.js';
import { moveGlyph } from '../ui/glyphs.js';
import { money, nearDate } from './parts.js';
import { sayHtml } from '../ui/say.js';
import { phrase, say } from '../model/words.js';
import { depositQueue, figOne, isWalletRefund, lookOf, moneyInBySource, suggestions } from '../model/inlets.js';
import { devSection, inList, inSection, paydayCount } from './inflows.js';
import { flowPlan } from '../model/flowplan.js';
import { contentsLine, planSection, targetLink } from './flowplan.js';
import { expenseActions, expensesHead, monthSection, overDays } from './expenses.js';

/** Items of the queue shown before "+ All n" (from 720px; under it, once opened). */
const QUEUE_FIRST = 3;

/* ----------------------------------------------------------------- helpers */

/** An amount inside a sentence, covered by cover mode; italic with ≈ when it is an estimate. */
function amt(cents, opts = {}) {
  const text = opts.signed ? fmtSigned(cents, { decimals: opts.decimals ?? 2 }) : fmt(cents, { decimals: opts.decimals ?? 2 });
  return html`<span class="${cx('nowrap', opts.est && 'est')}" data-fig>${opts.est ? '≈' : ''}${text}</span>`;
}

/** A count or a share that cover mode leaves readable. */
function keep(text) {
  return html`<span data-cover-keep>${text}</span>`;
}

/** A share in whole percent; a share too small to print says so. */
function pct(fraction, words) {
  if (fraction == null || !Number.isFinite(fraction)) return '—';
  if (fraction > 0 && fraction < 0.005) return phrase('flows.pct.under', words);
  return fmtPct(fraction, 0);
}

function periodOfCtx(ctx) {
  return periodOf(ctx.route.params && ctx.route.params.p);
}

/** The change against the window before, in words: "+$212.00 on the 30 before"; "as in the 30 before" at zero. */
function changeWords(ctx, cents, days, est) {
  if (cents == null) return '';
  if (Math.round(cents) === 0) return say('flows.change.same', ctx.words, { days });
  return sayHtml('flows.change', ctx.words, { change: amt(cents, { signed: true, est }), days });
}

/** The face switch at the top of both faces: Imbalances / Cash flow, and Analysis. */
export function faceSwitch(current, words) {
  const opt = (id, href, label) => html`<a class="seg-opt" href="${href}" ${current === id ? html`aria-current="page"` : ''}>${label}</a>`;
  return html`<nav class="seg seg-block fl-faces" aria-label="${say('flows.faces', words)}">
    ${opt('flows', '#/flows', phrase('page.flows', words))}${opt('analysis', '#/analysis', phrase('page.analysis', words))}
  </nav>`;
}

/* -------------------------------------------------------------- the head */

function head(ctx) {
  return html`<section class="band fl-top" aria-labelledby="fl-h">
    <div class="sec-head sec-head-wrap">
      <h1 class="lab" id="fl-h"><b>${sayHtml('page.flows', ctx.words)}</b><i class="sep"></i>${sayHtml('flows.note', ctx.words)}</h1>
      <span class="lab">${say('flows.to', ctx.words, { date: fmtDate(ctx.today, 'short') })}</span>
    </div>
    ${contentsLine(ctx)}
    ${noticeOf(ctx)}
  </section>`;
}

/** Said when the period, or the one before it, cuts through a month of which another device holds more (model/months.js). */
function awayLine(ctx, days, w) {
  const names = (list) => list.map((ym) => fmtMonth(ym, 'name')).join(' · ');
  const now = ctx.d.ledger.elsewhere(w.from, w.to).short;
  if (now.length) return html`<p class="cap fl-short">${say('flows.away.now', ctx.words, { days, months: names(now) })}</p>`;
  const before = w.comparable ? ctx.d.ledger.elsewhere(w.prevFrom, w.prevTo).short : [];
  return before.length ? html`<p class="cap fl-short">${say('flows.away.before', ctx.words, { days, months: names(before) })}</p>` : '';
}

/** The period of everything under Expenses. */
function periodBand(ctx, days, w) {
  return html`<section class="band fl-when" aria-labelledby="fl-period-lab">
    <div class="fl-period">
      <span class="lab" id="fl-period-lab">${sayHtml('flows.period', ctx.words)}</span>
      <div class="seg seg-fig" role="radiogroup" aria-label="${say('flows.period.aria', ctx.words)}" data-change="flows.period">
        ${PERIODS.map((n) => html`<label class="seg-opt"><input type="radio" name="fl-period" value="${n}" ${n === days ? html`checked` : ''}><span>${n}</span></label>`)}
      </div>
      <span class="cap">${sayHtml('flows.period.days', ctx.words)}</span>
    </div>
    ${w.comparable ? '' : html`<p class="cap fl-short">${w.firstDay
      ? html`${say(ctx.share && ctx.share.on ? 'flows.short' : 'flows.short.own', ctx.words, { date: fmtDate(w.firstDay, 'medium'), days })}${w.covered < days ? ' ' + say('flows.short.part', ctx.words, { days, covered: w.covered }) : ''}`
      : say('flows.short.none', ctx.words)}</p>`}
    ${awayLine(ctx, days, w)}
  </section>`;
}

/* ------------------------------------------------------------- in and out */

/**
 * The captions of In and out's paydays like with like, stream by stream: one for each pay stream whose count differs,
 * named when there are several. A payer with pay streams in two accounts is named by account, so the same name never
 * reads twice; new pay (`fresh`: the stream's first payday falls inside the period) says that the change counts every
 * one of its paydays. A payday fewer is "the missing one", as in the Steady pay rows of the same page.
 * @param {object} paydays  inAndOut's `paydays`: { before, streams: [{ name, now, before, extra, fresh?, accountId? }] }:
 *   `fresh: true` only on a stream new in the period, `accountId` only on the streams of a payer with pay streams in two
 *   accounts; neither key is there otherwise (a plain record's In and out is the older builds', key for key)
 * @param {number} days
 * @param {string} words  the word mode
 * @param {object[]} accounts  the record's accounts
 * @returns {string[]}
 */
export function paydayCaptions(paydays, days, words, accounts) {
  if (!paydays || paydays.before == null) return [];
  const several = paydays.streams.length > 1;
  const seen = new Map();
  for (const one of paydays.streams) seen.set(one.name, (seen.get(one.name) || 0) + 1);
  const byId = new Map((Array.isArray(accounts) ? accounts : []).map((account) => [account.id, account]));
  const nameOf = (one) => (seen.get(one.name) > 1 && byId.has(one.accountId)
    ? say('flows.paydays.account', words, { name: one.name, account: accountLabel(byId.get(one.accountId), words) })
    : one.name);
  return paydays.streams.filter((one) => one.extra !== 0).map((one) => {
    const text = one.fresh
      ? say(one.now === 1 ? 'flows.paydays.new.one' : 'flows.paydays.new.many', words, { now: one.now, days })
      : say('flows.paydays.' + (one.extra > 0 ? 'more' : 'fewer') + (Math.abs(one.extra) === 1 ? '.one' : '.many'), words,
        { paydays: paydayCount(one.now, words), before: one.before, days, extra: Math.abs(one.extra) });
    return several && one.name ? nameOf(one) + ': ' + text : text;
  });
}

function inOutSection(ctx, io, days) {
  const out = io.out;
  const inn = io.in;
  const cover = !!ctx.state.settings.cover;
  const label = cover ? say('flows.io.split.cover', ctx.words) : say('flows.io.split', ctx.words, { out: fmt(out.cents), in: fmt(inn.cents) });
  const inNotes = [];
  const change = changeWords(ctx, inn.change, days, inn.est);
  if (change) inNotes.push(change);
  if (inn.pencil > 0) inNotes.push(sayHtml('flows.in.pencil', ctx.words, { amount: amt(inn.pencil, { est: true }) }));
  if (inn.cash > 0) inNotes.push(sayHtml('flows.in.cash', ctx.words, { amount: amt(inn.cash) }));
  // paydays like with like, source by source (paydayCaptions); "n paydays in each" only when every stream has as many
  // as in the window before
  const p = io.paydays;
  if (p.before != null && p.now > 0 && !p.streams.some((one) => one.extra !== 0)) inNotes.push(say('flows.paydays.same', ctx.words, { paydays: paydayCount(p.now, ctx.words) }));
  const paydayNotes = paydayCaptions(p, days, ctx.words, ctx.state.accounts);
  const join = (parts) => parts.map((part, i) => html`${i ? ' · ' : ''}${part}`);
  return html`<section class="band fl-io" aria-labelledby="fl-io-h" data-area="read">
    <div class="sec-head">
      <h2 class="lab" id="fl-io-h"><b>${sayHtml('flows.io', ctx.words)}</b><i class="sep"></i>${sayHtml('flows.io.last', ctx.words, { days })}</h2>
    </div>
    <figure class="split fl-split">
      <figcaption class="split-labs">
        <span><span class="lab"><b>${sayHtml('flows.io.outShort', ctx.words)}</b></span>${money(out.cents, { est: out.est })}</span>
        <span>${money(inn.cents, { est: inn.est })}<span class="lab"><b>${sayHtml('flows.io.inShort', ctx.words)}</b></span></span>
      </figcaption>
      <nw-split data-island mark="centre" a="${Math.max(0, Math.round(out.cents))}" b="${Math.max(0, Math.round(inn.cents))}" label="${label}"></nw-split>
    </figure>
    <ul class="rows rows-plain fl-io-rows">
      <li class="row">
        <span class="row-label">${sayHtml('flows.io.out', ctx.words)}${out.change != null ? html`<em class="row-note">${changeWords(ctx, out.change, days, out.est)}</em>` : ''}</span>
        <span class="${cx('row-value fig', out.est && 'est')}">${out.est ? html`<span class="approx">≈</span>` : ''}${fmt(out.cents)}</span>
      </li>
      <li class="row">
        <span class="row-label">${sayHtml('flows.io.in', ctx.words)}${inNotes.length ? html`<em class="row-note">${join(inNotes)}</em>` : ''}${paydayNotes.map((note) => html`<em class="row-note">${note}</em>`)}</span>
        <span class="${cx('row-value fig', inn.est && 'est')}">${inn.est ? html`<span class="approx">≈</span>` : ''}${fmt(inn.cents)}</span>
      </li>
      <li class="row">
        <span class="row-label">${sayHtml('flows.filed', ctx.words)}<em class="row-note">${sayHtml('flows.filed.note', ctx.words)}</em></span>
        <span class="row-value fl-pct" data-cover-keep>${io.filed == null ? say('flows.filed.none', ctx.words) : say('flows.filed.share', ctx.words, { pct: pct(io.filed, ctx.words) })}</span>
      </li>
    </ul>
    ${inn.pencil > 0 ? html`<p class="cap fl-note">${sayHtml('flows.in.pencilNote', ctx.words)}</p>` : ''}
  </section>`;
}

/* ---------------------------------------------------------------- the queue */

function queueItem(ctx, item) {
  const label = categoryLabel(item.guess);
  const why = item.guess === UNFILED
    ? say('flows.queue.uncat', ctx.words)
    : item.tier === 1 ? say('flows.queue.look', ctx.words, { category: label }) : say('flows.queue.guess', ctx.words, { category: label });
  // a money-out item whose refunds wait beside it says that its one tap files them too (they follow its rule, 3.3)
  const scope = item.catchAll ? say('flows.queue.one', ctx.words) : item.direction === 'in' ? say('flows.queue.refunds', ctx.words)
    : item.refunds > 0 ? say('flows.queue.all.refunds', ctx.words) : say('flows.queue.all', ctx.words);
  // the count and its sum stay together: when the line wraps, they wrap as one under the name
  return html`<li class="fl-q-item" data-key="${item.key}">
    <p class="fl-q-line">
      <span class="fl-q-name">${item.merchant || say('flows.queue.uncat', ctx.words)}</span>
      <span class="fl-q-fig"><span class="fl-q-n" data-cover-keep>${item.count}×</span><span class="fig fl-q-amt">${fmt(item.amount)}</span></span>
    </p>
    <p class="cap fl-q-why">${why} · ${scope} · ${say('flows.queue.last', ctx.words, { date: fmtDate(item.last, 'short') })}</p>
    <div class="chips fl-q-chips" role="group" aria-label="${item.merchant || say('flows.queue.uncat', ctx.words)}">
      ${item.chips.map((category, i) => html`<button class="${cx('chip', i === 0 && category === item.guess && 'fl-q-guess')}" type="button" data-action="flows.file" data-key="${item.key}" data-cat="${category}"
        aria-label="${say('flows.queue.chip.aria', ctx.words, { merchant: item.merchant, category: categoryLabel(category) })}">${i === 0 && category === item.guess ? '✓ ' : ''}${categoryLabel(category)}</button>`)}
      ${item.moneyIn ? html`<button class="chip" type="button" data-action="flows.money-in" data-id="${item.txId}" aria-label="${say('flows.queue.moneyIn.aria', ctx.words, { merchant: item.merchant })}">${sayHtml('flows.queue.moneyIn', ctx.words)}</button>` : ''}
      <button class="chip" type="button" data-action="app.sheet" data-sheet="tx" data-id="${item.txId}" aria-label="${say('flows.queue.more.aria', ctx.words, { merchant: item.merchant })}">${sayHtml('flows.queue.more', ctx.words)}</button>
    </div>
  </li>`;
}

function queueSection(ctx, q, dq) {
  const ui = ctx.ui.flQueue || {};
  const open = !!ui.open;
  const all = !!ui.all;
  const nOut = q.items.length;
  const nIn = dq.items.length;
  const n = nIn + nOut;
  const moves = q.moves === 1 ? phrase('flows.queue.moves.one', ctx.words) : say('flows.queue.moves.many', ctx.words, { n: q.moves });
  const items = nOut === 1 ? phrase('flows.queue.items.one', ctx.words) : say('flows.queue.items.many', ctx.words, { n: nOut });
  // money in first, under its own label, because deposits are few and each one is large; three a side from 720px
  const more = nIn > QUEUE_FIRST || nOut > QUEUE_FIRST;
  return html`<section data-area="spend" class="${cx('band fl-q', open && 'is-open', all && 'is-all', !n && 'is-empty')}" id="fl-q" aria-labelledby="fl-q-h">
    <div class="sec-head fl-q-head">
      <h2 class="lab" id="fl-q-h" tabindex="-1"><b>${sayHtml('flows.queue', ctx.words)}</b><i class="sep"></i>${keep(say('flows.queue.count', ctx.words, { in: nIn, out: nOut }))}</h2>
      ${n ? html`<button class="btn-link fl-q-toggle" type="button" data-action="flows.queue" aria-expanded="${open ? 'true' : 'false'}" aria-controls="fl-q-body">${open ? sayHtml('flows.queue.close', ctx.words) : html`${sayHtml('flows.queue.open', ctx.words)} ›`}</button>` : ''}
    </div>
    ${n ? html`<div class="fl-q-body" id="fl-q-body">
      ${inList(ctx, dq)}
      ${nOut ? html`<div class="fl-q-side" data-side="out">
        ${nIn ? html`<p class="fl-grp-head fl-q-side-head"><span class="lab"><b>${sayHtml('flows.queue.out', ctx.words)}</b> · ${keep(String(nOut))}</span></p>` : ''}
        <p class="cap fl-q-lead">${sayHtml('flows.queue.lead', ctx.words, { moves: keep(moves), items: keep(items) })}</p>
        <ol class="fl-q-list">${q.items.map((item) => queueItem(ctx, item))}</ol>
      </div>` : ''}
      ${more ? html`<p class="fl-q-more"><button class="btn-link" type="button" data-action="flows.queue-all" aria-expanded="${all ? 'true' : 'false'}" aria-controls="fl-q-body">${all ? say('flows.queue.fewer', ctx.words) : say('flows.queue.allN', ctx.words, { n })}</button></p>` : ''}
    </div>` : html`<p class="cap fl-q-none">${sayHtml('flows.queue.none', ctx.words)}</p>`}
  </section>`;
}

/* ----------------------------------------------------------- where it went */

/**
 * One category. `held`: its target in the plan. The share of the target is of what the category costs a month, the lines
 * marked to cut kept (`whole`): this is money that was spent, and a verdict changes no figure here. None is read under 14 days.
 */
function categoryRow(ctx, row, held) {
  const ofTarget = held && held.whole > 0 ? pct(held.whole / held.cents, ctx.words) : '';
  const cash = row.category === 'cash_withdrawal' && row.amount > 0;
  return html`<details class="fl-cat" data-key="${row.category}">
    <summary class="fl-cat-sum">
      <span class="fl-cat-name">${categoryLabel(row.category)}${cash ? html`<em class="row-note">${sayHtml('flows.went.cashRow', ctx.words)}</em>` : ''}${ofTarget ? html`<em class="row-note">${sayHtml('flows.went.target.of', ctx.words, { pct: keep(ofTarget) })}</em>` : ''}</span>
      <span class="${cx('fig fl-cat-amt', row.est && 'est')}">${row.est ? html`<span class="approx">≈</span>` : ''}${fmt(row.amount)}</span>
      <span class="fl-chg">${row.change != null ? amt(row.change, { signed: true, est: row.est }) : ''}</span>
      <span class="fl-share" style="${'--p:' + (Math.min(1, Math.max(0, row.share)) * 100).toFixed(1) + '%'}" aria-hidden="true"><i></i></span>
    </summary>
    <div class="fl-cat-body">
      ${row.merchants.length ? html`<ul class="fl-merchants" aria-label="${say('flows.went.merchants', ctx.words)}">
        ${row.merchants.map((m) => html`<li data-key="${m.elsewhere ? 'elsewhere' : m.mkey}"><span class="fl-m-name">${m.elsewhere ? say('flows.went.away', ctx.words) : m.merchant || say('flows.queue.uncat', ctx.words)}</span><span class="fl-q-n" data-cover-keep>${m.elsewhere ? '' : html`${m.count}×`}</span><span class="${cx('fig', m.est && 'est')}">${m.est ? html`<span class="approx">≈</span>` : ''}${fmt(m.amount)}</span></li>`)}
      </ul>` : ''}
      ${targetLink(ctx, row.category, held)}
    </div>
  </details>`;
}

function wentSection(ctx, went, days, plan) {
  const targets = new Map(plan.targets.map((one) => [one.category, one]));
  const head = expensesHead(ctx, days);
  if (!went.groups.length) {
    return html`<section class="band fl-went" aria-labelledby="fl-went-h" data-area="spend">${head}<p class="cap">${sayHtml('flows.went.none', ctx.words, { days })}</p></section>`;
  }
  return html`<section class="band fl-went" aria-labelledby="fl-went-h" data-area="spend">${head}
    <div class="fl-groups">
      ${went.groups.map((group) => html`<div class="fl-grp" data-key="${group.klass}">
        <p class="fl-grp-head">
          <span class="lab"><b>${group.klass === UNFILED ? sayHtml('flows.went.unfiled', ctx.words) : group.klass === STRAY ? sayHtml('flows.went.other', ctx.words) : klassLabel(group.klass, ctx.words)}</b></span>
          <span class="${cx('fig fl-cat-amt', group.est && 'est')}">${group.est ? html`<span class="approx">≈</span>` : ''}${fmt(group.amount)}</span>
          <span class="fl-chg">${group.klass === UNFILED
            ? html`<button class="btn-link" type="button" data-action="flows.queue" data-open="1">${sayHtml('flows.went.file', ctx.words)} ↓</button>`
            : group.change != null ? amt(group.change, { signed: true, est: group.est }) : ''}</span>
        </p>
        ${group.rows.map((row) => categoryRow(ctx, row, targets.get(row.category) || null))}
      </div>`)}
    </div>
    <p class="fl-total">
      <span class="lab"><b>${sayHtml('flows.went.all', ctx.words)}</b></span>
      <span class="${cx('fig fl-cat-amt', went.est && 'est')}">${went.est ? html`<span class="approx">≈</span>` : ''}${fmt(went.total)}</span>
      <span class="fl-chg">${went.change != null ? amt(went.change, { signed: true, est: went.est }) : ''}</span>
    </p>
    ${went.top.length ? html`<p class="cap fl-top-m"><b class="lab">${sayHtml('flows.went.top', ctx.words)}</b> ${went.top.map((m, i) => html`${i ? ' · ' : ''}<span class="nowrap">${m.merchant}</span> ${keep(m.count + '×')} ${amt(m.amount, { est: m.est })}`)}</p>` : ''}
    ${went.cash > 0 ? html`<p class="cap fl-note">${sayHtml('flows.went.cash', ctx.words)}</p>` : ''}
    <p class="cap fl-note">${sayHtml('flows.went.foot', ctx.words)}</p>
  </section>`;
}

/* ------------------------------------------------------------------- leaks */

function leakRow(key, label, detail, figure, year) {
  return html`<li class="row fl-leak" data-key="${key}">
    <span class="row-label">${label}${detail ? html`<em class="row-note">${detail}</em>` : ''}</span>
    <span class="fl-leak-figs">${figure}${year}</span>
  </li>`;
}

function leakFig(cents, est) {
  return html`<span class="${cx('fig fl-leak-fig', est && 'est')}">${est ? html`<span class="approx">≈</span>` : ''}${fmt(cents, { decimals: 0 })}</span>`;
}

function yearFig(cents) {
  return html`<span class="fig est fl-leak-year"><span class="approx">≈</span>${fmt(cents, { decimals: 0 })}</span>`;
}

function leaksSection(ctx, l, days) {
  const rows = [];
  if (l.fees) {
    const glyph = l.fees.penalty ? html`${moveGlyph('??', { words: ctx.words })} ` : '';
    const parts = l.fees.parts.map((part, i) => html`${i ? ' · ' : ''}${part.label || say('flows.leak.fees.unnamed', ctx.words)} <span class="nowrap">${amt(part.cents)}${part.penalty ? html` ${moveGlyph('??', { words: ctx.words })}` : ''}</span>`);
    rows.push(leakRow('fees', html`${glyph}${sayHtml('flows.leak.fees', ctx.words)}`, parts, leakFig(l.fees.cents, l.fees.est), yearFig(l.fees.year)));
  }
  if (l.game) {
    const detail = html`${sayHtml('flows.leak.game.stops', ctx.words, { n: keep(String(l.game.stops)), mean: amt(l.game.mean, { decimals: 0 }) })}${l.game.change != null && Math.round(l.game.change) !== 0 ? html` · ${changeWords(ctx, l.game.change, days, l.game.est)}` : ''} · <a class="btn-link fl-inline-link" href="#/analysis">${sayHtml('flows.leak.game.link', ctx.words)}</a>`;
    rows.push(leakRow('game', sayHtml('flows.leak.game', ctx.words), detail, leakFig(l.game.cents, l.game.est), yearFig(l.game.year)));
  }
  if (l.small) {
    const detail = l.small.named.map((one, i) => html`${i ? ' · ' : ''}<span class="nowrap">${one.merchant} ${keep(one.count + '×')}</span>`);
    rows.push(leakRow('small', sayHtml('flows.leak.small', ctx.words), detail, leakFig(l.small.cents, l.small.est), yearFig(l.small.year)));
  }
  for (const d of l.doubled) {
    const name = d.kind === 'family' ? say('flows.family.' + d.name, ctx.words) : d.name;
    const detail = html`${d.lines.map((line, i) => html`${i ? ' · ' : ''}<span class="nowrap">${line.name}</span>`)}${d.kind === 'accounts' ? html` · ${say('flows.leak.doubled.accounts', ctx.words, { n: d.accounts })}` : ''}`;
    rows.push(leakRow('doubled:' + d.kind + ':' + d.name, html`${sayHtml('flows.leak.doubled', ctx.words)} · ${name}`, detail, leakFig(d.cents, d.est), yearFig(d.year)));
  }
  for (const r of l.rises) {
    // a rise read from a charge still pending is italic with ≈, as every figure holding an unposted move is
    const detail = sayHtml('flows.leak.rise.detail', ctx.words, { from: amt(r.from), to: amt(r.to, { est: r.est }), date: fmtDate(r.day, 'short') });
    const step = html`<span class="${cx('fig fl-leak-fig', r.est && 'est')}">${r.est ? html`<span class="approx">≈</span>` : ''}+${fmt(r.step)}</span>`;
    rows.push(leakRow('rise:' + r.id, html`${sayHtml('flows.leak.rise', ctx.words)} · ${r.name}`, detail, step, yearFig(r.year)));
  }
  for (const c of l.still || []) {
    // still charging after a cut: the latest charge the bank reported more than 3 days after the cut's day
    const detail = sayHtml('flows.leak.still.detail', ctx.words, { amount: amt(c.cents, { est: c.est }), date: nearDate(ctx.today, c.day), cut: nearDate(ctx.today, c.cut) });
    rows.push(leakRow('still:' + c.id, html`${sayHtml('flows.leak.still', ctx.words)} · ${c.name}`, detail, leakFig(c.cents, c.est), yearFig(c.year)));
  }
  return html`<section class="band fl-leaks" aria-labelledby="fl-leaks-h" data-area="spend">
    <div class="sec-head">
      <h2 class="lab" id="fl-leaks-h"><b>${sayHtml('flows.leaks', ctx.words)}</b><i class="sep"></i>${sayHtml('flows.leaks.note', ctx.words)}</h2>
      <span class="lab fl-leak-cols"><span>${say('flows.io.last', ctx.words, { days })}</span><span>${say('flows.leaks.year', ctx.words)}</span></span>
    </div>
    ${rows.length ? html`<ul class="rows rows-plain fl-leak-rows">${rows}</ul>
      <p class="cap fl-note">${sayHtml('flows.leaks.overlap', ctx.words)}${l.doubled.length ? html` ${sayHtml('flows.leaks.use', ctx.words)}` : ''}</p>`
      : html`<p class="cap">${sayHtml('flows.leaks.none', ctx.words, { days })}</p>`}
  </section>`;
}

/* ------------------------------------------------------------- the bills */

/**
 * A bill's cadence, how its amount is known and its next day, as the Book says them: an amount is roman only where it is
 * labelled as the last one the bank reported ("as last charged"); a price that varies, or a line by hand not charged yet,
 * is an estimate (ARCHITECTURE 10 c).
 */
function billNote(ctx, line) {
  const cadence = CADENCES[line.cadence] ? CADENCES[line.cadence].label.toLowerCase() : '';
  const known = line.variable ? say('flows.bills.varies', ctx.words) : line.est ? say('flows.bills.expected', ctx.words) : say('flows.bills.last', ctx.words);
  const next = line.next ? say('flows.bills.next', ctx.words, { date: nearDate(ctx.today, line.next) }) : '';
  return [cadence, known, next].filter(Boolean).join(' · ');
}

function billsSection(ctx, bills) {
  const head = html`<div class="sec-head">
      <h2 class="lab" id="fl-bills-h"><b>${sayHtml('flows.bills', ctx.words)}</b></h2>
      ${bills.count ? html`<span class="lab">${sayHtml('flows.bills.month', ctx.words, { amount: amt(bills.perMonth, { est: true, decimals: 0 }) })}</span>` : ''}
    </div>`;
  const more = bills.count - bills.lines.length;
  return html`<section class="band fl-bills" aria-labelledby="fl-bills-h">${head}
    ${bills.count ? html`<ul class="rows rows-plain">
      ${bills.lines.map((line) => html`<li class="row" data-key="${line.id}">
        <span class="row-label">${line.name}<em class="row-note">${billNote(ctx, line)}</em></span>
        <span class="${cx('row-value fig', line.est && 'est')}">${line.est ? html`<span class="approx">≈</span>` : ''}${fmt(line.amount)}</span>
      </li>`)}
    </ul>` : html`<p class="cap">${sayHtml('flows.bills.none', ctx.words)}</p>`}
    <p class="cap fl-note">${more > 0 ? html`${say('flows.bills.more', ctx.words, { n: more })}. ` : ''}${sayHtml('flows.bills.subs', ctx.words)} <a class="btn-link fl-inline-link" href="#/book">${sayHtml('flows.bills.open', ctx.words)}</a></p>
  </section>`;
}

/* ------------------------------------------------------------------ render */

export function render(ctx) {
  const days = periodOfCtx(ctx);
  const opts = { ledger: ctx.d.ledger };
  // In and out reads no filing (PAYDAYS (c)); money in by source reads the filings once for the queue, the section, the
  // suggestions and Fig. 1, and All earned's change from the In and out shown here
  const look = lookOf(ctx.state);
  const io = inAndOut(ctx.state, ctx.now, days, opts);
  const q = moveQueue(ctx.state, ctx.now, opts);
  const l = leaks(ctx.state, ctx.now, days, opts);
  const subs = repertoire(ctx.state, ctx.now, opts);
  const bills = bookBills(ctx.state, ctx.today, { listed: subs.listed });
  const inOpts = { ...opts, look };
  const dq = depositQueue(ctx.state, ctx.now, inOpts);
  const sec = moneyInBySource(ctx.state, ctx.now, days, { ...inOpts, io });
  const offers = suggestions(ctx.state, ctx.now, inOpts);
  const fig = figOne(ctx.state, ctx.now, inOpts);
  // the plan reads the period's leaks, and Where it went the plan's paces
  const plan = flowPlan(ctx.state, ctx.now, days, { ...inOpts, leaks: l });
  // a wallet refund in the spending queue also offers "It was money in" (G.7.3)
  for (const item of q.items) {
    const tx = item.catchAll && item.direction === 'in' ? ctx.state.txs.find((one) => one.id === item.txId) : null;
    item.moneyIn = !!tx && isWalletRefund(tx, ctx.state);
  }
  return html`<div class="fl">
    ${faceSwitch('flows', ctx.words)}
    ${head(ctx)}
    ${overDays(ctx) ? wentSection(ctx, whereItWent(ctx.state, ctx.now, days, opts), days, plan) : monthSection(ctx, days)}
    ${periodBand(ctx, days, io.window)}
    <div class="cols fl-cols">
      <div class="col col-7">${inOutSection(ctx, io, days)}${queueSection(ctx, q, dq)}</div>
      <div class="col col-5">${leaksSection(ctx, l, days)}${billsSection(ctx, bills)}${subsSection(ctx, subs)}${inSection(ctx, sec, offers, fig, dq.items.length)}${devSection(ctx, sec)}</div>
    </div>
    ${planSection(ctx, plan, offers)}
  </div>`;
}

/* ---------------------------------------------------------- the notice */

/**
 * Said once after the first round of this version: where two devices had seeded different values, the one the merge
 * kept (the same on every device), and this device's value it replaced. Amounts are covered by cover mode.
 */
function noticeOf(ctx) {
  const notice = ctx.state.share && Array.isArray(ctx.state.share.flowsNotice) ? ctx.state.share.flowsNotice : [];
  if (!notice.length) return '';
  // each decision is named by the line of this device it reaches (the file holds no name the bank printed)
  const lines = ctx.state.recurring.filter(Boolean);
  const nameOf = new Map();
  for (const [id, one] of decisionsFor(storedFlows(ctx.state), lines, lineHistory(ctx.state)).byLine) {
    const rec = lines.find((line) => String(line.id) === id);
    for (const key of one.keys) if (rec && !nameOf.has(key)) nameOf.set(key, rec.name || rec.mkey);
  }
  const lineName = (key) => nameOf.get(key) || say('flows.notice.line', ctx.words);
  const verdictWord = (v) => (v ? say('flows.verdict.' + v, ctx.words) : say('flows.verdict.none', ctx.words));
  const items = notice.map((one) => {
    if (one.kind === 'target') {
      return sayHtml('flows.notice.target', ctx.words, { category: categoryLabel(one.key), now: amt(one.now, { decimals: 0 }), was: amt(one.was, { decimals: 0 }) });
    }
    if (one.kind === 'active') return say('flows.notice.active', ctx.words, { name: lineName(one.key), now: one.now === false ? say('flows.notice.out', ctx.words) : say('flows.notice.in', ctx.words) });
    if (one.kind === 'added') {
      // a line added by hand on two devices: its name now, and the amount kept in place of this device's (or the name)
      const now = one.now || {};
      const was = one.was || {};
      return now.amount !== was.amount
        ? sayHtml('flows.notice.added', ctx.words, { name: String(now.name || ''), now: amt(now.amount), was: amt(was.amount) })
        : say('flows.notice.addedName', ctx.words, { name: String(now.name || ''), was: String(was.name || '') });
    }
    return say('flows.notice.verdict', ctx.words, { name: lineName(one.key), now: verdictWord(one.now), was: verdictWord(one.was) });
  });
  return html`<div class="fl-notice" role="status">
    <p class="cap"><b class="lab">${sayHtml('flows.notice.lab', ctx.words)}</b> ${sayHtml('flows.notice', ctx.words)} ${items.map((item, i) => html`${i ? '; ' : ''}${item}`)}.</p>
    <button class="btn-link" type="button" data-action="flows.notice">${sayHtml('flows.notice.close', ctx.words)}</button>
  </div>`;
}

/* ------------------------------------------------------- the subscriptions */

const VERDICTS = ['keep', 'review', 'cut'];

function verdictChips(ctx, item) {
  return html`<div class="chips fl-s-verdict" role="group" aria-label="${say('flows.verdict.aria', ctx.words, { name: item.name })}">
    ${VERDICTS.map((v) => html`<button class="chip" type="button" data-action="flows.verdict" data-id="${item.id}" data-verdict="${v}" aria-pressed="${item.verdict === v ? 'true' : 'false'}">${say('flows.verdict.' + v + '.chip', ctx.words)}</button>`)}
  </div>`;
}

/**
 * A line's cadence, how its price is known and its next day, as the bills say them: an amount is roman only labelled as
 * the bank last charged it; a price that varies reads "varies", a line not charged yet "no charge yet", both italic with ≈.
 */
function subNote(ctx, item) {
  const cadence = item.cadence && CADENCES[item.cadence] ? CADENCES[item.cadence].label.toLowerCase() : '';
  if (!item.charged) return [cadence, say('flows.subs.noCharge', ctx.words)].filter(Boolean).join(' · ');
  const known = item.variable ? say('flows.bills.varies', ctx.words) : item.est ? say('flows.bills.expected', ctx.words) : say('flows.bills.last', ctx.words);
  const next = item.next ? say('flows.bills.next', ctx.words, { date: nearDate(ctx.today, item.next) }) : '';
  return [cadence, known, next].filter(Boolean).join(' · ');
}

function subAmount(item) {
  return html`<span class="${cx('row-value fig', item.est && 'est')}">${item.est ? html`<span class="approx">≈</span>` : ''}${fmt(item.amount)}</span>`;
}

function listRow(ctx, item, tag) {
  return html`<li class="fl-s-item" data-key="${item.id}">
    <p class="fl-s-line"><span class="fl-s-name">${item.name}${tag ? html` <span class="bk-tag">${sayHtml('flows.subs.added', ctx.words)}</span>` : ''}</span>${subAmount(item)}</p>
    <p class="cap fl-s-why">${subNote(ctx, item)}${item.kind === 'line' && !tag ? html` · <button class="btn-link fl-s-off" type="button" data-action="flows.sub" data-id="${item.id}" data-to="off">${sayHtml('flows.subs.off', ctx.words)}</button>` : ''}</p>
    ${verdictChips(ctx, item)}
  </li>`;
}

/** Each point a suggestion scored, as a phrase of its reason line. */
function reasonsOf(ctx, item) {
  return item.reasons.map((why) => {
    if (why === 'kind') return say('flows.subs.why.kind', ctx.words, { category: categoryLabel(item.line.category || 'other') });
    if (why === 'once') return say('flows.subs.why.once', ctx.words, { date: fmtDate(item.last, 'short') });
    // only a seller of many products (Apple, Google Play, Microsoft) is said to sell one-offs; a rule for one service
    // says what was scored, never more about the seller than Networth knows
    if (why === 'rule' && !item.seller) return say('flows.subs.why.ruleOne', ctx.words);
    return say('flows.subs.why.' + why, ctx.words);
  }).join('; ');
}

function possibleRow(ctx, item) {
  const cads = (ctx.ui.flCad || {});
  const chosen = cads[item.id] || 'annual';
  const switcher = item.cadence ? '' : html`<span class="fl-s-cad"><span class="cap">${sayHtml('flows.subs.every', ctx.words)}</span>
    <span class="seg" role="radiogroup" aria-label="${say('flows.subs.cad.aria', ctx.words, { name: item.name })}" data-change="flows.cad" data-id="${item.id}">
      ${[['monthly', 'month'], ['annual', 'year'], ['other', 'other']].map(([value, word]) => html`<label class="seg-opt"><input type="radio" name="${'fl-cad-' + item.id}" value="${value}" ${chosen === value ? html`checked` : ''}><span>${say('flows.subs.cad.' + word, ctx.words)}</span></label>`)}
    </span></span>`;
  return html`<li class="fl-s-item" data-key="${item.id}">
    <p class="fl-s-line"><span class="fl-s-name">${say('flows.subs.maybe', ctx.words, { name: item.name })}</span>${subAmount({ ...item, est: false })}</p>
    <p class="cap fl-s-why">${reasonsOf(ctx, item)}</p>
    <div class="fl-s-acts">${switcher}
      <span class="chips"><button class="chip" type="button" data-action="flows.sub" data-id="${item.id}" data-to="add">${sayHtml('flows.subs.add', ctx.words)}</button><button class="chip" type="button" data-action="flows.sub" data-id="${item.id}" data-to="not">${sayHtml('flows.subs.not', ctx.words)}</button></span>
    </div>
  </li>`;
}

function subsSection(ctx, subs) {
  const ui = ctx.ui.flSubs || {};
  const shown = ui.more ? subs.possible : subs.possible.slice(0, 6);
  const head = html`<div class="sec-head">
      <h2 class="lab" id="fl-subs-h" tabindex="-1"><b>${sayHtml('flows.subs', ctx.words)}</b><i class="sep"></i>${sayHtml('flows.subs.note', ctx.words)}</h2>
      ${subs.perMonth > 0 ? html`<span class="lab">${sayHtml('flows.bills.month', ctx.words, { amount: amt(subs.perMonth, { est: true, decimals: 0 }) })} · ${sayHtml('flows.subs.year', ctx.words, { amount: amt(subs.perYear, { est: true, decimals: 0 }) })}</span>` : ''}
    </div>`;
  // the head's two figures count one scope (the list and the lines added by you); the groups give counts only
  const group = (key, count) => html`<p class="fl-grp-head fl-s-head"><span class="lab"><b>${sayHtml(key, ctx.words)}</b> · ${keep(String(count))}</span></p>`;
  return html`<section class="band fl-subs" aria-labelledby="fl-subs-h">${head}
    ${subs.list.length
      ? html`${group('flows.subs.list', subs.list.length)}
        <ul class="fl-s-list">${subs.list.map((item) => listRow(ctx, item, false))}</ul>`
      : html`<p class="cap">${sayHtml('flows.subs.none', ctx.words)}</p>`}
    ${subs.possible.length ? html`${group('flows.subs.possible', subs.possible.length)}
      <ul class="fl-s-list">${shown.map((item) => possibleRow(ctx, item))}</ul>
      ${subs.possible.length > 6 ? html`<p class="fl-q-more"><button class="btn-link" type="button" data-action="flows.subs-more" aria-expanded="${ui.more ? 'true' : 'false'}">${ui.more ? say('flows.queue.fewerSix', ctx.words) : say('flows.queue.allN', ctx.words, { n: subs.possible.length })}</button></p>` : ''}` : ''}
    ${subs.dismissed.length ? html`<details class="fl-s-gone">
      <summary class="btn-link">${sayHtml('flows.subs.dismissed', ctx.words)} · ${keep(String(subs.dismissed.length))}</summary>
      <ul class="rows rows-plain">${subs.dismissed.map((item) => html`<li class="row" data-key="${item.id}">
        <span class="row-label">${item.name}</span>
        <button class="btn-link" type="button" data-action="flows.sub" data-id="${item.id}" data-to="restore">${sayHtml('flows.subs.restore', ctx.words)}</button>
      </li>`)}</ul>
    </details>` : ''}
    ${subs.added.length ? html`${group('flows.subs.added', subs.added.length)}
      <ul class="fl-s-list">${subs.added.map((item) => listRow(ctx, item, true))}</ul>` : ''}
    <p class="fl-s-new"><button class="btn-link" type="button" data-action="flows.sub-new">+ ${sayHtml('flows.subs.new', ctx.words)}</button></p>
    <p class="cap fl-note">${sayHtml('flows.leaks.use', ctx.words)} ${sayHtml('flows.subs.yearly', ctx.words)}</p>
  </section>`;
}

/* ----------------------------------------------------------------- actions */

function undoLast() {
  const label = store.undo();
  if (label) toast(say('flows.undone', (context() || {}).words, { what: String(label).replace(/[.]+$/, '') }));
}

/** The item of the repertoire an action names, as the page drew it. */
function subItem(ctx, id) {
  const subs = repertoire(ctx.state, ctx.now, { ledger: ctx.d.ledger });
  return [...subs.list, ...subs.possible, ...subs.dismissed, ...subs.added].find((item) => item.id === id) || null;
}

/** The line in the record a decision is written on: the Book line itself, or the merchant's series (no line yet). */
function lineIn(state, item) {
  return item.kind === 'line' ? state.recurring.find((rec) => rec.id === item.id) || null : item.line;
}

export const actions = {
  ...expenseActions,
  /** Add, Not one, Take off or Restore a subscription: written to the `flows` section in one undoable update. */
  'flows.sub': ({ data }) => {
    const ctx = context();
    if (!ctx || !data || !data.id) return;
    const item = subItem(ctx, data.id);
    if (!item) return;
    const to = data.to;
    const cad = !item.cadence && to === 'add' ? ((ctx.ui.flCad || {})[item.id] || 'annual') : null;
    if (cad === 'other') {
      // another cadence than a month or a year: the full form, the merchant chosen (a line added by hand)
      store.setUi({ recurringPick: { mkey: item.mkey, name: item.name, amount: item.amount, day: item.last }, recurringForm: null });
      openSheet('recurring', { sub: '1' });
      return;
    }
    const value = to === 'add' ? true : to === 'restore' ? null : false;
    // each action says its own name in the toast and in the Undo
    const act = to === 'add' ? 'add' : to === 'restore' ? 'restore' : to === 'off' ? 'off' : 'not';
    const words = phrase('flows.undo.sub.' + act, ctx.words);
    const at = nowMs();
    let done = false;
    store.update((s) => {
      const line = lineIn(s, item);
      if (line) done = !!decideLine(s, line, 'sub', value, at, cad ? { cad } : {});
    }, { undo: words });
    if (!done) { if (store.undoLabel === words) store.undo(); return; }
    toast(say('flows.toast.sub.' + act, ctx.words, { name: item.name }), { action: phrase('flows.undo', ctx.words), onAction: undoLast });
  },
  /** Keep, Review or Cut on a subscription; a second tap on the same one clears it. A cut carries its day. */
  'flows.verdict': ({ data }) => {
    const ctx = context();
    if (!ctx || !data || !data.id || !VERDICTS.includes(data.verdict)) return;
    const item = subItem(ctx, data.id);
    if (!item || item.kind !== 'line') return;
    const next = item.verdict === data.verdict ? null : data.verdict;
    const words = phrase('flows.undo.verdict', ctx.words);
    const at = nowMs();
    let done = false;
    store.update((s) => {
      const line = lineIn(s, item);
      if (line) done = !!decideLine(s, line, 'verdict', next, at);
    }, { undo: words });
    if (!done) { if (store.undoLabel === words) store.undo(); return; }
    toast(say('flows.toast.verdict.' + (next || 'none'), ctx.words, { name: item.name }), { action: phrase('flows.undo', ctx.words), onAction: undoLast });
  },
  /** The cadence of a suggestion seen once: a month, a year, or another (kept in the interface state until Add). */
  'flows.cad': ({ ev, data }) => {
    const value = ev && ev.target ? ev.target.value : null;
    if (!data || !data.id || !['monthly', 'annual', 'other'].includes(value)) return;
    store.setUi({ flCad: { ...(store.ui.flCad || {}), [data.id]: value } });
  },
  /** Every suggestion, or the best six. */
  'flows.subs-more': () => {
    const ui = store.ui.flSubs || {};
    store.setUi({ flSubs: { ...ui, more: !ui.more } });
  },
  /** "+ Add a subscription": the entry sheet, the recent merchants first. */
  'flows.sub-new': () => {
    store.setUi({ recurringPick: null, recurringForm: null, recurringAll: false });
    openSheet('recurring', { sub: '1' });
  },
  /** The notice of the values another device replaced, read: it is not said again. */
  'flows.notice': () => {
    store.update((s) => { closeNotice(s); });
  },
  /** The period: 30, 90 or 365 days, kept in the address (#/flows?p=90). */
  'flows.period': ({ ev }) => {
    const value = ev && ev.target ? ev.target.value : null;
    const days = periodOf(value);
    setParams({ p: days === 30 ? null : String(days) });
  },
  /** Expenses by calendar month, or over the last 30, 90 or 365 days (then the page's own period). */
  'flows.scope': ({ ev }) => {
    const value = ev && ev.target ? ev.target.value : null;
    if (value === 'month') { setParams({ by: null }); return; }
    const days = periodOf(value);
    setParams({ by: 'days', day: null, p: days === 30 ? null : String(days) });
  },
  /** Under 720px the queue is one line that opens in place; "File ↓" in Expenses opens it too. */
  'flows.queue': ({ data }) => {
    const ui = store.ui.flQueue || {};
    const open = data && data.open === '1' ? true : !ui.open;
    store.setUi({ flQueue: { ...ui, open } });
    // the Board's line leads here (data-go) and opens the queue in place
    if (data && data.go) navigate(data.go);
    if (open && data && data.open === '1' && typeof document !== 'undefined') {
      const go = () => {
        const el = document.getElementById('fl-q');
        if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
        const head = document.getElementById('fl-q-h');
        if (head && typeof head.focus === 'function') head.focus({ preventScroll: true });
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go)); else go();
    }
  },
  /** "+ All n": every item of the queue, or back to three. */
  'flows.queue-all': () => {
    const ui = store.ui.flQueue || {};
    store.setUi({ flQueue: { ...ui, open: true, all: !ui.all } });
  },
  /** One tap: file the item to the category, through the transaction sheet's own save sequence, in one undoable update. */
  'flows.file': ({ data }) => {
    const ctx = context();
    if (!ctx || !data || !data.key || !CATEGORIES[data.cat]) return;
    const item = moveQueue(ctx.state, ctx.now, { ledger: ctx.d.ledger }).items.find((one) => one.key === data.key);
    if (!item) return;
    const tx = ctx.state.txs.find((one) => one.id === item.txId);
    const reach = tx ? correctionReach(ctx.state, tx) : { count: item.count };
    const words = phrase('flows.undo.filed', ctx.words);
    const at = nowMs();
    let done = false;
    store.update((s) => { done = fileItem(s, item, data.cat, at, ctx.now).filed; }, { undo: words });
    if (!done) { if (store.undoLabel === words) store.undo(); return; }
    const vars = { merchant: item.merchant, category: categoryLabel(data.cat) };
    const counted = reach.count === 1 ? phrase('flows.queue.moves.one', ctx.words) : say('flows.queue.moves.many', ctx.words, { n: reach.count });
    // the refunds that followed the money-out rule are named apart, as the transaction sheet's toast names them (3.3)
    const refunds = !item.catchAll && item.direction !== 'in' && !reach.kept ? reach.refunds || 0 : 0;
    const message = item.catchAll
      ? say('flows.toast.one', ctx.words, vars)
      : refunds > 0
        ? say('flows.toast.all.outRefunds', ctx.words, {
          ...vars, count: counted,
          refunds: refunds === 1 ? phrase('tx.toast.refundCount.one', ctx.words) : say('tx.toast.refundCount.many', ctx.words, { count: refunds }),
        })
        : say('flows.toast.all.' + (item.direction === 'in' ? 'in' : 'out'), ctx.words, { ...vars, count: counted });
    toast(message, { action: phrase('flows.undo', ctx.words), onAction: undoLast });
  },
};
