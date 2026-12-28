/**
 * Shared partials: the pieces that appear on more than one screen, so that a round, a move
 * and a figure look and read the same everywhere. Views import these instead of re-drawing them.
 * All functions are pure and return safe markup (html`` results) or plain strings.
 *
 *   money(cents, opts)            a figure: <span class="fig …">$2,417.86</span>, italic with ≈ when estimated
 *   inlineMoney(cents, opts)      an amount inside a sentence: <span data-fig>$2,417.86</span> (covered in cover mode)
 *   figured(text)                 an engine sentence with every amount in it wrapped in data-fig, so cover mode hides them
 *   tone(cents)                   'gain' | 'loss' | '' — the tint class for a RESULT delta (and nothing else)
 *   flowClass(tx, accountOf, pairOf)  'flow-out' | 'flow-in' | '' — a transaction's amount by its cash flow (model/cashflow.js)
 *   payFlowClass(status)          the same for a row of the payments to make: paid, pending or ticked is 'flow-out'
 *   flowLookups(ctx)              { accountOf, pairOf } for flowClass, read from the render context
 *   scenarioTag(text, wideOnly)   the SCENARIO label: a hatched mark, the word and a qualifier
 *   setField(opts)                a small field set in place (.an-in), saved on change
 *   rungNumber(index)             an income-ladder rung's fixed number from the top: GM 5, IM 4, FM 3, CM 2, NM 1
 *   fmtScore(x, words) / scoreOf(s, n, words)   6.5 -> "6½"; (6.5, 10) -> "6½/10"; in Finance words "6.5", "6.5/10"
 *   nearDate(today, day)          a day named on its own: "Jun 9", with its year when that is not this one
 *   stoppedSince(pay, today)     "Quillmere Studios since Sep 15": a pay that stopped, by the day of its last payday
 *   plainSigned(cents)            "+16.20" / "−6.40" — scoresheet notation, no currency sign
 *   resultText(round)             what a round's result cell prints: 1 · ½ · 0 · * · – · · · bye
 *   keptLine(round, words)        "+$16.20 kept" / "−$6.40" — the dollar margin of a round, in words
 *   statusLine(round)             one plain sentence about how final a round is
 *   roundTitle(round)             "Round 9 · Tue, Jun 9"
 *   colourOf(round)               "Black" (a workday) or "White" (a day off)
 *   crosstable(month, opts)       the month's crosstable with its score block
 *   spentUnposted(round)          true when a round's Spent holds a move not yet posted (then an estimate)
 *   movesList(round, ann, opts)   a round's moves as the design system's moves list
 *   worstGlyph(annotations)       the annotation to hang on a round in the crosstable
 */

import { html, cx, attrs, oneLine } from '../ui/dom.js';
import { fmt, fmtSigned, fmtPlain, MINUS, toneOf } from '../model/money.js';
import { addDays, diffDays, fmtDate, fmtMonth, dow, parts as ymdParts, monthOf, ymd } from '../model/dates.js';
import { moveGlyph } from '../ui/glyphs.js';
import { phrase, say, resultText as resultSign, wordsMode } from '../model/words.js';
import { sayHtml } from '../ui/say.js';
import { categoryLabel, accountLabel, accountShort } from '../model/schema.js';
import { cashFlowOf, payFlowOf } from '../model/cashflow.js';
import { eachOf, isEven } from '../model/quantity.js';

const DOW_LETTER = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
const HALF = '½';
const NEGATIVE_ORDER = ['??', '?', '?!'];
/** Past this many days the day of a last payday is written with its year. */
const FAR_DAYS = 180;

/**
 * "{name} since {day}" of a pay that stopped (ledger.stoppedPay), the day of its last payday; its year is said once it is long
 * ago. The pages say it only when no other pay arrives since (`replaced`).
 */
export function stoppedSince(pay, today) {
  return (pay.name || 'a payer') + ' since ' + oneLine(fmtDate(pay.since, diffDays(pay.since, today) > FAR_DAYS ? 'medium' : 'short'));
}

/* ----------------------------------------------------------------- figures */

/**
 * A money figure in the design system's type.
 * @param {number|null} cents
 * @param {{ est?: boolean, signed?: boolean, size?: 's'|'m'|'l'|'xl', tint?: boolean, rim?: boolean, decimals?: 0|2, cls?: string }} [opts]
 *   est = computed or not yet final (italic, with the approximately sign); signed = show + on positive;
 *   tint = colour it as a result delta (gain / loss); rim = with tint, the rim light passes over it now and then
 *   (.rim; the Board's two result deltas only); size adds .fig-s … .fig-xl.
 */
export function money(cents, opts = {}) {
  const text = opts.signed ? fmtSigned(cents, { decimals: opts.decimals ?? 2 }) : fmt(cents, { decimals: opts.decimals ?? 2 });
  const cls = cx('fig', opts.size && 'fig-' + opts.size, opts.est && 'est', opts.tint && tone(cents), opts.tint && opts.rim && 'rim', opts.cls);
  const size = opts.fit ? attrs({ style: '--n:' + (text.length + (opts.est ? 1 : 0)) }) : '';   // for css that fits the type to a column
  return html`<span class="${cls}"${size}>${opts.est ? html`<span class="approx">≈</span>` : ''}${text}</span>`;
}

/** "2 at $1,200.00 each": what one of `n` is worth when all of them come to `total`. The amount is covered in cover mode. */
export function countedEach(n, total) {
  return html`${n.toLocaleString('en-US')} at ${isEven(total, n) ? '' : 'about '}<span data-fig>${fmt(eachOf(total, n))}</span> each`;
}

/**
 * How the moves not yet at the bank arrived, in words: "tapped in", "from card alerts", or both.
 * @param {object} state  the document
 */
export function unbankedWords(state) {
  let alert = false;
  let typed = false;
  for (const tx of state && Array.isArray(state.txs) ? state.txs : []) {
    if (!tx || tx.source !== 'manual' || tx.kind !== 'spend' || tx.matchId || tx.inBalance === true) continue;
    if (tx.via === 'alert') alert = true;
    else typed = true;
  }
  return alert && !typed ? 'from card alerts' : alert ? 'tapped in or from card alerts' : 'tapped in';
}

/**
 * An amount inside a sentence. It carries data-fig so that cover mode redacts it and it never
 * breaks between its sign and its digits.
 * @param {number|null} cents
 * @param {{ est?: boolean, signed?: boolean, decimals?: 0|2 }} [opts]
 */
export function inlineMoney(cents, opts = {}) {
  const text = opts.signed ? fmtSigned(cents, { decimals: opts.decimals ?? 2 }) : fmt(cents, { decimals: opts.decimals ?? 2 });
  return html`<span data-fig class="${opts.est ? 'est' : ''}">${opts.est ? '\u2248' : ''}${text}</span>`;
}

const AMOUNT_IN_TEXT = /(\u2248\s?)?[+\u2212-]?\$\d[\d,]*(?:\.\d+)?[KM]?/g;

/**
 * A sentence written by the engine (an assessment, a coach's note, an annotation's reason) with every
 * dollar amount in it wrapped in <span data-fig>, so cover mode hides the amounts and leaves the words.
 * The text is escaped; only the wrappers are markup.
 * @param {string} text
 */
export function figured(text) {
  const str = String(text == null ? '' : text);
  const out = [];
  let last = 0;
  for (const m of str.matchAll(AMOUNT_IN_TEXT)) {
    if (m.index > last) out.push(str.slice(last, m.index));
    out.push(html`<span data-fig>${m[0]}</span>`);
    last = m.index + m[0].length;
  }
  if (last < str.length) out.push(str.slice(last));
  return html`${out}`;
}

/** The tint class for a result delta: 'gain' above zero, 'loss' below, '' at zero or unknown. */
export function tone(cents) {
  if (!Number.isFinite(cents) || Math.round(cents) === 0) return '';
  return cents > 0 ? 'gain' : 'loss';
}

/* ----------------------------------------------- a scenario, a field in place */

/** A day named on its own, with its year when it is in another year or more than 300 days ahead (a yearly line's), as the Book says it. */
export function nearDate(today, day) {
  const far = day.slice(0, 4) !== today.slice(0, 4) || diffDays(today, day) > 300;
  return fmtDate(day, far ? 'medium' : 'short');
}

/** The SCENARIO label. `wideOnly` keeps the qualifier off a phone, where the heading has no room for it. */
export function scenarioTag(text, wideOnly = false) {
  return html`<span class="lab an-scn"><i class="hatch-mark"></i><b>Scenario</b>${text ? html`<span class="${cx(wideOnly && 'not-phone')}"><i class="sep"></i>${text}</span>` : ''}</span>`;
}

/**
 * A small field set in place.
 * `width` is the least number of characters the field keeps room for; it grows with its value.
 * @param {{ field?: string, action?: string, value: string, label: string, width?: number, prefix?: string, suffix?: string,
 *           est?: boolean, mode?: string, money?: boolean, extra?: object, placeholder?: string }} o
 */
export function setField(o) {
  const least = o.width || 3;
  const length = String(o.value).length;
  const width = Math.max(least, length) + 0.5;
  const min = length ? Math.max(2, Math.min(length, least)) : least;
  return html`<span class="${cx('an-in', o.est && 'est')}" style="${'--w:' + width + ';--min:' + min}">
    ${o.prefix ? html`<span class="an-in-fix" aria-hidden="true">${o.prefix}</span>` : ''}
    <input type="text" inputmode="${o.mode || 'decimal'}" autocomplete="off" enterkeyhint="done" value="${o.value}"
      aria-label="${o.label}" data-change="${o.action || 'analysis.set'}" ${attrs({ 'data-field': o.field, 'data-fig': o.money !== false && String(o.value) !== '', placeholder: o.placeholder, ...(o.extra || {}) })}>
    ${o.suffix ? html`<span class="an-in-fix" aria-hidden="true">${o.suffix}</span>` : ''}
  </span>`;
}

/* ---------------------------------------------------------------- cash flow */

const FLOW_CLASS = { out: 'flow-out', in: 'flow-in' };

/**
 * The tint class of a transaction's amount: 'flow-out' when money left the owner (red), 'flow-in' when money
 * reached them (green), '' when none has moved yet or it stayed theirs (ink). The rule is model/cashflow.js.
 * @param {object} tx
 * @param {(id: string) => object|null} [accountOf]
 * @param {(id: string) => object|null} [pairOf]
 */
export function flowClass(tx, accountOf, pairOf) {
  return FLOW_CLASS[cashFlowOf(tx, accountOf, pairOf)] || '';
}

/** The tint class of a payment to make by its status: paid at the bank, pending or ticked is money that left. */
export function payFlowClass(status) {
  return FLOW_CLASS[payFlowOf(status)] || '';
}

/** The lookups flowClass reads, from the render context: an account by id, and a transaction by id (a pair's other leg). */
export function flowLookups(ctx) {
  const txs = ctx && ctx.state && Array.isArray(ctx.state.txs) ? ctx.state.txs : [];
  return {
    accountOf: ctx && ctx.d ? ctx.d.account : () => null,
    pairOf: (id) => txs.find((t) => t && t.id === id) || null,
    words: ctx ? ctx.words : undefined,
  };
}

/**
 * The fixed number of an income-ladder rung, counted from the top rung (index 0): GM = 5, IM = 4, FM = 3, CM = 2,
 * NM = 1, as the glossary pairs them ("Target 5 · 4 · 3 · 2 · 1"), whatever the ladder's length; null below the fifth.
 * @param {number} index
 * @returns {number|null}
 */
export function rungNumber(index) {
  return Number.isInteger(index) && index >= 0 && index < 5 ? 5 - index : null;
}

/**
 * A score: 6.5 -> "6½", 0.5 -> "½", 7 -> "7". In Finance words it is a decimal: 6.5 -> "6.5", 0.5 -> "0.5".
 * @param {number} x
 * @param {*} [words]   the mode (ctx.words), or { words }; Chess words when absent
 */
export function fmtScore(x, words) {
  if (!Number.isFinite(x)) return '—';
  const whole = Math.floor(x);
  const half = x - whole >= 0.5;
  if (wordsMode(words && typeof words === 'object' ? words.words : words) === 'finance') return String(whole) + (half ? '.5' : '');
  return (whole === 0 && half ? '' : String(whole)) + (half ? HALF : '');
}

/** "6½/10"; "6.5/10" in Finance words. */
export function scoreOf(score, played, words) {
  return fmtScore(score, words) + '/' + played;
}

/** Scoresheet notation for a signed amount: "+16.20", "−6.40", "0.00". */
export function plainSigned(cents) {
  if (!Number.isFinite(cents)) return '';
  const rounded = Math.round(cents);
  return (rounded > 0 ? '+' : rounded < 0 ? MINUS : '') + fmtPlain(Math.abs(rounded));
}

/* ------------------------------------------------------------------ rounds */

/** What the result cell of a round prints. */
export function resultText(round, words) {
  if (round.status === 'live') return '*';
  if (round.status === 'awaiting') return '–';
  if (round.status === 'future') return '·';
  if (round.result == null) return '·';
  if (round.bye) return phrase('parts.bye', words);
  return words === 'finance' ? resultSign(round.result, words) : round.result === 0.5 ? HALF : String(round.result);
}

/** The dollar margin of a round in words: "+$16.20 kept", or "−$6.40" when habit was exceeded. */
export function keptLine(round, words) {
  if (!(round.kept >= 0)) return fmtSigned(round.kept);
  const amount = fmtSigned(round.kept);
  if (wordsMode(words) !== 'finance') return say('parts.kept', words, { amount });
  // Finance words run longer ("under baseline"): the amount stays whole and the words keep together, so that where
  // the screen is too narrow for both the words take the next line (board.css, [data-words="finance"] .board-result)
  const [before, after = ''] = phrase('parts.kept', words).split('{amount}');
  return html`${before}<span class="kept-amt">${amount}</span> <span class="kept-words">${after.trim()}</span>`;
}

/**
 * A run of words kept on one line, in Finance words only. Their labels run longer ("Day 18", "Day off"), so on a
 * narrow screen a label of dated parts breaks only at its separators and never inside a date ("Thu, Jun" / "18").
 * Chess words get the content back as it is, so their markup is unchanged.
 */
export function keepWhole(content, words) {
  return wordsMode(words) === 'finance' ? html`<span class="nowrap">${content}</span>` : content;
}

/**
 * True when a round's convenience spending holds a move that has not posted at the bank yet: a
 * pending row or a tapped-in move with no bank row matched to it. Spent is then an estimate.
 */
export function spentUnposted(round) {
  return (round.moves || []).some((tx) => tx && !tx.matchId && tx.kind !== 'decline' && (tx.pending || (tx.source === 'manual' && tx.inBalance !== true)));
}

/** One plain sentence about how final a round is. */
export function statusLine(round, words) {
  switch (round.status) {
    case 'final': return 'Final: the bank has reported the whole day.';
    case 'provisional': return phrase('parts.status.provisional', words);
    case 'live': return phrase('parts.status.live', words);
    case 'awaiting': return 'The bank has not reported this day yet.';
    case 'prematch': return phrase('parts.status.prematch', words);
    default: return phrase('parts.status.future', words);
  }
}

/** "Round 9 · Tue, Jun 9" */
export function roundTitle(round, words) {
  return say('parts.roundTitle', words, { n: round.n, day: fmtDate(round.day, 'dowshort') });
}

/** A workday is played with Black, a day off with White. */
export function colourOf(round, words) {
  return phrase(round.type === 'work' ? 'parts.colour.work' : 'parts.colour.off', words);
}

/**
 * The annotation to hang on a round in the crosstable: the round's own ('!!' or '!'),
 * else the most serious negative symbol among its moves, else none.
 * @param {{ moves: Map<string, { glyph: string }>, round: { glyph: string }|null }|null} annotations
 * @returns {string|null}
 */
export function worstGlyph(annotations) {
  if (!annotations) return null;
  if (annotations.round) return annotations.round.glyph;
  const seen = new Set();
  for (const a of annotations.moves.values()) seen.add(a.glyph);
  for (const g of NEGATIVE_ORDER) if (seen.has(g)) return g;
  return null;
}

/* -------------------------------------------------------------- crosstable */

function cellClass(round, today) {
  return cx('x', {
    'is-off': round.type === 'off',
    'is-today': round.day === today,
    'is-live': round.status === 'live',
    'is-provisional': round.status === 'provisional',
    'is-awaiting': round.status === 'awaiting',
    'is-future': round.status === 'future',
    'is-prematch': round.status === 'prematch',
    'is-bye': round.bye && round.result != null && round.status !== 'live',
  });
}

function hasCountedResult(round) {
  return round.result != null && (round.status === 'final' || round.status === 'provisional');
}

/** A counted round whose figure is not final yet: in pencil (provisional) or in progress (live). */
function inPencil(round) {
  return round.status === 'provisional' || round.status === 'live';
}

function weekCell(index, rounds, cover, words) {
  const counted = rounds.filter(hasCountedResult);
  const score = counted.reduce((n, r) => n + r.result, 0);
  const kept = counted.reduce((n, r) => n + r.kept, 0);
  const est = counted.some(inPencil);
  const label = 'Week ' + index + ': ' + (counted.length ? fmtScore(score, words) + ' of ' + counted.length + (cover ? '' : say('parts.week.kept', words, { approx: est ? 'approximately ' : '', amount: fmtSigned(kept) })) : phrase('parts.week.future', words));
  return html`<li class="x x-week" data-key="${'week-' + index}" aria-label="${label}">
    <span class="x-rd">Wk</span><span class="x-day">${index}</span>
    <span class="x-res">${counted.length ? fmtScore(score, words) || '0' : '·'}</span>
    <span class="${cx('x-edge', est && 'est')}">${counted.length ? html`${est ? html`<span class="approx">≈</span>` : ''}${plainSigned(kept)}` : ''}</span>
  </li>`;
}

/**
 * The month's crosstable with its score block (design system: section 9).
 * @param {import('../model/ledger.js').MonthTable} month
 * @param {{ today: string, title?: string, glyphOf?: (day: string) => string|null, link?: boolean, note?: any, scale?: boolean, cover?: boolean }} opts
 *   glyphOf  returns the annotation to hang on a round (use worstGlyph(ctx.d.annotations(day)));
 *   link     true (default) makes every played round a link to its day on the Scoresheet;
 *   note     a caption under the grid; scale adds "A perfect {month} is worth {perfect}." to it;
 *   cover    pass ctx.state.settings.cover: amounts are then left out of what a screen reader is told.
 */
export function crosstable(month, opts) {
  const today = opts.today;
  const words = opts.words;
  const rounds = month.rounds;
  const link = opts.link !== false;
  const cells = [];
  const leadingPads = rounds.length ? (dow(rounds[0].day) + 6) % 7 : 0;
  for (let i = 0; i < leadingPads; i++) cells.push(html`<li class="x is-pad" data-key="${'pad-' + i}" aria-hidden="true"></li>`);

  let running = 0;
  let week = [];
  let weekIndex = 1;
  rounds.forEach((round, i) => {
    const counted = hasCountedResult(round);
    if (counted) running += round.result;
    const glyph = opts.glyphOf && counted ? opts.glyphOf(round.day) : null;
    const reachable = link && round.day <= today && round.status !== 'prematch';
    const label = say('parts.cell', words, { n: round.n, day: fmtDate(round.day, 'dowshort') }) + (counted ? ': ' + (round.bye ? phrase('parts.bye', words) : phrase(round.result === 1 ? 'parts.cell.win' : round.result === 0 ? 'parts.cell.loss' : 'parts.cell.draw', words)) + (round.status === 'provisional' ? ', provisional' : '') : round.status === 'live' ? ': in progress' : '');
    cells.push(html`<li class="${cellClass(round, today)}" data-key="${round.day}">
      <span class="x-rd">${round.n}</span><span class="x-day">${DOW_LETTER[dow(round.day)]}</span>
      <span class="x-res">${resultText(round, words)}${glyph ? html`<sup>${glyph}</sup>` : ''}</span>
      <span class="x-edge">${counted || round.status === 'live' ? plainSigned(round.kept) : ''}</span>
      <span class="x-cum">${counted ? fmtScore(running, words) || '0' : round.status === 'live' ? '·' : ''}</span>
      ${reachable ? html`<a class="x-a" href="${'#/scoresheet/' + monthOf(round.day) + '?day=' + round.day}"><span class="vh">${label}</span></a>` : ''}
    </li>`);
    week.push(round);
    if (dow(round.day) === 0 || i === rounds.length - 1) {
      cells.push(weekCell(weekIndex++, week, !!opts.cover, words));
      week = [];
    }
  });

  const title = opts.title || phrase('parts.crosstable', words);
  const noteParts = [];
  if (opts.note) noteParts.push(opts.note);
  if (opts.scale && month.perfect > 0) noteParts.push(sayHtml('parts.perfect', words, { month: fmtMonth(month.ym, 'name'), amount: html`<span data-fig>${fmt(month.perfect)}</span>` }));
  return html`<section class="xt">
    <div class="xt-head">
      <div class="sec-head"><h2 class="lab"><b>${title}</b><i class="sep"></i>${fmtMonth(month.ym)}<i class="sep"></i>${sayHtml('parts.vs', words)}</h2></div>
      <p class="xt-score">
        <span class="xt-score-item"><span class="lab">${sayHtml('parts.score', words)}</span><span class="fig fig-xl" data-cover-keep>${month.played ? scoreOf(month.score, month.played, words) : '—'}</span></span>
        <span class="xt-score-item"><span class="lab">${sayHtml('parts.withBlack', words)}</span><span class="fig" data-cover-keep>${month.black.played ? scoreOf(month.black.score, month.black.played, words) : '—'}</span></span>
        <span class="xt-score-item"><span class="lab">${sayHtml('parts.withWhite', words)}</span><span class="fig" data-cover-keep>${month.white.played ? scoreOf(month.white.score, month.white.played, words) : '—'}</span></span>
        <span class="xt-score-item"><span class="lab">${sayHtml('parts.kept.total', words)}</span>${month.played ? money(month.kept, { est: month.rounds.some((r) => hasCountedResult(r) && inPencil(r)), signed: true }) : html`<span class="fig">—</span>`}</span>
      </p>
    </div>
    <ol class="xt-grid has-weeks" style="${'--days:' + rounds.length}" aria-label="${say('parts.byRound', words, { month: fmtMonth(month.ym) })}">
      <li class="x x-legend" data-key="legend" aria-hidden="true"><span class="x-rd">${sayHtml('parts.legend.rd', words)}</span><span class="x-day">Day</span><span class="x-res">Result</span><span class="x-edge">± $</span><span class="x-cum">${sayHtml('parts.legend.score', words)}</span></li>
      ${cells}
    </ol>
    ${noteParts.length ? html`<p class="cap xt-note">${noteParts.map((n, i) => html`${i ? ' ' : ''}${n}`)}</p>` : ''}
  </section>`;
}

/* ------------------------------------------------------------------- moves */

/** A payment another app reported as paid in cash (3.7): income on its day, not a pencil move. */
function isCashPayment(tx) {
  return tx.via === 'income' && !!tx.income && tx.income.how === 'cash';
}

/** The tag of a move not yet at the bank: an alert, a payment another app reported, or one tapped in. */
function pencilTag(tx, words) {
  if (tx.via === 'alert') return 'Alert';
  if (tx.via === 'income') return phrase('parts.pencilTag', words);
  return 'Tapped in';
}

/**
 * A transaction's name in a list: a bank row that confirms payments another app reported carries their
 * label ("{what} · {payer}", 3.7); otherwise the merchant, else the category.
 */
export function txName(tx) {
  if (typeof tx.reportedAs === 'string' && tx.reportedAs) return tx.reportedAs;
  return tx.merchant || categoryLabel(tx.category);
}

function moveState(tx) {
  if (tx.kind === 'decline') return 'is-declined';
  if (tx.source === 'manual' && !tx.matchId && tx.inBalance !== true && !isCashPayment(tx)) return 'is-provisional';
  if (tx.pending) return 'is-pending';
  return '';
}

function moveAmount(tx) {
  const plain = fmtPlain(tx.amount);
  if (tx.kind === 'decline') return plain; // the stylesheet sets the parentheses
  if (tx.kind === 'income' || tx.kind === 'refund') return '+' + plain;
  return plain;
}

/** A note as a closed sentence, so that the next note or tag never runs into it. */
function sentence(text) {
  const t = String(text).trim();
  return /[.!?\u2026:]$/.test(t) ? t : t + '.';
}

function moveName(tx, words) {
  if (tx.kind === 'decline') return say('parts.declined', words, { name: tx.merchant || 'a purchase' });
  return txName(tx);
}

/**
 * A round's moves as the design system's moves list (section 8).
 * @param {object[]} moves            Tx objects, in the order to print (usually round.moves, filtered)
 * @param {Map<string, { glyph: string, why: string }>|null} annotations   from ctx.d.annotations(day).moves
 * @param {{ accounts?: (id: string) => object|null, open?: boolean, blank?: boolean, plain?: boolean,
 *           pairs?: (id: string) => object|null, label?: string, detail?: 'why'|'full', startAt?: number, cover?: boolean }} [opts]
 *   accounts  lookup used to name the account in the quiet second line (detail 'full') and to colour the amount
 *             by its cash flow (flowClass): without it every account is unknown and read as cash;
 *   pairs     a transaction by id, so a transfer kept as such between cash and a card still reads as a payment;
 *   open      true (default): each row is a button that opens the move's sheet;
 *   blank     true: add the empty next-move row; plain: drop the top rule (.moves-plain);
 *   detail    'why' (default) prints the annotation's reason or the decline's "instead"; 'full' also category and account;
 *   cover     pass ctx.state.settings.cover: amounts inside reasons are redacted by the stylesheet either way, and
 *             the symbol's tooltip (which would repeat the reason) is then left out.
 */
export function movesList(moves, annotations, opts = {}) {
  const open = opts.open !== false;
  const start = opts.startAt || 1;
  const rows = moves.map((tx, i) => {
    const ann = annotations ? annotations.get(tx.id) : null;
    const state = moveState(tx);
    const notes = [];
    if (ann && ann.why) notes.push(sentence(ann.why));
    else if (tx.kind === 'decline' && tx.instead) notes.push(sentence('Instead: ' + tx.instead));
    if (opts.detail === 'full') {
      const bits = [categoryLabel(tx.category)];
      const account = opts.accounts && tx.accountId ? opts.accounts(tx.accountId) : null;
      if (account) bits.push(accountLabel(account, opts.words));
      notes.push(bits.join(' · '));
    }
    if (tx.note) notes.push(sentence(tx.note));
    const tags = [];
    if (tx.pending) tags.push('Pending');
    if (state === 'is-provisional') tags.push(pencilTag(tx, opts.words));
    else if (tx.inBalance === true) tags.push('Alert · in the balance');
    else if (isCashPayment(tx) && opts.detail !== 'full') tags.push('Cash'); // in full detail the account already says Cash in hand
    if (tx.planned) tags.push('Planned');
    const inner = html`<span class="move-n">${start + i}.</span>
      <span class="move-m">${moveName(tx, opts.words)}${notes.length || tags.length || tx.review ? html` <em class="move-note">${notes.length ? html`<span class="move-why">${figured(notes.join(' '))}</span> ` : ''}${tags.map((t) => html`<span class="move-tag">${t}</span>`)}${tx.review ? html`<span class="move-tag">Needs a look</span>` : ''}</em>` : ''}</span>
      <span class="${cx('move-a', flowClass(tx, opts.accounts, opts.pairs))}">${moveAmount(tx)}</span>
      <span class="move-s">${ann ? (opts.cover ? moveGlyph(ann.glyph, { words: opts.words }) : moveGlyph(ann.glyph, { title: ann.why, words: opts.words })) : ''}</span>`;
    return open
      ? html`<li data-key="${tx.id}"><button class="${cx('move', state)}" type="button" data-action="app.sheet" data-sheet="tx" data-id="${tx.id}">${inner}</button></li>`
      : html`<li class="${cx('move', state)}" data-key="${tx.id}">${inner}</li>`;
  });
  if (opts.blank) rows.push(html`<li class="move is-blank" data-key="blank" aria-hidden="true"><span class="move-n">${Number.isInteger(opts.blankAt) && opts.blankAt > 0 ? opts.blankAt : start + moves.length}.</span><span class="move-m"></span><span class="move-a"></span><span class="move-s"></span></li>`);
  return html`<ol class="${cx('moves', opts.plain && 'moves-plain')}" aria-label="${opts.label || phrase('parts.moves', opts.words)}">${rows}</ol>`;
}

/** Moves worth showing on the Board for a round: game-class spends, declines, and anything annotated. */
export function notableMoves(round, annotations) {
  return round.moves.filter((tx) => !tx.matchId && (tx.kind === 'decline' || (tx.kind === 'spend' && tx.klass === 'game') || (annotations && annotations.has(tx.id))));
}

/* ------------------------------------------------- the owner's colour scale */

/** The --tone custom property that puts a figure on the owner's scale (joined to its `style`); see money.toneOf. */
export function toneStyle(cents) {
  return '--tone:' + toneOf(cents).toFixed(3);
}

/* ------------------------------------------------------- text under cover */

/** A number in a sentence, with a currency mark or code on either side of it: "$1,234.56", "USD 40", "40 USD", "€1.234,56", "2,000 dollars". */
const NUMBER_IN_TEXT = /(?:[$€£¥]\s?|\b[A-Z]{3}\s?)?[-−]?\d(?:[\d.,]*\d)?(?:\s?(?:[A-Z]{3}\b|[Dd]ollars?\b|[Cc]ents?\b|[$€£¥%]))?/g;

/**
 * A text that is not the app's own (a provider's message) as it may be shown: with cover on, every number in it
 * is replaced by a dash together with the currency mark or code next to it, so no amount shows in any wording.
 * @param {object} ctx
 * @param {string} text
 * @returns {string} still plain text: interpolate it through the html template like any bank text
 */
export function coverText(ctx, text) {
  const said = typeof text === 'string' ? text : '';
  const cover = !!(ctx && ctx.state && ctx.state.settings && ctx.state.settings.cover);
  return cover ? said.replace(NUMBER_IN_TEXT, '—') : said;
}

/* --------------------------------------------------- recent transactions */

/**
 * "Today" · "Tomorrow" (a row the bank post-dated) · "Yesterday" · "Tue, Nov 10". Between midnight and the
 * day change the day after the game day is the calendar date of now: that is not tomorrow to the owner, so
 * the date is printed.
 */
function recentDay(ctx, day) {
  if (day === ctx.today) return 'Today';
  if (day === addDays(ctx.today, 1) && day > ymd()) return 'Tomorrow';
  if (day === addDays(ctx.today, -1)) return 'Yesterday';
  return fmtDate(day, 'dowshort');
}

/**
 * Transactions as a ruled list, newest first as given: the name with its account under it, the day,
 * the amount. Each row is a button that opens the move's own sheet. A pending or tapped-in amount is
 * not final, so it is set as an estimate; money coming in carries its sign. The amount takes the colour of
 * its cash flow (flowClass): red for money that left, green for money that arrived, ink otherwise.
 * @param {object} ctx
 * @param {{ tx: object, account: object|null, isNew: boolean, provisional: boolean }[]} rows  from recent.recentTransactions
 * @param {{ label?: string, account?: boolean, cls?: string, tickers?: string[] }} [opts]
 *   tickers: the stocks held, printed as tickers are where a name holds one ("Bought 2 VTI"); account false leaves the account's name out (the list is one account's own); cls adds a class to the list
 */
export function recentList(ctx, rows, opts = {}) {
  const tickers = new Set(opts.tickers || []);
  const named = (name) => (tickers.size ? name.replace(/[A-Za-z][A-Za-z.]*/g, (w) => (tickers.has(w.toUpperCase()) ? w.toUpperCase() : w)) : name);
  const { accountOf, pairOf } = flowLookups(ctx);
  return html`<ol class="${cx('board-recent', opts.cls)}" aria-label="${opts.label || 'Transactions, newest first'}">
    ${rows.map(({ tx, account, isNew, provisional }) => {
      const unsettled = !!tx.pending || provisional;
      const incoming = tx.flow === 'in';
      const notes = [];
      if (opts.account !== false && account) notes.push(accountShort(account, ctx.words));
      if (tx.pending) notes.push('Pending');
      if (provisional) notes.push(pencilTag(tx, ctx.words));
      else if (tx.inBalance === true) notes.push('Alert · in the balance');
      else if (isCashPayment(tx) && !(opts.account !== false && account)) notes.push('Cash'); // the account already says Cash in hand
      return html`<li data-key="${tx.id}"><button class="recent-row" type="button" data-action="app.sheet" data-sheet="tx" data-id="${tx.id}">
        <span class="recent-name">${named(txName(tx))}${isNew ? html` <span class="recent-new">New</span>` : ''}${notes.length
          ? html`<em class="recent-note">${notes.join(' · ')}</em>` : ''}</span>
        <span class="lab">${recentDay(ctx, tx.day)}</span>
        ${money(tx.amount, { est: unsettled, signed: incoming && flowClass(tx, accountOf, pairOf) !== 'flow-out', cls: flowClass(tx, accountOf, pairOf) })}
      </button></li>`;
    })}
  </ol>`;
}
