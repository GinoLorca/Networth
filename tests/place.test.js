import test from 'node:test';
import assert from 'node:assert/strict';

/* Where a page stands in the window (js/ui/place.js) over the keys the router gives the visits (js/router.js): a small
   stand-in for the window, its history and its session storage, put in place before the modules load. */

const listeners = new Map();
const hear = (type, fn) => { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); };
const say = (type) => { for (const fn of [...(listeners.get(type) || [])]) fn({ type }); };

const entries = [{ hash: '#/board', state: null }];
let at = 0;
let frames = [];
const kept = new Map();
globalThis.location = { get hash() { return entries[at].hash; } };
globalThis.history = {
  scrollRestoration: 'auto',
  get state() { return entries[at].state; },
  get length() { return entries.length; },
  pushState(state, _title, hash) { entries.splice(at + 1); entries.push({ hash, state: structuredClone(state) }); at += 1; },
  replaceState(state, _title, hash) { entries[at] = { hash: hash === undefined ? entries[at].hash : hash, state: structuredClone(state) }; },
};
globalThis.sessionStorage = { getItem: (key) => (kept.has(key) ? kept.get(key) : null), setItem: (key, value) => { kept.set(key, value); } };
globalThis.window = {
  scrollY: 0,
  scrollTo({ top }) { this.scrollY = Math.min(top, tall); },
  addEventListener: hear,
  removeEventListener: (type, fn) => { if (listeners.has(type)) listeners.get(type).delete(fn); },
};
globalThis.document = { visibilityState: 'visible', addEventListener: hear };
globalThis.requestAnimationFrame = (fn) => { frames.push(fn); return frames.length; };
let tall = 5000; // how far the drawn page can be scrolled
const nextFrame = () => { const now = frames; frames = []; for (const fn of now) fn(); };

const router = await import('../js/router.js');
const place = await import('../js/ui/place.js');

const seen = [];
/** As app.js draws a page: the route's screen, the key of its visit and its address without the sheet. */
const render = (draw = () => {}) => {
  const route = router.currentRoute();
  place.drawAt({ key: router.entryKey(), page: [route.view, ...route.segs].join('/'), address: router.buildHash({ ...route, sheet: null }) },
    () => { seen.push(place.isReturning()); draw(); });
};
const back = () => { at -= 1; say('popstate'); render(); nextFrame(); };
const forward = () => { at += 1; say('popstate'); render(); nextFrame(); };
const open = (hash, opts) => { router.navigate(hash, opts); render(); nextFrame(); };
/** A link the browser follows itself: a new entry without a state, then the event. */
const tap = (hash) => { entries.splice(at + 1); entries.push({ hash, state: null }); at += 1; say('hashchange'); render(); nextFrame(); };

router.startRouter();
place.initPlace();
render();

test('the browser is told to leave the window to the app', () => {
  assert.equal(history.scrollRestoration, 'manual');
});

test('another page opens at its top, from the bottom of the last one; Back and Forward return to where the owner was', () => {
  open('#/flows');
  window.scrollY = 4900;
  open('#/book');
  assert.equal(window.scrollY, 0, 'the Book opens at its top');
  assert.equal(seen.at(-1), false);
  window.scrollY = 700;
  tap('#/analysis');
  assert.equal(window.scrollY, 0, 'so does a page the browser itself went to');
  back();
  assert.equal(window.scrollY, 700);
  assert.equal(seen.at(-1), true, 'the page is told that it is returned to');
  back();
  assert.equal(window.scrollY, 4900);
  forward();
  assert.equal(window.scrollY, 700);
});

test('the same page opened again by a link is a visit of its own', () => {
  open('#/flows');
  window.scrollY = 1200;
  open('#/board');
  open('#/flows');
  assert.equal(window.scrollY, 0);
  back();
  back();
  assert.equal(window.scrollY, 1200);
});

test('a redraw, a filter, a sheet opened and closed, and the link of the page already open move nothing', () => {
  open('#/scoresheet');
  window.scrollY = 1500;
  render();
  assert.equal(window.scrollY, 1500, 'a redraw');
  router.setParams({ filter: 'disc' });
  render();
  assert.equal(window.scrollY, 1500, 'a filter');
  router.openSheet('move');
  render();
  assert.equal(window.scrollY, 1500, 'a sheet opened');
  back();
  assert.equal(window.scrollY, 1500, 'and closed');
  open(entries[at].hash, { replace: true });
  assert.equal(window.scrollY, 1500, 'the page already open');
});

test('another month of the same screen is another page', () => {
  open('#/scoresheet/2026-05');
  window.scrollY = 900;
  open('#/scoresheet/2026-04');
  assert.equal(window.scrollY, 0);
  back();
  assert.equal(window.scrollY, 900);
});

test('a page whose chart takes its height after the draw is returned to in full, unless a hand moved it first', () => {
  open('#/flows');
  window.scrollY = 4000;
  open('#/book');
  at -= 1;
  say('popstate');
  tall = 3700;
  render();
  assert.equal(window.scrollY, 3700, 'as far as the page reaches');
  tall = 5000;
  nextFrame();
  assert.equal(window.scrollY, 4000);
  forward();
  at -= 1;
  say('popstate');
  render();
  say('wheel');
  window.scrollY = 3500;
  nextFrame();
  assert.equal(window.scrollY, 3500, 'the owner has scrolled on');
});

test('a draw that fails does not leave the page marked as returned to', () => {
  open('#/flows');
  open('#/book');
  at -= 1;
  say('popstate');
  assert.throws(() => render(() => { throw new Error('no page'); }), /no page/);
  assert.equal(place.isReturning(), false);
});

test('the places are kept for a reload when the page is left', () => {
  open('#/material');
  window.scrollY = 640;
  say('pagehide');
  const places = new Map(JSON.parse(kept.get('networth.places')));
  assert.equal(places.get(router.entryKey()), 640);
  assert.ok(places.size <= 60);
});

test('where the window goes: the first page after a reload, a replaced page, and a history that cannot be read', () => {
  const visit = (key, page, address = '#/' + page) => ({ key, page, address });
  const known = new Map([['a', 320]]);
  assert.equal(place.placeOf(null, visit('a', 'book'), known), 320, 'a reload');
  assert.equal(place.placeOf(null, visit('b', 'book'), known), null, 'a first opening is left to the browser');
  assert.equal(place.placeOf(visit('a', 'book'), visit('a', 'book', '#/book?view=all'), known), null);
  assert.equal(place.placeOf(visit('a', 'start'), visit('a', 'board'), known), 0, 'an entry whose page was replaced');
  assert.equal(place.placeOf(visit('c', 'connect', '#/board'), visit('d', 'board', '#/board'), known), 0, 'from the first run to the Board, at one address');
  assert.equal(place.placeOf(visit(null, 'flows'), visit(null, 'book'), known), 0, 'without the History API another page still opens at its top');
  assert.equal(place.placeOf(visit(null, 'flows'), visit(null, 'flows'), known), null);
});
