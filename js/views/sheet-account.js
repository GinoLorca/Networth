/**
 * The account sheet — one account, or a new thing the bank cannot see.
 *
 *   params.id            an existing account: a bank account (corrections the feed never carries) or a
 *                        manual one (its figure, terms and record; remove)
 *   no id                something new: first a choice of what it is, then its form
 *   params.type          the type chosen (new) or being tried (existing) — the form follows the type, so a
 *                        change of the type select re-opens the sheet with it; nothing is saved until Save
 *
 * What the owner may set (an asset, from the bank or by hand, also takes the mark that says whether it earns: model/earning.js)
 *   bank account    nickname · type (sets typeLocked) · everyday · reserve · hidden ·
 *                   card or loan: APR, limit, minimum payment, due day, and "reported as a positive number"
 *                   (flip + flipLocked; the stored balance is re-signed at once)
 *   manual account  type · name · the figure (owned or owed; a debt is stored negative) · from a statement or
 *                   an estimate · how many there are (slow assets: the figure typed is for one, the record holds the total,
 *                   model/quantity.js) · what a fast sale would bring, as an amount or a share (slow assets) · loan terms (APR, monthly payment, due day,
 *                   assume it is paid on schedule) · a note · whether it earns for them. A new figure, or a new count, replaces the
 *                   history entry of the same day or adds one. Removing offers undo.
 *
 * Actions
 *   account.type     (change on the type select) re-open the sheet with that type, keeping what was typed
 *   account.touch    (input in the form) clear the messages of the last failed save; for a slow asset, work out the
 *                    share from what it would bring, or that amount from the share (model/quicksale.js), and
 *                    what all of them come to
 *   account.save     (submit) validate, write the account, close, offer undo; runs detect.refresh when the type, the sign or
 *                    "leave it out" of a bank account changed, or a manual debt was added or edited (the Book
 *                    ties loan payments to the loan)
 *   account.twice    a thing typed on two devices (asked on Material): keep one of the two, or count both; offer undo
 *   account.earns    an asset's mark (tapped on Material): earns, does not, or taken off when it is tapped again; offer undo
 *   account.remove   remove a manual account (and references to it), close, offer undo
 *   account.count    Cash in hand (3.7): the owner's count, made like a change from outside (never undone), close
 *   account.uncount  Cash in hand: remove the latest count, on every device; the count before it rules again
 *
 * Cover mode: the form carries data-cover itself (the sheet host is outside the covered page), so the figure,
 * the record and every amount field that does not have the focus are redacted.
 */

import { html, cx, attrs } from '../ui/dom.js';
import { store } from '../store.js';
import { context, toast } from '../runtime.js';
import { openSheet, closeSheet } from '../router.js';
import { fmt, fmtPlain, toCents } from '../model/money.js';
import { fmtDate, fmtTime, gameDay, diffDays, nowMs, parts as ymdParts } from '../model/dates.js';
import { ACCOUNT_TYPES, accountLabel, accountTypeLabel, hasLeftFeed, isGone, makeAccount } from '../model/schema.js';
import { lacksHistory } from '../model/feed.js';
import { refresh } from '../model/detect.js';
import { CASH_ROLE, COUNT_MAX_CENTS, countCash, removeCount } from '../model/income.js';
import { countWords, countedWords, isCountedCash, removedWords } from './income-words.js';
import { icon } from '../ui/icons.js';
import { countedEach, coverText, money, recentList } from './parts.js';
import { sayHtml } from '../ui/say.js';
import { phrase, say } from '../model/words.js';
import { isTypedList } from '../model/stocks.js';
import { answerAside, asideThings, dropAccount } from '../model/things.js';
import { EARNS, canEarn, earnsOf, keepEarns, setEarns } from '../model/earning.js';
import { setKeep } from '../model/carried.js';
import { amountOf, follow, settle, shareText } from '../model/quicksale.js';
import { QTY_MAX, countOf, eachOf, isEven, parseCount, totalOf } from '../model/quantity.js';

/** What can be added by hand, in the order offered. */
const KINDS = [
  { type: 'equipment', title: 'Equipment', note: 'Instruments, tools, a computer. Slow to sell; counted at your own estimate.' },
  { type: 'vehicle', title: 'A vehicle', note: 'A car, a van, a motorbike, at what it would sell for.' },
  { type: 'receivable', title: 'Something owed to you', note: 'A deposit due back, an invoice, money lent. Counted as money in days.' },
  { type: 'other_asset', title: 'Another asset', note: 'Anything else of value the bank feed does not carry.' },
  { type: 'loan', title: 'A loan', note: 'A student, car or equipment loan. With its terms, Networth works the balance down between statements.' },
  { type: 'other_debt', title: 'Another debt', note: 'Money owed to a person, a tax bill, a balance held elsewhere.' },
];

/** Types a manual account may take, and those a bank account may be corrected to. */
const MANUAL_TYPES = ['equipment', 'vehicle', 'receivable', 'investment', 'cash', 'other_asset', 'loan', 'other_debt'];
const BANK_TYPES = ['checking', 'savings', 'credit_card', 'investment', 'loan', 'other_asset', 'other_debt'];

const TITLES = {
  equipment: 'Equipment, at your own figure.',
  vehicle: 'A vehicle, at what it would sell for.',
  receivable: 'Something owed to you.',
  investment: 'An investment the feed does not carry.',
  cash: 'Cash in hand.',
  other_asset: 'Another asset.',
  loan: 'A loan, as it stands.',
  other_debt: 'Another debt.',
};

const MESSAGES = {
  value: 'Enter the figure in dollars, such as 1,200.',
  money: 'Enter dollars, such as 35.',
  apr: 'An APR is a number from 0 to 100, such as 24.99.',
  due: 'A due day is a day of the month, 1 to 31.',
  quick: 'A share is a number from 0 to 100, such as 50.',
  over: 'That is more than it is worth. Enter the same or less, or raise what it is worth.',
  qty: 'Enter how many you have, as a whole number from 1 to ' + QTY_MAX.toLocaleString('en-US') + '.',
  none: 'If none are left, enter 0 as the new figure instead, and leave the count as it was.',
  much: 'All of them together come to more than Networth counts. Check the figure and how many.',
};

const FIGURE_WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];

/* ----------------------------------------------------------------- helpers */

function groupOf(type) {
  return ACCOUNT_TYPES[type].group;
}

function isDebtSide(type) {
  const group = groupOf(type);
  return group === 'card' || group === 'debt';
}

function isSlow(type) {
  return groupOf(type) === 'asset' && ACCOUNT_TYPES[type].tier === 'slow';
}

function findAccount(state, id) {
  return id ? state.accounts.find((a) => a.id === id) || null : null;
}

function isAmortised(account) {
  return account.source !== 'bank' && groupOf(account.type) === 'debt' && !!account.loan && account.loan.payment > 0
    && Number.isFinite(account.apr) && account.apr >= 0;
}

/** What a slow asset is worth before a new figure is typed, in cents: the figure counted today (a debt being turned into an asset keeps its size). */
function standingWorth(ctx, account) {
  if (!account) return null;
  return Math.abs(isDebtSide(account.type) ? account.balance : ctx.d.valueOf(account));
}

/** What one of them is worth before a new figure is typed, in cents: what they are all counted at today, shared out. */
function standingEach(ctx, account) {
  const worth = standingWorth(ctx, account);
  return worth == null ? null : eachOf(worth, countOf(account));
}

/**
 * What all of them come to, in words, for the line under How many: '' for a single one (unless there were more), and
 * while the figure or the count is not one.
 */
function allWords(ctx, account, { each, n, share }) {
  const was = countOf(account);
  if (n === undefined || (n === 1 && was === 1)) return '';
  const total = totalOf({ each, n, standing: standingWorth(ctx, account), was });
  if (total == null || total > MAX_AMOUNT) return '';
  const back = amountOf(total, share);
  return (n > 1 ? n.toLocaleString('en-US') + ' × ' + (isEven(total, n) ? '' : 'about ') + fmt(eachOf(total, n)) + ' = ' : '') + fmt(total) + ' in all'
    + (back == null ? '.' : ', of which you would get back ' + fmt(back) + '.');
}

/** The type the form is showing: the one being tried when it is allowed, else the account's own. */
function shownType(account, params) {
  const allowed = account && account.source === 'bank' ? BANK_TYPES : MANUAL_TYPES;
  if (params && allowed.includes(params.type)) return params.type;
  return account ? account.type : null;
}

function errorKey(account, type) {
  return account ? account.id : 'new:' + type;
}

function errorsFor(ctx, key) {
  const held = ctx.ui.accountErrors;
  return held && held.key === key ? held.fields : {};
}

function ageText(ctx, at) {
  if (!at) return '';
  const age = diffDays(gameDay(at, ctx.state.settings.rolloverHour), ctx.today);
  if (age <= 0) return 'at ' + fmtTime(at);
  if (age === 1) return 'yesterday at ' + fmtTime(at);
  return age + ' days ago';
}

function shortDay(ctx, day) {
  if (!day) return '';
  return ymdParts(day).y === ymdParts(ctx.today).y ? fmtDate(day, 'short') : fmtDate(day, 'medium');
}

function latestEntry(account, today) {
  let latest = null;
  for (const entry of account.history || []) {
    if (entry && entry.day <= today && (latest === null || entry.day >= latest.day)) latest = entry;
  }
  return latest;
}

/** The sheet host sits outside the page element that carries data-cover, so a sheet with figures carries it itself. */
function coverAttr(ctx) {
  return attrs({ 'data-cover': !!ctx.state.settings.cover });
}

function plainAmount(cents) {
  return cents == null ? '' : fmtPlain(Math.abs(cents));
}

function plainNumber(n) {
  return n == null || !Number.isFinite(n) ? '' : String(Math.round(n * 100) / 100);
}

/* --------------------------------------------------------------- form parts */

/** A text field. opts: { value, placeholder, help, error, inputmode, maxlength, unit: '$'|'%', fig, cover, autofocus } */
export function field(name, label, opts = {}) {
  const control = html`<input ${attrs({
    class: cx('input', (opts.fig || opts.unit) && 'input-fig'),
    type: 'text', name, value: opts.value || '', placeholder: opts.placeholder,
    inputmode: opts.inputmode, maxlength: opts.maxlength || 80, autocomplete: 'off',
    'aria-invalid': opts.error ? 'true' : null, 'data-fig': opts.cover ? '' : null, autofocus: !!opts.autofocus,
  })}>`;
  return html`<label class="${cx('field', opts.error && 'is-invalid')}">
    <span class="field-label lab">${label}</span>
    ${opts.unit === '$' ? html`<span class="acct-cash"><span aria-hidden="true">$</span>${control}</span>`
      : opts.unit ? html`<span class="acct-unit">${control}<span aria-hidden="true">${opts.unit}</span></span>`
        : control}
    ${opts.error ? html`<span class="field-error">${opts.error}</span>` : ''}
    ${opts.help ? html`<span class="field-help cap">${opts.help}</span>` : ''}
  </label>`;
}

function typeField(types, current, help, words) {
  return html`<label class="field">
    <span class="field-label lab">Kind</span>
    <span class="select"><select name="type" data-change="account.type">
      ${types.map((type) => html`<option value="${type}" ${attrs({ selected: type === current })}>${accountTypeLabel(type, words)}</option>`)}
    </select></span>
    ${help ? html`<span class="field-help cap">${help}</span>` : ''}
  </label>`;
}

/** Whether an asset earns for the owner: their mark, or none yet. '' for a kind that is not marked. */
function earnsField(ctx, account, type) {
  if (!canEarn(type)) return '';
  const mark = (account && earnsOf(ctx.state, account)) || '';
  const opt = (value, label) => html`<label class="seg-opt"><input type="radio" name="earns" value="${value}" ${attrs({ checked: mark === value })}><span>${label}</span></label>`;
  return html`<fieldset class="field">
    <legend class="field-label lab">Does it earn for you?</legend>
    <div class="seg acct-seg acct-earns" role="radiogroup" aria-label="Does it earn for you?">
      ${opt('yes', 'Yes')}${opt('no', 'No')}${opt('', 'Not marked')}
    </div>
    <span class="field-help cap">It earns when you work with it to make money, or when it pays you by itself. The mark changes no figure.</span>
  </fieldset>`;
}

/** The mark a form was saved with; undefined when the form had no such field, and the mark stays as it is. */
function earnsTyped(values, type) {
  if (values.earns === undefined || !canEarn(type)) return undefined;
  return EARNS.includes(values.earns) ? values.earns : null;
}

/** A switch of the form. Keyed: one that appears or goes while the page is open must not take a tap meant for its neighbor. */
function option(name, label, checked, help) {
  return html`<div class="acct-opt" data-key="${name}">
    <label class="switch switch-block">
      <span class="switch-text">${label}</span>
      <input type="checkbox" role="switch" name="${name}" ${attrs({ checked: !!checked })}>
      <span class="switch-track" aria-hidden="true"></span>
    </label>
    <p class="cap">${help}</p>
  </div>`;
}

/* ----------------------------------------------------------------- chooser */

/** A kind's note in the words of the interface: the few words that differ are swapped for the vocabulary's. */
function kindNote(kind, words) {
  let note = kind.note;
  for (const key of ['account.kind.slow', 'account.kind.days', 'account.kind.workedDown']) note = note.replace(phrase(key, 'chess'), phrase(key, words));
  return note;
}

function chooser(words) {
  return html`<div class="sheet-body">
    <p class="sheet-head lab"><b>${sayHtml('account.chooser', words)}</b><i class="sep"></i>by hand</p>
    <h2 class="sheet-title">Add what the bank cannot see.</h2>
    <p class="cap">Six kinds. Each joins net worth at the figure you give, is marked as yours, and can be removed again.</p>
    <ul class="rows acct-kinds">
      ${KINDS.map((kind) => html`<li data-key="${kind.type}">
        <button class="row" type="button" data-action="app.sheet" data-sheet="account" data-type="${kind.type}">
          <span class="row-label">${kind.title} <em class="row-note">${kindNote(kind, words)}</em></span>
          <span class="row-action">${icon('chevron-right')}</span>
        </button>
      </li>`)}
    </ul>
    <div class="sheet-actions"><button class="btn" type="button" data-action="app.sheet-close">Not now</button></div>
  </div>`;
}

/* ------------------------------------------------------------ manual account */

function historyTable(ctx, account, owed) {
  const rows = (account.history || []).slice().sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  if (!rows.length) return '';
  return html`<div class="acct-set">
    <p class="lab"><b>The record</b><i class="sep"></i>${rows.length === 1 ? 'one figure' : (rows.length < FIGURE_WORDS.length ? FIGURE_WORDS[rows.length] : String(rows.length)) + ' figures'}</p>
    <table class="table table-s acct-history">
      <thead><tr><th scope="col">Entered</th><th scope="col" class="num">${owed ? 'Owed' : 'Worth'}</th><th scope="col">Note</th></tr></thead>
      <tbody>${rows.map((entry) => html`<tr data-key="${entry.day}">
        <th scope="row">${shortDay(ctx, entry.day)}</th>
        <td class="num">${fmt(owed ? -entry.balance : entry.balance)}</td>
        <td class="acct-history-note">${entry.qty === countOf(entry) ? html`${countedEach(entry.qty, entry.balance)}${entry.note ? ' · ' : ''}` : ''}${entry.note || ''}</td>
      </tr>`)}</tbody>
    </table>
  </div>`;
}

function manualForm(ctx, account, type) {
  const fresh = !account;
  const debt = groupOf(type) === 'debt';
  const errors = errorsFor(ctx, errorKey(account, type));
  const value = account ? ctx.d.valueOf(account) : null;
  const amortised = account ? isAmortised(account) : false;
  const estimate = account ? account.basis !== 'statement' || amortised : false;
  const latest = account ? latestEntry(account, ctx.today) : null;
  const basis = account ? (account.basis === 'statement' ? 'statement' : 'estimate') : debt ? 'statement' : 'estimate';
  const loan = account && account.loan ? account.loan : null;
  const quick = account ? account.quickSale : type === 'equipment' ? 0.5 : null;
  const slow = isSlow(type);
  const many = countOf(account);
  const resale = account ? amountOf(standingEach(ctx, account), quick) : null;
  const typeLabel = accountTypeLabel(type, ctx.words);
  const valueLabel = debt ? 'What is owed' : slow ? 'What one is worth' : 'What it is worth';
  const figureLabel = fresh ? valueLabel : slow ? 'A new figure for one' : 'A new figure';
  const wasType = account && account.type !== type;

  const figure = fresh ? '' : html`<p class="acct-now">
    ${money(debt ? -value : value, { est: estimate })}
    <span class="cap">${debt ? 'owed' : 'counted'} today · ${many > 1 ? html`${countedEach(many, value)} · ` : ''}${amortised
      ? sayHtml('account.workedDown', ctx.words, { amount: html`<span data-fig>${fmt(Math.abs(latest ? latest.balance : account.balance))}</span>`, day: shortDay(ctx, latest ? latest.day : null) })
      : (account.basis === 'statement' ? 'from a statement, ' : 'your estimate, ') + 'entered ' + shortDay(ctx, latest ? latest.day : gameDay(account.asOf, ctx.state.settings.rolloverHour))}</span>
  </p>`;

  const valueHelp = fresh
    ? (debt ? 'The balance on the latest statement. It is counted against net worth from today.' : 'It joins net worth at this figure from today, ' + fmtDate(ctx.today, 'short') + '.')
    : html`Leave it empty to keep the figure as it is. A new one is recorded for today, ${fmtDate(ctx.today, 'short')}; the record keeps the earlier ones.`;

  return html`<form class="sheet-body" data-submit="account.save" data-input="account.touch" data-id="${account ? account.id : ''}" novalidate autocomplete="off"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>${fresh ? 'New' : 'By hand'}</b><i class="sep"></i>${typeLabel}</p>
    <h2 class="sheet-title">${fresh ? (type === 'cash' ? phrase('account.cash.title', ctx.words) : TITLES[type]) : accountLabel(account, ctx.words)}</h2>
    ${figure}

    <div class="acct-set acct-set-first">
      <div class="acct-worth">
      <div class="${cx('field', errors.value && 'is-invalid')}">
        <span class="field-label lab" id="acct-value-label">${figureLabel}</span>
        <label class="money">
          <span class="vh">${figureLabel}, in dollars</span>
          <span class="money-cur" aria-hidden="true">$</span>
          <input ${attrs({ class: 'money-input', type: 'text', inputmode: 'decimal', name: 'value', autocomplete: 'off',
            placeholder: '0.00', 'aria-invalid': errors.value ? 'true' : null, autofocus: fresh })}>
        </label>
        ${errors.value ? html`<span class="field-error">${errors.value}</span>` : ''}
        <span class="field-help cap">${valueHelp}</span>
      </div>
      ${slow ? html`<div class="acct-qty">
        ${field('qty', 'How many', { value: String(many), inputmode: 'numeric', maxlength: 7, fig: true, error: errors.qty,
          help: 'Type the amounts for one. Networth counts all of them.' + (fresh ? '' : ' A new count is recorded for today.') })}
        <output class="cap acct-all" name="together" data-fig data-island data-key="${'all:' + errorKey(account, type) + ':' + type}">${account ? allWords(ctx, account, { each: null, n: many, share: quick }) : ''}</output>
      </div>
      <div class="acct-resale" role="group" aria-label="${phrase('account.soldFast', ctx.words)}">
        <div class="acct-pair">
          ${field('resale', 'You would get back', { value: plainAmount(resale), unit: '$', placeholder: '0.00', inputmode: 'decimal', maxlength: 18, error: errors.resale, cover: true })}
          ${field('quick', phrase('account.quick', ctx.words), { value: shareText(quick), unit: '%', inputmode: 'decimal', maxlength: 6, error: errors.quick })}
        </div>
        <p class="cap">${phrase('account.quick.help', ctx.words)}${fresh ? '' : ' With no new figure above, it is worked out on the one counted today.'}</p>
      </div>` : ''}
      </div>
      <fieldset class="field">
        <legend class="field-label lab">Where the figure comes from</legend>
        <div class="seg acct-seg" role="radiogroup" aria-label="Where the figure comes from">
          <label class="seg-opt"><input type="radio" name="basis" value="statement" ${attrs({ checked: basis === 'statement' })}><span>A statement</span></label>
          <label class="seg-opt"><input type="radio" name="basis" value="estimate" ${attrs({ checked: basis === 'estimate' })}><span>My estimate</span></label>
        </div>
        <span class="field-help cap">A statement figure prints upright. An estimate prints in italic with the ≈ sign, and is never shown as the bank’s.</span>
      </fieldset>
      ${field('note', 'Note on the figure', { value: fresh || !latest ? '' : latest.note, placeholder: debt ? 'From the March statement' : slow ? 'Where the price was seen' : 'What it would sell for', maxlength: 120,
        help: fresh || !latest || latest.day === ctx.today
          ? phrase('account.noteKept', ctx.words)
          : say('account.noteKept.later', ctx.words, { day: shortDay(ctx, latest.day) }) })}
    </div>

    <div class="acct-set">
      <p class="lab"><b>On the statement</b></p>
      ${field('name', 'Name', { value: account ? account.name : '', placeholder: typeLabel, maxlength: 60, help: 'Left empty, it is listed as ' + typeLabel + '.' })}
      ${typeField(MANUAL_TYPES, type, wasType
        ? 'Listed as ' + accountTypeLabel(account.type, ctx.words) + ' until you save. ' + (groupOf(account.type) !== groupOf(type) ? 'The change moves it to the other side of the statement.' : 'The change moves it within the statement.')
        : phrase('account.type.help', ctx.words), ctx.words)}
      ${debt || type === 'investment' || type === 'receivable'
        ? field('institution', debt ? 'Lender' : type === 'receivable' ? 'Owed by' : 'Held at', { value: account ? account.institution : '', maxlength: 60, help: 'Optional. Printed under the name.' })
        : ''}
      ${earnsField(ctx, account, type)}
    </div>

    ${debt ? html`<div class="acct-set">
      <p class="lab"><b>Terms</b><i class="sep"></i>optional</p>
      <div class="acct-pair">
        ${field('apr', 'APR', { value: account ? plainNumber(account.apr) : '', unit: '%', inputmode: 'decimal', maxlength: 6, error: errors.apr })}
        ${field('payment', 'Monthly payment', { value: loan ? plainAmount(loan.payment) : '', unit: '$', inputmode: 'decimal', maxlength: 14, error: errors.payment, cover: true })}
      </div>
      ${field('due', 'Due day of the month', { value: account && account.dueDay ? String(account.dueDay) : '', inputmode: 'numeric', maxlength: 2, fig: true, placeholder: '1 to 31', error: errors.due })}
      <p class="cap">With an APR and a monthly payment, Networth works the balance down between statements: interest runs daily and each payment lowers what is owed. The figure then prints in italic, as an estimate.</p>
      ${option('assume', 'Assume it is paid on schedule', loan ? loan.assumeScheduled : true,
        'On: when the bank feed shows no payment, one is counted on each due day. Off: only payments seen in the feed lower the balance.')}
    </div>` : ''}

    ${fresh ? '' : historyTable(ctx, account, groupOf(account.type) === 'debt')}

    <div class="sheet-actions">
      ${fresh
        ? html`<button class="btn" type="button" data-action="app.sheet" data-sheet="account">Back</button>`
        : html`<button class="btn acct-remove" type="button" data-action="account.remove" data-id="${account.id}">Remove</button>`}
      <button class="btn btn-solid" type="submit">${fresh ? 'Add it' : 'Save'}</button>
    </div>
  </form>`;
}

/* ------------------------------------------------------------ Cash in hand */

/**
 * Cash in hand (ARCHITECTURE 3.7): payments another app reported as paid in cash raise it; Networth cannot
 * see cash being spent, so the figure falls only when the owner counts their cash. The count reaches every
 * device, and it is never undone: counting again, or Remove the latest count, corrects it. The account is kept:
 * it has no Remove.
 */
function cashForm(ctx, account) {
  const errors = errorsFor(ctx, account.id);
  const value = ctx.d.valueOf(account);
  // the latest of the owner's counts (each one sets the figure from its own day), and when it was made
  const { words, count } = countedWords(ctx.state, ctx.today);
  // right after a count the figure is the count itself: roman, as counted; a cash payment marked since makes it pencil
  const exact = isCountedCash(ctx.state, value);
  return html`<form class="sheet-body" data-submit="account.count" data-input="account.touch" data-id="${account.id}" novalidate autocomplete="off"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>By hand</b><i class="sep"></i>${accountTypeLabel('cash', ctx.words)}</p>
    <h2 class="sheet-title">${accountLabel(account, ctx.words)}</h2>
    <p class="acct-now">
      ${money(value, { est: !exact })}
      <span class="cap">in hand today · ${count
        ? exact ? html`<span data-fig>${fmt(count.cents)}</span>, ${words}` : html`<span data-fig>${fmt(count.cents)}</span>, ${words}, with the cash payments marked since`
        : html`the payments marked as paid in cash; ${words}`}</span>
      ${count ? html`<span class="acct-uncount"><button class="btn-link" type="button" data-action="account.uncount" data-id="${account.id}" data-count="${count.id}">Remove the latest count</button></span>` : ''}
    </p>
    <div class="acct-set acct-set-first">
      <div class="${cx('field', errors.value && 'is-invalid')}">
        <span class="field-label lab" id="acct-cash-label">I have this much in cash now</span>
        <label class="money">
          <span class="vh">I have this much in cash now, in dollars</span>
          <span class="money-cur" aria-hidden="true">$</span>
          <input ${attrs({ class: 'money-input', type: 'text', inputmode: 'decimal', name: 'value', autocomplete: 'off', placeholder: '0.00', 'aria-invalid': errors.value ? 'true' : null, 'aria-describedby': errors.value ? 'acct-cash-error' : null })}>
        </label>
        ${errors.value ? html`<span class="field-error" id="acct-cash-error">${errors.value}</span>` : ''}
        <span class="field-help cap">Networth cannot see cash being spent, so this figure falls only when you count. The count reaches all your devices; a payment marked in cash after it adds to it.</span>
      </div>
    </div>
    <div class="sheet-actions">
      <button class="btn" type="button" data-action="app.sheet-close">Close</button>
      <button class="btn btn-solid" type="submit">Count it</button>
    </div>
  </form>`;
}

/* -------------------------------------------------------------- bank account */

/** How many of this account's transactions the sheet lists; the rest are a tap away on the Scoresheet. */
const SHEET_MOVES = 6;

/**
 * This account's own transactions: how many are on the record and since when, the latest few, and
 * the way to all of them. An account the owner left out lists none (nothing of it is shown anywhere).
 */
/**
 * What the latest reading carried for this account over all its windows, in one line: how many transactions, the
 * days they span and the days that were asked; when the bank listed none, that, in plain words, with the days
 * asked — so a bank that carries nothing can be told from an app that shows nothing. '' for an account no reading
 * has recorded yet.
 */
function carriedLine(ctx, account) {
  const feed = account.feed;
  if (!feed || !Number.isFinite(feed.readAt)) return '';
  const rows = Number.isInteger(feed.rows) && feed.rows > 0 ? feed.rows : 0;
  const age = ageText(ctx, feed.readAt);
  const when = age.startsWith('at ') ? 'today ' + age : age;
  const asked = feed.askedFrom && feed.askedTo;
  const count = rows.toLocaleString('en-US') + (rows === 1 ? ' transaction' : ' transactions') + ' for this account';
  const said = !rows
    ? ' and listed no transaction for this account' + (asked ? ' between ' + shortDay(ctx, feed.askedFrom) + ' and ' + shortDay(ctx, feed.askedTo) : '') + '.'
    : ': ' + count + (feed.first && feed.last ? ', ' + (feed.first === feed.last ? 'on ' + shortDay(ctx, feed.first) : shortDay(ctx, feed.first) + ' to ' + shortDay(ctx, feed.last)) : '')
      + (asked ? '. It was asked for ' + shortDay(ctx, feed.askedFrom) + ' to ' + shortDay(ctx, feed.askedTo) : '') + '.';
  // a promise only where it can be kept: the device is linked, its key still works, and the account is still to be asked
  const asking = !!(ctx.sync && ctx.sync.linked) && (ctx.state.sync || {}).status !== 'relink' && lacksHistory(account)
    ? ' Networth asks for this account’s history again by itself, twice a day.' : '';
  return html`<p class="cap acct-feed">The bank was read ${when}${said}${asking}</p>`;
}

/** A reading that ends this long after the one that last carried an account is a later reading. */
const READING_SPAN_MS = 10 * 60 * 1000;

/** "today at 4:00 AM", "on Jun 3": a time inside a sentence. */
function ageOn(ctx, ms) {
  const age = ageText(ctx, ms);
  return age.startsWith('at ') ? 'today ' + age : age;
}

/**
 * When this device has completed a reading of the bank and that reading did not carry this bank account,
 * that, plainly: it tells whether the bank link carries the account at all. '' otherwise.
 */
function missedLine(ctx, account) {
  const sync = ctx.state.sync || {};
  if (account.source !== 'bank' || sync.completed !== true || !Number.isFinite(sync.lastOk)) return '';
  if (hasLeftFeed(account)) {
    return html`<p class="cap acct-feed acct-missed">The bank link no longer carries this account. ${isGone(account)
      ? html`Its last balance stopped counting ${ageOn(ctx, account.gone.at)}; its transactions stay on their days. It counts again by itself if the bank link carries it again.`
      : 'Its last balance goes on counting, as you chose.'}</p>`;
  }
  const feed = account.feed;
  const carried = feed && Number.isFinite(feed.readAt) && feed.readAt + READING_SPAN_MS >= sync.lastOk;
  if (carried) return '';
  const when = ageText(ctx, sync.lastOk);
  const asOf = account.asOf ? ageText(ctx, account.asOf) : '';
  return html`<p class="cap acct-feed acct-missed">The last reading of the bank, ${when.startsWith('at ') ? 'today ' + when : when}, did not include this account; ${asOf
    ? 'its balance is the one the bank gave ' + (asOf.startsWith('at ') ? 'today ' + asOf : asOf) + '.' : 'the bank has given it no balance yet.'}</p>`;
}

/** Problems the provider reported that name this account or its connection (bank text: interpolated, never trusted). */
function problemLines(ctx, account) {
  const ext = account.ext || {};
  const sync = ctx.state.sync || {};
  const seen = new Set();
  const lines = [];
  for (const p of Array.isArray(sync.problems) ? sync.problems : []) {
    if (!p || typeof p !== 'object' || typeof p.message !== 'string' || !p.message || seen.has(p.message)) continue;
    const named = (p.accountId && p.accountId === ext.id) || (!p.accountId && p.connId && p.connId === ext.conn);
    if (!named) continue;
    seen.add(p.message);
    // with cover on no number shows, the bank's own wording included
    const said = coverText(ctx, p.message);
    lines.push(html`<p class="cap acct-feed acct-feed-problem">The bank’s feed reports a problem with this account: ${said}</p>`);
  }
  return lines;
}

function movesBlock(ctx, account) {
  if (account.hidden) return '';
  const r = ctx.d.latest(SHEET_MOVES, null, account.id);
  const count = r.total.toLocaleString('en-US') + (r.total === 1 ? ' transaction' : ' transactions');
  const carried = carriedLine(ctx, account); // with no row on the record this line says so; nothing repeats it
  return html`<div class="acct-set acct-moves">
    <p class="lab"><b>Transactions</b><i class="sep"></i>${count} on the record${r.oldest ? ', from ' + shortDay(ctx, r.oldest) : ''}</p>
    ${missedLine(ctx, account)}${carried}${problemLines(ctx, account)}
    ${r.rows.length
      ? html`${recentList(ctx, r.rows, { account: false, cls: 'acct-recent', label: 'The latest transactions on this account' })}
        <p class="acct-moves-all"><a class="btn-link" href="${'#/scoresheet?account=' + encodeURIComponent(account.id)}">All of them, by day</a></p>`
      : carried ? '' : html`<p class="cap">The bank has sent a balance for this account and no transaction yet. Some banks pass a card’s transactions on a day or more after its balance; they appear here by themselves.</p>`}
  </div>`;
}

function bankForm(ctx, account, type) {
  const errors = errorsFor(ctx, errorKey(account, type));
  const group = groupOf(type);
  const debtSide = isDebtSide(type);
  const value = ctx.d.valueOf(account);
  const owedSide = isDebtSide(account.type);
  const standing = owedSide ? (value > 0 ? 'in credit' : 'owed') : value < 0 ? 'overdrawn' : 'held';
  const pending = value !== account.balance;
  const becameDebt = debtSide && !isDebtSide(account.type);
  const flip = becameDebt ? account.balance > 0 : account.flip;
  const wasType = account.type !== type;
  const label = accountLabel(account, ctx.words);

  return html`<form class="sheet-body" data-submit="account.save" data-input="account.touch" data-id="${account.id}" novalidate autocomplete="off"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>From the bank</b>${account.institution ? html`<i class="sep"></i>${account.institution}` : ''}</p>
    <h2 class="sheet-title">${label}</h2>
    <p class="acct-now">
      ${money(Math.abs(value))}
      <span class="cap"><i class="bank-mark"></i>${standing}${
        pending
          ? sayHtml('account.pending', ctx.words, { amount: html`<span data-fig>${fmt(Math.abs(account.balance))}</span>`, age: ageText(ctx, account.asOf) })
          : ', as the bank reported it ' + ageText(ctx, account.asOf)}${
        account.hidden ? ' · left out of everything' : isGone(account) ? ' · no longer counted' : ''}</span>
    </p>
    ${movesBlock(ctx, account)}

    <div class="acct-set acct-set-first">
      ${field('nick', 'Your name for it', { value: account.nick, placeholder: account.name, maxlength: 60,
        help: html`Optional. The bank calls it “${account.name || accountTypeLabel(account.type, ctx.words)}”; that name stays on file.` })}
      ${typeField(BANK_TYPES, type, wasType
        ? say('account.readAs', ctx.words, { type: accountTypeLabel(account.type, ctx.words) })
        : phrase('account.readName', ctx.words), ctx.words)}
      ${earnsField(ctx, account, type)}
    </div>

    <div class="acct-set">
      <p class="lab"><b>How it counts</b></p>
      <div class="acct-opts">
        ${group === 'cash' || group === 'card' ? option('everyday', 'Everyday spending', account.everyday,
          phrase('account.everyday', ctx.words)) : ''}
        ${group === 'cash' ? option('reserve', phrase('account.reserve', ctx.words), account.reserve,
          phrase('account.reserve.help', ctx.words)) : ''}
        ${hasLeftFeed(account) ? option('keep', 'Go on counting it', account.keep, phrase('account.keep.help', ctx.words)) : ''}
        ${option('hidden', 'Leave it out', account.hidden,
          phrase('account.hidden.help', ctx.words))}
      </div>
    </div>

    ${debtSide ? html`<div class="acct-set">
      <p class="lab"><b>${group === 'card' ? 'The card' : 'The loan'}</b><i class="sep"></i>the feed never carries these</p>
      ${group === 'card' ? html`<div class="acct-pair">
        ${field('apr', 'APR', { value: plainNumber(account.apr), unit: '%', inputmode: 'decimal', maxlength: 6, error: errors.apr })}
        ${field('limit', 'Credit limit', { value: plainAmount(account.limit), unit: '$', inputmode: 'decimal', maxlength: 14, error: errors.limit, cover: true })}
      </div>
      <p class="cap">${sayHtml('account.apr', ctx.words)}</p>
      <div class="acct-pair">
        ${field('min', 'Minimum payment', { value: plainAmount(account.minPayment), unit: '$', inputmode: 'decimal', maxlength: 14, error: errors.min, cover: true })}
        ${field('due', 'Due day', { value: account.dueDay ? String(account.dueDay) : '', inputmode: 'numeric', maxlength: 2, fig: true, placeholder: '1 to 31', error: errors.due })}
      </div>
      <p class="cap">With both, the minimum is counted in what is due before payday whenever its day falls first.</p>`
        : html`<div class="acct-pair">
        ${field('apr', 'APR', { value: plainNumber(account.apr), unit: '%', inputmode: 'decimal', maxlength: 6, error: errors.apr })}
        ${field('due', 'Due day', { value: account.dueDay ? String(account.dueDay) : '', inputmode: 'numeric', maxlength: 2, fig: true, placeholder: '1 to 31', error: errors.due })}
      </div>
      <p class="cap">Kept on file beside the loan. The balance itself is the bank’s own figure, so nothing is worked out from these.</p>`}
      ${option('flip', 'The bank reports what I owe as a positive number', flip,
        phrase('account.flip', ctx.words))}
    </div>` : ''}

    <div class="sheet-actions">
      <button class="btn" type="button" data-action="app.sheet-close">Close</button>
      <button class="btn btn-solid" type="submit">Save</button>
    </div>
  </form>`;
}

/* ------------------------------------------------------------------ render */

/** The typed list of stocks is kept on Investments, stock by stock: its figure is worked out there and never typed here. */
function listSheet(ctx, account) {
  const value = ctx.d.valueOf(account);
  return html`<div class="sheet-body"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>By hand</b><i class="sep"></i>Investments</p>
    <h2 class="sheet-title">${accountLabel(account, ctx.words)}</h2>
    <p class="acct-now">${money(value, { est: true })} <span class="cap">counted today, from the shares and prices you typed</span></p>
    <p class="cap">Each stock is kept on Investments, where its shares and price can be changed.</p>
    <div class="sheet-actions">
      <button class="btn" type="button" data-action="app.sheet-close">Close</button>
      <a class="btn btn-solid" href="#/investments">Open Investments</a>
    </div>
  </div>`;
}

function gone() {
  return html`<div class="sheet-body">
    <p class="sheet-head lab"><b>Account</b></p>
    <h2 class="sheet-title">No longer on the record.</h2>
    <p class="cap">This account was removed, or the link is from another device. Material lists every account that is counted today.</p>
    <div class="sheet-actions"><button class="btn" type="button" data-action="app.sheet-close">Close</button></div>
  </div>`;
}

export function label(ctx, params) {
  const account = findAccount(ctx.state, params && params.id);
  if (account) return accountLabel(account, ctx && ctx.words);
  return params && params.id ? 'Account' : 'Add what the bank cannot see';
}

export function render(ctx, params = {}) {
  if (params.id) {
    const account = findAccount(ctx.state, params.id);
    if (!account) return gone();
    if (account.role === CASH_ROLE && account.source !== 'bank') return cashForm(ctx, account);
    if (isTypedList(account)) return listSheet(ctx, account);
    const type = shownType(account, params);
    return account.source === 'bank' ? bankForm(ctx, account, type) : manualForm(ctx, account, type);
  }
  const type = shownType(null, params);
  return type ? manualForm(ctx, null, type) : chooser(ctx.words);
}

/* ----------------------------------------------------------------- parsing */

function text(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/** '' -> null (not given); a valid amount -> cents >= 0; anything else -> undefined (invalid). */
/** The most a hand-entered amount may be: ten billion dollars, far inside what sums of cents hold exactly. */
const MAX_AMOUNT = 1000000000000;

/** A typed amount in cents; null when empty, undefined when it is not an amount from 0 to MAX_AMOUNT (a negative is refused, not flipped). */
export function parseAmount(v) {
  const s = text(v);
  if (!s) return null;
  const cents = toCents(s);
  return cents == null || cents < 0 || cents > MAX_AMOUNT ? undefined : cents;
}

function parseNumber(v, max) {
  const s = text(v).replace(/%$/, '').trim();
  if (!s) return null;
  if (!/^(\d+\.?\d*|\.\d+)$/.test(s)) return undefined;
  const n = Number(s);
  return n >= 0 && n <= max ? n : undefined;
}

function parseDay(v) {
  const s = text(v);
  if (!s) return null;
  if (!/^\d{1,2}$/.test(s)) return undefined;
  const n = Number(s);
  return n >= 1 && n <= 31 ? n : undefined;
}

/** Read the named fields with their parsers; collect a message for each that does not parse. */
function readFields(values, spec) {
  const out = {};
  const errors = {};
  for (const name in spec) {
    const [parse, message] = spec[name];
    const parsed = parse(values[name]);
    if (parsed === undefined) errors[name] = message;
    else out[name] = parsed;
  }
  return { out, errors };
}

function fail(key, fields) {
  store.setUi({ accountErrors: { key, fields } });
}

function clearErrors() {
  if (store.ui.accountErrors) store.setUi({ accountErrors: null });
}

/* ------------------------------------------------------------------ saving */

/** `qty` is kept beside a figure only once the thing has had a count, so the record can say how many it was for. */
function upsertEntry(account, day, balance, note, qty = null) {
  const entry = qty == null ? { day, balance, note } : { day, balance, note, qty };
  const at = account.history.findIndex((h) => h.day === day);
  if (at >= 0) account.history[at] = entry;
  else account.history.push(entry);
  account.history.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

function saveManual(ctx, account, values) {
  const allowed = MANUAL_TYPES.includes(values.type) ? values.type : account ? account.type : null;
  if (!allowed) return;
  const type = allowed;
  const key = errorKey(account, type);
  const debt = groupOf(type) === 'debt';
  const { out, errors } = readFields(values, {
    value: [parseAmount, MESSAGES.value],
    qty: [isSlow(type) ? parseCount : () => null, MESSAGES.qty],
    resale: [isSlow(type) ? parseAmount : () => null, MESSAGES.money],
    quick: [isSlow(type) ? (v) => parseNumber(v, 100) : () => null, MESSAGES.quick],
    apr: [(v) => parseNumber(v, 100), MESSAGES.apr],
    payment: [parseAmount, MESSAGES.money],
    due: [parseDay, MESSAGES.due],
  });
  if (!account && out.value == null && !errors.value) errors.value = MESSAGES.value;
  if (account && errors.qty && /^0+$/.test(text(values.qty))) errors.qty = MESSAGES.none;
  // the figure typed is for one; what is recorded is what all of them are worth
  const was = countOf(account);
  const qty = out.qty == null ? 1 : out.qty;
  const recounted = !!account && isSlow(type) && qty !== was;
  const total = out.value != null || recounted ? totalOf({ each: out.value, n: qty, standing: standingWorth(ctx, account), was }) : null;
  if (total > MAX_AMOUNT && !errors.qty) errors.qty = MESSAGES.much;
  const sold = settle({
    worth: out.value != null ? out.value : standingEach(ctx, account), back: out.resale,
    share: out.quick == null ? null : out.quick / 100, saved: account ? account.quickSale : null,
  });
  if (sold.over && !errors.value) errors.resale = MESSAGES.over;
  if (Object.keys(errors).length) { fail(key, errors); return; }

  const sign = debt ? -1 : 1;
  const basis = values.basis === 'statement' ? 'statement' : 'estimate';
  const note = text(values.note).slice(0, 120);
  const name = text(values.name).slice(0, 60);
  const today = ctx.today;
  const now = ctx.now;
  const earns = earnsTyped(values, type);
  const terms = {
    institution: text(values.institution).slice(0, 60),
    quickSale: isSlow(type) ? sold.share : null,
    qty: qty > 1 ? qty : null,
    apr: debt ? out.apr : null,
    dueDay: debt ? out.due : null,
    loan: debt && out.payment ? { payment: out.payment, assumeScheduled: values.assume != null } : null,
  };

  if (!account) {
    const balance = sign * total;
    const created = makeAccount({
      source: 'manual', type, name, balance, asOf: now, basis,
      history: [qty > 1 ? { day: today, balance, note, qty } : { day: today, balance, note }], ...terms,
    });
    const shown = accountLabel(created, ctx.words);
    const undoLabel = shown + ' added';
    store.update((s) => {
      s.accounts.push(created);
      if (earns) setEarns(s, created, earns, now);
      if (debt) refresh(s, now); // a loan payment in the Book may now be tied to this loan
    }, { undo: undoLabel });
    clearErrors();
    closeSheet();
    toast(say('account.toast.added', (context() || {}).words, { name: shown }), { action: 'Undo', onAction: () => undoIf(undoLabel) });
    return;
  }

  const id = account.id;
  const wasDebt = groupOf(account.type) === 'debt';
  const undoLabel = accountLabel(account, ctx.words) + ' edited';
  store.update((s) => {
    const a = findAccount(s, id);
    if (!a) return;
    if (!Array.isArray(a.history)) a.history = [];
    if (groupOf(a.type) !== groupOf(type)) {
      for (const entry of a.history) entry.balance = sign * Math.abs(entry.balance);
      a.balance = sign * Math.abs(a.balance);
    }
    a.type = type;
    a.name = name;
    a.basis = basis;
    Object.assign(a, terms);
    if (earns !== undefined) setEarns(s, a, earns, now);
    if (total != null) {
      // a note left exactly as it stood belongs to the earlier figure: the new one starts without it
      const earlier = latestEntry(a, today);
      const carried = !!earlier && earlier.day !== today && (earlier.note || '') === note;
      upsertEntry(a, today, sign * total, carried ? '' : note, qty > 1 || (isSlow(type) && was > 1) ? qty : null);
      a.balance = sign * total;
      a.asOf = now;
    } else {
      const latest = latestEntry(a, today);
      if (latest) latest.note = note;
    }
    if (debt || wasDebt) refresh(s, now);
  }, { undo: undoLabel });
  clearErrors();
  closeSheet();
  toast(total != null ? 'Recorded: ' + accountLabel(account, ctx.words) + ', ' + (recounted ? qty.toLocaleString('en-US') + ' of them' : 'a new figure') + ' for ' + fmtDate(today, 'short') + '.' : 'Saved: ' + accountLabel(account, ctx.words) + ', the note for ' + fmtDate(today, 'short') + '.', { action: 'Undo', onAction: () => undoIf(undoLabel) });
}

function saveBank(ctx, account, values) {
  const type = BANK_TYPES.includes(values.type) ? values.type : account.type;
  const key = errorKey(account, type);
  const group = groupOf(type);
  const debtSide = isDebtSide(type);
  const { out, errors } = readFields(values, {
    apr: [(v) => parseNumber(v, 100), MESSAGES.apr],
    limit: [parseAmount, MESSAGES.money],
    min: [parseAmount, MESSAGES.money],
    due: [parseDay, MESSAGES.due],
  });
  if (Object.keys(errors).length) { fail(key, errors); return; }

  const id = account.id;
  const now = ctx.now;
  const undoLabel = accountLabel(account, ctx.words) + ' edited';
  const flip = debtSide && values.flip != null;
  const earns = earnsTyped(values, type);
  store.update((s) => {
    const a = findAccount(s, id);
    if (!a) return;
    const typeChanged = a.type !== type;
    const hidden = values.hidden != null;
    const redetect = typeChanged || a.hidden !== hidden || a.flip !== flip;
    a.nick = text(values.nick).slice(0, 60);
    if (typeChanged) { a.type = type; a.typeLocked = true; }
    a.everyday = (group === 'cash' || group === 'card') && values.everyday != null;
    a.reserve = group === 'cash' && values.reserve != null;
    a.hidden = hidden;
    setKeep(s, a, values.keep != null, now); // it holds on every device (model/carried.js)
    if (a.flip !== flip) {
      // the stored balance carries the old reading: re-sign it now; the next sync keeps the new one
      const mirrored = a.available != null && a.available === a.balance;
      a.balance = -a.balance;
      if (mirrored) a.available = a.balance;
      a.flip = flip;
      a.flipLocked = debtSide;
    }
    a.apr = debtSide ? out.apr : null;
    a.dueDay = debtSide ? out.due : null;
    a.limit = group === 'card' && out.limit ? out.limit : null;
    a.minPayment = group === 'card' && out.min ? out.min : null;
    if (earns !== undefined) setEarns(s, a, earns, now);
    if (redetect) refresh(s, now);
  }, { undo: undoLabel });
  clearErrors();
  closeSheet();
  toast('Saved: ' + accountLabel(account, ctx.words) + ', settings as of ' + fmtDate(ctx.today, 'short') + '.', { action: 'Undo', onAction: () => undoIf(undoLabel) });
}

function undoIf(label) {
  if (store.undoLabel !== label) { toast('Something else has changed since; nothing was undone.'); return; }
  store.undo();
  toast('Undone: ' + label + '.');
}

/* ----------------------------------------------------------------- actions */

/** Focus the Cash in hand sheet's count field ("I have this much in cash now") once the sheet has drawn again. */
function focusCountField() {
  const go = () => {
    const label = document.getElementById('acct-cash-label');
    const field = label ? label.closest('.field') : null;
    const input = field ? field.querySelector('input') : null;
    if (input) input.focus();
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go)); else setTimeout(go, 0);
}

/** form -> { id, lead }: which of the two the owner typed last, the amount ('resale') or the share ('quick'). */
const leads = new WeakMap();

/** Keep the amount a fast sale would bring and its share in step in the open form, and what all of them come to; `changed` is the field just typed in. */
function keepInStep(form, changed) {
  const { value, resale, quick, qty, together } = (form && form.elements) || {};
  const ctx = context();
  if (!ctx || !value || !resale || !quick) return;
  const id = form.dataset.id || '';
  const account = findAccount(ctx.state, id);
  const held = leads.get(form);
  const typed = parseAmount(value.value);
  const worth = typed === undefined ? null : typed === null ? standingEach(ctx, account) : typed;
  const next = follow({
    changed, lead: held && held.id === id ? held.lead : '',
    worth,
    resale: resale.value, quick: quick.value, saved: account ? account.quickSale : null,
  });
  leads.set(form, { id, lead: next.lead });
  if (resale.value !== next.resale) resale.value = next.resale;
  if (quick.value !== next.quick) quick.value = next.quick;
  if (!qty || !together) return;
  const share = parseNumber(next.quick, 100);
  const { share: kept } = settle({ worth, back: parseAmount(next.resale), share: share == null ? null : share / 100, saved: account ? account.quickSale : null });
  const words = typed === undefined ? '' : allWords(ctx, account, { each: typed, n: parseCount(qty.value), share: kept });
  if (together.value !== words) together.value = words;
}

/** A change of kind draws the form again, and the share takes that kind's usual one: put back what the owner typed, then fill in the other. */
function keepSaleTyped(form) {
  if (!form || !form.elements) return;
  if (!form.elements.resale) leads.delete(form); // a kind without the two fields: the next one starts afresh
  const held = leads.get(form);
  const share = held && held.lead === 'quick' ? form.elements.quick.value : null;
  const go = () => {
    const { quick } = form.isConnected ? form.elements : {};
    if (quick && share != null) quick.value = share;
    keepInStep(form, '');
  };
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(go)); else setTimeout(go, 0);
}

export const actions = {
  'account.type': ({ el }) => {
    const ctx = context();
    keepSaleTyped(el.form);
    const sheet = ctx && ctx.route.sheet;
    const params = sheet && sheet.name === 'account' ? sheet.params : {};
    clearErrors();
    openSheet('account', { ...params, type: el.value });
  },

  'account.touch': ({ el, ev }) => {
    clearErrors();
    const name = ev && ev.target ? ev.target.name : '';
    if (name === 'value' || name === 'qty' || name === 'resale' || name === 'quick') keepInStep(el, name);
  },

  'account.save': ({ values, data }) => {
    const ctx = context();
    if (!ctx || !values) return;
    // the id rides on the form's data-id: a control named "id" would shadow form.id, which morph() keys on
    const account = findAccount(ctx.state, data.id);
    if (data.id && !account) { closeSheet(); return; }
    if (account && account.source === 'bank') saveBank(ctx, account, values);
    else saveManual(ctx, account, values);
  },

  /** "I have {amount} in cash now": the owner's count of Cash in hand, shared with every device (3.7). */
  'account.count': ({ values, data }) => {
    const ctx = context();
    const account = ctx && values ? findAccount(ctx.state, data.id) : null;
    if (!account || account.role !== CASH_ROLE) return;
    const cents = parseAmount(values.value);
    if (cents == null) { fail(account.id, { value: 'Type the cash you have now, for example 120.00.' }); return; }
    if (cents > COUNT_MAX_CENTS) { fail(account.id, { value: 'A count can be at most ' + fmt(COUNT_MAX_CENTS) + '.' }); return; }
    let done = false;
    const at = nowMs(); // the moment of the count, not the time of the last render: it decides which payments come after it
    // a count is made like a change from outside: no Undo takes it back; counting again corrects it
    const change = (s) => countCash(s, cents, at);
    store.update((s) => { done = change(s); }, { past: change });
    if (!done) { fail(account.id, { value: phrase('account.count.failed', ctx.words) }); return; }
    clearErrors();
    closeSheet();
    toast(countWords(cents, !!ctx.state.settings.cover, ctx.words));
  },

  /** Remove the latest count of Cash in hand, on every device: the count before it rules again from its own day (3.7). */
  'account.uncount': ({ data }) => {
    const ctx = context();
    const account = ctx ? findAccount(ctx.state, data.id) : null;
    if (!account || account.role !== CASH_ROLE || ctx.demo || store.status.readonly) return;
    let done = false;
    const at = nowMs();
    const change = (s) => removeCount(s, data.count, at);
    store.update((s) => { done = change(s); }, { past: change });
    if (!done) return;
    // the figure now, as the rebuild stored it (the last render's context still holds the count just removed)
    const after = findAccount(store.state, account.id);
    toast(removedWords(after ? Math.round(Number(after.balance) || 0) : 0, !!ctx.state.settings.cover, ctx.words));
    focusCountField(); // the link is gone: the count field is the next place to act
  },

  /** The mark of one asset, tapped on Material: tapping the one it holds takes it off. One undo step. */
  'account.earns': ({ data }) => {
    const ctx = context();
    const account = ctx ? findAccount(ctx.state, data.id) : null;
    if (!account || !canEarn(account.type) || !EARNS.includes(data.earns)) return;
    const next = earnsOf(ctx.state, account) === data.earns ? null : data.earns;
    const name = accountLabel(account, ctx.words);
    const undoLabel = name + ' marked';
    store.update((s) => { setEarns(s, findAccount(s, data.id), next, nowMs()); }, { undo: undoLabel });
    toast(name + (next === 'yes' ? ': earns for you.' : next === 'no' ? ': doesn’t earn.' : ': not marked.'), { action: 'Undo', onAction: () => undoIf(undoLabel) });
  },

  'account.remove': ({ data }) => {
    const ctx = context();
    const account = ctx ? findAccount(ctx.state, data.id) : null;
    if (!account || account.source === 'bank' || account.role === CASH_ROLE || isTypedList(account)) return;
    const id = account.id;
    const undoLabel = accountLabel(account, ctx.words) + ' removed';
    const wasDebt = groupOf(account.type) === 'debt';
    const now = ctx.now;
    store.update((s) => {
      dropAccount(s, id);
      if (wasDebt) refresh(s, now);
    }, { undo: undoLabel });
    clearErrors();
    closeSheet();
    toast(say('account.toast.removed', (context() || {}).words, { name: accountLabel(account, (context() || {}).words) }), { action: 'Undo', onAction: () => undoIf(undoLabel) });
  },

  /** The owner's word on a thing typed on two devices: the id to keep, or none (they are two things). One undo step. */
  'account.twice': ({ data }) => {
    const ctx = context();
    if (!ctx || store.status.readonly) return;
    const pair = asideThings(store.state).find((one) => one.own.id === data.id);
    if (!pair) return;
    const keep = data.keep || null;
    const name = accountLabel(keep === pair.own.id ? pair.own : pair.other, ctx.words);
    const undoLabel = name + (keep ? ' counted once' : ' counted twice');
    store.update((s) => {
      if (keep) keepEarns(s, keep === pair.own.id ? pair.own : pair.other, keep === pair.own.id ? pair.other : pair.own, nowMs());
      if (answerAside(s, data.id, keep)) refresh(s, nowMs());
    }, { undo: undoLabel });
    toast(keep ? name + ' is one thing: it counts once, on every device.' : name + ': both count now, on every device.', { action: 'Undo', onAction: () => undoIf(undoLabel) });
  },
};
