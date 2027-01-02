/**
 * New versions reaching the installed apps: the build id the build writes into the page and into
 * version.json, the comparison of the two, and the guard that keeps a reload from looping.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareBuild, isFree, mayReload, parseVersion, LEFT_MS, LOOP_GUARD_MS, QUIET_MS } from '../js/update.js';

const root = fileURLToPath(new URL('..', import.meta.url));

test('compareBuild: unknown without both ids, same when equal, newer when they differ', () => {
  assert.equal(compareBuild('', 'abc123abc123'), 'unknown'); // development: no build id in the page
  assert.equal(compareBuild('abc123abc123', ''), 'unknown'); // offline, a 404, a broken answer
  assert.equal(compareBuild('', ''), 'unknown');
  assert.equal(compareBuild('abc123abc123', 'abc123abc123'), 'same');
  assert.equal(compareBuild('abc123abc123', 'def456def456'), 'newer');
});

test('parseVersion: only a hex build id in a JSON object counts', () => {
  assert.equal(parseVersion('{"build":"dbb7de36d449"}'), 'dbb7de36d449');
  assert.equal(parseVersion('<!doctype html><title>404</title>'), '');
  assert.equal(parseVersion('{"build":42}'), '');
  assert.equal(parseVersion('{"build":"<script>"}'), '');
  assert.equal(parseVersion('null'), '');
  assert.equal(parseVersion(''), '');
});

test('mayReload: never twice toward the same deployed build within 30 minutes', () => {
  const t = Date.parse('2026-11-13T14:00:00Z');
  assert.equal(mayReload(null, 'aaa111aaa111', t), true);
  assert.equal(mayReload(null, '', t), false);
  const last = { build: 'aaa111aaa111', at: t };
  assert.equal(mayReload(last, 'aaa111aaa111', t + 1000), false);
  assert.equal(mayReload(last, 'aaa111aaa111', t + LOOP_GUARD_MS - 1), false);
  assert.equal(mayReload(last, 'aaa111aaa111', t + LOOP_GUARD_MS), true);
  // another deploy is another build: it may be loaded at once
  assert.equal(mayReload(last, 'bbb222bbb222', t + 1000), true);
  // a clock set back does not hold the reload forever
  assert.equal(mayReload(last, 'aaa111aaa111', t - 60000), true);
  assert.equal(mayReload({ build: 'aaa111aaa111', at: NaN }, 'aaa111aaa111', t), true);
});

test('the build writes the same id into the page and into version.json, and the same source gives the same id', () => {
  const out = mkdtempSync(join(tmpdir(), 'networth-build-'));
  try {
    execFileSync(process.execPath, [join(root, 'tools', 'build.mjs'), out], { cwd: root, stdio: 'pipe' });
    const page = readFileSync(join(out, 'index.html'), 'utf8');
    const version = JSON.parse(readFileSync(join(out, 'version.json'), 'utf8'));
    const m = /<meta name="networth-build" content="([0-9a-f]+)">/.exec(page);
    assert.ok(m, 'the page carries its build id');
    assert.equal(version.build, m[1]);
    assert.equal(parseVersion(JSON.stringify(version)), m[1]);
    // the page may read version.json, and nothing else changed in the policy
    const csp = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(page)[1];
    assert.match(csp, /connect-src 'self' https:\/\/beta-bridge\.simplefin\.org https:\/\/bridge\.simplefin\.org https:\/\/api\.github\.com;/);
    execFileSync(process.execPath, [join(root, 'tools', 'build.mjs'), out], { cwd: root, stdio: 'pipe' });
    assert.equal(JSON.parse(readFileSync(join(out, 'version.json'), 'utf8')).build, m[1]);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('the source page carries an empty build id: in development every check answers unknown', () => {
  const page = readFileSync(join(root, 'index.html'), 'utf8');
  assert.match(page, /<meta name="networth-build" content="">/);
});

/* ---------------------------------------------- a newer build reaching a page that is already open */

const MIN = 60 * 1000;
const OLD = 'aaa111aaa111';
const NEW = 'bbb222bbb222';

test('isFree: in sight, nothing in flight, and not under the owner’s hands', () => {
  const t = Date.parse('2026-11-13T14:00:00Z');
  const page = (over) => ({ busy: false, inUse: false, hidden: false, typedAt: 0, touchedAt: 0, openedAt: t - 5 * MIN, ...over });
  assert.equal(isFree(page(), t), true);
  assert.equal(isFree(page({ busy: true }), t), false);
  // out of sight it is never reloaded: it is asked anew when it is shown again
  assert.equal(isFree(page({ hidden: true }), t), false);
  // touched since it was opened: a minute of rest
  assert.equal(isFree(page({ touchedAt: t - QUIET_MS + 1 }), t), false);
  assert.equal(isFree(page({ touchedAt: t - QUIET_MS }), t), true);
  // a touch of the visit before this one holds nothing back
  assert.equal(isFree(page({ touchedAt: t - 2000, openedAt: t - 1000 }), t), true);
  // a sheet, a field or a purchase on hold: kept for half an hour after the last touch, also at the next visit
  for (const over of [{}, { openedAt: t - 1000 }]) {
    assert.equal(isFree(page({ inUse: true, touchedAt: t - LEFT_MS + 1, ...over }), t), false);
    assert.equal(isFree(page({ inUse: true, touchedAt: t - LEFT_MS, ...over }), t), true);
  }
  // whatever was typed, in whichever form: kept for half an hour
  assert.equal(isFree(page({ typedAt: t - LEFT_MS + 1, touchedAt: t - LEFT_MS + 1, openedAt: t - 1000 }), t), false);
  assert.equal(isFree(page({ typedAt: t - LEFT_MS, touchedAt: t - 5 * MIN, openedAt: t - 1000 }), t), true);
  // a clock set back does not hold the page forever
  assert.equal(isFree(page({ inUse: true, typedAt: t + 90 * MIN, touchedAt: t + 90 * MIN }), t), true);
});

test('mayReload: every build gone for in the last half hour is held, not the last one alone', () => {
  const t = Date.parse('2026-11-13T14:00:00Z');
  const list = [{ build: NEW, at: t - 20 * MIN }, { build: 'ccc333ccc333', at: t - 1 * MIN }];
  assert.equal(mayReload(list, NEW, t), false);
  assert.equal(mayReload(list, 'ccc333ccc333', t), false);
  assert.equal(mayReload(list, 'ddd444ddd444', t), true);
  assert.equal(mayReload(list, NEW, t + 10 * MIN), true);
  assert.equal(mayReload([], NEW, t), true);
});

let pages = 0;

/**
 * The module in a page of its own: an invented site, a clock that is moved by hand, and every reload counted. A reload
 * takes nothing away here: the test opens the next page itself (`first: false`), with what the session `kept`.
 */
async function page(t, { build = OLD, deployed = build, keeps = true, kept = new Map(), first = true } = {}) {
  const now = first ? Date.parse('2026-11-13T14:00:00Z') : Date.now();
  if (!first) t.mock.timers.reset(); // the page before this one is gone, and its timers with it
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now });
  const site = { deployed, asked: 0, answerMs: 0, reloads: 0, stops: 0, saves: 0, busy: false, inUse: false, save: async () => { site.saves++; } };
  const on = {};
  const fakes = {
    document: { visibilityState: 'visible', querySelector: () => ({ getAttribute: () => build }), addEventListener: (name, fn) => { (on[name] ||= []).push(fn); } },
    location: { href: 'https://example.test/app/', reload: () => { site.reloads++; } },
    window: { stop: () => { site.stops++; } },
    sessionStorage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { if (!keeps) throw new Error('refused'); kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } },
    fetch: async () => {
      site.asked++;
      const answer = site.deployed;
      if (site.answerMs === Infinity) await new Promise(() => {});
      if (site.answerMs) await new Promise((go) => { setTimeout(go, site.answerMs); });
      if (!answer) throw new TypeError('offline');
      return { ok: true, text: async () => JSON.stringify({ build: answer }) };
    },
  };
  const before = {};
  for (const name of Object.keys(fakes)) { before[name] = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: fakes[name] }); }
  t.after(() => { for (const name of Object.keys(fakes)) { if (before[name]) Object.defineProperty(globalThis, name, before[name]); else delete globalThis[name]; } });
  const mod = await import('../js/update.js?page=' + (++pages));
  const settle = async () => { for (let i = 0; i < 12; i++) await null; await new Promise((go) => { setImmediate(go); }); };
  /** Time passes, second by second. */
  const pass = async (ms) => { for (let gone = 0; gone < ms; gone += 1000) { t.mock.timers.tick(Math.min(1000, ms - gone)); await settle(); } };
  mod.initUpdate({ isBusy: () => site.busy, isInUse: () => site.inUse, save: () => site.save(), poke: () => {} });
  await settle();
  const touch = () => on.pointerdown.forEach((fn) => fn({}));
  const type = () => { for (const name of ['keydown', 'input']) on[name].forEach((fn) => fn({})); };
  const see = (visible) => { fakes.document.visibilityState = visible ? 'visible' : 'hidden'; };
  /** The page is shown again. `went.on` turns true where its readings may start. */
  const open = async () => { see(true); const went = { on: false }; mod.updateFirst().then(() => { went.on = true; }); await settle(); return went; };
  return { mod, site, kept, pass, settle, touch, type, see, open };
}

test('a page shown again loads a newer build before it reads anything', async (t) => {
  const { site, pass, see, open } = await page(t);
  assert.deepEqual([site.asked, site.reloads], [1, 0]);
  see(false);
  await pass(9 * 60 * MIN);
  assert.equal(site.asked, 1); // out of sight it asks nothing
  site.deployed = NEW;
  const went = await open();
  assert.deepEqual([site.asked, site.reloads, site.saves, went.on], [2, 1, 1, false]);
});

test('a first scroll while the version is asked does not hold the newer build back; a purchase begun does', async (t) => {
  const { site, pass, see, open, touch } = await page(t);
  for (const begins of [true, false]) {
    see(false);
    await pass(60 * MIN);
    Object.assign(site, { deployed: NEW, answerMs: 900, inUse: false });
    const went = await open();
    touch();
    site.inUse = begins;
    await pass(1000);
    assert.deepEqual([site.reloads, went.on], begins ? [0, true] : [1, false]);
  }
});

test('the readings start at once when the version was asked within a minute, and after 1.5 seconds without an answer', async (t) => {
  const { site, pass, open } = await page(t);
  await pass(50000);
  assert.equal((await open()).on, true);
  assert.equal(site.asked, 1);
  await pass(2 * MIN);
  site.answerMs = 15000;
  const went = await open();
  await pass(1000);
  assert.equal(went.on, false);
  await pass(1000);
  assert.deepEqual([went.on, site.asked, site.reloads], [true, 2, 0]);
});

test('a page shown while the question is on its way waits for its answer', async (t) => {
  const { site, pass, open } = await page(t);
  await pass(2 * MIN);
  Object.assign(site, { deployed: NEW, answerMs: 1000 });
  const first = await open();
  const second = await open();
  assert.deepEqual([first.on, second.on, site.asked], [false, false, 2]);
  await pass(1000);
  assert.deepEqual([site.reloads, first.on, second.on], [1, false, false]);
});

test('a newer build known to wait is gone for at the next opening, however soon that is', async (t) => {
  const { site, pass, see, open, touch } = await page(t);
  await pass(2 * MIN);
  Object.assign(site, { deployed: NEW, busy: true });
  await open();
  site.busy = false;
  touch();
  see(false);
  await pass(5000);
  assert.equal(site.reloads, 0);
  await open();
  assert.equal(site.reloads, 1);
});

test('a newer build found while the bank is read is loaded as soon as the reading has ended', async (t) => {
  const { mod, site, pass, open } = await page(t);
  await pass(10 * MIN);
  Object.assign(site, { deployed: NEW, busy: true });
  assert.equal((await open()).on, true);
  await pass(9000);
  assert.deepEqual([site.reloads, mod.pendingBuild()], [0, '']); // the line does not show for a short wait
  await pass(20000);
  assert.deepEqual([site.reloads, mod.pendingBuild()], [0, NEW]);
  site.busy = false;
  await pass(2000);
  assert.equal(site.reloads, 1);
});

test('a window left open all day loads a newer build, though its own sharing runs at every minute', async (t) => {
  const { site, pass } = await page(t);
  site.deployed = NEW;
  const tick = setInterval(() => { site.busy = true; setTimeout(() => { site.busy = false; }, 700); }, MIN); // the app's minute
  await pass(31 * MIN);
  clearInterval(tick);
  assert.equal(site.reloads, 1);
});

test('a page in use is left alone until a minute after the last touch', async (t) => {
  const { site, pass, touch } = await page(t);
  site.deployed = NEW;
  for (let i = 0; i < 40; i++) { touch(); await pass(50000); }
  assert.equal(site.reloads, 0);
  await pass(12000);
  assert.equal(site.reloads, 1);
});

test('what the owner began is kept while they look elsewhere, until it has been left for half an hour', async (t) => {
  const { site, pass, touch, see, open } = await page(t);
  await pass(10 * MIN);
  touch();
  Object.assign(site, { deployed: NEW, inUse: true });
  see(false);
  await pass(8 * MIN);
  assert.equal((await open()).on, true); // back after looking something up: still there
  await pass(21 * MIN);
  assert.equal(site.reloads, 0);
  await pass(2 * MIN);
  assert.equal(site.reloads, 1);
});

test('what the owner begins in the old page while the new one is on its way stops the reload, and it is made later', async (t) => {
  const { site, pass, touch, see, open } = await page(t);
  see(false);
  await pass(60 * MIN);
  site.deployed = NEW;
  const went = await open();
  await pass(3000); // a slow line: the new page has not come
  assert.deepEqual([site.reloads, site.stops, went.on], [1, 0, false]);
  touch(); // a scroll alone stops nothing
  await pass(1000);
  assert.deepEqual([site.stops, went.on], [0, false]);
  site.inUse = true;
  touch();
  await pass(1000);
  assert.deepEqual([site.reloads, site.stops, went.on], [1, 1, true]);
  site.inUse = false; // recorded, the sheet closed
  await pass(50000);
  assert.equal(site.reloads, 1);
  await pass(15000);
  assert.equal(site.reloads, 2); // the stopped attempt is not held against the build
});

test('a form half typed on another page is kept while the owner looks elsewhere', async (t) => {
  const { site, pass, type, see, open } = await page(t);
  await pass(10 * MIN);
  type();
  site.deployed = NEW;
  await pass(MIN);
  see(false);
  await pass(8 * MIN);
  assert.equal((await open()).on, true);
  await pass(20 * MIN);
  assert.equal(site.reloads, 0);
  await pass(2 * MIN);
  assert.equal(site.reloads, 1);
});

test('what the page held open before is no reason to stop its reload at a scroll; typing is', async (t) => {
  for (const asked of [true, false]) {
    const { mod, site, pass, touch, type, see, open } = await page(t, { first: asked });
    site.inUse = true; // a sheet left open, or a purchase on hold
    touch();
    see(false);
    await pass(60 * MIN);
    site.deployed = NEW;
    if (asked) { see(true); await mod.checkVersion(); mod.reloadNow(); await pass(1000); } else await open();
    assert.equal(site.reloads, 1);
    touch();
    await pass(2000);
    assert.equal(site.stops, 0);
    type();
    await pass(2000);
    assert.deepEqual([site.reloads, site.stops], [1, 1]);
  }
});

test('a line that needs 2.5 seconds for its first answer puts a newer build off once, not at every opening', async (t) => {
  const { site, pass, touch, see, open } = await page(t);
  Object.assign(site, { deployed: NEW, answerMs: 2500 });
  let opening = 0;
  while (!site.reloads && opening < 10) {
    opening++;
    see(false);
    await pass(180 * MIN);
    const went = await open();
    await pass(2000);
    if (went.on) site.busy = true; // its readings
    await pass(1000);
    touch();
    await pass(3000);
    site.busy = false;
    await pass(30000);
  }
  assert.equal(opening, 2);
});

test('a new page that does not come within 10 seconds is no longer waited for, and the readings start', async (t) => {
  const { site, pass, see, open } = await page(t);
  see(false);
  await pass(60 * MIN);
  site.deployed = NEW;
  const went = await open();
  await pass(9000);
  assert.deepEqual([site.stops, went.on], [0, false]);
  await pass(2000);
  assert.deepEqual([site.reloads, site.stops, went.on], [1, 1, true]);
  await pass(20 * MIN);
  assert.equal(site.reloads, 1); // tried again after half an hour, or at the owner's tap
});

for (const [what, save] of [['fails', async () => { throw new Error('full'); }], ['does not end', () => new Promise(() => {})]]) {
  test('a record whose save ' + what + ' is never reloaded away by the page itself; the owner may still', async (t) => {
    const { mod, site, pass, open, see } = await page(t);
    see(false);
    await pass(60 * MIN);
    Object.assign(site, { deployed: NEW, save });
    const went = await open();
    await pass(11000);
    assert.deepEqual([site.reloads, went.on], [0, true]);
    await pass(30000);
    assert.deepEqual([site.reloads, mod.pendingBuild()], [0, NEW]);
    mod.reloadNow();
    await pass(25000);
    assert.equal(site.reloads, 1);
  });
}

test('a refresh that joins a reload which then does not happen leaves no note for a later page', async (t) => {
  const { mod, site, kept, pass, see, open } = await page(t);
  see(false);
  await pass(60 * MIN);
  Object.assign(site, { deployed: NEW, save: () => new Promise(() => {}) });
  await open();
  let on = false;
  mod.reloadTo(NEW, { afterwards: true }).then(() => { on = true; });
  await pass(11000);
  assert.deepEqual([site.reloads, on, kept.get('networth.refresh-after-reload') ?? null], [0, true, null]);
});

test('a reload that brought the old page back is not made again for half an hour, nor is the network asked', async (t) => {
  const a = await page(t);
  await a.pass(10 * MIN);
  a.site.deployed = NEW;
  await a.open();
  assert.equal(a.site.reloads, 1);
  // the old page comes back, with what the first one kept in the session
  const b = await page(t, { first: false, deployed: NEW, kept: a.kept });
  await b.pass(29 * MIN);
  assert.equal(b.site.asked, 1);
  assert.deepEqual([b.site.reloads, b.mod.pendingBuild()], [0, NEW]);
  await b.pass(3 * MIN);
  assert.equal(b.site.reloads, 1);
});

test('two newer builds named in turn are each gone for once in half an hour', async (t) => {
  const kept = new Map();
  let reloads = 0;
  for (let i = 0; i < 12; i++) {
    const one = await page(t, { first: i === 0, deployed: i % 2 ? 'ccc333ccc333' : NEW, kept });
    await one.pass(30000);
    reloads += one.site.reloads;
  }
  assert.equal(reloads, 2);
});

test('the note an earlier build kept of its reload, one attempt alone, still holds', async (t) => {
  const kept = new Map([['networth.reload-attempt', JSON.stringify({ build: NEW, at: Date.parse('2026-11-13T13:50:00Z') })]]);
  const { site, pass } = await page(t, { deployed: NEW, kept });
  await pass(MIN);
  assert.equal(site.reloads, 0);
  await pass(20 * MIN);
  assert.equal(site.reloads, 1);
});

test('no reload without a connection, and the build found before is not forgotten', async (t) => {
  const { mod, site, pass, open } = await page(t);
  await pass(10 * MIN);
  Object.assign(site, { deployed: NEW, busy: true });
  await open();
  Object.assign(site, { deployed: '', busy: false });
  const asked = site.asked;
  await pass(5 * MIN);
  assert.equal(site.reloads, 0);
  assert.ok(site.asked - asked >= 4 && site.asked - asked <= 6, 'once a minute: ' + (site.asked - asked));
  assert.equal(mod.pendingBuild(), NEW);
  site.deployed = NEW;
  await pass(MIN);
  assert.equal(site.reloads, 1);
});

test('a question that never ends is given up after 20 seconds, and the next opening asks again', async (t) => {
  const { mod, site, pass, open } = await page(t);
  await pass(10 * MIN);
  site.answerMs = Infinity;
  const went = await open();
  let refresh = null;
  mod.checkVersion().then((v) => { refresh = v.status; });
  await pass(2000);
  assert.deepEqual([went.on, refresh], [true, null]);
  await pass(19000);
  assert.equal(refresh, 'unknown'); // a refresh that waited on it goes on
  await pass(MIN);
  Object.assign(site, { answerMs: 0, deployed: NEW });
  await open();
  assert.equal(site.reloads, 1);
});

test('a build taken back is not loaded', async (t) => {
  const { mod, site, pass, open } = await page(t);
  await pass(10 * MIN);
  Object.assign(site, { deployed: NEW, busy: true });
  await open();
  Object.assign(site, { deployed: OLD, busy: false });
  await pass(2 * MIN);
  assert.deepEqual([site.reloads, mod.pendingBuild()], [0, '']);
});

test('where the page can keep no note of an attempt, only the owner reloads it', async (t) => {
  const { mod, site, pass, open } = await page(t, { keeps: false });
  await pass(10 * MIN);
  site.deployed = NEW;
  assert.equal((await open()).on, true);
  await pass(5 * MIN);
  assert.deepEqual([site.reloads, mod.pendingBuild()], [0, NEW]);
  mod.reloadNow();
  await pass(1000);
  assert.equal(site.reloads, 1);
});

test('a refresh while the new page is on its way goes on in the new page', async (t) => {
  const { mod, site, kept, pass, open } = await page(t);
  await pass(10 * MIN);
  site.deployed = NEW;
  await open();
  mod.reloadTo(NEW, { afterwards: true });
  await pass(1000);
  assert.equal(site.reloads, 1);
  const next = await page(t, { first: false, build: NEW, kept });
  assert.deepEqual([next.mod.takeRefreshFlag(), next.mod.takeRefreshFlag(), next.mod.reachedAttempt()], [true, false, true]);
});
