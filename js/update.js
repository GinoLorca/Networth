/**
 * New versions reaching the installed apps (ARCHITECTURE 2 and 9). The built page carries its build id in
 * <meta name="networth-build">, and version.json beside it says which build is deployed (tools/build.mjs).
 * The two are compared once the page is loaded, when it is shown again (at most once a minute), every 30 minutes
 * while it is visible, and in every refresh.
 *
 * A page shown again loads a newer build before it reads anything, so that the new page does the reading. Where that
 * cannot be, the build waits, and is loaded as soon as the page is free for it (isFree): in sight, nothing in flight,
 * and the owner not using it. After 10 seconds of waiting one quiet line offers a "Reload" link. The record is saved
 * first (a page that cannot save is not reloaded by itself), and the network is asked right before, since a reload
 * without a connection could lose the page. Until the new page comes the old one is the owner's: what they begin in it
 * stops the reload.
 *
 * The unbundled development page has no build id: every check answers "unknown" and does nothing. A check
 * that fails (offline, a 404) says nothing. No build is gone for twice within 30 minutes (GitHub's CDN may
 * still hand out the old page for up to 10 minutes after a deploy).
 *
 * Tested in tests/update.test.js: the pure parts (compareBuild, mayReload, parseVersion, isFree), and the rest in a page
 * of fakes.
 */

export const VISIBLE_GAP_MS = 60 * 1000;
export const CHECK_EVERY_MS = 30 * 60 * 1000;
export const LOOP_GUARD_MS = 30 * 60 * 1000;
/**
 * A page shown again starts its readings after this long, whether or not the answer about its version has come; after the
 * longer time where a newer build was known to wait already, so that a slow line does not put it off at every opening.
 */
export const FIRST_WAIT_MS = 1500;
export const KNOWN_WAIT_MS = 5000;
/** A question without an answer is given up after this long; so is a save before a reload, and a new page that does not come. */
export const ASK_LIMIT_MS = 20 * 1000;
export const RELOAD_LIMIT_MS = 10 * 1000;
/** While a new page is on its way: how often the page looks whether the owner has begun something in the old one. */
export const BEGUN_EVERY_MS = 100;
/** While a newer build waits: how often the page looks whether it is free, and the least time between two questions to the network. */
export const LOOK_EVERY_MS = 2000;
export const ASK_GAP_MS = 60 * 1000;
/** A page the owner has not touched for this long is not being read, and what they typed or left open in it is left behind. */
export const QUIET_MS = 60 * 1000;
export const LEFT_MS = 30 * 60 * 1000;
/** A newer build that has waited this long is offered with the "Reload" link. */
export const LINE_AFTER_MS = 10 * 1000;
const ATTEMPT_KEY = 'networth.reload-attempt';
const AFTER_KEY = 'networth.refresh-after-reload';

/**
 * @param {string} running   the id this page was built with ('' in development)
 * @param {string} deployed  the id version.json names ('' when it could not be read)
 * @returns {'unknown'|'same'|'newer'}
 */
export function compareBuild(running, deployed) {
  if (!running || !deployed) return 'unknown';
  return running === deployed ? 'same' : 'newer';
}

/** The id in a version.json answer, or '' for anything else. */
export function parseVersion(text) {
  try {
    const v = JSON.parse(text);
    return v && typeof v.build === 'string' && /^[0-9a-f]{6,64}$/.test(v.build) ? v.build : '';
  } catch {
    return '';
  }
}

/**
 * May the page reload toward `deployed` now? Not when it went for the same build less than 30 minutes ago (the reload
 * then brought the old page back, and would again).
 * @param {{ build: string, at: number }[]|{ build: string, at: number }|null} attempts
 */
export function mayReload(attempts, deployed, now) {
  if (!deployed) return false;
  return ![].concat(attempts || []).some((one) => one.build === deployed && now - one.at >= 0 && now - one.at < LOOP_GUARD_MS);
}

/**
 * Is the page free for a reload now? Not out of sight (it is asked anew when it is shown again, and the owner may be
 * looking something up), nor while something is in flight, nor for half an hour after the owner typed anything: a form
 * may hold it still, on this page or another. What the page holds open (`inUse`) is kept for half an hour after the last
 * touch; else a minute's rest is enough, or no touch since it was opened.
 * @param {{ busy: boolean, inUse: boolean, hidden: boolean, typedAt: number, touchedAt: number, openedAt: number }} page
 *   times in ms, 0 for never
 */
export function isFree({ busy, inUse, hidden, typedAt, touchedAt, openedAt }, now) {
  const since = (at) => (at > 0 && at <= now ? now - at : Infinity);
  if (busy || hidden || since(typedAt) < LEFT_MS) return false;
  return inUse ? since(touchedAt) >= LEFT_MS : touchedAt < openedAt || since(touchedAt) >= QUIET_MS;
}

/* ------------------------------------------------------------- browser */

const HANDS = ['wheel', 'touchmove', 'keydown', 'pointerdown', 'input'];

const live = {
  /** the newer build that waits, since when, and when the network was last asked about it by the waiting page */
  pending: '', since: 0, askedAt: 0,
  waiter: null,
  /** when the owner last typed or chose something in a field, when they last touched the page, and when it was last loaded or shown again */
  typedAt: 0, touchedAt: 0, openedAt: 0,
  /** the reload under way (a promise), or null */
  leaving: null,
  lastCheck: 0, timer: null, checking: null, isBusy: () => true, isInUse: () => true, save: async () => {}, poke: () => {},
};

function session(get, key, value) {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    if (get) return sessionStorage.getItem(key);
    if (value == null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch { /* a private window may refuse; the guard is then only this page's memory */ }
  return null;
}

let inMemory = [];

/** The reloads of this window, each with the build it went for (earlier builds kept one alone, not a list). */
function attempts() {
  let kept = [];
  try { kept = [].concat(JSON.parse(session(true, ATTEMPT_KEY) || '[]')).filter((one) => one && typeof one.build === 'string'); } catch { /* ignored */ }
  return kept.length ? kept : inMemory;
}

/** Note that the page goes for `build` now. @returns {boolean} whether the next page will know of it */
function noteAttempt(build) {
  const now = Date.now();
  inMemory = [...attempts().filter((one) => one.build !== build && now - one.at < LOOP_GUARD_MS), { build, at: now }].slice(-8);
  const note = JSON.stringify(inMemory);
  session(false, ATTEMPT_KEY, note);
  return session(true, ATTEMPT_KEY) === note;
}

function forgetAttempt(build) {
  inMemory = attempts().filter((one) => one.build !== build);
  session(false, ATTEMPT_KEY, JSON.stringify(inMemory));
}

/** The id this page was built with; '' in development. */
export function runningBuild() {
  if (typeof document === 'undefined') return '';
  const meta = document.querySelector('meta[name="networth-build"]');
  return meta ? String(meta.getAttribute('content') || '') : '';
}

/** Ask which build is deployed. Never throws: anything that goes wrong, or takes too long, answers ''. */
async function deployedBuild() {
  if (typeof fetch !== 'function') return '';
  const ask = async () => {
    const url = new URL('version.json', location.href);
    url.search = '?t=' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const res = await fetch(url.href, { cache: 'no-store', credentials: 'omit' });
    return res.ok ? parseVersion(await res.text()) : '';
  };
  return Promise.race([ask().catch(() => ''), after(ASK_LIMIT_MS, '')]);
}

function after(ms, value) {
  return new Promise((go) => { setTimeout(go, ms, value); });
}

/**
 * Compare the running build with the deployed one.
 * @returns {Promise<{ status: 'unknown'|'same'|'newer', build: string }>}
 */
export function checkVersion() {
  if (live.checking) return live.checking;
  const running = runningBuild();
  if (!running) return Promise.resolve({ status: 'unknown', build: '' });
  live.lastCheck = Date.now();
  const run = deployedBuild().then((build) => {
    const status = compareBuild(running, build);
    // a check that failed says nothing, also not that the build found before is gone
    if (status !== 'unknown') live.pending = status === 'newer' ? build : '';
    if (live.pending) wait();
    live.poke();
    return { status, build };
  }).finally(() => { live.checking = null; });
  live.checking = run;
  return run;
}

/**
 * Save the record and go for `build`. It resolves only where the page stays: the loop guard holds it, the record or the
 * note of this attempt could not be saved, the owner began something before the new page came, or it did not come in time.
 * @param {{ afterwards?: boolean, asked?: boolean }} [opts]  afterwards = the new page goes on with the refresh; asked = the
 *   owner tapped "Reload", which neither the guard nor a failed save holds
 */
export async function reloadTo(build, opts = {}) {
  if (live.leaving) {
    if (opts.afterwards) session(false, AFTER_KEY, '1');
    await live.leaving;
    if (!opts.asked) return;
  }
  if (!opts.asked && !mayReload(attempts(), build, Date.now())) return;
  live.leaving = leave(build, opts).finally(() => {
    live.leaving = null;
    session(false, AFTER_KEY, null); // the page stays: the refresh goes on here
  });
  await live.leaving;
}

async function leave(build, { afterwards = false, asked = false }) {
  const from = Date.now();
  // what the page held open already does not stop the reload at the first touch: only what the owner begins from now on
  const held = live.isInUse();
  const begun = () => live.typedAt >= from || (!held && live.touchedAt >= from && live.isInUse());
  const saved = await Promise.race([live.save().then(() => true, () => false), after(RELOAD_LIMIT_MS, false)]);
  if (!asked && (!saved || begun())) return;
  // an attempt the next page could not know of might be made again and again: then only the owner reloads
  if (!noteAttempt(build) && !asked) return;
  if (afterwards) session(false, AFTER_KEY, '1');
  location.reload();
  let over = false;
  after(RELOAD_LIMIT_MS).then(() => { over = true; });
  while (!over && !begun()) await after(BEGUN_EVERY_MS);
  window.stop(); // the new page may still be on its way: it would take this one from under what follows
  if (!over) forgetAttempt(build);
}

/** A newer build has waited for its reload long enough to be offered (the page was not free, or the guard held it). */
export function pendingBuild() {
  return live.pending && Date.now() - live.since >= LINE_AFTER_MS ? live.pending : '';
}

/** True once after a reload that a refresh asked for: the refresh goes on with the bank and the other devices. */
export function takeRefreshFlag() {
  const was = session(true, AFTER_KEY) === '1';
  if (was) session(false, AFTER_KEY, null);
  return was;
}

/** Did the last reload bring the build it went for? (A CDN copy of the old page may come back instead.) */
export function reachedAttempt() {
  const last = attempts().at(-1);
  return !!last && !!runningBuild() && last.build === runningBuild();
}

/** The "Reload" link: reload now, whatever the app is doing (the owner asked). */
export async function reloadNow() {
  if (live.pending) await reloadTo(live.pending, { asked: true });
  else location.reload();
}

/** Whether the page is free now. */
function free() {
  const { typedAt, touchedAt, openedAt } = live;
  return isFree({ busy: live.isBusy(), inUse: live.isInUse(), hidden: document.visibilityState === 'hidden', typedAt, touchedAt, openedAt }, Date.now());
}

/** A check, and the reload when the page is free for it. */
async function checkAndApply() {
  const { status, build } = await checkVersion();
  if (status === 'newer' && free()) await reloadTo(build);
}

/** A newer build waits: look every 2 seconds whether the page is free for it, until it is loaded or deployed no more. */
function wait() {
  if (live.waiter !== null) return;
  live.since = Date.now();
  live.askedAt = 0;
  live.waiter = setInterval(() => { look().catch(() => {}); }, LOOK_EVERY_MS);
}

async function look() {
  if (!live.pending) {
    clearInterval(live.waiter);
    live.waiter = null;
    return;
  }
  const now = Date.now();
  if (Math.abs(now - live.askedAt) < ASK_GAP_MS || live.leaving || live.checking || !free() || !mayReload(attempts(), live.pending, now)) return;
  live.askedAt = now;
  await checkAndApply();
}

/**
 * The page is shown again: which build is deployed is asked before anything is read, and a newer one is loaded at once.
 * It is asked at most once a minute, unless a newer one is known to wait; a question already on its way is joined. It
 * resolves where this page goes on: when no answer has come in time, and where a reload leaves the page (reloadTo).
 */
export async function updateFirst() {
  live.openedAt = Date.now();
  if (!runningBuild()) return;
  if (live.leaving) await live.leaving;
  const now = Date.now();
  const waits = live.pending && mayReload(attempts(), live.pending, now);
  if (!waits && !live.checking && Math.abs(now - live.lastCheck) < VISIBLE_GAP_MS) return;
  const answer = await Promise.race([checkVersion(), after(waits ? KNOWN_WAIT_MS : FIRST_WAIT_MS, null)]);
  live.openedAt = Date.now(); // a first scroll meanwhile holds nothing back: nothing has been read yet
  if (answer && answer.status === 'newer' && free()) await reloadTo(answer.build);
}

/**
 * Start the checks. The app calls `updateFirst` itself when its page is shown again.
 * @param {{ isBusy: () => boolean, isInUse: () => boolean, save: () => Promise<void>, poke: () => void }} hooks
 *   isBusy: something is in flight, or the record cannot be saved; isInUse: the page holds something open or unrecorded that
 *   a reload would lose; save: throws when the record could not be saved
 */
export function initUpdate(hooks) {
  live.isBusy = hooks.isBusy;
  live.isInUse = hooks.isInUse;
  live.save = hooks.save;
  live.poke = hooks.poke;
  if (!runningBuild() || live.timer) return;
  for (const name of HANDS) document.addEventListener(name, () => { live.touchedAt = Date.now(); }, { passive: true, capture: true });
  document.addEventListener('input', () => { live.typedAt = Date.now(); }, { passive: true, capture: true });
  live.timer = setInterval(() => { if (document.visibilityState === 'visible') checkAndApply().catch(() => {}); }, CHECK_EVERY_MS);
  // a page that came from the cache (offline at its load, or a CDN copy) is checked at once, while its readings run
  if (document.visibilityState === 'visible') updateFirst().catch(() => {});
}
