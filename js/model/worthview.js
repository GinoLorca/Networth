/**
 * The views of net worth on the Board: what counts in the figure at the top of it.
 *
 *   'full'     everything owned and owed: the record as it is, and the default
 *   'now'      cash and investments minus the cards. Equipment and the like, loans, and pay earned but not paid are out
 *   'custom'   the owner's own switches: one for each group, and one for each account in it
 *
 * A view is a way of looking and nothing more. It is kept on this device (settings.worthView), it is never shared, and
 * nothing that keeps the record reads it: not the closes, the pace, the days, the nightly wrap, the glance or the other
 * screens. An account left out of the record altogether (account.hidden) is no part of any view.
 *
 * settings.worthView = { mode, groups: { [group]: false }, items: { [accountId]: boolean }, accrued: boolean }
 *   groups   the groups switched off. An account added later follows its group's switch.
 *   items    the accounts whose own switch says otherwise than their group's
 *   accrued  pay earned and bills used so far count
 * The switches stay as they were set while another view is shown.
 *
 * Pure: no clock, no DOM, no storage. Imports: schema.
 */

import { ACCOUNT_TYPES } from './schema.js';

export const WORTH_VIEWS = Object.freeze(['full', 'now', 'custom']);

/** The groups, in the order the switches list them. `name` is the same in Chess and in Finance words. */
export const WORTH_GROUPS = Object.freeze([
  Object.freeze({ key: 'cash', name: 'Cash' }),
  Object.freeze({ key: 'investment', name: 'Investments' }),
  Object.freeze({ key: 'things', name: 'Equipment and other assets' }),
  Object.freeze({ key: 'card', name: 'Cards' }),
  Object.freeze({ key: 'debt', name: 'Loans and other debts' }),
]);

const GROUP_KEYS = new Set(WORTH_GROUPS.map((g) => g.key));
const NOW = Object.freeze({ mode: 'now', groups: Object.freeze({ things: false, debt: false }), items: Object.freeze({}), accrued: false });

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** The group of an account of this type; null for a type that is not one. */
export function worthGroup(type) {
  if (!Object.hasOwn(ACCOUNT_TYPES, type)) return null;
  const { group } = ACCOUNT_TYPES[type];
  return group !== 'asset' ? group : type === 'investment' ? 'investment' : 'things';
}

/** The owner's choice as kept, checked: anything unreadable is the full picture, or a switch that is on. */
export function readWorthView(settings) {
  const kept = isObject(settings) && isObject(settings.worthView) ? settings.worthView : {};
  const groups = {};
  const items = {};
  if (isObject(kept.groups)) for (const key of Object.keys(kept.groups)) if (GROUP_KEYS.has(key) && kept.groups[key] === false) groups[key] = false;
  if (isObject(kept.items)) for (const id of Object.keys(kept.items)) if (typeof kept.items[id] === 'boolean') items[id] = kept.items[id];
  return {
    mode: WORTH_VIEWS.includes(kept.mode) ? kept.mode : 'full', groups, items, accrued: kept.accrued !== false,
    /** the switches have been set on this device: until then Custom begins as the view it is opened from */
    set: isObject(kept.groups),
  };
}

/** The switches a view stands for. */
export function switchesOf(view) {
  return view.mode === 'now' ? NOW : view.mode === 'custom' ? view : { mode: 'full', groups: {}, items: {}, accrued: true };
}

/** Whether an account counts under these switches. */
export function countsIn(switches, account) {
  if (Object.hasOwn(switches.items, account.id)) return switches.items[account.id];
  return switches.groups[worthGroup(account.type)] !== false;
}

/**
 * What the ledger's positionOf and closesOf take for these switches, over the accounts that count in the record.
 * Moves marked ahead of the bank are money leaving or reaching cash and cards: they count while any of those does.
 */
export function onlyOf(switches, accounts) {
  const counts = (account) => countsIn(switches, account);
  const daily = accounts.filter((a) => worthGroup(a.type) === 'cash' || worthGroup(a.type) === 'card');
  return { counts, accrued: switches.accrued, tapped: !daily.length || daily.some(counts) };
}

/**
 * The view shown now, for the Board.
 * @param {object} settings
 * @param {object} ledger      this render's ledger
 * @param {object[]} accounts  the accounts that count in the record
 * @returns {{ mode: string, switches: object, partial: boolean, counts: (account: object) => boolean, position: object,
 *   closes: (from: string, to: string) => object[], left: { account: object, group: string, value: number }[], leftAccrued: boolean }}
 *   partial   something is left out, so the figure is not the full net worth
 *   left      the accounts left out, with what each is worth now; leftAccrued: pay earned and bills used are
 */
export function worthView(settings, ledger, accounts) {
  const view = readWorthView(settings);
  const switches = switchesOf(view);
  const full = ledger.position();
  const only = onlyOf(switches, accounts);
  const left = accounts.filter((a) => !only.counts(a))
    .map((account) => ({ account, group: worthGroup(account.type), value: ledger.accountValueOn(account.id, ledger.today) }));
  const leftAccrued = full.smoothing && !only.accrued;
  const partial = left.length > 0 || leftAccrued;
  return {
    mode: view.mode, switches, partial, counts: only.counts, left, leftAccrued,
    // with nothing left out the full picture itself is shown, whatever the view is called
    position: partial ? ledger.positionOf(only) : full,
    closes: (from, to) => (partial ? ledger.closesOf(only, from, to) : ledger.closes(from, to)),
  };
}

/* ----------------------------------------------------------------- changes */

/**
 * Show a view. Custom opened for the first time begins as the view it is opened from.
 * @returns {object} the value for settings.worthView
 */
export function showView(settings, mode) {
  const view = readWorthView(settings);
  const from = mode === 'custom' && !view.set ? switchesOf(view) : view;
  const kept = { mode: WORTH_VIEWS.includes(mode) ? mode : 'full' };
  if (view.set || mode === 'custom') Object.assign(kept, { groups: { ...from.groups }, items: { ...from.items }, accrued: from.accrued });
  return kept;
}

/**
 * Turn one switch of the custom view: a group ('group:things'), an account ('account:<id>') or 'accrued'.
 * A group's switch moves everything in it. `accounts` is the record's list: switches of accounts it no longer holds go.
 * @returns {object} the value for settings.worthView
 */
export function turnSwitch(settings, what, on, accounts) {
  const kept = showView(settings, 'custom');
  const known = new Map(accounts.map((a) => [a.id, a]));
  for (const id of Object.keys(kept.items)) if (!known.has(id)) delete kept.items[id];
  const [kind, ...rest] = String(what).split(':');
  const id = rest.join(':');
  if (kind === 'accrued') kept.accrued = !!on;
  else if (kind === 'group' && GROUP_KEYS.has(id)) {
    if (on) delete kept.groups[id]; else kept.groups[id] = false;
    for (const other of Object.keys(kept.items)) if (worthGroup(known.get(other).type) === id) delete kept.items[other];
  } else if (kind === 'account' && known.has(id)) {
    if ((kept.groups[worthGroup(known.get(id).type)] !== false) === !!on) delete kept.items[id];
    else kept.items[id] = !!on;
  }
  return kept;
}
