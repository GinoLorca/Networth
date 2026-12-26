/**
 * Where a page stands in the window. The app has one document for all its pages, so the browser would leave a page that
 * opens at the depth the last one was scrolled to, and could only guess at Back, before the page is drawn. Here:
 *  - another page opens at its top;
 *  - Back and Forward return to where the owner was on that visit (router.entryKey), and so does a reload;
 *  - a redraw, a sheet opened or closed, and a changed filter or period of the same page move nothing.
 * A link to a part of a page goes there itself, after the page is drawn (views/flowplan.js, views/flows.js, the nw-goto of
 * views/scoresheet.js); nw-goto asks `isReturning()` first, so that Back leads to where the owner was and not to the day again.
 */

const STORE = 'networth.places';
const KEEP = 60; // visits remembered
const HANDS = ['wheel', 'touchmove', 'keydown', 'pointerdown'];

let places = new Map(); // entry key -> pixels from the top
let shown = null; // the visit on screen: { key, page, address }
let returning = false;

/**
 * What becomes of the window when the visit `next` is drawn after `prev` (null: the first since the page loaded).
 * @param {{ key: string|null, page: string, address: string }|null} prev  `page`: the screen and what it is opened on (a
 *   month of the Scoresheet); `address`: the page's address without its sheet
 * @param {{ key: string|null, page: string, address: string }} next
 * @param {Map<string, number>} known
 * @returns {number|null}  the pixels from the top to go to; null leaves the window as it is
 */
export function placeOf(prev, next, known) {
  const was = next.key !== null && known.has(next.key) ? known.get(next.key) : null;
  if (!prev) return was;
  // the same visit: its address may have been replaced, and by another page's (the first run's by the Board's)
  if (prev.key === next.key) return prev.page === next.page ? null : 0;
  // the same page behind a sheet; the first run's screens stand at the Board's address and are other pages
  if (prev.address === next.address && prev.page === next.page) return null;
  if (was !== null) return was;
  return prev.page === next.page ? null : 0;
}

/** True while a page is drawn that Back, Forward or a reload returned to. */
export function isReturning() {
  return returning;
}

function read() {
  try {
    const list = JSON.parse(sessionStorage.getItem(STORE) || '[]');
    return new Map(list.filter((one) => Array.isArray(one) && typeof one[0] === 'string' && Number.isFinite(one[1])));
  } catch { return new Map(); }
}

/** Note where the visit on screen stands. */
function note() {
  if (!shown || shown.key === null) return;
  places.delete(shown.key);
  places.set(shown.key, Math.max(0, Math.round(window.scrollY || 0)));
  for (const key of places.keys()) { if (places.size <= KEEP) break; places.delete(key); }
}

function keep() {
  note();
  try { sessionStorage.setItem(STORE, JSON.stringify([...places])); } catch { /* without storage a reload opens at the top */ }
}

/** Call once at boot, before the first page is drawn. */
export function initPlace() {
  places = read();
  try { history.scrollRestoration = 'manual'; } catch { /* the browser then restores what it can */ }
  window.addEventListener('pagehide', keep);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') keep(); });
}

/**
 * Draw a page and put the window where it belongs. `draw` is the whole render, so the page has its height when the window
 * moves; the visit that is left is noted before it, while its page still stands.
 */
export function drawAt(next, draw) {
  const left = shown && shown.key !== next.key;
  if (left) note();
  const to = placeOf(shown, next, places);
  returning = to !== null && next.key !== null && places.has(next.key) && (!shown || left);
  shown = next;
  try { draw(); } finally { returning = false; }
  if (to === null) return;
  go(to);
  // a chart takes its height as it is laid out, after the draw: said again a frame later, unless a hand moved the page
  if (to > 0) {
    const visit = shown.key;
    let moved = false;
    const hand = () => { moved = true; };
    for (const type of HANDS) window.addEventListener(type, hand, { passive: true, once: true });
    requestAnimationFrame(() => {
      for (const type of HANDS) window.removeEventListener(type, hand);
      if (!moved && shown.key === visit) go(to);
    });
  }
}

function go(top) {
  window.scrollTo({ top, left: 0, behavior: 'instant' });
}
