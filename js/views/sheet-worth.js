/**
 * The switches of the Custom view of net worth (model/worthview.js), over the Board: what counts in the figure at the
 * top of it. One switch for each group, and one for each account where a group holds more than one. Every switch acts at
 * once and the figure at the top of the sheet follows. Nothing here changes the record.
 *
 * Actions
 *   worth.turn   (change) one switch; data-what = group:<key> | account:<id> | accrued
 *   worth.all    everything counts again, with every switch on
 */

import { html, attrs } from '../ui/dom.js';
import { store } from '../store.js';
import { accountLabel } from '../model/schema.js';
import { isCountedCash } from './income-words.js';
import { WORTH_GROUPS, countsIn, readWorthView, turnSwitch, worthGroup } from '../model/worthview.js';
import { inlineMoney, money } from './parts.js';

export function label() {
  return 'What counts in net worth';
}

/** Whether what an account is worth now is an estimate: the owner's own valuation, or a loan worked down from its last figure. */
function estimated(ctx, account) {
  if (account.source === 'bank') return false;
  if (account.role === 'cash-in-hand') return !isCountedCash(ctx.state, Math.round(ctx.d.valueOf(account) || 0));
  return account.basis !== 'statement' || !!account.loan;
}

function switchRow({ what, on, name, note, cents, est, inner }) {
  return html`<label class="switch switch-block worth-row${inner ? ' is-inner' : ''}" data-key="${what}">
    <span class="switch-text"><span class="worth-name">${name}</span>${note ? html` <em class="worth-note">${note}</em>` : ''}</span>
    ${money(cents, { est, signed: true })}
    <input type="checkbox" role="switch" data-change="worth.turn" data-what="${what}"${attrs({ checked: on })}>
    <span class="switch-track" aria-hidden="true"></span>
  </label>`;
}

function groupRows(ctx, switches, group) {
  const accounts = ctx.d.counted.filter((account) => worthGroup(account.type) === group.key)
    .map((account) => ({ account, cents: Math.round(ctx.d.valueOf(account) || 0), on: countsIn(switches, account), est: estimated(ctx, account) }))
    .sort((a, b) => Math.abs(b.cents) - Math.abs(a.cents));
  if (!accounts.length) return '';
  const on = accounts.filter((one) => one.on).length;
  const alone = accounts.length === 1;
  return html`<div class="worth-group" role="group" aria-label="${group.name}">
    ${switchRow({
      what: 'group:' + group.key, on: on === accounts.length, name: group.name,
      note: alone ? accountLabel(accounts[0].account, ctx.words) : on > 0 && on < accounts.length ? on + ' of ' + accounts.length + ' on' : '',
      cents: accounts.reduce((n, one) => n + one.cents, 0), est: accounts.some((one) => one.est),
    })}
    ${alone ? '' : accounts.map((one) => switchRow({ what: 'account:' + one.account.id, on: one.on, name: accountLabel(one.account, ctx.words), cents: one.cents, est: one.est, inner: true }))}
  </div>`;
}

export function render(ctx) {
  // the switches are the custom view's own, also when the sheet's address is opened over another view
  const custom = readWorthView(ctx.state.settings);
  const view = ctx.d.worthView;
  const pos = view.position;
  const full = ctx.d.position;
  const est = (p) => p.smoothing || p.provisional > 0 || p.provisionalIn > 0;
  // the live figure's own remainder, so that the rows add up to it as printed
  const accruedNow = Math.floor(full.live) - Math.round(full.bank) + Math.round(full.provisional) - Math.round(full.provisionalIn);
  const anyEst = ctx.d.counted.some((account) => estimated(ctx, account) && view.counts(account));
  return html`<div class="sheet-body worth"${attrs({ 'data-cover': !!ctx.state.settings.cover })}>
    <p class="sheet-head lab"><b>Custom view</b><i class="sep"></i>net worth</p>
    <h2 class="sheet-title">What counts?</h2>
    <p class="worth-now" aria-live="polite">${money(Math.floor(pos.live), { size: 'l', est: est(pos) || anyEst })}
      <span class="cap">${view.partial ? html`not your full net worth, which is ${inlineMoney(Math.floor(full.live), { est: est(full) || ctx.d.counted.some((account) => estimated(ctx, account)) })}` : 'everything counts: your full net worth'}</span></p>
    <div class="worth-list">
      ${WORTH_GROUPS.map((group) => groupRows(ctx, custom, group))}
      ${full.smoothing ? html`<div class="worth-group">${switchRow({ what: 'accrued', on: custom.accrued, name: 'Pay earned and bills used', note: 'not yet at the bank', cents: accruedNow, est: true })}</div>` : ''}
    </div>
    <p class="cap">Only the view changes. Your record and every other page still count everything. Something you add later follows its group’s switch.</p>
    <div class="sheet-actions">
      ${view.partial ? html`<button class="btn" type="button" data-action="worth.all">Turn everything on</button>` : ''}
      <button class="btn btn-solid" type="button" data-action="app.sheet-close">Done</button>
    </div>
  </div>`;
}

/** Keep a choice of the switches: this device's own way of looking, so no Undo of something else takes it back. */
function keep(value) {
  const change = (s) => { s.settings.worthView = JSON.parse(JSON.stringify(value)); };
  store.setUi({ worthViewed: true });
  store.update(change, { past: change });
}

export const actions = {
  'worth.turn': ({ el, data }) => keep(turnSwitch(store.state.settings, data.what, !!el.checked, store.state.accounts)),
  'worth.all': () => keep({ mode: 'custom', groups: {}, items: {}, accrued: true }),
};
