/**
 * Step 3b's property fuzz (PAYDAYS-3B sections 3 and 9): the merged generator, its labels, the oracle and the invariants.
 * Written apart from the rule: this file imports nothing from js/ and no prototype. A reader is any function
 *
 *   read(deposits, { today, floor }) -> { kinds: { [id]: 'payday' | 'money' }, steady, cadenceDays, lastPayday, nextPayday,
 *                                        steadyBy?: { [account]: boolean }, io?: { [days]: { change, now, before } | null } }
 *
 * over one payer's bank deposits ({ id, day, cents, account }, sorted by day then id), so the same checks run on the app
 * (tests/paydays-fuzz.test.js, through its adapter) and on anything else that answers that question.
 *
 * The generator merges three: weekly and every 14 days with a day-early habit, salary or hourly, extras at least 2 days
 * from paychecks; holiday shifts, raises, hourly variance, odd paychecks and extras 1 to 13 days after a paycheck, read on
 * every day of the last 60; weekly, every 14 days, twice a month and monthly with weekend days, four landing habits,
 * amounts varying by 0 to 40%, pay split into two accounts. Every payer, amount and day is invented.
 *
 * The labels are set by construction. A paycheck is the pay of one period, whatever its amount or day; an extra is any
 * other deposit worded as the payer. The oracle reads the labels and the generator's own schedule (each period's
 * official day and landing habit), never a reading.
 */

const DAY = 86400000;
export const num = (s) => Math.round(Date.parse(s + 'T00:00:00Z') / DAY);
export const ymd = (n) => new Date(n * DAY).toISOString().slice(0, 10);
export const addDays = (day, n) => ymd(num(day) + n);
/** 0 is Sunday (1970-01-01 was a Thursday). */
const weekday = (n) => (((n + 4) % 7) + 7) % 7;

export const TODAY = '2026-11-16';
export const HABITS = [[0], [-1], [-1, -1, -1, 0], [0, 0, 1]];
export const CADENCE_DAYS = { weekly: 7, biweekly: 14, semimonthly: 15.22, monthly: 30.44 };
/** The two floors of a record lie this many days apart (two devices of different depth). */
export const DEPTH_GAP = 120;
/** P7 compares the kinds of the deposits with at least this many paydays of their stream since the later floor (the rule's window). */
export const REACH = 13;
/** A slot is the usual day and this many days either side (book.js' USUAL_MAX_SHIFT, as section 2 words it). */
export const SLOT_DAYS = 3;
/** The usual paycheck is within this share of it (detection's PAY_SHARE, as section 2 words it). */
export const USUAL_SHARE = 0.15;
/** The paydays since the floor whose shared slots are read again with the paydays after them (section 2). */
const FIRST_PAYDAYS = 13;

/** mulberry32: a seeded draw in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/* ------------------------------------------------------------------ the generator */

/**
 * One payer's record, drawn from the seed.
 * @returns {{
 *   seed: number, today: string, floors: [string, string], cadence: string, span: number, step: number|null, habit: number[],
 *   hourly: boolean, vary: number, split: boolean, parts: boolean, lateStart: number, plain: boolean,
 *   periods: { official: number, dom: number, moved: boolean, usual: number, first: number, last: number, pay: number, posted: boolean, early: boolean, odd: boolean }[],
 *   deposits: { id: string, day: string, n: number, cents: number, account: 'chk'|'sav', label: 'paycheck'|'extra',
 *     role: 'paycheck'|'holiday'|'odd'|'part'|'split'|'extra'|'bonus-on-payday', period: number, early?: boolean, odd?: boolean, moved?: boolean }[]
 * }}
 * A paycheck's `period` is its own; an extra's is the period whose paycheck comes next after it (posted or not).
 */
export function recordOf(seed) {
  const r = rng(seed);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const between = (a, b) => a + Math.floor(r() * (b - a + 1));
  const T = num(TODAY);
  const cadence = pick(['weekly', 'biweekly', 'biweekly', 'semimonthly', 'monthly']);
  const step = cadence === 'weekly' ? 7 : cadence === 'biweekly' ? 14 : null;
  const span = CADENCE_DAYS[cadence];
  const depth = between(300, 620);
  const floorN = T - depth;
  const habit = pick(HABITS);
  const hourly = r() < 0.25;
  const vary = hourly ? 0.4 : pick([0, 0.05]);
  // a quiet record has nothing odd at all: I1's plain records (raises stay: a raise on its landing day is a paycheck)
  const quiet = r() < 0.35;
  const extrasOn = r() < 0.75 && !quiet;
  const oddOn = r() < 0.35 && !quiet;
  const holidaysOn = r() < 0.6 && !quiet;
  const split = r() < 0.12 && !quiet;
  const parts = r() < 0.08 && !split;
  const lateStart = r() < 0.1 && !quiet ? between(45, 110) : 0;
  let level = between(50000, 350000);

  // the schedule: each period's official day (a calendar day on a weekend is paid the Friday before)
  const officials = [];
  if (step) {
    const newest = T - between(0, step - 1);
    for (let o = newest + step; o >= floorN - step; o -= step) officials.push({ official: o, dom: o, moved: false });
    officials.reverse();
  } else {
    const doms = cadence === 'monthly' ? [pick([1, 15, 31])] : pick([[1, 15], [15, 31]]);
    for (let n = floorN - 35; n <= T + 35; n++) {
      const p = new Date(n * DAY);
      const last = new Date(Date.UTC(p.getUTCFullYear(), p.getUTCMonth() + 1, 0)).getUTCDate();
      if (!doms.some((d) => Math.min(d, last) === p.getUTCDate())) continue;
      const wd = weekday(n);
      const bank = wd === 6 ? n - 1 : wd === 0 ? n - 2 : n;
      officials.push({ official: bank, dom: n, moved: bank !== n });
    }
  }
  const lo = Math.min(...habit);
  const hi = Math.max(...habit);
  const mode = [...new Set(habit)].sort((a, b) => habit.filter((h) => h === b).length - habit.filter((h) => h === a).length)[0];

  const deposits = [];
  let seq = 0;
  const push = (n, cents, account, label, role, more) => {
    const d = { id: 'd' + String(++seq).padStart(4, '0'), day: ymd(n), n, cents, account, label, role, ...more };
    deposits.push(d);
    return d;
  };
  const periods = [];
  const wanted = [];
  for (const o of officials) {
    let pay = o.official + pick(habit);
    let early = false;
    // a holiday shift: paid 1 or 2 days before the earliest day of its habit
    if (r() < 0.04 && holidaysOn) { pay = o.official + lo - between(1, 2); early = true; }
    if (r() < 0.02) level = Math.round(level * (1.05 + r() * 0.1));
    let cents = Math.max(1000, Math.round(level * (1 + vary * (2 * r() - 1))));
    let odd = false;
    // an odd paycheck: cut short, or with a bonus folded in
    if (r() < 0.06 && oddOn) { cents = r() < 0.5 ? Math.round(cents * 0.3) : cents + between(100000, 600000); odd = true; }
    const posted = pay >= floorN && pay <= T && (!lateStart || pay >= T - lateStart);
    const index = periods.length;
    periods.push({ official: o.official, dom: o.dom, moved: o.moved, usual: o.official + mode, first: o.official + lo, last: o.official + hi, pay, posted, early, odd });
    const wantExtra = r() < 0.14 && extrasOn;
    const onPayday = r() < 0.12 && !parts;
    // test N2's shape: an extra on the payroll's earlier landing day, in a period whose paycheck comes on the later one
    const onLandingDay = r() < 0.2 && hi > lo && pay === o.official + hi && !early;
    const gap = between(1, (step || Math.round(span)) - 1);
    const size = r() < 0.45 ? between(4000, 35000) : between(100000, 600000);
    if (!posted) continue;
    const more = { period: index, early, odd, moved: o.moved };
    const role = early ? 'holiday' : odd ? 'odd' : 'paycheck';
    if (split) {
      push(pay, Math.round(cents * 0.7), 'chk', 'paycheck', role, more);
      push(pay, Math.round(cents * 0.3), 'sav', 'paycheck', 'split', more);
    } else if (parts) {
      push(pay, Math.round(cents * 0.6), 'chk', 'paycheck', role, more);
      push(pay, Math.round(cents * 0.4), 'chk', 'paycheck', 'part', more);
    } else push(pay, cents, 'chk', 'paycheck', role, more);
    if (wantExtra) wanted.push({ n: onPayday ? pay : onLandingDay ? o.official + lo : pay + gap, cents: size, onPayday });
  }
  // up to 2 more extras on days of their own, at least 2 days from every paycheck
  const spare = extrasOn ? between(0, 2) : 0;
  const start = lateStart ? T - lateStart : floorN;
  for (let k = 0; k < spare; k++) wanted.push({ n: between(start + 20, T), cents: r() < 0.5 ? between(4000, 35000) : between(300000, 800000), spare: true });
  const paydays = new Set(periods.filter((p) => p.posted).map((p) => p.pay));
  const taken = new Set();
  for (const w of wanted) {
    if (w.n < start || w.n > T || taken.has(w.n)) continue;
    if (!w.onPayday && paydays.has(w.n)) continue;
    if (w.spare && [...paydays].some((p) => Math.abs(p - w.n) < 2)) continue;
    taken.add(w.n);
    // the period whose paycheck comes next (an extra on a payday belongs to that payday's period)
    const next = periods.findIndex((p) => (w.onPayday ? p.pay === w.n && p.posted : p.pay > w.n));
    push(w.n, w.cents, 'chk', 'extra', w.onPayday ? 'bonus-on-payday' : 'extra', { period: next });
  }
  deposits.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : a.id < b.id ? -1 : 1));
  const extras = deposits.filter((d) => d.label === 'extra').length;
  const plain = !extras && !split && !lateStart && !deposits.some((d) => d.early || d.odd);
  return { seed, today: TODAY, floors: [ymd(floorN), ymd(floorN + DEPTH_GAP)], cadence, span, step, habit, hourly, vary, split, parts, lateStart, plain, periods, deposits };
}

/**
 * The read days that can differ from the day before: a deposit's day and the 4 days after it (a wait or a stand-in ends
 * within its slot), and today.
 */
export const eventful = (rec, t) => t === num(rec.today) || rec.deposits.some((d) => t >= d.n && t <= d.n + 4);

/** What a reader is given: the deposits a device sees on a day, as fresh objects with no label. */
export const visibleOn = (rec, floor, today) => rec.deposits.filter((d) => d.day >= floor && d.day <= today);
export const bare = (list) => list.map((d) => ({ id: d.id, day: d.day, cents: d.cents, account: d.account }));
export const labelKind = (d) => (d.label === 'paycheck' ? 'payday' : 'money');

/* ------------------------------------------------------------------ In and out, from the labels */

/** f414276's windows, as the case harness words them (cases/run.mjs windowsOf). */
export function windowsOf(today, days, floor) {
  const from = addDays(today, -(days - 1));
  const prevTo = addDays(from, -1);
  const prevFrom = addDays(from, -days);
  return { from: floor > from ? floor : from, to: today, prevFrom, prevTo, comparable: floor <= prevFrom };
}

/**
 * The case harness's arithmetic (cases/run.mjs inAndOutOf), on given kinds: for each stream that is pay, a window's
 * count is its distinct days with a payday deposit, its cents every deposit of the stream in the window, the mean a
 * payday the window's payday cents over its count (else the window before's); the change is the cents' change less
 * round(extra paydays x mean). A stream that is not pay is compared as money.
 * `opts.spanOf(key)`, when given, adds section 2's new pay: a pay stream whose first payday on or after the floor falls
 * inside the period, at least 1.6 of its periods after the floor, has none of its paydays left out.
 */
export function inAndOutOf(deposits, kindOf, steadyOf, streamOf, today, floor, days, opts = {}) {
  const w = windowsOf(today, days, floor);
  if (!w.comparable) return null;
  const streams = new Map();
  for (const d of deposits) {
    const key = streamOf(d);
    if (!streams.has(key)) streams.set(key, []);
    streams.get(key).push(d);
  }
  const sum = (xs) => xs.reduce((n, d) => n + d.cents, 0);
  let change = 0;
  let now = 0;
  let before = 0;
  for (const [key, list] of streams) {
    const inNow = list.filter((d) => d.day >= w.from && d.day <= w.to);
    const inBefore = list.filter((d) => d.day >= w.prevFrom && d.day <= w.prevTo);
    const cents = sum(inNow) - sum(inBefore);
    if (!steadyOf(key)) { change += cents; continue; }
    const payNow = inNow.filter((d) => kindOf(d) === 'payday');
    const payBefore = inBefore.filter((d) => kindOf(d) === 'payday');
    const a = new Set(payNow.map((d) => d.day)).size;
    const b = new Set(payBefore.map((d) => d.day)).size;
    now += a;
    before += b;
    if (opts.spanOf) {
      const first = list.filter((d) => d.day >= floor && kindOf(d) === 'payday').map((d) => d.day).sort()[0];
      if (first && first >= w.from && first <= w.to && num(first) - num(floor) >= 1.6 * opts.spanOf(key)) { change += cents; continue; }
    }
    const mean = a > 0 ? sum(payNow) / a : b > 0 ? sum(payBefore) / b : 0;
    change += cents - Math.round((a - b) * mean);
  }
  return { change, now, before };
}

/* ------------------------------------------------------------------ the oracle's facts */

/** The main account's paychecks before a day, newest last (the first deposit of each payday). */
const paidBefore = (rec, n) => rec.deposits.filter((d) => d.label === 'paycheck' && d.account === 'chk' && d.role !== 'part' && d.n < n);

/**
 * A deposit of the usual paycheck's size on a stream steady in amount, from the labels (section 2's words): within 15% of
 * the median of the last 6 paychecks before it, 3 in 4 of the last 13 within 15% of their median. `n`: the day the
 * paychecks are read before (the deposit's own; of a slot's two deposits, the day of the first, so that the slot's own
 * paycheck is not among them).
 */
export function usualOfSteady(rec, d, n = d.n) {
  const before = paidBefore(rec, n);
  if (before.length < 3) return false;
  const last13 = before.slice(-13).map((p) => p.cents);
  const mid13 = median(last13);
  if (last13.filter((c) => Math.abs(c - mid13) <= USUAL_SHARE * mid13).length < 0.75 * last13.length) return false;
  const usual = median(before.slice(-6).map((p) => p.cents));
  return Math.abs(d.cents - usual) <= USUAL_SHARE * usual;
}

/** Half to twice the median of the last 6 paychecks before it (before the day `n`, as usualOfSteady). */
export function likeAPaycheck(rec, d, n = d.n) {
  const before = paidBefore(rec, n);
  if (!before.length) return true;
  const usual = median(before.slice(-6).map((p) => p.cents));
  return d.cents >= usual / 2 && d.cents <= usual * 2;
}

// the usual day is one of the habit's days (which one the rule reads is its own: section 12, risk 6), so a slot can
// reach from 3 days before the earliest to 3 days after the latest
const inSlot = (p, n) => n >= p.first - SLOT_DAYS && n <= p.last + SLOT_DAYS;
/** Of the last 13 paychecks since the floor and before the day `n`, those that landed as many days from their official day as `offset`. */
const landedAt = (rec, floor, offset, n) => rec.deposits.filter((x) => x.label === 'paycheck' && x.account === 'chk' && x.role !== 'part' && x.day >= floor && x.n < n).slice(-13)
  .filter((x) => x.n - rec.periods[x.period].official === offset).length;
/**
 * A landing day of a period, as section 2 words it: a day of the payroll's habit (whichever of them the rule reads as the
 * usual day), or a day at least 2 of its last 13 paydays landed on (a weekday two holiday paychecks came on is one).
 */
const onLanding = (rec, floor, p, n) => rec.habit.some((h) => p.official + h === n) || landedAt(rec, floor, n - p.official, n) >= 2;

/** The stream's paydays on or after the floor and before a day (distinct days of the main account's paychecks). */
const paydaysSince = (rec, floor, n) => new Set(rec.deposits.filter((d) => d.label === 'paycheck' && d.account === 'chk' && d.day >= floor && d.n < n).map((d) => d.n)).size;

/** The kinds of difference between a reading and a label that section 2 names; `allowance` answers one of them or null. */
export const ALLOWED = ['wait', 'wait-slot', 'standin-landing', 'standin-usual', 'two-odd', 'start'];

/**
 * Why a reading may differ from a label on a read day, from the generator's facts alone; null when nothing allows it.
 * - 'wait' (P1, rule 3): a paycheck paid before its period's landing days that is not the usual paycheck of a stream
 *   steady in amount, until the landing days have passed (a calendar day moved off a weekend counts to its own day);
 * - 'wait-slot' (P1, rule 4): a paycheck unlike a paycheck, paid early or on a day its payroll has not landed on twice in
 *   its last 13, until its slot is over;
 * - 'standin-landing' (P3, test N2's kind): an extra on one of the upcoming period's landing days, until that period's
 *   paycheck posts;
 * - 'standin-usual' (P3, O1's kind): an extra of the usual paycheck's size on a stream steady in amount, in the upcoming
 *   slot before its landing days, until that period's paycheck posts;
 * - 'two-odd' (counted, section 12 risk 1): an extra and a paycheck in one slot where the paycheck is early or odd, or
 *   the extra is the size of a paycheck (like one beside an hourly paycheck, the usual one beside a salary, read from
 *   the paychecks before the slot: a raise's own paycheck is not among them), or the extra is on a landing day and the
 *   paycheck on a day fewer than 2 of the last 13 paychecks landed on: either may be read as the other;
 * - 'start' (counted, section 12 risk 6): a deposit with fewer than 3 paydays of its stream before it since the floor,
 *   where the rhythm is not read yet. The second deposit of a payday paid in two has no allowance of its own: a payroll
 *   that pays in parts counts both from its first payday.
 */
export function allowance(rec, d, todayN, floor) {
  /** Whether the extra `x` beside the paycheck of the period `p` may be read as that paycheck, or the paycheck as an extra. */
  const swaps = (p, x) => {
    const paycheck = rec.deposits.find((y) => y.label === 'paycheck' && y.account === 'chk' && y.role !== 'part' && rec.periods[y.period] === p);
    const n = Math.min(x.n, paycheck.n); // the slot's first deposit: what is read before the slot
    return p.early || p.odd || usualOfSteady(rec, x, n) || (rec.hourly && likeAPaycheck(rec, x, n))
      || (onLanding(rec, floor, p, x.n) && landedAt(rec, floor, paycheck.n - p.official, n) < 2);
  };
  const since = paydaysSince(rec, floor, d.n);
  if (d.label === 'paycheck') {
    const p = rec.periods[d.period];
    if (d.early || d.moved) {
      const passed = Math.max(p.last, p.dom + Math.max(...rec.habit));
      if (!usualOfSteady(rec, d) && d.n < p.first + (d.moved && !d.early ? p.dom - p.official : 0) && todayN <= passed) return 'wait';
    }
    // a calendar day moved off a weekend: a reader may set the slot on the day itself (the Monday after, or no move), so
    // the slot can end 3 days after the latest habit day counted from that day, as the wait above counts it
    if (!likeAPaycheck(rec, d) && todayN <= Math.max(p.last, p.dom + Math.max(...rec.habit)) + SLOT_DAYS) {
      if (d.early || d.moved || (d.n !== p.usual && landedAt(rec, floor, d.n - p.official, d.n) < 2)) return 'wait-slot';
    }
    if (rec.deposits.some((x) => x.label === 'extra' && inSlot(p, x.n) && x.n <= todayN && x.day >= floor && swaps(p, x))) return 'two-odd';
    return since < 3 && d.role !== 'part' ? 'start' : null;
  }
  const next = rec.periods[d.period];
  if (d.role !== 'bonus-on-payday' && next && todayN < next.pay) {
    if (onLanding(rec, floor, next, d.n)) return 'standin-landing';
    if (d.n < next.first && inSlot(next, d.n) && usualOfSteady(rec, d)) return 'standin-usual';
  }
  if (rec.periods.some((p) => p.posted && p.pay <= todayN && ymd(p.pay) >= floor && inSlot(p, d.n) && swaps(p, d))) return 'two-odd';
  return since < 3 ? 'start' : null;
}

/** The app's interval windows in days (ARCHITECTURE 6) and its fit: 3 in 4 of the gaps between the newest 13 days. */
export const FIT_WINDOWS = { weekly: [6, 8], biweekly: [12, 16], semimonthly: [13, 17], monthly: [27, 33] };
/**
 * Whether these days alone fit the record's own cadence by the app's fit. A payroll's own days can fail it with no extra
 * at all: twice a month on the 1st and the 15th, paid the day before and on the Friday before a weekend, comes 12 to 19
 * days apart, and the window is 13 to 17; a weekly one with two paychecks paid early for holidays among its newest 13 has
 * 4 gaps in 12 outside 6 to 8. Then the payer is no pay stream on f414276; the rule counts its paydays on their slots, and
 * P4 holds there too (counted: payOwnMisfit).
 */
export function ownDaysFit(rec, dayNumbers) {
  const recent = [...new Set(dayNumbers)].sort((a, b) => a - b).slice(-13);
  const gaps = recent.slice(1).map((n, i) => n - recent[i]);
  const [lo, hi] = FIT_WINDOWS[rec.cadence];
  return gaps.length > 0 && gaps.filter((g) => g >= lo && g <= hi).length >= 0.75 * gaps.length;
}

/* ------------------------------------------------------------------ the invariants */

export const newCounts = () => ({
  records: 0, plain: 0, plainReads: 0, reads: 0, young: 0, paychecks: 0, extras: 0, extrasBetween: 0, extrasBefore: 0, extrasOnPayday: 0,
  holidayPaychecks: 0, holidayAtOnce: 0, holidayMayWait: 0, holidayWaits: 0, calendarWeekend: 0, calendarMayWait: 0, calendarWaits: 0, slotWaits: 0, standInLanding: 0, standInUsual: 0,
  twoOddShapes: 0, twoOdd: 0, keptExtras: 0, keptPaychecks: 0, startReads: 0, notPay: 0, twoPart: 0, splitRecords: 0, newStreams: 0, p9Shapes: 0, payKept: 0, payInParts: 0, payOwnMisfit: 0, clockLast: 0, clockNext: 0,
  prefixChecks: 0, changes: 0, depthChecks: 0, depthKinds: 0, depthStart: 0, depthClock: 0, beforeFloor: 0, ioChecks: 0, ioSkipped: 0,
});

/**
 * Section 3's invariants on one record, for both of its floors, on every day of the last `readBack`. Returns the
 * failures (strings); adds to `counts`.
 * @param opts.readBack   read days before today (60)
 * @param opts.days       (rec, dayNumber) -> whether to read on that day (every day when not given)
 * @param opts.reach      P7: kinds are compared for the deposits with at least this many paydays since the later floor (REACH)
 * @param opts.allow      the named kinds of difference allowed (ALLOWED)
 * @param opts.nextOf     P5: (paychecks only, ctx) -> the next payday f414276 reads for the same paydays, or undefined
 * @param opts.streamOf   In and out's stream of a deposit (the app: its account)
 * @param opts.fresh      In and out's oracle counts new pay (section 2); a reader that gives no `io` skips P8
 */
export function checkRecord(rec, read, counts, opts = {}) {
  const fails = [];
  const fail = (p, what, more) => fails.push(p + ': ' + what + ' — ' + JSON.stringify({ seed: rec.seed, cadence: rec.cadence, habit: rec.habit, hourly: rec.hourly, plain: rec.plain, ...more }));
  const readBack = opts.readBack ?? 60;
  const streamOf = opts.streamOf || ((d) => d.account);
  const allowed = new Set(opts.allow || ALLOWED);
  const T = num(rec.today);
  counts.records += 1;
  if (rec.plain) counts.plain += 1;
  if (rec.parts) counts.twoPart += 1;
  if (rec.split) counts.splitRecords += 1;
  if (rec.lateStart) counts.newStreams += 1;
  const seenWait = new Set();
  const seenStand = new Set();
  const outs = [new Map(), new Map()];
  const states = [new Map(), new Map()];
  rec.floors.forEach((floor, fi) => {
    const last = new Map();
    let earlier = null;
    for (let t = T - readBack; t <= T; t++) {
      if (opts.days && !opts.days(rec, t)) continue;
      const today = ymd(t);
      const vis = visibleOn(rec, floor, today);
      const main = vis.filter((d) => d.account === 'chk');
      if (new Set(main.map((d) => d.day)).size < 3) { counts.young += 1; continue; }
      const out = read(bare(vis), { today, floor });
      outs[fi].set(t, out);
      counts.reads += 1;
      if (rec.plain) counts.plainReads += 1;
      // a payer that is not pay is compared as money whatever its kinds, so its kinds move no figure (the harness's rule)
      if (!out.steady) counts.notPay += 1;
      let equal = true;
      const state = new Map();
      for (const d of vis) {
        const got = out.kinds[d.id];
        const want = labelKind(d);
        const named = got === want || !out.steady ? null : allowance(rec, d, t, floor);
        const why = named && allowed.has(named) ? named : null;
        if (!out.steady) continue;
        state.set(d.id, got === want ? 'label' : why || 'wrong');
        if (got === want) continue;
        equal = false;
        if (got !== 'payday' && got !== 'money') { fail('shape', 'a deposit with no kind', { id: d.id, day: d.day, today, floor }); continue; }
        const key = d.id + '@' + fi;
        if (why === 'wait' || why === 'wait-slot') {
          if (!seenWait.has(key)) { seenWait.add(key); if (why === 'wait-slot') counts.slotWaits += 1; else if (d.early) counts.holidayWaits += 1; else counts.calendarWaits += 1; }
        } else if (why === 'standin-landing' || why === 'standin-usual') {
          if (!seenStand.has(key)) { seenStand.add(key); counts[why === 'standin-landing' ? 'standInLanding' : 'standInUsual'] += 1; }
        } else if (why === 'two-odd' || why === 'start') {
          if (!seenStand.has(key)) { seenStand.add(key); counts[why === 'two-odd' ? 'twoOdd' : 'startReads'] += 1; }
        } else if (d.label === 'paycheck') {
          fail('P1', 'a paycheck read as money', { id: d.id, day: d.day, cents: d.cents, role: d.role, today, floor });
        } else {
          const p = rec.periods[d.period];
          const posted = p && p.posted && p.pay <= t;
          fail(posted || !p ? 'P2' : 'P3', posted ? 'an extra between paychecks read as a payday' : 'an extra read as a payday before its period\'s paycheck posts', { id: d.id, day: d.day, cents: d.cents, role: d.role, today, floor, nextPay: p ? ymd(p.pay) : null });
        }
      }
      // P6: over the read days a kind changes only when a named wait ends (money, then payday) or a named stand-in
      // ends (payday, then money); nothing ever turns away from its label
      for (const [id, now] of state) {
        const was = last.get(id);
        if (was === undefined || was === now) continue;
        counts.changes += 1;
        const ends = now === 'label' && (was === 'wait' || was === 'wait-slot' || was === 'standin-landing' || was === 'standin-usual');
        const waits = was === 'wait' && now === 'wait-slot';
        // the first 3 paydays since the floor are read again as the rhythm settles (section 12, risk 6)
        const settles = was === 'start' || now === 'start';
        const d = rec.deposits.find((x) => x.id === id);
        // two odd deposits in one slot can trade places while that slot is the newest (section 12, risk 1) or among the
        // first 13 paydays since the floor, whose slots are read again with the paydays after them
        const p = rec.periods[d.period];
        const paydaysTo = () => rec.periods.filter((q) => q.posted && ymd(q.pay) >= floor && q.pay <= p.pay).length;
        const shared = [was, now].includes('two-odd') && p && (earlier <= p.last + SLOT_DAYS || paydaysTo() <= FIRST_PAYDAYS);
        if (!ends && !waits && !settles && !shared) {
          if (was !== 'wrong' && now !== 'wrong') fail('P6', 'a reading changed later: ' + was + ' then ' + now, { id, day: d.day, cents: d.cents, role: d.role, today, floor });
        }
      }
      for (const [id, now] of state) last.set(id, now);
      if (out.steady) { counts.prefixChecks += 1; earlier = t; }
      states[fi].set(t, state);
      // P4 (P9): a salary with up to 3 extras in its newest 13 deposits stays pay while its paychecks come, one paid in two
      // deposits a payday too, and one whose paychecks' own days fit no cadence (paid early for holidays, or by the
      // calendar): f414276's detection reads neither as a pay stream, the rule reads both (counted)
      const paid = main.filter((d) => d.label === 'paycheck');
      const newest13 = main.slice(-13).filter((d) => d.label === 'extra').length;
      if (!rec.hourly && new Set(paid.map((d) => d.day)).size >= 6 && newest13 <= 3 && t - paid[paid.length - 1].n <= rec.span) {
        counts.payKept += 1;
        if (newest13 >= 2) counts.p9Shapes += 1;
        if (rec.parts) counts.payInParts += 1;
        if (!ownDaysFit(rec, paid.map((d) => d.n))) counts.payOwnMisfit += 1;
        if (!out.steady) fail('P4', 'a salary whose paychecks come is no pay stream', { today, floor, extrasInNewest13: newest13 });
      }
      // P5: the last payday is the last paycheck; the next payday is f414276's for the same paydays
      if (equal && out.steady && paid.length) {
        counts.clockLast += 1;
        if (out.lastPayday !== paid[paid.length - 1].day) fail('P5', 'the last payday is not the last paycheck', { today, floor, got: out.lastPayday, want: paid[paid.length - 1].day });
        const want = opts.nextOf ? opts.nextOf(bare(vis.filter((d) => d.label === 'paycheck')), { today, floor }) : undefined;
        if (want !== undefined) {
          counts.clockNext += 1;
          if (out.nextPayday !== want) fail('P5', 'the next payday is not f414276\'s for the same paydays', { today, floor, got: out.nextPayday, want });
        }
      }
      // P8: In and out is the oracle's arithmetic on the labels wherever every reading equals its label
      if (equal && out.io) {
        const steadyOf = (key) => (out.steadyBy ? !!out.steadyBy[key] : !!out.steady);
        for (const days of opts.windows || [30, 90]) {
          const want = inAndOutOf(vis, labelKind, steadyOf, streamOf, today, floor, days, opts.fresh ? { spanOf: () => rec.span } : {});
          counts.ioChecks += 1;
          if (JSON.stringify(out.io[days] ?? null) !== JSON.stringify(want)) fail('P8', 'In and out is not the arithmetic on the labels', { today, floor, days, got: out.io[days] ?? null, want });
        }
      } else if (out.io) counts.ioSkipped += 1;
    }
  });
  // counts of what the records hold, once a record (the deeper floor's view)
  const all = visibleOn(rec, rec.floors[0], rec.today);
  for (const d of all) {
    if (d.label === 'paycheck') {
      counts.paychecks += 1;
      if (d.role === 'part' || d.role === 'split') continue;
      // the shapes that may wait (whether a reader waits is its own: holidayWaits and calendarWaits count the readings)
      if (d.early) { counts.holidayPaychecks += 1; counts[usualOfSteady(rec, d) ? 'holidayAtOnce' : 'holidayMayWait'] += 1; }
      if (d.moved) { counts.calendarWeekend += 1; if (!d.early && !usualOfSteady(rec, d)) counts.calendarMayWait += 1; }
    } else {
      counts.extras += 1;
      const next = rec.periods[d.period];
      if (d.role === 'bonus-on-payday') counts.extrasOnPayday += 1;
      else if (next && inSlot(next, d.n) && d.n < next.pay) counts.extrasBefore += 1;
      else counts.extrasBetween += 1;
      // two odd deposits in one slot (section 12, risk 1): the shape, whatever a reader makes of it
      const paid = rec.periods.filter((p) => p.posted && ymd(p.pay) >= rec.floors[0] && inSlot(p, d.n));
      if (paid.some((p) => p.early || p.odd) || (paid.length && (usualOfSteady(rec, d) || (rec.hourly && likeAPaycheck(rec, d))))) counts.twoOddShapes += 1;
    }
  }
  // at the end: what stays read against its label (counted, section 3: two odd deposits in one period)
  const end = states[0].get(T);
  if (end) for (const d of all) if (end.get(d.id) === 'two-odd') counts[d.label === 'extra' ? 'keptExtras' : 'keptPaychecks'] += 1;
  // P7: the two floors read the same kinds for what both see, the same clock, and the same In and out where both
  // cover the window before
  const reach = opts.reach ?? REACH;
  for (const [t, a] of outs[0]) {
    const b = outs[1].get(t);
    if (!b) continue;
    counts.depthChecks += 1;
    const today = ymd(t);
    for (const d of visibleOn(rec, rec.floors[1], today)) {
      if (!a.steady || !b.steady) continue;
      // the rule reads a stream's newest 13 paydays, so the later floor's first 13 are read from less (section 12, risk
      // 6): there a difference is counted, not asserted
      if (paydaysSince(rec, rec.floors[1], d.n) < reach) { if (a.kinds[d.id] !== b.kinds[d.id]) counts.depthStart += 1; continue; }
      counts.depthKinds += 1;
      if (a.kinds[d.id] !== b.kinds[d.id]) fail('P7', 'two floors read a deposit both see differently', { id: d.id, day: d.day, role: d.role, today, deep: a.kinds[d.id], shallow: b.kinds[d.id], afterFloor: d.n - num(rec.floors[1]) });
    }
    // the clock and In and out: once the later floor holds the rule's window of paydays
    if (paydaysSince(rec, rec.floors[1], t + 1) < reach) continue;
    counts.depthClock += 1;
    if (a.steady !== b.steady || a.lastPayday !== b.lastPayday || a.nextPayday !== b.nextPayday) fail('P7', 'two floors read another clock', { today, deep: [a.steady, a.lastPayday, a.nextPayday], shallow: [b.steady, b.lastPayday, b.nextPayday] });
    if (a.io && b.io) for (const days of opts.windows || [30, 90]) {
      if (b.io[days] && JSON.stringify(a.io[days]) !== JSON.stringify(b.io[days])) fail('P7', 'two floors read another In and out', { today, days, deep: a.io[days], shallow: b.io[days] });
    }
  }
  // P7: a deposit before the floor never changes a reading (a deeper device's rows, the shared floor)
  {
    const floor = rec.floors[1];
    const mine = outs[1].get(T);
    if (mine) {
      counts.beforeFloor += 1;
      const deep = read(bare(visibleOn(rec, rec.floors[0], rec.today)), { today: rec.today, floor });
      const seen = visibleOn(rec, floor, rec.today);
      if (seen.some((d) => deep.kinds[d.id] !== mine.kinds[d.id]) || deep.steady !== mine.steady || deep.lastPayday !== mine.lastPayday || deep.nextPayday !== mine.nextPayday
        || JSON.stringify(deep.io ?? null) !== JSON.stringify(mine.io ?? null)) fail('P7', 'the rows before the floor changed a reading', { floor });
    }
  }
  return fails;
}
