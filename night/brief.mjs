/**
 * The brief in words (ARCHITECTURE.md section 3.13): `node night/brief.mjs <dataDir> <outDir>`, run by the job in the
 * private data repository that also writes the glance in words, with this repository checked out beside it for this code.
 *
 * It reads <dataDir>/brief/on.json and brief/<device>.json (each strictly: model/briefform.js), takes the newest file (the
 * latest bank date, then the latest writing) and writes <outDir>/financial-brief.md. Without the switch, or without one
 * sound file, it writes nothing, so the job sends nothing. Only numbers, dates and codes come from the files; every
 * sentence stands here. It prints whether it wrote, never a figure. TZ is the owner's zone.
 */

import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ACCOUNT_TYPES, CATEGORIES } from '../js/model/schema.js';
import { addDays, diffDays, ymd } from '../js/model/dates.js';
import { BRIEF_MAX_BYTES, briefOn, readBriefFile } from '../js/model/briefform.js';

export const BRIEF_NAME = 'financial-brief.md';
const FILE_NAME = /^[A-Za-z0-9_-]{8,40}\.json$/;
/** The amount of the worked example: what taking this out today would do. */
const EXAMPLE = 10000;
const OLD_DAYS = 3;

const KIND = { checking: 'Checking', savings: 'Savings', cash: 'Cash in hand', credit_card: 'Card', investment: 'Investments', loan: 'Loan', other_debt: 'Other debt' };
const WHAT = {
  studio: 'Studio bill', home: 'Home bill', insurance: 'Insurance', phone: 'Phone & internet', loan: 'Loan', by_hand: 'A bill you pay yourself',
  card_payment: 'Card payment', card_minimum: 'Card minimum', loan_payment: 'Loan payment', other: 'Other bill',
};

/* ------------------------------------------------------------------------------------------ small words */

const money = (cents) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100 || 0);
const signed = (cents) => (cents > 0 ? '+' : '') + money(cents);
const noon = (day) => new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), 12);
const date = (day) => new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(noon(day));
const dated = (day) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).format(noon(day));
const time = (iso) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso)).replace(/\s/g, ' ');
const table = (head, rows) => ['| ' + head.join(' | ') + ' |', '|' + head.map(() => '---').join('|') + '|', ...rows.map((row) => '| ' + row.join(' | ') + ' |'), ''];
const some = (value, words) => (value === null ? 'unknown' : words(value));
const sumOf = (rows, pick) => rows.reduce((n, row) => n + pick(row), 0);
const groupOf = (account) => ACCOUNT_TYPES[account.kind].group;
const nameOf = (account) => (KIND[account.kind] || ACCOUNT_TYPES[account.kind].label) + ' ' + account.letter;
const whatOf = (code) => WHAT[code] || CATEGORIES[code].label;
/** Some banks send 0 for what is available beside a balance that is there: that is no figure, so it is not given as one. */
const availableOf = (account) => (account.available === 0 && account.cents > 0 ? null : account.available);
const plural = (n, one, many = one + 's') => n + ' ' + (n === 1 ? one : many);

/* ------------------------------------------------------------------------------------------ reading ahead */

/** The day the cash is lowest on a path from day `from` to day `to` (counted from today), the first on a tie. */
function lowest(path, from, to) {
  let at = from;
  for (let i = from; i <= to; i++) if (path[i].low < path[at].low) at = i;
  return { i: at, cents: path[at].low };
}

/** What the paths say, for a sum `out` taken from cash today. */
function readAhead(b, path, out = 0) {
  const end = path.length - 1;
  const pay = b.pay.next === null ? null : diffDays(b.day, b.pay.next);
  const eve = pay === null || pay > end ? null : pay;
  const month = lowest(path, 0, end);
  const short = path.findIndex((step) => step.low - out < 0);
  return {
    // up to the payday, the bills of the day itself included, before the pay is in
    payday: eve === null ? null : (({ i, cents }) => ({ i, cents: cents - out }))(lowest(path, 0, eve)),
    month: { i: month.i, cents: month.cents - out },
    short: short < 0 ? null : short,
  };
}

function atRisk(b, i) {
  const day = addDays(b.day, i);
  const bills = b.due.filter((d) => !d.overdue && d.day === day).sort((x, y) => y.cents - x.cents);
  return bills.length ? whatOf(bills[0].what).toLowerCase() + ', ' + money(bills[0].cents) + ', due ' + date(day) : null;
}

/* ------------------------------------------------------------------------------------------ the text */

/**
 * The brief in words.
 * @param {object} b  a sound file (briefform.readBriefFile)
 * @returns {string}
 */
export function briefText(b) {
  const lines = [];
  const say = (...text) => lines.push(...text);
  const path = b.ahead.wait || b.ahead.now;
  const ahead = readAhead(b, path);
  const late = b.due.filter((d) => d.overdue);
  const lateSum = sumOf(late, (d) => d.cents);
  const on = (i) => date(addDays(b.day, i));
  const saved = ymd(Date.parse(b.writtenAt));
  const bankAge = b.dataAt === null ? null : diffDays(ymd(Date.parse(b.dataAt)), saved);

  say('# Financial brief', '',
    'Written by the Networth app on ' + time(b.writtenAt) + ', New York time. US dollars. Say this date with the figures.',
    b.dataAt === null ? 'The date of the bank balances is unknown.' : 'Bank balances are from ' + time(b.dataAt) + ' or later.'
      + (bankAge >= OLD_DAYS ? ' They are ' + bankAge + ' days old, so newer spending and deposits are missing. Say this too.' : ''),
    '', 'Accounts are named by type and a letter. Projections are arithmetic on the figures below, not promises.', '');

  /* ---- at a glance */
  say('## Start here', '');
  say('- **Nearest risk:** ' + (ahead.short !== null
    ? 'cash would be short by ' + money(-path[ahead.short].low) + ' on ' + on(ahead.short) + (atRisk(b, ahead.short) ? '. The first bill at risk is ' + atRisk(b, ahead.short) : '') + '.'
    : 'none of the dated bills runs cash below zero in the next ' + (path.length - 1) + ' days. The lowest point is ' + money(ahead.month.cents) + ' on ' + on(ahead.month.i) + '.')
    + (b.ahead.wait ? ' That assumes what is overdue waits for the next payday.' : ''));
  if (late.length) say('- **Overdue:** ' + plural(late.length, 'bill') + ', ' + money(lateSum) + ' in all.');
  const change = b.changes[0];
  if (change) {
    const top = CHANGE_LINES.map(([key, words]) => ({ words, cents: change[key] })).sort((x, y) => Math.abs(y.cents) - Math.abs(x.cents))[0];
    say('- **Biggest change in net worth since ' + dated(change.from) + ':** ' + top.words.toLowerCase() + ', ' + signed(top.cents) + '. Overall ' + signed(change.end - change.start) + '.');
  }
  say('- **Most useful question:** ' + questionOf(b, ahead, late), '');

  /* ---- cash and bills */
  const cash = b.accounts.filter((a) => groupOf(a) === 'cash');
  say('## Can the bills be covered?', '', '**Cash on hand: ' + money(b.cash.cents) + '**', '');
  if (cash.length) {
    say(...table(['Account', 'Balance', 'Of it pending', 'Bank says available', 'As of', 'Counts toward the reserve'], cash.map((a) => [
      nameOf(a), money(a.cents), a.pending === 0 ? 'none' : signed(a.pending), some(availableOf(a), money), some(a.asOf, time), a.reserve ? 'yes' : 'no'])));
    for (const [i, a] of b.accounts.entries()) {
      if (groupOf(a) !== 'cash') continue;
      const mine = b.due.filter((d) => d.from === i && !d.overdue && (b.pay.next === null || d.day <= b.pay.next));
      const needs = sumOf(mine, (d) => d.cents);
      if (needs > a.cents) say('**' + nameOf(a) + ' could run short by itself:** ' + money(needs) + ' of bills are drawn on it through the next payday, and it holds ' + money(a.cents) + '.', '');
    }
  }
  say('**Bills, with every overdue one first** (through ' + date(addDays(b.day, path.length - 1)) + '):', '');
  if (b.due.length) {
    say(...table(['Due', 'Bill', 'Amount', 'Paid from', 'Status'], [...late, ...b.due.filter((d) => !d.overdue)].map((d) => [
      date(d.day), whatOf(d.what) + (d.to === null ? '' : ' (' + nameOf(b.accounts[d.to]) + ')'), (d.varies ? 'about ' : '') + money(d.cents),
      d.from === null ? 'not set' : nameOf(b.accounts[d.from]), d.overdue ? 'overdue: not marked paid, no payment matched' : 'to come'])));
    say('Total: ' + money(sumOf(b.due, (d) => d.cents)) + (late.length ? ', of which overdue ' + money(lateSum) : '') + '.', '');
  } else say('None on record.', '');
  for (const u of b.undated) {
    say('- **' + nameOf(b.accounts[u.account]) + '** has ' + (u.cents === null ? 'no payment' : 'a payment of ' + money(u.cents) + ' and no due day') + ' on record, so it is in no projection here. Once paid, every later day is lower by that amount.');
  }
  // a loan payment the bank feed taught the app, beside a loan typed in with its own payment: perhaps one and the same
  const typed = b.due.find((d) => d.what === 'loan_payment' && d.to !== null);
  const learned = typed && b.due.find((d) => (d.what === 'debt_service' || d.what === 'loan') && d.to === null);
  if (learned) say('- **Perhaps counted twice:** ' + whatOf(typed.what).toLowerCase() + ' of ' + money(typed.cents) + ' on ' + nameOf(b.accounts[typed.to]) + ', and ' + whatOf(learned.what).toLowerCase() + ' of ' + (learned.varies ? 'about ' : '') + money(learned.cents) + ', may be the same payment. Both are counted here. Ask the owner.');
  if (b.undated.length || learned) say('');

  say('**Expected pay, not received yet:** ' + (b.pay.days.length
    ? b.pay.days.map(date).join(', ') + '. ' + (b.pay.low === null ? 'The amount is unknown, so none is counted.' : 'Each is counted as ' + money(b.pay.low)
      + (b.pay.seen > 1 ? ', the smallest of the last ' + b.pay.seen + ' paychecks (the largest was ' + money(b.pay.high) + ')' : '') + '.')
    : 'none in this period.') + (b.pay.awaited === null ? '' : ' Pay due on ' + date(b.pay.awaited) + ' had not arrived.'), '');
  say('**Everyday spending:** ' + (b.cash.everyday === null
    ? 'unknown, with under two weeks of history. The cash below falls only by dated bills, so it looks better than it is.'
    : 'about ' + money(b.cash.everyday) + ' a day, what left the cash accounts over the last ' + b.cash.over + ' days without the dated bills above. It includes payments to cards with no dated payment.'), '');

  say('### Cash day by day', '',
    (b.ahead.wait ? 'The overdue ' + money(lateSum) + ' is paid here on the next payday, once the pay is in. If it is paid today instead, the lowest point is ' + money(lowest(b.ahead.now, 0, b.ahead.now.length - 1).cents) + ' on ' + on(lowest(b.ahead.now, 0, b.ahead.now.length - 1).i) + '. '
      : late.length ? 'The overdue ' + money(lateSum) + ' is paid here today. ' : '')
      + 'Other income not received yet, such as fees for jobs done, is left out. "Lowest" is after that day\'s bills and before any pay.', '');
  const shown = path.map((step, i) => i).filter((i) => i === 0 || i === path.length - 1 || i === ahead.month.i || b.pay.days.includes(addDays(b.day, i)) || b.pay.days.includes(addDays(b.day, i + 1))
    || b.due.some((d) => !d.overdue && d.day === addDays(b.day, i)));
  say(...table(['Day', 'What happens', 'Lowest', 'End of day'], shown.map((i) => {
    const day = addDays(b.day, i);
    const events = b.due.filter((d) => !d.overdue && d.day === day).map((d) => whatOf(d.what) + ' ' + money(d.cents));
    if (b.pay.days.includes(day)) events.push('payday');
    return [date(day), events.join(', ') || '-', money(path[i].low), money(path[i].end)];
  })));
  if (cash.some((a) => a.reserve)) say('The app counts savings toward the reserve by itself. Only the owner can say what must not be touched.', '');
  say('No minimum balance is on record, so any cushion above it is unknown.');
  say('Kept apart from the bills: at usual spending, cash on hand lasts ' + some(b.cash.lastsTo, (day) => 'until about ' + dated(day)) + '.'
    + (b.cash.trouble ? ' The app marks cash as tight.' : ''), '');

  /* ---- the test */
  const after = readAhead(b, path, EXAMPLE);
  say('## If money leaves cash today', '',
    'Money moved to investments, paid on a debt or spent today lowers cash on every later day by that same amount. Worked for ' + money(EXAMPLE) + ':', '');
  const rows = [];
  if (ahead.payday) rows.push(['Lowest through payday, before the pay is in', money(ahead.payday.cents) + ' (' + on(ahead.payday.i) + ')', money(after.payday.cents) + ' (' + on(after.payday.i) + ')']);
  rows.push(['Lowest in ' + (path.length - 1) + ' days', money(ahead.month.cents) + ' (' + on(ahead.month.i) + ')', money(after.month.cents) + ' (' + on(after.month.i) + ')']);
  rows.push(['First day below zero', ahead.short === null ? 'none' : on(ahead.short), after.short === null ? 'none' : on(after.short)]);
  say(...table(['', 'Do nothing', 'Take out ' + money(EXAMPLE)], rows));
  if (after.short !== null && atRisk(b, after.short)) say('First bill at risk after it: ' + atRisk(b, after.short) + '.', '');
  say('A move to investments or a payment on a debt leaves net worth the same that day. A purchase lowers it.', '');

  /* ---- in and out */
  say('## Money in and out', '');
  say(...table(['', ...b.flows.map((f) => 'Last ' + f.days + ' days')], [
    ['Days on record', ...b.flows.map((f) => f.covered + ' of ' + f.days)],
    ['Money in', ...b.flows.map((f) => money(f.in))],
    ['Spending', ...b.flows.map((f) => money(f.out))],
    ['In less spending', ...b.flows.map((f) => signed(f.in - f.out))],
    ['Money in, the period before', ...b.flows.map((f) => some(f.inBefore, money))],
    ['Spending, the period before', ...b.flows.map((f) => some(f.outBefore, money))],
    ['Change in the cash accounts', ...b.flows.map((f) => some(f.cash, signed))],
    ['Paid on debts', ...b.flows.map((f) => money(f.paid))],
    ['Sent to other people or outside accounts', ...b.flows.map((f) => money(f.sent))],
    ['Moved between own accounts', ...b.flows.map((f) => money(f.moved))],
    ['Interest and fees, inside spending', ...b.flows.map((f) => money(f.fees))],
  ]));
  say('A card purchase counts as spending when it is made. Paying the card later is its own line, and never spending again. Transfers are neither income nor spending.'
    + (b.flows.some((f) => f.unposted) ? ' Some of this has not posted at the bank yet.' : ''), '');
  const wide = b.flows[b.flows.length - 1];
  const near = b.flows[0];
  if (wide.where.length) {
    say('**Where it went**', '');
    say(...table(['Category', 'Kind', 'Last ' + near.days + ' days', 'Period before', 'Last ' + wide.days + ' days'], wide.where.map((row) => {
      const one = near.where.find((r) => r.category === row.category);
      return [CATEGORIES[row.category].label, KLASS[CATEGORIES[row.category].klass], money(one ? one.cents : 0), near.outBefore === null ? 'unknown' : money(one && one.before !== null ? one.before : 0), money(row.cents)];
    })));
  }
  say('Subscriptions on record: ' + b.subs.count + ', about ' + money(b.subs.perMonth) + ' a month.', '');

  /* ---- debts */
  const debts = b.accounts.filter((a) => groupOf(a) === 'card' || groupOf(a) === 'debt');
  say('## What is owed', '');
  if (debts.length) {
    say(...table(['Debt', 'Balance', 'APR', 'Minimum or payment', 'Due day', 'Limit', 'Used', 'Source'], debts.map((a) => {
      const owes = Math.max(0, -a.cents);
      const card = groupOf(a) === 'card';
      return [nameOf(a), money(owes) + (a.cents > 0 ? ' (in credit ' + money(a.cents) + ')' : ''), some(a.apr, (n) => n + '%'), some(a.payment, money), some(a.dueDay, (n) => 'day ' + n),
        card ? some(a.limit, money) : 'n/a', card ? (a.limit ? Math.round(owes / a.limit * 100) + '%' : 'unknown') : 'n/a',
        (a.basis === 'bank' ? 'bank' : 'typed in') + (a.asOf === null ? '' : ', ' + dated(ymd(Date.parse(a.asOf))))];
    })));
    for (const a of debts) {
      const owes = -a.cents;
      if (!(owes > 0) || a.apr === null || a.payment === null || groupOf(a) !== 'debt') continue;
      const interest = Math.round(owes * a.apr / 1200);
      say('- **' + nameOf(a) + ':** about ' + money(interest) + ' of each month\'s ' + money(a.payment) + ' is interest, '
        + (a.payment > interest ? 'so the balance falls by about ' + money(a.payment - interest) + ' a month.' : 'so the balance does not fall.'));
    }
    say('- Statement balances, autopay, amounts behind and promotional rates are not recorded.', '- Accounts that are no longer linked are not counted, in any figure here.', '');
  } else say('No debt is on record. Accounts that are no longer linked are not counted.', '');

  /* ---- net worth */
  const p = b.worth.parts;
  say('## Net worth', '', '**' + (b.worth.live ? 'About ' : '') + money(b.worth.cents) + '** at the start of ' + date(b.day) + '.', '');
  say(...table(['Part', 'Amount'], [
    ['Cash', money(p.cash)], ['Investments', money(p.investments)], ['Equipment and other things (' + plural(b.things.count, 'entry', 'entries') + ')', money(p.things)],
    ['Cards', money(p.cards)], ['Loans and other debts', money(p.loans)], ['Pay earned, not received yet', money(p.pay)], ['Bills building up', money(p.bills)],
    ['Entries the bank has not confirmed', money(p.pencil)], ['**Total**', '**' + money(b.worth.cents) + '**'],
  ]));
  if (b.worth.live && b.worth.perDay !== 0) say('It ' + (b.worth.perDay > 0 ? 'rises' : 'falls') + ' by ' + money(Math.abs(b.worth.perDay)) + ' a day as pay is earned and bills build up. That is not money saved: everyday spending comes off separately.', '');
  if (b.things.count) say('Equipment and other things would bring about ' + money(b.things.quick) + ' in a quick sale' + (b.things.unrated ? ', with ' + plural(b.things.unrated, 'entry', 'entries') + ' not rated' : '')
    + '. These are the owner\'s estimates. Some may be tied to a loan or needed for work, so do not treat this as cash.', '');
  if (b.changes.length) {
    say('**What changed it**', '');
    say(...table(['', ...b.changes.map((c) => 'Since ' + dated(c.from) + ' (' + c.days + ' days)')], [
      ['Start', ...b.changes.map((c) => money(c.start))],
      ...CHANGE_LINES.map(([key, words]) => [words, ...b.changes.map((c) => signed(c[key]))]),
      ['Now', ...b.changes.map((c) => money(c.end))],
    ]));
  }

  /* ---- investments */
  say('## Investments', '');
  if (!b.invest.length) say('None on record.', '');
  for (const inv of b.invest) {
    const a = b.accounts[inv.account];
    say('**' + nameOf(a) + ': ' + money(a.cents) + '**' + (inv.typed ? ', a list typed in by hand' : '') + (a.asOf === null ? '' : ', as of ' + time(a.asOf)), '');
    if (inv.holdings.length) {
      say(...table(['Symbol', 'Shares', 'Price', 'Value', 'Cost', 'Gain, not realized'], inv.holdings.map((h) => [
        h.symbol || 'not given', some(h.shares, String), h.shares ? money(Math.round(h.cents / h.shares)) : 'unknown', money(h.cents), some(h.cost, money), h.cost === null ? 'unknown' : signed(h.cents - h.cost)])));
    }
    if (inv.cash !== null) say('- Total less the stocks listed: ' + money(inv.cash) + '. This is a remainder, not cash confirmed as free to withdraw.');
    if (inv.added !== null && inv.since !== null) say('- Money put in since ' + dated(inv.since) + ': ' + signed(inv.added) + '.');
    say('- Realized gains, dividends, unsettled cash and buying power are not recorded.', '');
  }

  /* ---- income */
  const inc = b.income;
  say('## Income', '', 'These are amounts received, mostly take-home pay. Gross pay is not recorded, so they cannot be compared with a gross income goal yet.', '');
  say(...table(['', 'Received'], [
    [inc.year + ' so far' + (inc.yearFrom === null ? '' : ', since ' + dated(inc.yearFrom)), inc.yearFrom === null ? 'unknown' : money(inc.yearCents)],
    ['Last ' + plural(inc.days, 'day') + ' on record', money(inc.cents)],
    ['Of that, regular pay', money(inc.steady)],
    ['Of that, everything else', money(inc.cents - inc.steady)],
    ['Of that, in cash', money(inc.cash)],
  ]));
  if (inc.reported.count) say('Jobs marked as paid in the owner\'s other apps since ' + dated(inc.reported.from) + ': ' + inc.reported.count + ', ' + money(inc.reported.cents) + '. They are already inside the figures above where they were received, so do not add them.', '');
  if (b.goals.ladder.length) say('Milestones for annual gross income: ' + b.goals.ladder.map((n) => money(n).replace(/\.00$/, '')).join(', ') + (b.goals.by === null ? '' : ', the last by ' + dated(b.goals.by)) + '.', '');
  say('Work costs, hours and income by activity are not recorded here.', '');

  /* ---- limits */
  say('## Not in this brief', '',
    '- **Cash reserve target:** ' + some(b.goals.reserve, (n) => money(n) + ', set by the owner') + (b.goals.reserve === null ? '. The owner has not set one.' : '.'),
    '- **Money set aside for taxes, investment plans and past decisions:** ask the owner.',
    '- **Names of banks, shops, payers and people, account numbers and single transactions:** left out on purpose.', '');
  return lines.join('\n');
}

const KLASS = { game: 'extra', want: 'extra', need: 'essential', book: 'bill', oneoff: 'one-off' };
const CHANGE_LINES = [
  ['earned', 'Pay and other income'], ['bills', 'Bills'], ['spent', 'Everyday and one-off spending'], ['market', 'Investment prices'],
  ['reval', 'Values changed by hand'], ['other', 'Paid on debts, sent out and everything else'], ['today', 'Today so far'],
];

function questionOf(b, ahead, late) {
  if (late.length) return 'when will the overdue ' + whatOf(late[0].what).toLowerCase() + ', ' + money(late[0].cents) + ', be paid?';
  if (ahead.short !== null) return 'which bill or purchase could move past ' + date(addDays(b.day, ahead.short)) + '?';
  if (b.undated.length) return 'what day is the payment on ' + nameOf(b.accounts[b.undated[0].account]) + ' due?';
  return 'how low should cash be allowed to go?';
}

/* ------------------------------------------------------------------------------------------ the job */

/** Regular files only, of a size a device writes; null for anything else. */
function readText(file) {
  try {
    const st = lstatSync(file);
    return st.isFile() && st.size <= BRIEF_MAX_BYTES ? readFileSync(file, 'utf8') : null;
  } catch { return null; }
}

/** The newest sound file of a data folder, when the switch is there; else null. */
export function newestBrief(dataDir) {
  const dir = join(dataDir, 'brief');
  if (!briefOn(readText(join(dir, 'on.json')))) return null;
  let names = [];
  try { names = readdirSync(dir).filter((name) => FILE_NAME.test(name)); } catch { return null; }
  const at = (iso) => (iso === null ? 0 : Date.parse(iso));
  return names.map((name) => ({ name, file: readBriefFile(readText(join(dir, name))) })).filter(({ name, file }) => file && file.device + '.json' === name).map(({ file }) => file)
    .sort((a, b) => at(b.dataAt) - at(a.dataAt) || at(b.writtenAt) - at(a.writtenAt))[0] || null;
}

function main([dataDir, outDir]) {
  if (!dataDir || !outDir) { console.log('usage: node night/brief.mjs <dataDir> <outDir>'); return 2; }
  const newest = newestBrief(dataDir);
  if (!newest) { console.log('No brief to share.'); return 0; }
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, BRIEF_NAME), briefText(newest));
  console.log('Brief written.');
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
