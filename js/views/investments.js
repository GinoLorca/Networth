/**
 * Investments — the investment accounts on a page of their own: the second face of the Material cell, inside net worth
 * and apart from the rest of it. The switch between the two faces sits at the top of both.
 *
 *   head        what the investments are worth now, the gain on what was paid, and four plain facts beside them
 *   stocks      every stock held: shares, price, cost, worth, gain; a row opens everything on file about it
 *   beside      net worth above and investments below, on one day axis, with what prices did set apart from money put in
 *   accounts    what the bank link sends about each account, what it did not send said so, and its latest activity
 *   by hand     a list typed by the owner, for stocks no link carries
 *
 * A figure the brokerage reported is roman; one worked out from a typed price is italic with ≈ (Honesty rules). A field
 * the feed did not send is said to be missing and is never printed as a zero. The word Investments is the same in Chess
 * and in Finance words: the owner asked for one plain label.
 */

import { html, cx } from '../ui/dom.js';
import { fmt, fmtPct, fmtSigned } from '../model/money.js';
import { addDays, diffDays, fmtDate, fmtTime, gameDay, minYmd, parts as ymdParts } from '../model/dates.js';
import { accountLabel } from '../model/schema.js';
import { firstTransactionDay } from '../model/cards.js';
import { gainShare, isAside, isTypedList } from '../model/stocks.js';
import { inlineMoney, money, recentList, tone } from './parts.js';
import { phrase } from '../model/words.js';

/** Days of net worth drawn before the first investment, so its line has something to stand beside. */
const LEAD_DAYS = 30;
const SHEET_MOVES = 5;
const STALE_DAYS = 3;
const SENSITIVITY = 0.1;

/* ----------------------------------------------------------------- helpers */

/** The switch at the top of Material and of Investments. */
export function materialFaces(current, words) {
  const opt = (id, href, label) => html`<a class="seg-opt" href="${href}" ${current === id ? html`aria-current="page"` : ''}>${label}</a>`;
  return html`<nav class="seg seg-block fl-faces" aria-label="What you own and owe, and your investments">
    ${opt('material', '#/material', phrase('page.material', words))}${opt('investments', '#/investments', phrase('page.investments', words))}
  </nav>`;
}

/** Shares as a person writes them: at most four places, no trailing zeros. */
export function fmtShares(n) {
  return n === null || !Number.isFinite(n) ? '—' : n.toLocaleString('en-US', { maximumFractionDigits: 4 });
}

function shares(n) {
  return n === 1 ? '1 share' : fmtShares(n) + ' shares';
}

/** "+12.3%" with a true minus; '' when there is no cost to measure by. */
export function gainWords(share) {
  if (share === null || !Number.isFinite(share)) return '';
  return (share > 0 ? '+' : share < 0 ? '\u2212' : '') + fmtPct(Math.abs(share), 1);
}

function dayWords(ctx, day) {
  return ymdParts(day).y === ymdParts(ctx.today).y ? fmtDate(day, 'short') : fmtDate(day, 'medium');
}

/** When a brokerage's figures are from: "today at 6:12 AM", "yesterday at 6:12 AM", "Dec 24, 3 days ago". */
function whenRead(ctx, ms) {
  const day = gameDay(ms, ctx.state.settings.rolloverHour);
  const age = diffDays(day, ctx.today);
  if (age <= 0) return 'today at ' + fmtTime(ms);
  if (age === 1) return 'yesterday at ' + fmtTime(ms);
  return dayWords(ctx, day) + ', ' + age + ' days ago';
}

/** What to call a stock: its ticker, else its name. */
export function stockName(h) {
  return h.symbol || h.name || 'A stock';
}

function sum(list, pick) {
  return list.reduce((n, x) => n + pick(x), 0);
}

function linkedOnes(list) {
  return list.filter((i) => i.account.source === 'bank');
}

function read(ctx) {
  const list = ctx.d.investments;
  const value = sum(list, (i) => i.value);
  const withCost = list.filter((i) => i.cost !== null);
  const cost = withCost.length ? sum(withCost, (i) => i.cost) : null;
  const gain = withCost.length ? sum(withCost, (i) => i.gain) : null;
  const withCash = list.filter((i) => i.cash !== null && Math.round(i.cash) !== 0);
  const all = ctx.d.invested('1970-01-01', ctx.today);
  return {
    list, value, cost, gain,
    unknown: sum(list, (i) => i.unknown), stocks: sum(list, (i) => i.holdings.length),
    est: list.some((i) => i.account.source !== 'bank'),
    cash: withCash.length ? sum(withCash, (i) => i.cash) : null,
    aside: ctx.state.accounts.find((a) => isAside(a) && !a.hidden) || null,
    typed: ctx.state.accounts.find((a) => isTypedList(a) && !a.hidden) || null,
    days: all,
  };
}

/* -------------------------------------------------------------------- head */

function fact(label, value, note) {
  return html`<li class="row"><span class="row-label">${label}${note ? html` <em class="row-note">${note}</em>` : ''}</span>${value}</li>`;
}

/** What the prices did since the last day with a figure before the latest, over the stocks that have both. */
function lastMove(m) {
  const moves = m.list.flatMap((i) => i.holdings).filter((h) => h.move);
  if (!moves.length) return null;
  const day = moves.reduce((a, h) => (h.move.day < a ? h.move.day : a), moves[0].move.day);
  return { day, cents: sum(moves, (h) => h.move.cents) };
}

function head(ctx, m) {
  const p = ctx.d.position;
  const linked = linkedOnes(m.list);
  const oldest = linked.length ? Math.min(...linked.map((i) => i.account.asOf)) : null;
  const stale = oldest !== null && diffDays(gameDay(oldest, ctx.state.settings.rolloverHour), ctx.today) >= STALE_DAYS;
  const figure = (cents, opts = {}) => {
    const text = opts.signed ? fmtSigned(cents) : fmt(cents);
    return html`<span class="${cx('fig mat-worth-fig', m.est && 'est', opts.tint && tone(cents))}" style="${'--n:' + (text.length + (m.est ? 1 : 0))}">${m.est ? html`<span class="approx">≈</span>` : ''}${text}</span>`;
  };
  const move = lastMove(m);
  const share = gainShare(m.gain, m.cost);
  return html`<div class="cols mat-head inv-head">
    <section class="col col-7" aria-labelledby="inv-h">
      <div class="sec-head sec-head-wrap">
        <h1 class="inv-title" id="inv-h">Investments</h1>
        ${oldest !== null ? html`<span class="lab">as of ${stale ? html`<span class="age is-stale">${whenRead(ctx, oldest)}</span>` : whenRead(ctx, oldest)}</span>` : ''}
      </div>
      <div class="mat-worth">
        <p class="mat-worth-item">
          <span class="lab">${linked.length ? html`<i class="bank-mark"></i>` : ''}<b>Worth now</b></span>
          ${figure(m.value)}
          <span class="cap">${p.assets > 0 ? html`${fmtPct(m.value / p.assets, m.value / p.assets < 0.1 ? 1 : 0)} of everything you own, counted in your net worth` : ''}</span>
        </p>
        <p class="mat-worth-item">
          <span class="lab"><b>${m.gain !== null && m.gain < 0 ? 'Loss so far' : 'Gain so far'}</b></span>
          ${m.gain === null ? html`<span class="fig mat-worth-fig">—</span>` : figure(m.gain, { signed: true, tint: true })}
          <span class="cap">${m.gain === null
            ? m.stocks ? 'What you paid was not sent, so there is no gain to show.' : 'No stock is listed yet.'
            : html`${share === null ? '' : html`${gainWords(share)} `}on ${inlineMoney(m.cost)} paid for what you hold now${
              m.unknown ? html`; ${m.unknown === 1 ? 'one stock has' : m.unknown + ' stocks have'} no cost on file and ${m.unknown === 1 ? 'is' : 'are'} left out` : ''}`}</span>
        </p>
      </div>
    </section>
    <section class="col col-5">
      <div class="sec-head"><h2 class="lab"><b>At a glance</b></h2></div>
      <ul class="rows rows-plain inv-facts">
        ${fact('In stocks and funds', money(sum(m.list, (i) => (i.kind === 'total' ? 0 : i.held)), { est: m.est, cls: 'row-value' }), m.stocks ? m.stocks + (m.stocks === 1 ? ' holding' : ' holdings') : '')}
        ${m.cash !== null ? fact('Cash at the brokerage', money(m.cash, { cls: 'row-value' }), 'not invested') : ''}
        ${move ? fact('Prices since ' + dayWords(ctx, move.day), money(move.cents, { signed: true, tint: true, cls: 'row-value' }), '') : ''}
        ${m.value > 0 ? fact('If prices fell 10%', money(-Math.round(sum(m.list, (i) => i.held) * SENSITIVITY), { est: true, signed: true, cls: 'row-value' }), 'what net worth would lose') : ''}
      </ul>
    </section>
  </div>`;
}

/* ------------------------------------------------------------------ stocks */

function gainCell(h, est) {
  if (h.gain === null) return html`<span class="cap">cost not sent</span>`;
  return html`${money(h.gain, { signed: true, tint: true, est })}${h.gainShare === null ? '' : html`<span class="inv-pct">${gainWords(h.gainShare)}</span>`}`;
}

function stockRow(ctx, i, h) {
  const est = i.kind === 'typed';
  const priced = h.price === null ? '' : html`${shares(h.shares)} at <span data-fig>${est ? '≈' : ''}${fmt(h.price)}</span>`;
  return html`<tr data-key="${i.account.id + ':' + h.key}">
    <th scope="row"><button class="inv-stock" type="button" data-action="app.sheet" data-sheet="stock" data-account="${i.account.id}" data-key="${h.key}">
      <b>${stockName(h)}</b>${h.symbol && h.name ? html`<span class="inv-name">${h.name}</span>` : ''}<span class="inv-at only-phone">${priced || 'shares not sent'}</span></button></th>
    <td class="num not-phone">${h.shares === null ? html`<span class="cap">not sent</span>` : fmtShares(h.shares)}</td>
    <td class="num not-phone"><span class="${cx(est && 'est')}" data-fig>${h.price === null ? '—' : (est ? '≈' : '') + fmt(h.price)}</span></td>
    <td class="num not-phone">${h.cost === null ? html`<span class="cap">not sent</span>` : fmt(h.cost)}</td>
    <td class="num">${money(h.value, { est })}</td>
    <td class="num inv-gain">${gainCell(h, est)}</td>
  </tr>`;
}

function stocksTable(ctx, i) {
  const est = i.kind === 'typed';
  const cash = i.cash !== null && Math.round(i.cash) !== 0;
  return html`<table class="table inv-table">
    <caption class="vh">The stocks in ${accountLabel(i.account, ctx.words)}: shares, price, what was paid, what they are worth and the gain</caption>
    <thead><tr>
      <th scope="col">Stock</th>
      <th scope="col" class="num not-phone">Shares</th>
      <th scope="col" class="num not-phone">Price</th>
      <th scope="col" class="num not-phone">Paid</th>
      <th scope="col" class="num">Worth</th>
      <th scope="col" class="num">Gain</th>
    </tr></thead>
    <tbody>${i.holdings.map((h) => stockRow(ctx, i, h))}
      ${cash ? html`<tr data-key="cash"><th scope="row"><span class="inv-stock"><b>Cash</b><span class="inv-name">not invested</span></span></th>
        <td class="not-phone"></td><td class="not-phone"></td><td class="not-phone"></td>
        <td class="num">${money(i.cash)}</td><td></td></tr>` : ''}</tbody>
    <tfoot><tr>
      <th scope="row">Total</th>
      <td class="not-phone"></td><td class="not-phone"></td>
      <td class="num not-phone">${i.cost === null ? '—' : fmt(i.cost)}</td>
      <td class="num">${money(i.value, { est })}</td>
      <td class="num inv-gain">${i.gain === null ? '—' : money(i.gain, { signed: true, tint: true, est })}</td>
    </tr></tfoot>
  </table>
  ${i.unknown ? html`<p class="cap inv-note">Paid and Gain leave out ${i.unknown === 1 ? 'the stock' : 'the ' + i.unknown + ' stocks'} whose cost was not sent.</p>` : ''}`;
}

function stocksBand(ctx, m) {
  const shown = m.list.filter((i) => i.holdings.length);
  const addButton = html`<button class="btn btn-fill" type="button" data-action="app.sheet" data-sheet="stock"><span class="plus">+</span> Add a stock by hand</button>`;
  if (!shown.length) {
    const linked = linkedOnes(m.list);
    return html`<section class="band inv-stocks">
      <div class="sec-head"><h2 class="lab"><b>Your stocks</b></h2></div>
      <p class="cap mat-none">${linked.length
        ? html`${linked.map((i) => accountLabel(i.account, ctx.words)).join(', ')} is linked and its total counts. The last reading listed no stock in it, so there is nothing to break down. Stocks appear here by themselves once the brokerage sends them, usually the day after a purchase.`
        : 'No stock is on the record yet. Once your brokerage is linked at SimpleFIN, its stocks appear here by themselves after a Refresh.'}</p>
      <p class="inv-actions">${addButton}</p>
    </section>`;
  }
  return html`<section class="band inv-stocks">
    ${shown.map((i, n) => html`<div class="inv-account" data-key="${i.account.id}">
      <div class="sec-head sec-head-wrap">
        <h2 class="lab"><b>${n ? '' : 'Your stocks'}</b>${n ? '' : html`<i class="sep"></i>`}${accountLabel(i.account, ctx.words)}</h2>
        <span class="lab">${i.kind === 'typed' ? html`typed by hand<i class="sep"></i><button class="btn-link" type="button" data-action="app.sheet" data-sheet="stock" data-prices="1">Update prices</button>`
          : [i.account.institution, 'open a stock for everything on file'].filter(Boolean).join(' · ')}</span>
      </div>
      ${stocksTable(ctx, i)}
      ${i.missing ? html`<p class="cap inv-note">The last reading sent this account’s total without its list of stocks, so the list is the one from ${whenRead(ctx, i.account.stocks.at)}.</p>` : ''}
    </div>`)}
    ${byHandNote(ctx, m, addButton)}
  </section>`;
}

function byHandNote(ctx, m, addButton) {
  if (m.aside) {
    const by = ctx.d.account(m.aside.stocks.aside.by);
    return html`<p class="cap inv-note">The stocks you typed in stopped counting on ${dayWords(ctx, m.aside.stocks.aside.day)}: ${by ? accountLabel(by, ctx.words) : 'your brokerage'} sends them now, and nothing is counted twice.
      <button class="mat-inline" type="button" data-action="stock.apart">They are held somewhere else: count both</button></p>`;
  }
  const typed = m.list.find((i) => i.kind === 'typed');
  const sold = typed ? typed.account.stocks.list.filter((s) => !typed.holdings.some((h) => h.key === s.id)) : [];
  const linked = m.list.find((i) => i.kind === 'linked');
  return html`<div class="inv-actions">
    ${typed && linked ? html`<p class="cap inv-note">The typed list counts beside ${accountLabel(linked.account, ctx.words)}. If they are the same stocks, <button class="mat-inline" type="button" data-action="stock.aside">stop counting the typed ones</button>.</p>` : ''}
    <p>${addButton}</p>
    ${sold.length ? html`<p class="cap inv-note">Sold: ${sold.map((s, n) => html`${n ? ', ' : ''}<button class="mat-inline" type="button" data-action="app.sheet" data-sheet="stock" data-account="${typed.account.id}" data-key="${s.id}">${stockName(s)}</button>`)}.</p>` : ''}
    <p class="cap">${linked ? 'Only for a stock held somewhere that is not linked: what your brokerage sends fills in by itself.' : 'A typed stock keeps the last price you gave it. Once its brokerage is linked, the brokerage’s own figures take over.'}</p>
  </div>`;
}

/* ------------------------------------------------------ beside net worth */

function beside(ctx, m) {
  if (!m.days.length) return '';
  const start = m.days[0].day;
  const first = firstTransactionDay(ctx.state) || start;
  const lead = addDays(ctx.today, -LEAD_DAYS);
  let from = minYmd(start, lead);
  if (from < first) from = minYmd(first, start);
  const closes = ctx.d.closes(from, ctx.today);
  const held = new Map(m.days.map((d) => [d.day, d]));
  const p = ctx.d.position;
  const data = {
    days: closes.map((c) => {
      const inv = held.get(c.day);
      return { day: c.day, worth: c.day === ctx.today ? Math.floor(p.live) : c.smooth, ...(inv ? { value: inv.value, added: inv.added } : {}) };
    }),
    est: p.smoothing || p.provisional > 0 || p.provisionalIn > 0 || ctx.state.accounts.some((a) => a.source === 'manual' && !a.hidden && !isAside(a) && a.basis !== 'statement'),
    typed: m.est,
  };
  const typedToo = m.list.some((i) => i.kind === 'total');
  return html`<div class="cols inv-beside">
    <section class="col col-7">
      <div class="sec-head sec-head-wrap">
        <h2 class="lab"><b>Beside your net worth</b></h2>
        <span class="lab">${dayWords(ctx, from)} – ${dayWords(ctx, ctx.today)}</span>
      </div>
      <figure class="mat-fig inv-fig">
        <nw-chart data-island kind="stocks" data="${JSON.stringify(data)}"></nw-chart>
        <figcaption class="cap mat-figcap"><span class="lab"><b>Fig. 1</b></span> Each half has its own scale. Below, solid: what your investments are worth. Dashed: the money you put in. The hatched space between them is what prices did.${
          typedToo ? ' An account that sends only its total is not drawn.' : ''}</figcaption>
      </figure>
    </section>
    <section class="col col-5">
      ${moved(ctx, m, start)}
    </section>
  </div>`;
}

/** What changed net worth since the investments' first day on record: prices, everything else, and money that only moved. */
function moved(ctx, m, start) {
  const lead = html`<div class="sec-head"><h2 class="lab"><b>What moved net worth</b><i class="sep"></i>since ${dayWords(ctx, start)}</h2></div>`;
  if (start >= ctx.today) {
    return html`${lead}<p class="cap mat-none">${dayWords(ctx, start)} is the first day your investments are on record, so nothing counts as a gain or a loss of net worth yet. From the next reading, this shows how much of each change came from stock prices and how much from everything else.</p>`;
  }
  const p = ctx.d.position;
  const closes = ctx.d.closes(start, ctx.today);
  const change = Math.floor(p.live) - closes[0].smooth;
  const market = sum(closes.slice(1), (c) => c.market);
  const put = m.days[m.days.length - 1].added - m.days[0].added;
  const est = p.smoothing || m.est;
  const row = (label, note, cents, opts = {}) => html`<li class="row"><span class="row-label">${label} <em class="row-note">${note}</em></span>${money(cents, { signed: true, tint: !opts.plain, est, cls: 'row-value' })}</li>`;
  return html`${lead}
    <ul class="rows rows-plain">
      ${row('Stock prices', 'up or down, dividends included', market)}
      ${row('Everything else', 'pay, bills, spending', change - market)}
    </ul>
    <p class="row row-total"><span class="row-label lab"><b>Net worth changed</b></span>${money(change, { signed: true, tint: true, est, cls: 'row-value' })}</p>
    <p class="cap inv-note">${put === 0 ? 'You put no new money into investments in that time.'
      : put > 0 ? html`You also moved ${inlineMoney(put)} into investments. That changes where your money sits and not your net worth, so it is not counted as a gain.`
      : html`You also took ${inlineMoney(-put)} out of investments. That changes where your money sits and not your net worth, so it is not counted as a loss.`} Your pace and projections leave stock prices out.</p>`;
}

/* ---------------------------------------------------------------- accounts */

function accountBand(ctx, i) {
  const a = i.account;
  const linked = a.source === 'bank';
  if (i.kind === 'typed') return '';
  const label = accountLabel(a, ctx.words);
  const recent = linked ? ctx.d.latest(SHEET_MOVES, null, a.id) : null;
  const missing = html`<span class="cap row-value">not sent</span>`;
  const currency = i.holdings.map((h) => h.currency).filter(Boolean);
  return html`<div class="cols inv-acct" data-key="${a.id}">
    <section class="col col-5">
      <div class="sec-head sec-head-wrap">
        <h2 class="lab"><b>The account</b><i class="sep"></i>${label}</h2>
        <button class="btn-link" type="button" data-action="app.sheet" data-sheet="account" data-id="${a.id}">Settings for it</button>
      </div>
      <ul class="rows rows-plain">
        ${a.institution ? fact('Held at', html`<span class="row-value inv-text">${a.institution}</span>`) : ''}
        ${fact('Total', money(i.value, { est: !linked, cls: 'row-value' }), linked ? 'as the brokerage reports it' : 'your own figure')}
        ${linked && i.kind === 'linked' ? fact('In stocks and funds', money(i.held, { cls: 'row-value' }), i.holdings.length + ' listed') : ''}
        ${linked && i.kind === 'linked' ? fact(i.cash < 0 ? 'Listed above the total' : 'Cash, not invested', money(Math.abs(i.cash), { cls: 'row-value' }), i.cash < 0 ? 'the list and the total were read at different times, or money is borrowed' : 'the total less the stocks') : ''}
        ${linked ? fact('Available', a.available === null ? missing : money(a.available, { cls: 'row-value' }), 'as the brokerage reports it') : ''}
        ${linked ? fact('Figures from', html`<span class="row-value inv-text">${whenRead(ctx, a.asOf)}</span>`) : ''}
        ${currency.length ? fact('Currency', html`<span class="row-value inv-text">${[...new Set(currency)].join(', ')}</span>`) : ''}
      </ul>
      ${i.kind === 'total' && linked ? html`<p class="cap inv-note">SimpleFIN sends this account’s total and no list of stocks.</p>` : ''}
    </section>
    ${recent ? html`<section class="col col-7">
      <div class="sec-head"><h2 class="lab"><b>Activity</b><i class="sep"></i>${recent.total ? recent.total + (recent.total === 1 ? ' entry' : ' entries') + ' on record' : 'nothing sent yet'}</h2></div>
      ${recent.rows.length ? html`${recentList(ctx, recent.rows, { account: false, cls: 'acct-recent', tickers: i.holdings.map((h) => h.symbol).filter(Boolean), label: 'The latest activity in ' + label })}
        <p class="acct-moves-all"><a class="btn-link" href="${'#/scoresheet?account=' + encodeURIComponent(a.id)}">All of it, by day</a></p>`
      : html`<p class="cap mat-none">SimpleFIN has sent this account’s total and none of its purchases, sales or dividends. Some brokerages leave them out.</p>`}
    </section>` : ''}
  </div>`;
}

/* ------------------------------------------------------------------ render */

export function render(ctx) {
  const m = read(ctx);
  return html`<div class="mat inv">
    ${materialFaces('investments', ctx.words)}
    ${m.list.length ? head(ctx, m) : html`<div class="sec-head"><h1 class="inv-title">Investments</h1></div>`}
    ${stocksBand(ctx, m)}
    ${beside(ctx, m)}
    ${m.list.map((i) => accountBand(ctx, i))}
  </div>`;
}

export const actions = {};
