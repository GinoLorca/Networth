// node tests/helpers/worthview-board.mjs
// The views of net worth on the Board, run under node through the store and the views' own actions, in a process of its
// own (the views import the store); prints what each left on the screen as JSON. Every figure is the sample's.
const noop = () => {};
const el = () => ({ setAttribute: noop, getAttribute: () => null, addEventListener: noop, removeEventListener: noop, appendChild: noop,
  classList: { add: noop, remove: noop, toggle: noop, contains: () => false }, style: {}, dataset: {} });
globalThis.BroadcastChannel = undefined;
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }), location: { hash: '#/board', search: '' } };
globalThis.location = globalThis.window.location;
globalThis.history = { state: null, length: 1, pushState: noop, replaceState: noop, back: noop };
globalThis.document = { addEventListener: noop, removeEventListener: noop, documentElement: el(), body: el(), createElement: el,
  querySelector: () => null, querySelectorAll: () => [], visibilityState: 'visible', getElementById: () => null };
globalThis.addEventListener = noop;
globalThis.localStorage = { getItem: () => null, setItem: noop, removeItem: noop };

const js = new URL('../../js/', import.meta.url);
const dates = await import(new URL('model/dates.js', js));
const now = new Date(2026, 5, 18, 14, 30).getTime();
dates.setNow(now);
const { buildDemoState, addDemoBrokerage } = await import(new URL('model/demo.js', js));
const { makeDerived } = await import(new URL('derive.js', js));
const { store } = await import(new URL('store.js', js));
const runtime = await import(new URL('runtime.js', js));
const board = await import(new URL('views/board.js', js));
const sheet = await import(new URL('views/sheet-worth.js', js));
const material = await import(new URL('views/material.js', js));
runtime.setServices({ toast: noop, rerender: noop });

const state = buildDemoState(now);
addDemoBrokerage(state, now);
state.meta.origin = 'bank';
store.load(state, { readonly: true });

function ctxNow(words, wide) {
  const ctx = {
    state: store.state, ui: store.ui, now, words, today: dates.gameDay(now, store.state.settings.rolloverHour),
    route: { view: 'board', segs: [], params: {}, sheet: null }, d: makeDerived(store.state, now, { words }), demo: false,
    sync: { state: 'off' }, share: {}, inbox: {}, income: {}, wrap: {}, wide,
  };
  runtime.setContext(ctx);
  return ctx;
}

/** Everything outside the first and the figures' section, to show that a view leaves the rest of the page alone. */
const rest = (page) => page.replace(/<section class="[^"]*hero[^"]*" aria-labelledby="b-nw">[\s\S]*?<\/section>/, '')
  .replace(/<section class="[^"]*" aria-labelledby="b-material"[^>]*>[\s\S]*?<\/section>/, '').replace(/<section class="[^"]*" aria-labelledby="b-figs"[^>]*>[\s\S]*?<\/section>/, '');

function look(words = 'chess', wide = false) {
  const ctx = ctxNow(words, wide);
  const page = String(board.render(ctx));
  const ticker = /<nw-ticker[^>]*>/.exec(page)[0];
  const chart = JSON.parse(/<nw-chart data-island kind="worth" data="([^"]*)"/.exec(page)[1].replace(/&quot;/g, '"').replace(/&#34;/g, '"'));
  const line = /<div class="board-viewline[\s\S]*?<\/div>/.exec(page);
  return {
    value: Number(/ value="([^"]*)"/.exec(ticker)[1]), rate: Number(/ rate="([^"]*)"/.exec(ticker)[1]), label: / label="([^"]*)"/.exec(ticker)[1],
    pressed: [...page.matchAll(/data-view="(\w+)" aria-pressed="true"/g)].map((m) => m[1]),
    line: line ? line[0].replace(/<[^>]+>/g, '').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim() : null,
    lastPoint: chart.days[chart.days.length - 1], live: chart.live, points: chart.days.length,
    rest: rest(page), material: String(material.render({ ...ctx, route: { view: 'material', segs: [], params: {}, sheet: null } })),
    broken: /undefined|NaN|\[object/.test(page),
  };
}

const out = {};
try {
  const act = (mode) => board.actions['board.view']({ data: { view: mode } });
  const turn = (what, checked) => sheet.actions['worth.turn']({ el: { checked }, data: { what } });
  const open = (words = 'chess') => String(sheet.render(ctxNow(words, false)));
  out.ids = store.state.accounts.map((a) => ({ id: a.id, type: a.type, value: ctxNow('chess', false).d.valueOf(a) }));
  const p = ctxNow('chess', false).d.position;
  out.position = { live: p.live, cash: p.cash, cards: p.cards, investments: p.investments, slowAssets: p.slowAssets, loans: p.loans, provisional: p.provisional, provisionalIn: p.provisionalIn };
  out.first = look();
  act('now'); out.now = look(); out.nowKept = store.state.settings.worthView; out.nowFinance = look('finance', true);
  act('custom'); out.custom = look(); out.customKept = JSON.parse(JSON.stringify(store.state.settings.worthView));
  out.sheet = open(); out.sheetFinance = open('finance');
  turn('account:acc_demoequip', true); out.equipOn = look();
  turn('group:debt', true); out.debtOn = look();
  turn('accrued', true); out.allOn = look(); out.allOnSheet = open();
  for (const key of ['cash', 'investment', 'things', 'card', 'debt']) turn('group:' + key, false);
  turn('accrued', false); out.noneOn = look();
  sheet.actions['worth.all'](); out.reset = look();
  turn('group:cash', false); act('full'); out.back = look(); out.backKept = JSON.parse(JSON.stringify(store.state.settings.worthView));
  // an Undo of something else leaves the view as it is
  store.update((s) => { s.settings.byesPerMonth = 3; }, { undo: 'Byes changed' });
  act('now'); store.undo();
  out.afterUndo = { mode: store.state.settings.worthView.mode, byes: store.state.settings.byesPerMonth };
} catch (e) { out.error = e.stack; }
process.stdout.write(JSON.stringify(out), () => process.exit(0));
