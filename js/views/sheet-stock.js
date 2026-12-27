/**
 * The stock sheet — one stock, or a new one typed by hand.
 *
 *   params.account, params.key   a stock a linked brokerage sends: everything on file about it, to read. Nothing here is
 *                                typed over the brokerage's own figures.
 *   params.account, params.key   (the typed list) a stock the owner typed: its price now, shares bought or sold since, the
 *                                record of its trades, and Remove
 *   params.prices                every typed stock with a field for its price now, saved together
 *   none                         a new stock: ticker, shares, what was paid in all, the day it was bought, its price now
 *
 * Actions
 *   stock.touch    (input) clear the messages of the last failed save
 *   stock.add · stock.save · stock.prices   (submit) validate, write the list, work it out again (stocks.rebuildTyped),
 *                  settle it against the linked brokerages (settleTyped), close, offer undo
 *   stock.untrade  take one trade off the record; a stock's last trade is removed with the stock
 *   stock.remove   take a stock and everything typed about it off the record, as if it had never been typed
 *   stock.apart · stock.aside   the owner's word on whether the typed list and a linked brokerage are the same stocks
 */

import { html, attrs, cx } from '../ui/dom.js';
import { store } from '../store.js';
import { context, toast } from '../runtime.js';
import { closeSheet } from '../router.js';
import { fmt } from '../model/money.js';
import { fmtDate, isYmd, ymd } from '../model/dates.js';
import { accountLabel, hasLeftFeed, makeAccount, newId } from '../model/schema.js';
import { countAgain, emptyList, investmentOf, isMarked, isTypedList, rebuildTyped, setAside, settleTyped, shareCount, tickerOf, typedHolding } from '../model/stocks.js';
import { fmtShares, gainWords, stockName } from './investments.js';
import { field, parseAmount } from './sheet-account.js';
import { money } from './parts.js';

const LIST_NAME = 'Stocks typed by hand';
const MAX_SHARES = 1e9;
const MESSAGES = {
  symbol: 'Type the ticker, such as VTI.',
  shares: 'Type how many shares, such as 2.5.',
  paid: 'Type the amount in dollars, such as 500.',
  day: 'Pick a day up to today.',
  price: 'Type the price of one share in dollars, such as 41.20.',
  trade: 'Type both the shares and the amount.',
  sold: 'That is more than you held on that day.',
};

/* ----------------------------------------------------------------- helpers */

function coverAttr(ctx) {
  return attrs({ 'data-cover': !!ctx.state.settings.cover });
}

function typedList(state) {
  return state.accounts.find((a) => isTypedList(a)) || null;
}

function findStock(state, key) {
  const list = typedList(state);
  return list ? list.stocks.list.find((s) => s.id === key) || null : null;
}

function errorsFor(ctx, key) {
  const held = ctx.ui.stockErrors;
  return held && held.key === key ? held.fields : {};
}

function text(v) {
  return typeof v === 'string' ? v.trim() : '';
}

/** A number of shares above zero; null when empty, undefined when it is not one. */
function parseShares(v) {
  const s = text(v).replace(/,/g, '');
  if (!s) return null;
  const n = /^(\d+\.?\d*|\.\d+)$/.test(s) ? shareCount(Number(s)) : NaN;
  return n > 0 && n <= MAX_SHARES ? n : undefined;
}

/** The price of a share in cents, kept to a hundredth of a cent; null when empty, undefined when it is not one. */
function parsePrice(v) {
  const s = text(v).replace(/[$,\s]/g, '');
  if (!s) return null;
  return /^(\d+\.?\d*|\.\d+)$/.test(s) && Number(s) <= 1e7 ? Math.round(Number(s) * 1e4) / 100 : undefined;
}

function dayField(name, label, value, error, max) {
  return html`<label class="${cx('field', error && 'is-invalid')}">
    <span class="field-label lab">${label}</span>
    <input class="input" type="date" name="${name}" value="${value}" max="${max}" ${attrs({ 'aria-invalid': error ? 'true' : null })}>
    ${error ? html`<span class="field-error">${error}</span>` : ''}
  </label>`;
}

function line(label, value) {
  return html`<li class="row"><span class="row-label">${label}</span>${value}</li>`;
}

/* ------------------------------------------------------- from the brokerage */

function linkedSheet(ctx, account, h) {
  const none = html`<span class="cap row-value">not sent by SimpleFIN</span>`;
  const amount = (cents, opts) => (cents === null ? none : money(cents, { cls: 'row-value', ...opts }));
  const words = (value) => html`<span class="row-value inv-text">${value}</span>`;
  return html`<div class="sheet-body"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>From your brokerage</b><i class="sep"></i>${accountLabel(account, ctx.words)}</p>
    <h2 class="sheet-title">${stockName(h)}</h2>
    ${h.symbol && h.name ? html`<p class="cap">${h.name}</p>` : ''}
    <p class="acct-now">${money(h.value)} <span class="cap"><i class="bank-mark"></i>worth now${h.gain === null ? '' : html`, ${money(h.gain, { signed: true, tint: true })} ${gainWords(h.gainShare)} on what you paid`}</span></p>
    <ul class="rows inv-file">
      ${line('Ticker', h.symbol ? words(h.symbol) : none)}
      ${line('Shares', h.shares === null ? none : words(fmtShares(h.shares)))}
      ${line(html`Price of a share <em class="row-note">worth divided by shares</em>`, amount(h.price))}
      ${line('Paid in all', amount(h.cost))}
      ${line(html`Paid for a share <em class="row-note">on average</em>`, amount(h.average))}
      ${line('Gain or loss', h.gain === null ? html`<span class="cap row-value">needs what you paid</span>` : amount(h.gain, { signed: true, tint: true }))}
      ${h.move ? line('Price moves since ' + fmtDate(h.move.day, 'short'), amount(h.move.cents, { signed: true, tint: true })) : ''}
      ${h.weight === null ? '' : line('Share of this account', words(Math.round(h.weight * 1000) / 10 + '%'))}
      ${line('Currency', h.currency ? words(h.currency) : none)}
      ${h.since ? line(html`Dated <em class="row-note">SimpleFIN doesn’t say what this date is; it may be the purchase</em>`, words(fmtDate(ymd(h.since * 1000), 'medium'))) : ''}
    </ul>
    <p class="cap">These are the brokerage’s own figures, refreshed about once a day. SimpleFIN sends no dividends, day highs or news for a stock.</p>
    <div class="sheet-actions"><button class="btn" type="button" data-action="app.sheet-close">Close</button></div>
  </div>`;
}

/* ------------------------------------------------------------ typed by hand */

function newForm(ctx) {
  const errors = errorsFor(ctx, 'new');
  const list = typedList(ctx.state);
  return html`<form class="sheet-body" data-submit="stock.add" data-input="stock.touch" novalidate autocomplete="off"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>New</b><i class="sep"></i>Investments</p>
    <h2 class="sheet-title">A stock, by hand.</h2>
    <div class="acct-set acct-set-first">
      <div class="acct-pair">
        ${field('symbol', 'Ticker', { placeholder: 'VTI', maxlength: 12, error: errors.symbol, autofocus: true })}
        ${field('shares', 'Shares', { inputmode: 'decimal', maxlength: 16, fig: true, placeholder: '0', error: errors.shares })}
      </div>
      <div class="acct-pair">
        ${field('paid', 'Paid in all', { unit: '$', inputmode: 'decimal', maxlength: 14, error: errors.paid, cover: true })}
        ${dayField('day', 'Bought on', ctx.today, errors.day, ctx.today)}
      </div>
      ${field('price', 'Price of one share now', { unit: '$', inputmode: 'decimal', maxlength: 14, error: errors.price, cover: true, help: 'Optional. Left empty, the stock is counted at what you paid until you give a price.' })}
    </div>
    <div class="acct-set">
      ${field('name', 'Name', { maxlength: 80, placeholder: 'Total Stock Market ETF', help: 'Optional. Printed beside the ticker.' })}
      ${field('institution', 'Held at', { value: list ? list.institution : '', maxlength: 60, placeholder: 'Your brokerage', help: 'When this brokerage is linked, its own figures take over from the typed ones, so nothing is counted twice.' })}
    </div>
    <div class="sheet-actions">
      <button class="btn" type="button" data-action="app.sheet-close">Not now</button>
      <button class="btn btn-solid" type="submit">Add it</button>
    </div>
  </form>`;
}

function tradesTable(stock) {
  const rows = stock.trades.slice().sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
  return html`<div class="acct-set">
    <p class="lab"><b>The record</b><i class="sep"></i>${rows.length === 1 ? 'one trade' : rows.length + ' trades'}</p>
    <table class="table table-s acct-history">
      <thead><tr><th scope="col">Day</th><th scope="col" class="num">Shares</th><th scope="col" class="num">Amount</th><th scope="col"><span class="vh">Remove</span></th></tr></thead>
      <tbody>${rows.map((t) => html`<tr data-key="${t.id}">
        <th scope="row">${fmtDate(t.day, 'medium')}</th>
        <td class="num">${t.shares > 0 ? '+' : '\u2212'}${fmtShares(Math.abs(t.shares))}</td>
        <td class="num">${t.shares > 0 ? 'paid ' : 'got '}<span data-fig>${fmt(Math.abs(t.paid))}</span></td>
        <td class="num">${rows.length > 1 ? html`<button class="btn-link" type="button" data-action="stock.untrade" data-key="${stock.id}" data-trade="${t.id}">Remove</button>` : ''}</td>
      </tr>`)}</tbody>
    </table>
  </div>`;
}

function typedForm(ctx, stock) {
  const errors = errorsFor(ctx, stock.id);
  const h = typedHolding(stock, ctx.today);
  const gain = h.value - h.cost;
  return html`<form class="sheet-body" data-submit="stock.save" data-input="stock.touch" data-id="${stock.id}" novalidate autocomplete="off"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>By hand</b><i class="sep"></i>Investments</p>
    <h2 class="sheet-title">${stockName(stock)}</h2>
    ${stock.name ? html`<p class="cap">${stock.name}</p>` : ''}
    <p class="acct-now">${money(h.value, { est: true })} <span class="cap">${fmtShares(h.shares)} ${h.shares === 1 ? 'share' : 'shares'} at the price of ${fmtDate(h.priceDay || ctx.today, 'short')}, ${money(gain, { signed: true, tint: true, est: true })} on what you paid</span></p>
    <div class="acct-set acct-set-first">
      ${field('price', 'Price of one share now', { unit: '$', inputmode: 'decimal', maxlength: 14, error: errors.price, cover: true, help: 'Leave it empty to keep the price as it is.' })}
    </div>
    <div class="acct-set">
      <fieldset class="field">
        <legend class="field-label lab">Bought or sold more?</legend>
        <div class="seg acct-seg" role="radiogroup" aria-label="Bought or sold">
          <label class="seg-opt"><input type="radio" name="side" value="buy" checked><span>Bought</span></label>
          <label class="seg-opt"><input type="radio" name="side" value="sell"><span>Sold</span></label>
        </div>
      </fieldset>
      <div class="acct-pair">
        ${field('shares', 'Shares', { inputmode: 'decimal', maxlength: 16, fig: true, placeholder: '0', error: errors.shares })}
        ${field('paid', 'Amount in all', { unit: '$', inputmode: 'decimal', maxlength: 14, error: errors.paid, cover: true })}
      </div>
      ${dayField('day', 'On', ctx.today, errors.day, ctx.today)}
    </div>
    ${tradesTable(stock)}
    <div class="sheet-actions">
      <button class="btn acct-remove" type="button" data-action="stock.remove" data-key="${stock.id}">Remove</button>
      <button class="btn btn-solid" type="submit">Save</button>
    </div>
    <p class="cap">Remove is for a stock typed by mistake: it takes its whole record away. If you sold it, choose Sold.</p>
  </form>`;
}

function pricesForm(ctx, list) {
  const errors = errorsFor(ctx, 'prices');
  const held = list.stocks.list.map((s) => ({ stock: s, h: typedHolding(s, ctx.today) })).filter(({ h }) => h.shares > 0);
  return html`<form class="sheet-body" data-submit="stock.prices" data-input="stock.touch" novalidate autocomplete="off"${coverAttr(ctx)}>
    <p class="sheet-head lab"><b>By hand</b><i class="sep"></i>Investments</p>
    <h2 class="sheet-title">Prices now.</h2>
    <p class="cap">The price of one share of each. One left empty keeps its last price.</p>
    <div class="acct-set acct-set-first">
      ${held.map(({ stock, h }) => field('p_' + stock.id, stockName(stock), { unit: '$', inputmode: 'decimal', maxlength: 14, cover: true, error: errors['p_' + stock.id],
        help: html`Last: <span data-fig>${fmt(h.shares ? h.value / h.shares : null)}</span>, ${fmtDate(h.priceDay || ctx.today, 'short')}` }))}
    </div>
    <div class="sheet-actions">
      <button class="btn" type="button" data-action="app.sheet-close">Not now</button>
      <button class="btn btn-solid" type="submit">Save prices</button>
    </div>
  </form>`;
}

/* ------------------------------------------------------------------ render */

function gone() {
  return html`<div class="sheet-body">
    <p class="sheet-head lab"><b>Investments</b></p>
    <h2 class="sheet-title">No longer on the list.</h2>
    <p class="cap">This stock was sold or removed, or the link is from another device. Investments lists every stock held today.</p>
    <div class="sheet-actions"><button class="btn" type="button" data-action="app.sheet-close">Close</button></div>
  </div>`;
}

function find(ctx, params) {
  const account = ctx.d.account(params.account);
  if (!account || !account.stocks) return null;
  return { account, holding: isTypedList(account) ? null : investmentOf(account, ctx.d.valueOf(account), ctx.today).holdings.find((h) => h.key === params.key) || null };
}

export function label(ctx, params) {
  if (!params || !params.key) return params && params.prices ? 'Prices of your stocks' : 'Add a stock';
  const found = find(ctx, params);
  const stock = found && (found.holding || findStock(ctx.state, params.key));
  return stock ? stockName(stock) : 'A stock';
}

export function render(ctx, params = {}) {
  if (params.prices) {
    const list = typedList(ctx.state);
    return list && list.stocks.list.length ? pricesForm(ctx, list) : gone();
  }
  if (!params.key) return newForm(ctx);
  const found = find(ctx, params);
  if (!found) return gone();
  if (found.holding) return linkedSheet(ctx, found.account, found.holding);
  const stock = isTypedList(found.account) ? findStock(ctx.state, params.key) : null;
  return stock ? typedForm(ctx, stock) : gone();
}

/* ------------------------------------------------------------------ saving */

function fail(key, fields) {
  store.setUi({ stockErrors: { key, fields } });
}

function clearErrors() {
  if (store.ui.stockErrors) store.setUi({ stockErrors: null });
}

function undoIf(undoLabel) {
  if (store.undoLabel !== undoLabel) { toast('Something else has changed since; nothing was undone.'); return; }
  store.undo();
  toast('Undone: ' + undoLabel + '.');
}

const counts = (account) => account.hidden !== true && !hasLeftFeed(account);

/** Change the typed list, then bring its figures and its standing against the linked brokerages up to date. */
function change(ctx, undoLabel, said, edit) {
  const { today, now } = ctx;
  store.update((s) => {
    edit(s);
    const list = typedList(s);
    if (list && !list.stocks.list.length) s.accounts = s.accounts.filter((a) => a !== list);
    else if (list) { rebuildTyped(list, today, now); settleTyped(s, today, now, counts); }
  }, { undo: undoLabel });
  clearErrors();
  closeSheet();
  const list = typedList(store.state);
  const aside = !!(list && list.stocks.aside);
  toast(aside ? said + ' It isn’t counted: your linked brokerage already sends these stocks.' : said, { action: 'Undo', onAction: () => undoIf(undoLabel) });
}

function setPrice(stock, day, price) {
  const at = stock.prices.findIndex((p) => p.day === day);
  if (at >= 0) stock.prices[at] = { day, price };
  else stock.prices.push({ day, price });
}

/** Whether the shares held never fall below zero with this trade in place. */
function fits(stock, trade) {
  let held = 0;
  for (const t of [...stock.trades, trade].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : b.shares - a.shares))) {
    held += t.shares;
    if (held < -1e-6) return false;
  }
  return true;
}

export const actions = {
  'stock.touch': () => clearErrors(),

  'stock.add': ({ values }) => {
    const ctx = context();
    if (!ctx || !values) return;
    const symbol = tickerOf(values.symbol);
    const count = parseShares(values.shares);
    const paid = parseAmount(values.paid);
    const price = parsePrice(values.price);
    const day = text(values.day);
    const errors = {};
    if (!symbol) errors.symbol = MESSAGES.symbol;
    if (!count) errors.shares = MESSAGES.shares;
    if (!paid) errors.paid = MESSAGES.paid;
    if (price === undefined) errors.price = MESSAGES.price;
    if (!isYmd(day) || day > ctx.today) errors.day = MESSAGES.day;
    if (Object.keys(errors).length) { fail('new', errors); return; }
    const name = text(values.name).slice(0, 80);
    const institution = text(values.institution).slice(0, 60);
    change(ctx, symbol + ' added', symbol + ' added: ' + fmtShares(count) + (count === 1 ? ' share.' : ' shares.'), (s) => {
      let list = typedList(s);
      if (!list) {
        list = makeAccount({ type: 'investment', name: LIST_NAME, typeLocked: true, stocks: emptyList() });
        s.accounts.push(list);
      }
      if (institution) list.institution = institution;
      // a second purchase of a stock already on the list joins it
      let stock = list.stocks.list.find((one) => one.symbol === symbol);
      if (!stock) {
        stock = { id: newId('stk'), symbol, name, trades: [], prices: [] };
        list.stocks.list.push(stock);
      } else if (name) stock.name = name;
      stock.trades.push({ id: newId('trd'), day, shares: count, paid });
      if (price !== null) setPrice(stock, ctx.today, price);
    });
  },

  'stock.save': ({ values, data }) => {
    const ctx = context();
    const stock = ctx && values ? findStock(ctx.state, data.id) : null;
    if (!stock) { if (ctx) closeSheet(); return; }
    const price = parsePrice(values.price);
    const count = parseShares(values.shares);
    const paid = parseAmount(values.paid);
    const day = text(values.day);
    const errors = {};
    if (price === undefined) errors.price = MESSAGES.price;
    if (count === undefined) errors.shares = MESSAGES.shares;
    if (paid === undefined) errors.paid = MESSAGES.paid;
    const trading = count !== null || paid !== null;
    if (trading && count === null) errors.shares = MESSAGES.trade;
    if (trading && paid === null) errors.paid = MESSAGES.trade;
    if (trading && (!isYmd(day) || day > ctx.today)) errors.day = MESSAGES.day;
    const sign = values.side === 'sell' ? -1 : 1;
    const trade = trading && count && paid !== undefined ? { id: newId('trd'), day, shares: sign * count, paid: sign * paid } : null;
    if (trade && !errors.day && !fits(stock, trade)) errors.shares = MESSAGES.sold;
    if (Object.keys(errors).length) { fail(stock.id, errors); return; }
    if (price === null && !trade) { clearErrors(); closeSheet(); return; }
    const symbol = stockName(stock);
    change(ctx, symbol + ' edited', symbol + (trade ? ': the ' + (sign > 0 ? 'purchase' : 'sale') + ' is recorded.' : ': the new price is recorded.'), (s) => {
      const one = findStock(s, stock.id);
      if (trade) one.trades.push(trade);
      if (price !== null) setPrice(one, ctx.today, price);
    });
  },

  'stock.prices': ({ values }) => {
    const ctx = context();
    const list = ctx && values ? typedList(ctx.state) : null;
    if (!list) return;
    const errors = {};
    const given = [];
    for (const stock of list.stocks.list) {
      const price = parsePrice(values['p_' + stock.id]);
      if (price === undefined) errors['p_' + stock.id] = MESSAGES.price;
      else if (price !== null) given.push([stock.id, price]);
    }
    if (Object.keys(errors).length) { fail('prices', errors); return; }
    if (!given.length) { clearErrors(); closeSheet(); return; }
    change(ctx, 'new prices', given.length === 1 ? 'One new price is recorded.' : given.length + ' new prices are recorded.', (s) => {
      for (const [id, price] of given) setPrice(findStock(s, id), ctx.today, price);
    });
  },

  'stock.untrade': ({ data }) => {
    const ctx = context();
    const stock = ctx ? findStock(ctx.state, data.key) : null;
    const trade = stock ? stock.trades.find((t) => t.id === data.trade) : null;
    if (!trade || stock.trades.length < 2) return;
    if (!fits({ trades: stock.trades.filter((t) => t !== trade) }, { day: trade.day, shares: 0 })) { fail(stock.id, { shares: 'Remove the later sale first: without this purchase there were not that many shares to sell.' }); return; }
    change(ctx, 'a trade of ' + stockName(stock) + ' removed', 'The trade is off the record.', (s) => {
      const one = findStock(s, stock.id);
      one.trades = one.trades.filter((t) => t.id !== trade.id);
    });
  },

  'stock.remove': ({ data }) => {
    const ctx = context();
    const stock = ctx ? findStock(ctx.state, data.key) : null;
    if (!stock) return;
    change(ctx, stockName(stock) + ' removed', stockName(stock) + ' is off the record.', (s) => {
      const list = typedList(s);
      list.stocks.list = list.stocks.list.filter((one) => one.id !== stock.id);
    });
  },

  /** "They are held somewhere else": the typed list counts beside the linked brokerage. */
  'stock.apart': () => {
    const ctx = context();
    if (!ctx || !typedList(ctx.state)) return;
    const undoLabel = 'typed stocks counted again';
    store.update((s) => countAgain(s, typedList(s), ctx.today, ctx.now), { undo: undoLabel });
    toast('The typed stocks count again, beside your brokerage.', { action: 'Undo', onAction: () => undoIf(undoLabel) });
  },

  /** "They are the same stocks": the linked brokerage's figures stand for the typed list. */
  'stock.aside': () => {
    const ctx = context();
    if (!ctx || !typedList(ctx.state)) return;
    const undoLabel = 'typed stocks no longer counted';
    store.update((s) => {
      const list = typedList(s);
      const by = s.accounts.find((a) => a.source === 'bank' && isMarked(a) && counts(a));
      if (!by) return;
      list.stocks.apart = false;
      setAside(list, by, ctx.today, ctx.now);
    }, { undo: undoLabel });
    toast('The typed stocks no longer count: your brokerage’s own figures do.', { action: 'Undo', onAction: () => undoIf(undoLabel) });
  },
};
