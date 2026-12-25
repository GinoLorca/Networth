/**
 * The plan (The plan / Plan), the last section of money in and out (views/flows.js): what the owner's cuts, the daily
 * game's win line and the category targets would free a month; a goal per source with its progress; what the plan is
 * worth in money in; and the income ladder as one line. Model: model/flowplan.js, and forecast.incomeLadder.
 *
 * With nothing set it reads as an invitation: the daily game, which is in it already, and three ways in.
 *
 * Honesty: a sum of posted bank rows and an amount the owner typed are roman; a pace, a rate, a saving and money not yet
 * at the bank are italic with ≈. What is supposed also carries SCENARIO: the head while the section prints a what-if
 * figure, the bridge always. Cover mode covers every amount, a filled field too; days, shares and names stay.
 *
 * Actions: flows.target (a target set, changed or cleared: its field, and Clear it) · flows.target-new (the form, a
 *          category chosen) · flows.target-save · flows.target-cancel · flows.go (scroll to a part of the page, after
 *          going to it when it is on another). A goal is set on its source's sheet (views/sheet-inlet.js), the take-home
 *          share by Analysis' analysis.set.
 */

import { html, cx } from '../ui/dom.js';
import { store } from '../store.js';
import { context, toast } from '../runtime.js';
import { navigate } from '../router.js';
import { fmtPct, fmtPlain } from '../model/money.js';
import { nowMs } from '../model/dates.js';
import { CATEGORIES, categoryLabel, klassLabel, klassOf } from '../model/schema.js';
import { KLASS_ORDER, UNFILED } from '../model/flows.js';
import { noteTarget } from '../model/flowsection.js';
import { MIN_ANNUALISED_DAYS } from '../model/forecast.js';
import { goalCents } from '../model/inlets.js';
import { PLAN_PACE_DAYS } from '../model/flowplan.js';
import { sayHtml } from '../ui/say.js';
import { phrase, say } from '../model/words.js';
import { inlineMoney, money, nearDate, scenarioTag, setField } from './parts.js';

/** Names shown of a list before "and n more". */
const NAMES_SHOWN = 3;

/* ----------------------------------------------------------------- helpers */

/** An estimate in whole dollars, inside a sentence. */
const about = (cents) => inlineMoney(cents, { est: true, decimals: 0 });
/** The owner's own amount inside a sentence: roman, to the cent only when it has cents. */
const exact = (cents) => inlineMoney(cents, { decimals: cents % 100 === 0 ? 0 : 2 });
/** Money received, in whole dollars. */
const received = (cents, est) => inlineMoney(cents, { est, decimals: 0 });
/** Parts of a line, " · " between. */
const dots = (parts) => parts.filter(Boolean).map((part, i) => html`${i ? ' · ' : ''}${part}`);
/** At most three of a list, then "and n more". */
const some = (ctx, items) => (items.length > NAMES_SHOWN
  ? [...items.slice(0, NAMES_SHOWN), say('flows.bills.more', ctx.words, { n: items.length - NAMES_SHOWN })] : items);

const monthly = (ctx, amount) => sayHtml('flows.bills.month', ctx.words, { amount });
const yearly = (ctx, amount) => sayHtml('flows.subs.year', ctx.words, { amount });

/** What stands at a row's right: an amount a month, "held", or "—" while nothing is read. Cover mode covers its .fig alone. */
const figure = (body) => html`<span class="fl-p-fig">${body}</span>`;
const freed = (ctx, cents) => figure(monthly(ctx, money(cents, { est: true, decimals: 0 })));
const worth = (ctx, read, cents) => (!read ? figure('—') : cents ? freed(ctx, cents) : figure(say('flows.plan.held', ctx.words)));

/** A day inside a sentence: on one line, with its year when that is not this one. */
const dayWords = (ctx, day) => nearDate(ctx.today, day).replace(/ /g, '\u00a0');

/** "A pace is read from day 14 on record; 9 so far." */
const paceYoung = (ctx, plan) => say('flows.plan.target.young', ctx.words, { day: PLAN_PACE_DAYS, n: plan.window.covered });

function partRow(key, label, notes, value) {
  return html`<li class="row" data-key="${key}">
    <span class="row-label">${label}${notes.filter(Boolean).map((note) => html`<em class="row-note">${note}</em>`)}</span>
    ${value}
  </li>`;
}

function groupHead(ctx, key) {
  return html`<h3 class="fl-grp-head fl-s-head"><span class="lab"><b>${sayHtml(key, ctx.words)}</b><i class="sep"></i>${sayHtml(key + '.note', ctx.words)}</span></h3>`;
}

/* -------------------------------------------------------- what would be freed */

const CUT_WORDS = { still: 'flows.plan.cut.still', due: 'flows.plan.cut.next', missed: 'flows.plan.cut.missed', new: 'flows.plan.cut.new', quiet: 'flows.plan.cut.quiet' };

function cutRow(ctx, cut) {
  const day = (one) => (one.day ? dayWords(ctx, one.day) : '');
  const running = cut.lines.map((one) => sayHtml(CUT_WORDS[one.state], ctx.words, { name: one.name, date: day(one), amount: one.cents == null ? '' : inlineMoney(one.cents, { est: one.est }) }));
  const stopped = some(ctx, cut.stopped.map((one) => say('flows.plan.cut.' + (one.day ? 'stoppedOne' : one.quiet ? 'quiet' : 'stoppedNever'), ctx.words, { name: one.name, date: day(one) })));
  // a line whose cut frees nothing for another reason, in the words of its own sheet
  const apart = some(ctx, cut.apart.map((one) => say('flows.plan.cut.apartOne', ctx.words, { name: one.name, why: phrase('book.idle.' + one.why, ctx.words) })));
  return partRow('cut', sayHtml('flows.plan.cut', ctx.words), [
    running.length ? dots(some(ctx, running)) : '',
    stopped.length ? say('flows.plan.cut.stopped', ctx.words, { list: stopped.join('; ') }) : '',
    apart.length ? say('flows.plan.cut.apart', ctx.words, { list: apart.join('; ') }) : '',
  ], running.length ? freed(ctx, cut.perMonth) : '');
}

/** The daily game against its win line, one phrase when a workday and a day off share it; before the match begins, when it does. */
function gameRow(ctx, plan) {
  const { game } = plan;
  const label = sayHtml('flows.leak.game', ctx.words);
  if (!game) return partRow('game', label, [say('flows.plan.game.young', ctx.words, { day: ctx.d.matchFromDay, n: ctx.d.historyDays })], figure('—'));
  const line = game.work === game.off ? sayHtml('flows.plan.game.line', ctx.words, { work: exact(game.work) })
    : sayHtml('flows.plan.game.lines', ctx.words, { work: exact(game.work), off: exact(game.off) });
  return partRow('game', label, [dots([
    line,
    plan.read ? sayHtml('flows.plan.game.pace', ctx.words, { amount: inlineMoney(game.pace, { est: true }) }) : paceYoung(ctx, plan),
    plan.read && !game.save && game.under ? sayHtml('flows.plan.game.under', ctx.words, { amount: about(game.under) }) : '',
    game.cutOut ? say('flows.plan.target.less', ctx.words) : '',
  ])], worth(ctx, plan.read, game.save));
}

/* ------------------------------------------------------------------ targets */

const fieldText = (cents) => fmtPlain(cents, { decimals: cents % 100 === 0 ? 0 : 2 });

function targetItem(ctx, plan, one) {
  return html`<li class="fl-s-item" id="${'fl-t-' + one.category}" data-key="${one.category}" tabindex="-1">
    <div class="fl-s-line"><span class="fl-s-name fl-p-name">${categoryLabel(one.category)}
      ${setField({ action: 'flows.target', value: fieldText(one.cents), prefix: '$', width: 3, label: say('flows.went.target.aria', ctx.words, { category: categoryLabel(one.category) }), extra: { 'data-cat': one.category } })}</span>
      ${worth(ctx, plan.read, one.save)}</div>
    <p class="cap fl-s-why">${dots([
      plan.read ? sayHtml('flows.plan.target.pace', ctx.words, { amount: about(one.pace) }) : paceYoung(ctx, plan),
      plan.read && !one.save && one.under ? sayHtml('flows.plan.target.under', ctx.words, { amount: about(one.under) }) : '',
      one.cutOut ? say('flows.plan.target.less', ctx.words) : '',
    ])}</p>
  </li>`;
}

/** A target on a category of the daily game, set before the plan: counted nowhere, and cleared here. */
function gameTargetItem(ctx, one) {
  return html`<li class="fl-s-item" id="${'fl-t-' + one.category}" data-key="${'game-' + one.category}" tabindex="-1">
    <p class="cap fl-s-why">${sayHtml('flows.plan.target.game', ctx.words, { category: categoryLabel(one.category), amount: exact(one.cents) })}
      <button class="btn-link" type="button" data-action="flows.target" data-cat="${one.category}" data-to="none">${sayHtml('flows.plan.target.clear', ctx.words)}</button></p>
  </li>`;
}

/** The categories a target can be set on now: those with none (and `kept`), outside the daily game and Uncategorized, by class. */
function freeCategories(state, kept) {
  const held = state.settings.targets || {};
  return KLASS_ORDER.filter((klass) => klass !== 'game').map((klass) => ({
    klass, keys: Object.keys(CATEGORIES).filter((key) => key !== UNFILED && klassOf(key) === klass && (key === kept || !(held[key] > 0))),
  })).filter((group) => group.keys.length);
}

/** The category the form opens on when none was asked for: the widest of the period, else the first free one. */
function firstFree(plan, groups) {
  const free = groups.flatMap((group) => group.keys);
  return plan.widest && free.includes(plan.widest.category) ? plan.widest.category : free[0] || null;
}

/**
 * The form set in place: a category and an amount a month. Its category is the one it opened on or the owner chose
 * (`ui.flTarget.cat`), whatever the page reads meanwhile: a period, the bank or another device never moves it. The amount
 * typed is held beside it (`amount`), so the form keeps both when it moves with what is around it.
 */
function targetForm(ctx, plan) {
  const draft = ctx.ui.flTarget;
  const groups = draft ? freeCategories(ctx.state, draft.cat) : [];
  if (!groups.length) return '';
  const chosen = groups.some((group) => group.keys.includes(draft.cat)) ? draft.cat : firstFree(plan, groups);
  return html`<form class="fl-new fl-p-form" id="fl-target-form" data-submit="flows.target-save" novalidate>
    <div class="field-row">
      <label class="field">
        <span class="field-label lab">${sayHtml('flows.plan.form.category', ctx.words)}</span>
        <span class="select"><select name="category" data-change="flows.target-cat">${groups.map((group) => html`<optgroup label="${klassLabel(group.klass, ctx.words)}">
          ${group.keys.map((key) => html`<option value="${key}" ${key === chosen ? html`selected` : ''}>${categoryLabel(key)}</option>`)}
        </optgroup>`)}</select></span>
      </label>
      <label class="field">
        <span class="field-label lab">${sayHtml('flows.plan.form.amount', ctx.words)}</span>
        <input class="input input-fig" type="text" inputmode="decimal" name="amount" value="${draft.amount || ''}" placeholder="0.00" autocomplete="off" enterkeyhint="done" data-fig data-input="flows.target-amount">
      </label>
    </div>
    <div class="fl-new-acts">
      <button class="btn btn-solid" type="submit">${sayHtml('flows.plan.form.save', ctx.words)}</button>
      <button class="btn" type="button" data-action="flows.target-cancel">${sayHtml('flows.plan.form.cancel', ctx.words)}</button>
    </div>
  </form>`;
}

function targetsPart(ctx, plan) {
  const groups = freeCategories(ctx.state);
  const any = plan.targets.length || plan.gameTargets.length;
  return html`${any ? html`${groupHead(ctx, 'flows.plan.targets')}
    <ul class="fl-s-list">${plan.targets.map((one) => targetItem(ctx, plan, one))}${plan.gameTargets.map((one) => gameTargetItem(ctx, one))}</ul>` : ''}
    ${groups.length ? html`<p class="fl-s-new"><button class="btn-link" id="fl-target-add" type="button" data-action="flows.target-new" data-toggle="1" data-first="${firstFree(plan, groups)}" aria-expanded="${ctx.ui.flTarget ? 'true' : 'false'}">+ ${sayHtml('flows.plan.target.add', ctx.words)}</button></p>
    ${targetForm(ctx, plan)}` : ''}`;
}

/* ---------------------------------------------------------------- the total */

/** What the total supposes, in words: the cuts while one runs, the win line and the targets once their pace is read. */
function partsOf(ctx, plan) {
  const parts = [];
  const lines = plan.cut.lines.length;
  const targets = plan.targets.length;
  if (lines) parts.push([lines === 1 ? 'cut' : 'cuts', lines === 1]);
  if (plan.game && plan.read) parts.push(['game', true]);
  if (targets && plan.read) parts.push([targets === 1 ? 'target' : 'targets', targets === 1]);
  const names = parts.map(([key]) => phrase('flows.plan.part.' + key, ctx.words));
  return {
    one: parts.length === 1 && parts[0][1],
    text: names.length > 1 ? names.slice(0, -1).join(', ') + ' ' + phrase('flows.plan.and', ctx.words) + ' ' + names[names.length - 1] : names[0] || '',
  };
}

function totalPart(ctx, plan) {
  const parts = partsOf(ctx, plan);
  if (!plan.read || !parts.text) return '';
  if (!plan.total.perMonth) return html`<p class="fl-p-total fl-p-none">${sayHtml('flows.plan.total.none', ctx.words)}</p>`;
  return html`<div class="fl-p-total">
    <p class="fl-p-if">${say(parts.one ? 'flows.plan.total.one' : 'flows.plan.total', ctx.words, { parts: parts.text })}</p>
    <p class="fl-p-sum"><span class="fl-p-month">${monthly(ctx, money(plan.total.perMonth, { est: true, decimals: 0 }))}</span><span class="fl-p-year">${yearly(ctx, money(plan.total.perYear, { est: true, decimals: 0 }))}</span></p>
  </div>`;
}

function paceCaption(ctx, plan, supposed) {
  if (!plan.read) return '';
  const { covered, days } = plan.window;
  return html`<p class="cap fl-note">${say(covered < days ? 'flows.plan.cap.short' : 'flows.plan.cap', ctx.words, { days, n: covered })}${supposed ? ' ' + say('flows.plan.cap.scenario', ctx.words) : ''}</p>`;
}

/* -------------------------------------------------------------- the invitation */

/** One way into the plan: what it is, what it takes, and its one button, with what opens under it. */
function way(ctx, key, note, act) {
  return html`<li class="fl-p-way" data-key="${'way-' + key}">
    <h3 class="fl-p-way-name">${sayHtml('flows.plan.way.' + key, ctx.words)}</h3>
    <p class="cap fl-s-why">${note}</p>
    <div class="fl-p-way-act">${act}</div>
  </li>`;
}

/** The plan with nothing set: what is in it already, and the three ways in, side by side where there is room. */
function invitation(ctx, plan, offers, supposed) {
  const { game, widest, read } = plan;
  const lead = game && game.save ? sayHtml('flows.plan.lead.game', ctx.words, { amount: about(game.save), year: about(game.save * 12) })
    : say(game && read ? 'flows.plan.lead.held' : 'flows.plan.lead.none', ctx.words);
  const sources = plan.without.length;
  const caption = paceCaption(ctx, plan, supposed);
  return html`<div class="cols">
      <div class="col col-7"><p class="fl-p-lead">${lead} ${sayHtml('flows.plan.lead.add', ctx.words)}</p></div>
      <div class="col col-5"><ul class="rows rows-plain fl-p-rows fl-p-only">${gameRow(ctx, plan)}</ul></div>
    </div>
    <ul class="fl-p-ways">
      ${way(ctx, 'cut', say('flows.plan.way.cut.note', ctx.words),
        html`<button class="btn-link" type="button" data-action="flows.go" data-to="fl-subs-h">${sayHtml('flows.plan.way.cut.go', ctx.words)} ↑</button>`)}
      ${way(ctx, 'target', widest ? sayHtml('flows.plan.way.target.note', ctx.words, { category: categoryLabel(widest.category), amount: about(widest.pace) }) : say('flows.plan.way.target.bare', ctx.words),
        html`<button class="btn-link" id="fl-target-add" type="button" data-action="flows.target-new" data-toggle="1" ${widest ? html`data-cat="${widest.category}"` : html`data-first="${firstFree(plan, freeCategories(ctx.state))}"`} aria-expanded="${ctx.ui.flTarget ? 'true' : 'false'}">${sayHtml('flows.plan.way.target.go', ctx.words)}</button>${targetForm(ctx, plan)}`)}
      ${way(ctx, 'goal', say(sources ? 'flows.plan.way.goal.note' : offers && offers.shown.length ? 'flows.plan.way.goal.offer' : 'flows.plan.way.goal.bare', ctx.words),
        sources ? goalPick(ctx, plan) : addSource(ctx, false))}
    </ul>
    ${plan.gameTargets.length ? html`<ul class="fl-s-list fl-p-aside">${plan.gameTargets.map((one) => gameTargetItem(ctx, one))}</ul>` : ''}
    <div class="cols">
      ${caption ? html`<div class="col col-7">${caption}</div>` : ''}
      <div class="${caption ? 'col col-5' : 'col col-12'}">${ladderPart(ctx)}</div>
    </div>`;
}

/* ---------------------------------------------------------------- objectives */

const addSource = (ctx, plus = true) => html`<button class="btn-link" type="button" data-action="app.sheet" data-sheet="inlet">${plus ? '+ ' : ''}${sayHtml('inlets.dev.add', ctx.words)}</button>`;

/** "+ Set an objective": the sources with none, each opening its sheet at the goal. */
function goalPick(ctx, plan) {
  return html`<details class="fl-s-gone fl-p-pick" data-key="goal-pick">
    <summary class="btn-link">${sayHtml('flows.plan.goal.add', ctx.words)}</summary>
    <p class="cap" id="fl-goal-pick">${sayHtml('flows.plan.goal.pick', ctx.words)}</p>
    <div class="chips fl-q-chips" role="group" aria-labelledby="fl-goal-pick">
      ${plan.without.map((one) => html`<button class="chip" type="button" data-action="app.sheet" data-sheet="inlet" data-at="goal" data-id="${one.id}">${one.name || '—'}</button>`)}
    </div>
  </details>`;
}

/** The share of a goal in whole percent: never 100% of a goal still short, nor 0% of one begun. */
function shareOf(ctx, one) {
  if (one.fraction > 0 && one.fraction < 0.005) return phrase('flows.pct.under', ctx.words);
  return fmtPct(one.state === 'short' ? Math.min(0.99, one.fraction) : one.fraction, 0);
}

function rateWords(ctx, one) {
  if (one.state === 'none') return say('inlets.dev.row', ctx.words);
  if (one.state === 'early') return say('flows.plan.goal.young', ctx.words, { day: MIN_ANNUALISED_DAYS, n: one.days });
  // a One-off paid in these months says what it brought; one paid only before them reads like any other source
  if (one.kind === 'oneoff' && one.received > 0) return sayHtml('flows.plan.goal.once', ctx.words, { amount: received(one.received, one.est) });
  // a source gone quiet says since when: its rate over the year still holds what it brought before
  const last = one.last ? ', ' + say('flows.plan.goal.last', ctx.words, { date: dayWords(ctx, one.last) }) : '';
  if (one.per === 'year' && one.full) return html`${sayHtml('flows.plan.goal.got', ctx.words, { amount: received(one.rate, one.est) })}${last}`;
  const span = one.full ? say('flows.plan.goal.year', ctx.words) : say('flows.plan.goal.days', ctx.words, { n: one.days });
  return html`${one.per === 'month' ? monthly(ctx, about(one.rate)) : yearly(ctx, about(one.rate))}, ${span}${last}`;
}

/** What is short, or that the goal is met and by how much; '' while no rate is read. */
function gapWords(ctx, one) {
  if (one.state === 'early') return '';
  if (one.short > 0) {
    const month = one.short < 100 ? inlineMoney(one.short, { est: true }) : about(one.short);
    return one.per === 'month' ? sayHtml('flows.plan.goal.short.month', ctx.words, { amount: month, year: about(one.shortYear) })
      : sayHtml('flows.plan.goal.short.year', ctx.words, { year: about(one.shortYear), amount: month });
  }
  return one.over > 0 ? sayHtml('flows.plan.goal.over.' + one.per, ctx.words, { amount: about(one.over) }) : say('flows.plan.goal.met', ctx.words);
}

function goalItem(ctx, one) {
  const gap = gapWords(ctx, one);
  const goal = money(one.goal, { decimals: one.goal % 100 === 0 ? 0 : 2 });
  // with no rate read yet the bar is a bare frame and says nothing: it is neither 0% nor all still to go
  const label = one.state === 'early' ? html`aria-hidden="true"` : html`role="img" aria-label="${say('flows.plan.goal.aria', ctx.words, { pct: shareOf(ctx, one), name: one.name })}"`;
  return html`<li class="fl-s-item fl-p-goal" data-key="${one.id}">
    <div class="fl-s-line"><span class="fl-s-name"><button class="btn-link fl-in-open" type="button" data-action="app.sheet" data-sheet="inlet" data-id="${one.id}">${one.name || '—'}</button>${one.focus ? html` <span class="bk-tag fl-in-focus">${sayHtml('inlets.focus', ctx.words)}</span>` : ''}</span>
      ${figure(one.per === 'month' ? monthly(ctx, goal) : yearly(ctx, goal))}</div>
    <div class="${cx('bar bar-ink fl-p-bar', one.state === 'early' && 'is-unread')}" style="${'--p:' + (one.fraction * 100).toFixed(1) + '%'}" ${label}>${one.fraction > 0 ? html`<i></i>` : ''}</div>
    <p class="cap fl-s-why">${rateWords(ctx, one)}</p>
    ${gap ? html`<p class="cap fl-s-why">${gap}</p>` : ''}
  </li>`;
}

function goalsPart(ctx, plan) {
  return html`${plan.goals.length ? html`${groupHead(ctx, 'flows.plan.goals')}
    <ul class="fl-s-list">${plan.goals.map((one) => goalItem(ctx, one))}</ul>` : ''}
    ${plan.without.length ? goalPick(ctx, plan) : plan.goals.length ? '' : html`<p class="fl-s-new">${addSource(ctx)}</p>`}`;
}

/** What the plan is worth in money in: growing the source named by as much, before tax. Always a scenario. */
function bridgePart(ctx, bridge) {
  if (!bridge) return '';
  return html`<div class="fl-p-bridge">${scenarioTag()}
    <p class="fl-p-bridge-line">${bridge.name
      ? sayHtml('flows.plan.bridge', ctx.words, { name: bridge.name, amount: about(bridge.cents) })
      : sayHtml('flows.plan.bridge.bare', ctx.words, { amount: about(bridge.cents) })}</p>
  </div>`;
}

/* ---------------------------------------------------------- the income ladder */

/** The year's money in as an approximate gross, against the next rung (the Board draws the rungs). */
function ladderPart(ctx) {
  const l = ctx.d.ladder;
  const ratio = ctx.state.scenario.takeHomeRatio;
  const share = Math.round((Number.isFinite(ratio) && ratio > 0 && ratio <= 1 ? ratio : 1) * 100);
  // a record of a full year with nothing in it is a year of nothing; a shorter one has none yet
  const has = !l.thin && (l.received > 0 || !l.partial);
  const span = l.partial ? say('flows.plan.goal.days', ctx.words, { n: l.days }) : say('flows.plan.goal.year', ctx.words);
  const next = l.next ? sayHtml('flows.plan.ladder.next', ctx.words, { amount: inlineMoney(l.next.target, { decimals: 0 }) }) : l.ladder.length ? say('board.ladder.all', ctx.words) : '';
  const line = l.thin ? say('flows.plan.ladder.young', ctx.words, { day: MIN_ANNUALISED_DAYS, n: l.days })
    : !has ? say('inlets.dev.row', ctx.words)
      : dots([html`${sayHtml('flows.plan.ladder.gross', ctx.words, { amount: about(l.grossApprox) })}, ${span}`, next]);
  return html`<div class="fl-p-ladder">
    <p class="fl-p-ladder-line"><span class="lab"><b>${sayHtml('flows.plan.ladder', ctx.words)}</b></span> <span class="fl-p-ladder-text">${line}</span></p>
    ${has && l.received > 0 ? html`<details class="fl-s-gone" data-key="ladder-how">
      <summary class="btn-link">${sayHtml('flows.plan.ladder.how', ctx.words)}</summary>
      <p class="cap fl-p-how">${l.salary > 0
        ? sayHtml('flows.plan.ladder.note', ctx.words, { received: received(l.received, l.est), salary: received(l.salary, l.salaryEst), share: html`<span data-cover-keep>${share + '%'}</span>` })
        : sayHtml('flows.plan.ladder.none', ctx.words, { received: received(l.received, l.est) })}${l.salary > 0 && l.received > l.salary ? ' ' + say('flows.plan.ladder.rest', ctx.words) : ''}${l.cash > 0 ? html` ${sayHtml('flows.plan.ladder.cash', ctx.words, { amount: received(l.cash) })}` : ''}</p>
      <label class="an-set fl-p-share">
        <span class="lab">${sayHtml('flows.plan.ladder.share', ctx.words)}</span>
        ${setField({ field: 'takeHome', value: String(share), label: say('flows.plan.ladder.share', ctx.words), suffix: '%', width: 2, est: true, mode: 'numeric', money: false })}
      </label>
      <p class="cap">${sayHtml('flows.plan.ladder.device', ctx.words)}</p>
    </details>` : ''}
  </div>`;
}

/* ------------------------------------------------------------------ render */

/**
 * The section.
 * @param {object} ctx     the render context
 * @param {object} plan    model/flowplan.js flowPlan() of the page's period
 * @param {object} offers  model/inlets.js suggestions()
 */
export function planSection(ctx, plan, offers) {
  // the section prints a what-if figure: something the plan would free, or what a goal is short of
  const supposed = plan.total.perMonth > 0 || plan.goals.some((one) => one.short > 0);
  const marks = plan.cut.lines.length || plan.cut.stopped.length || plan.cut.apart.length;
  return html`<section class="band fl-plan" id="fl-plan" aria-labelledby="fl-plan-h">
    <div class="sec-head">
      <h2 class="lab" id="fl-plan-h" tabindex="-1"><b>${sayHtml('flows.plan', ctx.words)}</b><i class="sep"></i>${sayHtml('flows.plan.note', ctx.words)}</h2>
      ${supposed ? scenarioTag() : ''}
    </div>
    ${plan.empty ? invitation(ctx, plan, offers, supposed) : html`<div class="cols">
      <div class="col col-7"><ul class="rows rows-plain fl-p-rows">
          ${marks ? cutRow(ctx, plan.cut) : ''}
          ${plan.review.names.length ? partRow('review', sayHtml('flows.plan.review', ctx.words), [say('flows.plan.review.note', ctx.words, { names: some(ctx, plan.review.names).join(' · ') })], freed(ctx, plan.review.perMonth)) : ''}
          ${gameRow(ctx, plan)}
        </ul>
        ${targetsPart(ctx, plan)}
        ${totalPart(ctx, plan)}
        ${paceCaption(ctx, plan, supposed)}
      </div>
      <div class="col col-5">${goalsPart(ctx, plan)}${bridgePart(ctx, plan.bridge)}${ladderPart(ctx)}</div>
    </div>`}
  </section>`;
}

/** What the plan holds of a category of Where it went: its target, or the way to set one; nothing for the daily game's, whose win line is its one budget. */
export function targetLink(ctx, category, held) {
  if (category === UNFILED || !CATEGORIES[category] || klassOf(category) === 'game') return '';
  return html`<p class="fl-target">${held
    ? html`<button class="btn-link" type="button" data-action="flows.go" data-to="${'fl-t-' + category}">${sayHtml('flows.went.target.have', ctx.words, { amount: exact(held.cents) })}</button>`
    : html`<button class="btn-link" type="button" data-action="flows.target-new" data-cat="${category}">${sayHtml('flows.plan.way.target.go', ctx.words)}</button>`}</p>`;
}

/** The contents line under the period: Out, In, Plan. Buttons: the address's hash is the router's. */
export function contentsLine(ctx) {
  return html`<nav class="fl-contents" aria-label="${say('flows.contents.aria', ctx.words)}">
    ${[['out', 'fl-went-h'], ['in', 'fl-in-h'], ['plan', 'fl-plan-h']].map(([key, to]) => html`<button class="btn-link" type="button" data-action="flows.go" data-to="${to}">${sayHtml('flows.contents.' + key, ctx.words)}</button>`)}
  </nav>`;
}

/* ----------------------------------------------------------------- actions */

function undoLast() {
  const label = store.undo();
  if (label) toast(say('flows.undone', (context() || {}).words, { what: String(label).replace(/[.]+$/, '') }));
}

/** Once the page has drawn: `fn` on the element of that id, if it is there. */
function whenDrawn(id, fn) {
  if (typeof document === 'undefined') return;
  const go = () => { const el = document.getElementById(id); if (el) fn(el); };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go)); else go();
}

/**
 * A target is about to leave the page. When it takes the focus with it, the focus goes to what now stands in its place:
 * the target after it, else the way to add one, else the section's heading.
 */
function passFocus(el) {
  if (typeof document === 'undefined') return;
  const item = el && typeof el.closest === 'function' ? el.closest('.fl-s-item') : null;
  const next = item && item.nextElementSibling ? item.nextElementSibling.id : '';
  whenDrawn('fl-plan-h', (heading) => {
    if (document.activeElement && document.activeElement !== document.body) return;
    const to = [next, 'fl-target-add'].filter(Boolean).map((id) => document.getElementById(id)).find(Boolean) || heading;
    to.focus({ preventScroll: true });
  });
}

/** Bring a part of the page to the top of the window and give it the focus, so a reader goes on from there. */
function goTo(el) {
  if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'start' });
  if (typeof el.focus === 'function') el.focus({ preventScroll: true });
}

/** Set or clear a target: one undoable update that travels, and its toast (never the amount) with Undo. */
function saveTarget(ctx, category, cents) {
  const at = nowMs();
  store.update((s) => { noteTarget(s, category, cents, at); }, { undo: phrase('flows.undo.target', ctx.words) });
  toast(say('flows.toast.target.' + (cents ? 'set' : 'clear'), ctx.words, { category: categoryLabel(category) }), { action: phrase('flows.undo', ctx.words), onAction: undoLast });
}

export const actions = {
  /** A target's field changed (an empty field, or 0, clears it), or "Clear it" on one of the daily game's. */
  'flows.target': ({ el, data }) => {
    const ctx = context();
    if (!ctx || !data || !Object.hasOwn(CATEGORIES, data.cat)) return;
    const had = (ctx.state.settings.targets || {})[data.cat];
    const typed = data.to === 'none' ? null : goalCents(el.value);
    // not an amount, or the same one: the field shows again what is held
    if (Number.isNaN(typed) || typed === (Number.isInteger(had) ? had : null)) {
      if (data.to !== 'none') el.value = el.getAttribute('value') || '';
      if (Number.isNaN(typed)) toast(say('flows.toast.target.bad', ctx.words));
      return;
    }
    saveTarget(ctx, data.cat, typed);
    if (!typed) passFocus(el);
  },
  /**
   * "+ Add a target", "Set a target" in the invitation or on a category of Where it went: the form, on the category asked
   * for (`cat`, and its amount next) or on the one it begins with (`first`), kept from here on. The button the form opens
   * under closes it again.
   */
  'flows.target-new': ({ data }) => {
    if (data && data.toggle && store.ui.flTarget) { store.setUi({ flTarget: null }); return; }
    const known = (key) => (data && Object.hasOwn(CATEGORIES, data[key]) ? data[key] : null);
    const cat = known('cat');
    store.setUi({ flTarget: { ...store.ui.flTarget, cat: cat || known('first') } });
    whenDrawn('fl-target-form', (form) => {
      if (typeof form.querySelector !== 'function') return;
      const select = form.querySelector('select');
      // a form already open on a category chosen by hand takes the one asked for now
      if (cat && select) select.value = cat;
      if (typeof form.scrollIntoView === 'function') form.scrollIntoView({ block: 'center' });
      const first = cat ? form.querySelector('input') : select;
      if (first) first.focus({ preventScroll: true });
    });
  },
  /** The form's category, chosen by hand: held as the form's own, so no redraw puts another in its place. */
  'flows.target-cat': ({ el }) => { if (store.ui.flTarget && Object.hasOwn(CATEGORIES, el.value)) store.setUi({ flTarget: { ...store.ui.flTarget, cat: el.value } }); },
  /** The amount being typed: held as it is typed, and drawn again only with the next redraw. */
  'flows.target-amount': ({ el }) => { if (store.ui.flTarget) store.ui.flTarget = { ...store.ui.flTarget, amount: el.value }; },
  'flows.target-cancel': () => {
    store.setUi({ flTarget: null });
    whenDrawn('fl-target-add', (el) => el.focus());
  },
  /** The form: one target set, its own Undo step. An amount that is none is refused, and the form stays. */
  'flows.target-save': ({ el, values }) => {
    const ctx = context();
    if (!ctx) return;
    const category = values && values.category;
    const cents = goalCents(values && values.amount);
    if (!Object.hasOwn(CATEGORIES, category) || category === UNFILED || klassOf(category) === 'game' || !(cents > 0)) {
      toast(say('flows.toast.target.none', ctx.words));
      const amount = el && typeof el.querySelector === 'function' ? el.querySelector('input[name="amount"]') : null;
      if (amount) amount.focus();
      return;
    }
    store.setUi({ flTarget: null });
    saveTarget(ctx, category, cents);
    whenDrawn('fl-target-add', (el) => el.focus({ preventScroll: true }));
  },
  /** Go to a part of this page by its heading, from the page itself or from another (`data-go`, the page's address). */
  'flows.go': ({ data }) => {
    if (!data || !data.to) return;
    if (data.go) navigate(data.go);
    whenDrawn(data.to, goTo);
  },
};
