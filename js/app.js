/**
 * The app shell: boot, the page frame (masthead, navigation, banner, bottom bar), the render
 * loop, and the wiring between the router, the store, the bank sync and the views.
 *
 * URL switches (before the #), for demos, tests and screenshots:
 *   ?demo=1                 show the sample game (nothing is saved, nothing syncs)
 *   ?demo=thin              a sample with only nine days of history: no match yet, no pay detected, nothing typed in
 *   ?demo=stocks            the sample game with an invented brokerage linked, for Investments
 *   ?now=2026-06-10T14:36   pretend it is this local time
 *   ?theme=paper|night      force a theme for this visit
 *   ?words=chess|finance    force the words of the interface for this visit (model/words.js); nothing is saved
 *   ?ns=name                use a separate saved document (tests)
 *   ?share=owner            on a development host: share through that GitHub account's networth-data (off without it)
 *   ?standalone=1           behave as the installed app (pull to refresh, Command-R) in a browser tab (tests)
 */

import { html, morph, bindActions, registerActions } from './ui/dom.js';
import { store } from './store.js';
import { initStorage, loadDoc } from './db.js';
import { defaultState, migrate, checkDoc } from './model/schema.js';
import { nowMs, setNow, gameDay, fmtDate, fmtMonth, fmtTime, parts, daysInMonth, monthOf, addDays } from './model/dates.js';
import { startRouter, onRoute, currentRoute, navigate, openSheet, closeSheet, buildHash, entryKey } from './router.js';
import { setContext, setServices } from './runtime.js';
import { makeDerived } from './derive.js';
import { initSync, syncInfo, autoSync, syncNow } from './sync.js';
import { initShare, shareInfo, autoShare, shareNow } from './share.js';
import { autoInbox, inboxInfo } from './inbox.js';
import { autoIncome, incomeInfo } from './income.js';
import { autoWrap, deviceId, initWrap, madeKey, readWrapFiles, wrapInfo } from './wrap.js';
import { autoBrief, initBrief } from './brief.js';
import { autoGlance, initGlance } from './glance.js';
import { restampByHand } from './model/byhand.js';
import { restampCorrections, seedCorrections } from './model/corrections.js';
import { noteGame, restampGame, seedGame } from './model/game.js';
import { openFlows, restampFlows } from './model/flowsection.js';
import { asideThings, noteThings, restampThings, seedThings } from './model/things.js';
import { restampEarning } from './model/earning.js';
import { restampCarried } from './model/carried.js';
import { restampSpending } from './model/spending.js';
import { addDemoBrokerage, buildDemoState, demoFeed } from './model/demo.js';
import { mergeFeed } from './model/merge.js';
import { followIncome, refresh } from './model/detect.js';
import { mountSheet, showSheet, hideSheet, isSheetOpen } from './ui/sheet.js';
import { installPull } from './ui/pull.js';
import { drawAt, initPlace } from './ui/place.js';
import { initUpdate, updateFirst, checkVersion, reloadTo, reloadNow, pendingBuild, takeRefreshFlag, reachedAttempt } from './update.js';
import { QUOTA } from './model/feed.js';
import { toast } from './ui/toast.js';
import './ui/ticker.js';
import './ui/split.js';
import './ui/charts.js';

import { syncStatus } from './views/bank-age.js';
import { render as boardView, actions as boardActions } from './views/board.js';
import { render as scoresheetView, actions as scoresheetActions } from './views/scoresheet.js';
import { render as materialView, actions as materialActions } from './views/material.js';
import { render as investmentsView } from './views/investments.js';
import { render as bookView, actions as bookActions } from './views/book.js';
import { render as analysisView, actions as analysisActions } from './views/analysis.js';
import { render as flowsView, actions as flowsActions } from './views/flows.js';
import { render as settingsView, actions as settingsActions } from './views/settings.js';
import { render as connectView, actions as connectActions } from './views/connect.js';

import { render as moveSheet, actions as moveActions, keepsMove, label as moveLabel } from './views/sheet-move.js';
import { render as planSheet, actions as planActions, label as planLabel } from './views/sheet-plan.js';
import { render as sweepSheet, actions as sweepActions, label as sweepLabel } from './views/sheet-sweep.js';
import { render as txSheet, actions as txActions, label as txLabel } from './views/sheet-tx.js';
import { render as daySheet, actions as dayActions, label as dayLabel } from './views/sheet-day.js';
import { render as accountSheet, actions as accountActions, label as accountLabelText } from './views/sheet-account.js';
import { render as recurringSheet, actions as recurringActions, label as recurringLabel } from './views/sheet-recurring.js';
import { render as streamSheet, actions as streamActions, label as streamLabel } from './views/sheet-stream.js';
import { render as habitSheet, actions as habitActions, label as habitLabel } from './views/sheet-habit.js';
import { render as inletSheet, actions as inletActions, label as inletLabel } from './views/sheet-inlet.js';
import { actions as inflowsActions } from './views/inflows.js';
import { actions as flowplanActions } from './views/flowplan.js';
import { render as stockSheet, actions as stockActions, label as stockLabel } from './views/sheet-stock.js';
import { render as worthSheet, actions as worthActions, label as worthLabel } from './views/sheet-worth.js';
import { render as wordsSheet, label as wordsLabel } from './views/sheet-words.js';
import { phrase, say as sayWords, wordsMode, wordsOf } from './model/words.js';

const VIEWS = {
  board: { title: 'Board', render: boardView },
  scoresheet: { title: 'Scoresheet', render: scoresheetView },
  material: { title: 'Material', render: materialView },
  // the Material cell's second face: the investments on a page of their own
  investments: { title: 'Investments', render: investmentsView },
  book: { title: 'Book', render: bookView },
  analysis: { title: 'Analysis', render: analysisView },
  // the Analysis cell's first face: money in and out (Imbalances / Cash flow); #/analysis opens the second face
  flows: { title: 'Imbalances', render: flowsView },
  settings: { title: 'Settings', render: settingsView },
  connect: { title: 'Link your bank', render: connectView },
};

const NAV = ['board', 'scoresheet', 'material', 'book', 'analysis'];

/**
 * Where a cell of the navigation leads, and the screens it is current on: the Analysis cell opens its first face,
 * money in and out (#/flows), and is current on both faces; old links to #/analysis still open today's Analysis.
 */
const CELL_HREF = { analysis: '#/flows' };
const CELL_FACES = { analysis: ['analysis', 'flows'], material: ['material', 'investments'] };

/** What a cell is called: its page's title, but the Analysis cell opens on the expenses and says so. */
function cellTitle(id, words) {
  return id === 'analysis' ? phrase('nav.analysis', words) : pageTitle(id, words);
}

function cellHref(id) {
  return CELL_HREF[id] || '#/' + id;
}

function cellCurrent(id, viewId) {
  return (CELL_FACES[id] || [id]).includes(viewId);
}

const SHEETS = {
  move: { render: moveSheet, label: moveLabel },
  plan: { render: planSheet, label: planLabel },
  sweep: { render: sweepSheet, label: sweepLabel },
  tx: { render: txSheet, label: txLabel },
  day: { render: daySheet, label: dayLabel },
  account: { render: accountSheet, label: accountLabelText },
  recurring: { render: recurringSheet, label: recurringLabel },
  stream: { render: streamSheet, label: streamLabel },
  habit: { render: habitSheet, label: habitLabel },
  inlet: { render: inletSheet, label: inletLabel },
  stock: { render: stockSheet, label: stockLabel },
  worth: { render: worthSheet, label: worthLabel },
  words: { render: wordsSheet, label: wordsLabel },
};

/**
 * The subject each screen and each sheet belongs to, for the colour of its section bars (css/blocks.css): what you have
 * (worth), what you spend (spend), bills, pay and income (plan), how it is going (read), the app itself (ref). A section
 * about another subject than its screen's carries a data-area of its own.
 */
const VIEW_AREAS = { board: 'worth', scoresheet: 'spend', material: 'worth', investments: 'worth', book: 'plan', flows: 'plan', analysis: 'read', settings: 'ref', connect: 'ref' };
const SHEET_AREAS = { move: 'spend', plan: 'spend', sweep: 'spend', tx: 'spend', day: 'spend', habit: 'spend', account: 'worth', stock: 'worth', worth: 'worth', recurring: 'plan', stream: 'plan', inlet: 'plan', words: 'ref' };

const NOTE_MEMORY_DAYS = 14;
const WIDE = '(min-width: 900px)';
/** How often an open, visible page runs a sharing round by itself. */
const SHARE_EVERY_MS = 60000;

let els = null;
let scheduled = false;
let savedDocBeforeDemo = null;
/** ?words= forces the words of the interface for this visit; null follows the record (settings.words). */
let wordsForced = null;

/** The words the interface speaks now: those the address forces, else the record's (model/words.js). */
function currentWords() {
  return wordsForced || wordsOf(store.state);
}

/** A page's title in the words of the interface (Board / Overview …); Settings and the first run keep theirs. */
function pageTitle(id, words) {
  return Object.hasOwn(VIEWS, id) && phrase('page.' + id, words) ? phrase('page.' + id, words) : VIEWS[id].title;
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  const search = new URLSearchParams(location.search);
  const forcedWords = search.get('words');
  if (forcedWords === 'chess' || forcedWords === 'finance') wordsForced = wordsMode(forcedWords);
  const pretend = search.get('now');
  if (pretend) {
    const t = Date.parse(pretend);
    if (Number.isFinite(t)) setNow(t);
  }

  const root = document.getElementById('app');
  root.innerHTML = '<div class="page" id="page"><div id="banner"></div><div id="mast"></div><main id="view" tabindex="-1"></main><div id="foot"></div></div><div id="tabs"></div><div id="sheet-host"></div>';
  els = {
    page: root.querySelector('#page'),
    banner: root.querySelector('#banner'),
    mast: root.querySelector('#mast'),
    view: root.querySelector('#view'),
    foot: root.querySelector('#foot'),
    tabs: root.querySelector('#tabs'),
    sheetHost: root.querySelector('#sheet-host'),
  };
  mountSheet(els.sheetHost);
  els.sheetHost.addEventListener('sheet-dismiss', (ev) => { ev.preventDefault(); closeSheet(); });

  await initStorage({ ns: search.get('ns') || '' });
  let doc = await loadDoc();
  if (doc && checkDoc(doc)) doc = null;
  const record = doc ? migrate(doc) : defaultState(nowMs());
  // the corrections this record already holds travel from its first round, stamped 0, before the owner changes anything
  // (3.8); the copy is saved with the next change
  seedCorrections(record);
  // so does the daily game (3.9): its settings that differ from the defaults, every day record, segment and transfer the
  // owner recorded, stamped 0 (the weeks detected from the bank stay with this device)
  seedGame(record);
  // and the decisions on money in and out (3.11): verdicts (a cut with today as its day), lines taken out of the Book,
  // targets, lines added by hand and the first day on record, stamped 0, and the record is brought to them
  openFlows(record, nowMs());
  // and what the owner typed in that no bank can see (model/things.js), each at the time its figure was entered
  seedThings(record);
  store.load(record);
  if (!search.get('theme')) applyTheme(store.state.settings.theme);
  await initSync();
  // an Undo makes what it put back the newest, so that the other devices take the Undo and do not bring the change back
  store.onRestore((before, after) => { restampByHand(before, after, nowMs()); restampCorrections(before, after); restampGame(before, after); restampFlows(before, after, nowMs()); restampThings(before, after); restampEarning(before, after); restampSpending(before, after); restampCarried(before, after, nowMs()); });
  // whatever a change (or an Undo) touched that the matching of reported payments reads (the pending switch, an account
  // left out or retyped, the rollover hour, a row reclassified, paired or claimed, an answer), the payments follow in the
  // same update (3.7); the rebuild changes nothing when its inputs did not change. When the bank rows reported payments
  // claim changed, a payer's stream is decided again in the same update (accrual off, or back on)
  // and whatever the owner changed of the daily game is stamped in its copy, so that it travels (3.9), as is whatever they
  // changed of the equipment, loans and other things they typed in, on whichever screen (model/things.js)
  store.onUpdate((s) => { followIncome(s, nowMs()); noteGame(s, nowMs()); noteThings(s, nowMs()); });
  await initShare(location, deviceId());
  // the nightly wrap (3.10): this device's wrap file follows the record; its subscription is checked at each open
  initWrap();
  // the glance (3.12): this device's glance file follows the record while glance/on.json is in the private repository
  initGlance();
  // the brief (3.13): the same, while brief/on.json is there
  initBrief();

  registerActions({ ...appActions, ...boardActions, ...scoresheetActions, ...materialActions, ...bookActions, ...analysisActions, ...flowsActions,
    ...settingsActions, ...connectActions, ...moveActions, ...planActions, ...sweepActions, ...txActions, ...dayActions,
    ...accountActions, ...recurringActions, ...streamActions, ...habitActions, ...inletActions, ...stockActions, ...worthActions, ...inflowsActions, ...flowplanActions });
  bindActions(root);
  setServices({ toast, rerender: schedule });

  const demo = search.get('demo');
  if (demo === '1' || demo === 'thin' || demo === 'stocks') enterDemo(demo === '1' ? 'full' : demo);
  store.setUi({ seen: store.state.meta.lastSeen });

  startRouter();
  initPlace();
  onRoute(schedule);
  // a hand-kept account's field errors belong to the sheet they were made on: they go whenever a sheet opens or closes
  onRoute(() => { if (store.ui.accountErrors || store.ui.stockErrors) store.setUi({ accountErrors: null, stockErrors: null }); });
  // Settings reads the night key as it opens, so that a tap on Turn on subscribes with no wait (3.10)
  onRoute(() => { if (currentRoute().view === 'settings') readWrapFiles(30000).catch(() => {}); });
  store.subscribe(schedule);
  if (typeof matchMedia === 'function') matchMedia(WIDE).addEventListener('change', schedule);
  setInterval(schedule, 30000);
  // a window left open all day is never hidden and shown again: it asks for the other devices' changes by itself
  setInterval(() => { if (document.visibilityState === 'visible') autoShare(); }, SHARE_EVERY_MS);
  document.addEventListener('visibilitychange', () => { onVisibility().catch(() => {}); });
  window.addEventListener('pagehide', rememberSeen);

  render();
  autoSync();
  autoShare();
  autoInbox();
  autoIncome();
  autoWrap();
  autoGlance();
  autoBrief();
  registerWorker();
  initUpdate({ isBusy, isInUse, save: saveNow, poke: schedule });
  // in a browser tab no touch listener is added at all: the page scrolls and bounces exactly as before
  if (standalone()) installPull({ enabled: () => !isSheetOpen() && !currentRoute().sheet, onRefresh: async () => (await refreshAndSay()).short });
  document.addEventListener('keydown', onRefreshKey);
  // a refresh that reloaded the page for a newer version goes on here with the bank and the other devices
  if (takeRefreshFlag()) refreshAndSay({ afterReload: true });
}

/** The installed app (Home Screen, Dock): no address bar, no reload button, no browser pull-to-refresh. */
function standalone() {
  if (new URLSearchParams(location.search).get('standalone') === '1') return true;
  if (typeof navigator !== 'undefined' && navigator.standalone === true) return true;
  return typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches;
}

/** Command-R / Ctrl-R in the installed app runs the app's refresh; in a browser tab the browser's reload is left alone. */
function onRefreshKey(ev) {
  if (ev.shiftKey || ev.altKey || !(ev.metaKey || ev.ctrlKey) || String(ev.key).toLowerCase() !== 'r' || !standalone()) return;
  ev.preventDefault();
  refreshAndSay();
}

/** The record as it stands is stored nowhere: its last save failed, or this window cannot store anything. */
function isUnsaved() {
  const { readonly, error, mode } = store.status;
  return !readonly && (!!error || mode === 'memory');
}

/** Save the record before a reload; it throws when that did not go through. */
async function saveNow() {
  store.mirror();
  await store.flush();
  if (isUnsaved()) throw new Error('not saved');
}

/** A reload would lose the record's last change or end the sample game, which is never saved, or cut short what is in flight. */
function isBusy() {
  return store.status.readonly || isUnsaved() || !!refreshing || syncInfo().busy || shareInfo().busy || inboxInfo().busy || incomeInfo().busy;
}

/** The page holds what a reload would lose: an open sheet, a field the owner is in, a purchase not recorded yet, a key shown once. */
function isInUse() {
  if (isSheetOpen() || currentRoute().sheet || madeKey()) return true;
  const now = nowMs();
  if (keepsMove(store.ui, now, gameDay(now, store.state.settings.rolloverHour))) return true;
  const a = document.activeElement;
  return !!a && a !== document.body && a.matches('input, textarea, select, [contenteditable], [contenteditable] *');
}

/** Make the page and the next load's bootstrap agree with the theme saved in the record. */
function applyTheme(choice) {
  const root = document.documentElement;
  if (choice === 'paper') root.setAttribute('data-theme', 'light');
  else if (choice === 'night') root.setAttribute('data-theme', 'dark');
  else root.removeAttribute('data-theme');
  try {
    if (choice === 'paper' || choice === 'night') localStorage.setItem('networth.theme', choice);
    else localStorage.removeItem('networth.theme');
  } catch { /* storage may be unavailable; the attribute is enough for this visit */ }
}

function registerWorker() {
  if (!('serviceWorker' in navigator) || location.protocol !== 'https:') return;
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

async function onVisibility() {
  if (document.visibilityState === 'hidden') {
    rememberSeen();
    return;
  }
  const seen = store.state.meta.lastSeen;
  if (seen && nowMs() - seen.at > 10 * 60 * 1000) store.setUi({ seen });
  schedule();
  // a newer version is loaded before anything is read: the new page then does the reading, and this one only where it stays
  await updateFirst();
  if (document.visibilityState === 'hidden') return;
  autoSync();
  autoShare();
  autoInbox();
  autoIncome();
  autoWrap();
  autoGlance();
  autoBrief();
}

/** Remember where the hero number stood, for "since you last looked". */
function rememberSeen() {
  const state = store.state;
  if (!state || (state.meta.origin !== 'bank' && !store.status.readonly) || !state.accounts.length) return;
  try {
    const live = makeDerived(state, nowMs()).position.live;
    if (Number.isFinite(live)) store.update((s) => { s.meta.lastSeen = { at: nowMs(), cents: Math.round(live) }; }, { silent: true });
  } catch { /* never block leaving the page */ }
}

/* ------------------------------------------------------------------ demo */

/** A document a few days after linking: too little history for a match, a salary or a Book. */
function thinDemoState(now) {
  const state = defaultState(now);
  state.meta.origin = 'demo';
  mergeFeed(state, demoFeed(now, { days: 9 }), now);
  refresh(state, now);
  return state;
}

function enterDemo(kind = 'full') {
  if (store.status.readonly) return;
  savedDocBeforeDemo = store.state;
  const sample = kind === 'thin' ? thinDemoState(nowMs()) : buildDemoState(nowMs(), { moneyIn: true });
  if (kind === 'stocks') addDemoBrokerage(sample, nowMs());
  // the sample game speaks the words the owner chose (a change made inside it is kept nowhere, like the rest of it)
  sample.settings.words = wordsOf(savedDocBeforeDemo);
  sample.settings.wordsAt = 0;
  store.load(sample, { readonly: true });
  store.setUi({ seen: store.state.meta.lastSeen });
}

function leaveDemo() {
  if (!store.status.readonly) return;
  store.load(savedDocBeforeDemo || defaultState(nowMs()));
  savedDocBeforeDemo = null;
  store.setUi({ seen: store.state.meta.lastSeen });
}

/* --------------------------------------------------------------- actions */

const appActions = {
  'app.move': () => openSheet('move'),
  'app.cover': () => store.update((s) => { s.settings.cover = !s.settings.cover; }),
  'app.refresh': () => { refreshAndSay(); },
  'app.reload': () => { reloadNow(); },
  'app.demo': () => { enterDemo(); navigate('#/board'); },
  'app.leave-demo': () => { leaveDemo(); navigate('#/connect', { replace: true }); },
  'app.undo': () => { const label = store.undo(); if (label) toast('Undone: ' + String(label).replace(/[.]+$/, '') + '.'); },
  'app.sheet': ({ data }) => {
    const { sheet, ...rest } = data;
    const params = {};
    for (const k in rest) if (k !== 'action') params[k] = rest[k];
    if (sheet) openSheet(sheet, params);
  },
  'app.sheet-close': () => closeSheet(),
  'app.go': ({ data }) => { if (data.to) navigate(data.to); },
};

/* --------------------------------------------------------------- refresh */

let refreshing = null;

/**
 * The refresh, one function for every control (the top bar, Settings, the sync mark, the pull, Command-R):
 * (a) a newer version is loaded first (the page reloads and comes back here with `updated`); (b) the bank is
 * read through the manual path, within its 15-minute minimum and the day's budget; (c) a sharing round and
 * an inbox reading and a reading of income/, when sharing is on. Then one toast. Two controls at once share one run.
 * @returns {Promise<{ line: string, short: string }>}
 */
function refreshAndSay(opts = {}) {
  if (!refreshing) {
    refreshing = runRefresh(opts).finally(() => { refreshing = null; });
    refreshing.then((r) => { if (r && r.line) toast(r.line); }, () => {});
  }
  return refreshing;
}

async function runRefresh({ afterReload = false } = {}) {
  // after the reload the page says it is updated only when the reload brought the new build; if it brought the
  // old page back, the version is not asked again (the loop guard) and the "Reload" line stays offered
  let version = afterReload && reachedAttempt() ? 'updated' : 'unknown';
  if (!afterReload) {
    const v = await checkVersion();
    version = v.status;
    // the page goes away here and the refresh goes on after the reload; where it stays, or would lose something, it goes on
    if (v.status === 'newer' && !store.status.readonly && !isUnsaved() && !isInUse()) await reloadTo(v.build, { afterwards: true });
  }
  const lead = version === 'updated' ? 'Networth is updated to its newest version.' : '';
  const say = (line, short) => ({ line: (lead ? lead + (line ? ' ' + line : '') : line), short });
  const at = fmtTime(nowMs());
  if (store.status.readonly) {
    if (lead) return say('', 'Updated \u00b7 ' + at);
    const words = currentWords();
    return say(sayWords(version === 'same' ? 'app.sample.newest' : 'app.sample.checked', words, { at }), sayWords('app.sample.short', words, { at }));
  }
  let bank;
  if (!syncInfo().linked) bank = say('Checked at ' + at + '; no bank is linked on this device.', 'Checked \u00b7 ' + at);
  else bank = await readBank();
  const sh = shareInfo();
  if (sh.available && sh.on) {
    autoInbox();
    // the income another app reported is read in every refresh too (3.7)
    await Promise.race([Promise.all([shareNow().catch(() => {}), autoIncome()]), new Promise((r) => { setTimeout(r, 8000); })]);
  }
  return bank;

  async function readBank() {
    const res = await syncNow({ manual: true });
    const info = syncInfo();
    const now = nowMs();
    const t = fmtTime(now);
    if (res.skipped) {
      if (res.code === 'quota' && info.waitMs > 0) {
        return say('The day\u2019s ' + QUOTA.perDay + ' readings are used; the next opens at ' + fmtTime(now + info.waitMs) + '.', 'Next reading ' + fmtTime(now + info.waitMs));
      }
      if (res.code === 'cooldown' && info.waitMs > 0) {
        const reqs = (store.state.sync.requests || []).filter(Number.isFinite);
        const last = reqs.length ? Math.max(...reqs) : info.lastOk;
        const lastAt = Number.isFinite(last) ? last : now;
        return say('Up to date. The bank was read at ' + fmtTime(lastAt) + '; the next reading opens at ' + fmtTime(now + info.waitMs) + '.', 'Up to date \u00b7 ' + fmtTime(lastAt));
      }
      return say('Checked at ' + t + '.', 'Checked \u00b7 ' + t);
    }
    if (!res.ok) return say(res.message ? String(res.message).replace(/\.?$/, '') + ' (' + t + ').' : 'The bank could not be read at ' + t + '.', 'Not read \u00b7 ' + t);
    const n = res.added || 0;
    return say('Read the bank at ' + t + ': ' + (n ? n + (n === 1 ? ' new transaction.' : ' new transactions.') : 'nothing new.'), (n ? n + ' new' : 'Up to date') + ' \u00b7 ' + t);
  }
}

/* ---------------------------------------------------------------- render */

function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(() => { scheduled = false; render(); });
}

function buildContext() {
  const state = store.state;
  const now = nowMs();
  // the words of this render: the record's choice (Settings → Appearance), unless the address forces them
  const words = currentWords();
  return {
    state,
    ui: store.ui,
    now,
    words,
    /** true when the address (?words=) sets the words for this visit, whatever the record holds */
    wordsForced: !!wordsForced,
    today: gameDay(now, state.settings.rolloverHour),
    route: currentRoute(),
    d: makeDerived(state, now, { words }),
    demo: store.status.readonly,
    sync: syncInfo(),
    share: shareInfo(),
    inbox: inboxInfo(),
    income: incomeInfo(),
    wrap: wrapInfo(),
    wide: typeof matchMedia === 'function' ? matchMedia(WIDE).matches : true,
  };
}

function render() {
  if (!els || !store.state) return;
  const ctx = buildContext();
  setContext(ctx);
  // the words on the root element, for the few styles that differ by words (a skipped purchase struck through)
  if (document.documentElement.getAttribute('data-words') !== ctx.words) document.documentElement.setAttribute('data-words', ctx.words);

  const ready = ctx.demo || (ctx.state.meta.origin === 'bank' && ctx.state.accounts.length > 0);
  const viewId = ready ? (VIEWS[ctx.route.view] ? ctx.route.view : 'board') : 'connect';
  const view = VIEWS[viewId];
  const framed = viewId !== 'connect';
  // another page opens at its top, Back returns to where the owner was, a redraw moves nothing (ui/place.js)
  drawAt({ key: entryKey(), page: [viewId, ...(ctx.route.segs || [])].join('/'), address: buildHash({ ...ctx.route, sheet: null }) }, () => draw(ctx, { ready, viewId, view, framed }));
}

function draw(ctx, { ready, viewId, view, framed }) {
  els.page.setAttribute('data-view', viewId);
  els.page.setAttribute('data-area', VIEW_AREAS[viewId] || 'ref');
  for (const el of [els.page, els.sheetHost]) {
    if (ctx.state.settings.cover) el.setAttribute('data-cover', '');
    else el.removeAttribute('data-cover');
  }

  morph(els.banner, html`${updateLine()}${framed ? banner(ctx, viewId) : unsavedBanner()}`);
  morph(els.mast, framed ? masthead(ctx, viewId) : '');
  const redrawn = viewChanged(ctx, viewId);
  if (redrawn) morph(els.view, guarded(() => view.render(ctx), pageTitle(viewId, ctx.words)));
  morph(els.foot, framed ? footer(ctx) : '');
  morph(els.tabs, framed ? tabbar(viewId, ctx.words) : '');

  const sheet = ctx.route.sheet && SHEETS[ctx.route.sheet.name];
  if (sheet) {
    els.sheetHost.setAttribute('data-area', SHEET_AREAS[ctx.route.sheet.name] || 'ref');
    const label = typeof sheet.label === 'function' ? sheet.label(ctx, ctx.route.sheet.params) : sheet.label;
    showSheet(guarded(() => sheet.render(ctx, ctx.route.sheet.params), label), { label });
  } else {
    hideSheet();
    if (ctx.route.sheet) closeSheet();
  }

  document.title = viewId === 'board' ? 'Networth' : 'Networth — ' + pageTitle(viewId, ctx.words);
  if (viewId === 'board' && redrawn) rememberNotes(ctx);
  // an address that names no screen shows the Board, and the address bar says so (after this render, not inside it)
  if (ready && !VIEWS[ctx.route.view]) queueMicrotask(() => navigate('#/board', { replace: true }));
}

/*
 * Skipping a screen whose output cannot have changed. A screen is drawn from the record, the
 * route without its sheet, the screen-level UI state, the game day, the width, the sync and save
 * status, and (through the live position) the clock. Typing in a sheet changes only sheet state
 * (SHEET_UI) and the 30-second tick changes only the clock, so both leave the key as it was and
 * the screen underneath is not redrawn. The live figure is compared to the cent it has reached
 * (R5), which is all a static label prints of it; the ticking hero animates itself. Settings and
 * the first-run screen are cheap and print times of day, so they are always redrawn.
 */
const SHEET_UI = new Set(['move', 'adjourn', 'txError', 'accountErrors', 'stockErrors']);
const ALWAYS_DRAWN = new Set(['settings', 'connect']);
let lastView = null;

function viewChanged(ctx, viewId) {
  const ui = {};
  for (const k of Object.keys(ctx.ui)) if (!SHEET_UI.has(k)) ui[k] = ctx.ui[k];
  const sync = { ...ctx.sync, waitMs: Math.ceil((ctx.sync && ctx.sync.waitMs || 0) / 60000) };
  const key = JSON.stringify([viewId, ctx.route.view, ctx.route.segs || [], ctx.route.params || {}, ui, ctx.today, ctx.wide,
    ctx.demo, !!ctx.state.settings.cover, ctx.words, sync, store.status]);
  if (ALWAYS_DRAWN.has(viewId)) { lastView = null; return true; }
  let cent = null;
  try { cent = Math.floor(ctx.d.position.live); } catch { cent = null; }
  const prev = lastView;
  if (prev && prev.state === ctx.state && prev.rev === store.rev && prev.key === key && prev.cent === cent) return false;
  lastView = { state: ctx.state, rev: store.rev, key, cent };
  return true;
}

/** A view that throws shows its error in place instead of blanking the app. */
function guarded(draw, title) {
  try {
    return draw();
  } catch (err) {
    console.error('[view] ' + title + ' failed to render', err);
    return html`<section class="shell-error" role="alert">
      <p class="lab"><b>${title}</b> could not be drawn</p>
      <p class="cap">${String(err && err.message ? err.message : err)}</p>
      <p><a class="btn-link" href="#/settings">Settings</a></p>
    </section>`;
  }
}

/** Record which coach's notes were shown (first day only) so they do not repeat for two weeks. */
function rememberNotes(ctx) {
  let notes;
  try { notes = [...ctx.d.accountNotes, ...ctx.d.notes]; } catch { return; }
  const seen = ctx.state.meta.notesSeen;
  const fresh = notes.filter((n) => n && n.key && !seen[n.key]);
  const cutoff = addDays(ctx.today, -NOTE_MEMORY_DAYS);
  const stale = Object.keys(seen).filter((k) => seen[k] < cutoff);
  if (!fresh.length && !stale.length) return;
  store.update((s) => {
    for (const k of stale) delete s.meta.notesSeen[k];
    for (const n of fresh) s.meta.notesSeen[n.key] = ctx.today;
  }, { silent: true });
}

/* ----------------------------------------------------------------- frame */

function timePhrase(ms) {
  const h = new Date(ms).getHours();
  const part = h < 5 ? 'at night' : h < 12 ? 'in the morning' : h < 17 ? 'in the afternoon' : h < 21 ? 'in the evening' : 'at night';
  return fmtTime(ms).replace(/ [AP]M$/, '') + ' ' + part;
}

function roundLine(ctx) {
  if (!ctx.state.meta.matchStart) return '';
  return sayWords('app.round', ctx.words, { d: parts(ctx.today).d, days: daysInMonth(monthOf(ctx.today)) });
}

function syncMark(ctx) {
  const st = syncStatus(ctx);
  const inner = html`<i class="sync-mark"></i><span class="sync-text"><b>${st.lead}</b>${st.rest}</span>`;
  if (st.state === 'reconnect') return html`<a class="sync" data-state="reconnect" href="#/settings">${inner}</a>`;
  if (st.state === 'sample' || st.state === 'syncing') return html`<p class="sync" data-state="${st.state}">${inner}</p>`;
  return html`<button class="sync" type="button" data-state="${st.state}" ${st.behind ? html`data-behind` : ''} data-action="app.refresh" title="Check the bank now">${inner}</button>`;
}

/** A save that did not go through is said on every screen, and goes away when a later save succeeds. */
function unsavedBanner() {
  const status = store.status;
  if (!isUnsaved()) return '';
  const reason = String(status.error || 'this window cannot store anything').replace(/\.+$/, '');
  const last = status.savedAt ? html` The last save that went through was at ${fmtTime(status.savedAt)}.` : '';
  return html`<div class="shell-banner is-unsaved" role="alert">
    <span class="lab"><b class="spot">Not saved</b><i class="sep"></i>${reason.charAt(0).toLowerCase() + reason.slice(1)}.${last} Save a copy from Settings.</span>
    <a class="btn-link" href="#/settings">Settings</a>
  </div>`;
}

/** A newer version is deployed but was not loaded (the app was busy, or a reload brought the old page back). Not offered while it would cost an unsaved change. */
function updateLine() {
  if (!pendingBuild() || isUnsaved()) return '';
  return html`<div class="shell-banner" role="status">
    <span class="lab"><b>A newer version of Networth</b><i class="sep"></i>ready to load</span>
    <button class="btn-link" type="button" data-action="app.reload">Reload</button>
  </div>`;
}

/** One thing typed on two devices waits for the owner's word on Material (views/material.js); the other pages say so. */
function twiceLine(ctx, viewId) {
  if (viewId === 'material' || !asideThings(ctx.state).length) return '';
  return html`<div class="shell-banner" role="status">
    <span class="lab"><b>${phrase('things.twice.head', ctx.words)}</b><i class="sep"></i>typed on two devices, counted once for now</span>
    <a class="btn-link" href="#/material">Look</a>
  </div>`;
}

function banner(ctx, viewId) {
  if (!ctx.demo) return html`${unsavedBanner()}${twiceLine(ctx, viewId)}`;
  return html`<div class="shell-banner" role="note">
    <span class="lab"><b>${phrase('app.sample', ctx.words)}</b><i class="sep"></i>invented figures<i class="sep"></i>nothing is saved</span>
    <button class="btn-link" type="button" data-action="app.leave-demo">Link your bank</button>
  </div>`;
}

function masthead(ctx, viewId) {
  const rounds = roundLine(ctx);
  const covered = ctx.state.settings.cover;
  const coverButton = html`<button class="btn-link" type="button" data-action="app.cover" aria-pressed="${covered ? 'true' : 'false'}">${covered ? 'Uncover' : 'Cover'}</button>`;
  const refreshButton = html`<button class="btn-link" type="button" data-action="app.refresh" title="Load a newer version, read the bank and share">Refresh</button>`;
  return html`<header class="mast">
    <div class="mast-top">
      <p class="mast-ear mast-ear-l">
        <span class="lab"><b><span class="only-wide">${fmtDate(ctx.today, 'long')}</span><span class="only-narrow">${fmtDate(ctx.today, 'dowshort')} · ${fmtTime(ctx.now)}</span></b></span>
        <span class="cap only-wide">${timePhrase(ctx.now)}</span>
        <span class="lab only-narrow">${rounds}</span>
      </p>
      <div class="mast-plate">
        <a class="wordmark" href="#/board" aria-label="${phrase('app.wordmark', ctx.words)}">Networth</a>
        <span class="lab mast-sub">${fmtMonth(monthOf(ctx.today))}${rounds ? html`<i class="sep"></i><b>${rounds}</b>` : ''}</span>
      </div>
      <div class="rule-double mast-rule" aria-hidden="true"></div>
      <div class="mast-ear mast-ear-r">
        ${syncMark(ctx)}
        <span class="cap only-wide">Italic figures marked ≈ are computed.</span>
        <span class="mast-ear-tools only-narrow">${refreshButton}${coverButton}<a class="btn-link" href="#/settings" ${viewId === 'settings' ? html`aria-current="page"` : ''}>Settings</a></span>
      </div>
    </div>
    <div class="mast-nav">
      <nav class="mast-links" aria-label="Sections">
        ${NAV.map((id) => html`<a href="${cellHref(id)}" ${cellCurrent(id, viewId) ? html`aria-current="page"` : ''}>${cellTitle(id, ctx.words)}</a>`)}
        <a href="#/settings" ${viewId === 'settings' ? html`aria-current="page"` : ''}>Settings</a>
      </nav>
      <div class="mast-tools">
        ${refreshButton}
        ${coverButton}
        <button class="btn btn-solid btn-s" type="button" data-action="app.move"><span class="plus">+</span> ${phrase('app.move', ctx.words)}</button>
      </div>
    </div>
  </header>`;
}

/** A tab's label; a label of more than one word (Balance sheet) sets each word apart, so it can take a line each. */
function tabLabel(text) {
  const parts = String(text).split(' ');
  return parts.length > 1 ? parts.map((part, i) => html`${i ? ' ' : ''}<span class="tabbar-word">${part}</span>`) : text;
}

function tabbar(viewId, words) {
  const link = (id) => html`<a href="${cellHref(id)}" ${cellCurrent(id, viewId) ? html`aria-current="page"` : ''}>${tabLabel(cellTitle(id, words))}</a>`;
  return html`<nav class="tabbar" aria-label="Sections">
    ${link('board')}${link('scoresheet')}
    <button class="tabbar-move" type="button" data-action="app.move"><span class="plus">+</span> ${phrase('app.move', words)}</button>
    ${link('material')}${link('book')}${link('analysis')}
  </nav>`;
}

function footer(ctx) {
  return html`<footer class="colophon">
    <p>${phrase(ctx.share.on && !ctx.demo ? 'app.footer.shared' : 'app.footer.device', ctx.words)} It asks your bank feed for
      read-only updates and nothing else. Roman figures come from the bank; italic figures marked ≈ are estimates and are never presented as verified.${ctx.demo ? phrase('app.footer.sample', ctx.words) : ''}</p>
  </footer>`;
}

boot().catch((err) => {
  console.error('[boot] failed', err);
  const root = document.getElementById('app');
  if (root) root.textContent = 'Networth could not start: ' + (err && err.message ? err.message : err);
});
