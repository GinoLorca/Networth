// node tests/helpers/sheet-home-focus.mjs
// Opens and closes the sheet (ui/sheet.js) from a button of a section, with a stand-in document, and prints what holds the
// focus afterwards, as JSON: when the button is still on the page, when saving took it away, and from no section at all.
const noop = () => {};
const base = () => ({ setAttribute: noop, removeAttribute: noop, toggleAttribute: noop, addEventListener: noop, appendChild: noop, insertBefore: noop, dispatchEvent: noop,
  querySelector: () => null, querySelectorAll: () => [], contains: () => false, style: {}, firstChild: null, textContent: '' });
const body = { ...base(), name: 'nothing' };
const inside = base();
const frame = { ...base(), name: 'the sheet', querySelector: (sel) => (sel === '.sheet-scroll' ? inside : base()) };
const heading = { ...base(), id: 'fl-plan-h', name: 'the heading', focus: () => { document.activeElement = heading; } };
const section = { ...base(), querySelector: (sel) => (sel.includes('[tabindex="-1"]') ? heading : null) };
const button = (within) => ({ ...base(), name: 'the button', closest: (sel) => (sel === 'section' ? within : null) });
let opener = null; // what the browser gives the focus back to; null once it has left the page
const dialog = { ...base(), firstChild: frame, open: false, showModal() { this.open = true; document.activeElement = frame; }, close() { this.open = false; document.activeElement = opener || body; } };
globalThis.requestAnimationFrame = (fn) => { fn(); return 0; };
globalThis.CustomEvent = class { constructor(type) { this.type = type; } };
globalThis.matchMedia = () => ({ matches: true, addEventListener: noop }); // no closing animation to wait for
globalThis.window = { addEventListener: noop, removeEventListener: noop, matchMedia: globalThis.matchMedia, location: { hash: '', search: '' } };
globalThis.document = { ...base(), documentElement: base(), body, activeElement: body, visibilityState: 'visible',
  createElement: (tag) => (tag === 'template' ? { innerHTML: '', content: base() } : dialog), getElementById: (id) => (id === 'fl-plan-h' ? heading : null) };
let out;
try {
  const { hideSheet, showSheet } = await import(new URL('../../js/ui/sheet.js', import.meta.url));
  const once = (from, stays) => {
    document.activeElement = from;
    opener = stays ? from : null;
    showSheet('<p>One source</p>', { label: 'A source' });
    const during = document.activeElement.name;
    hideSheet();
    return [during, document.activeElement.name];
  };
  out = { stays: once(button(section), true), gone: once(button(section), false), nowhere: once(button(null), false), untouched: once(body, false) };
} catch (e) { out = 'ERROR ' + e.stack; }
process.stdout.write(JSON.stringify(out), () => process.exit(0));
