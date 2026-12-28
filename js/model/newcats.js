/**
 * Spending categories added after the shared file had readers (ARCHITECTURE 3.8 and 3.11). A build made before one of
 * them refuses a whole file that names it, so sharing on that device would stop until it updates. The file therefore
 * holds such a category under the name of one every build knows, of the same class, and says beside it, in a section an
 * older build keeps whole and never reads, which cells those are:
 *
 *   newCategories: { cells?: { "<place>/<key>": { v: '<category>', at } }, targets?: { <category>: cell } }
 *   <place>: rules, out, in (a merchant's rule, for both directions or one) | moves (a row) | added (a line by hand)
 *
 * A cell is read back as its own category only while it still is the one that was written: the same place, the same
 * stand-in and the same stamp. An older build that changes it stamps it anew, and its choice stands. A target has no
 * stand-in (it would be the other category's target): it travels in this section alone.
 *
 * Pure: no clock, no DOM, no storage.
 */

/** Each newer category and the one an older build files it under. Both are of one class, so a day scores the same. */
export const STAND_IN = Object.freeze({ social: 'entertainment', laundry: 'household' });

export const SECTION = 'newCategories';
const MAX_CELLS = 4000;
const MAX_STAMP = 1e14;

/** A category as every build knows it. */
export function standInOf(category) {
  return isNew(category) ? STAND_IN[category] : category;
}

function isNew(category) {
  return typeof category === 'string' && Object.hasOwn(STAND_IN, category);
}

/**
 * The value of a cell as an older build holds it: a category, or a line added by hand with its category. The merges
 * settle two cells of one stamp by these first, so they agree with an older build's; then `isNewer` puts the category
 * itself before its stand-in, so a device that held the stand-in takes the category once it knows it.
 */
export function oldForm(cell) {
  if (!isObject(cell)) return cell;
  if (isNew(cell.v)) return { ...cell, v: STAND_IN[cell.v] };
  if (isObject(cell.v) && isNew(cell.v.category)) return { ...cell, v: { ...cell.v, category: STAND_IN[cell.v.category] } };
  return cell;
}

export function isNewer(cell) {
  return oldForm(cell) !== cell;
}

/**
 * A file about to be written, its sections as the file lays them out: every newer category under its stand-in, and the
 * section that names them (left out when there is none). The file given is not changed.
 */
export function withStandIns(file) {
  const cells = {};
  const targets = {};
  const out = { ...file };
  delete out[SECTION];
  for (const [place, at] of PLACES) {
    const map = mapAt(out, at);
    if (!map) continue;
    const next = {};
    let any = false;
    for (const key of Object.keys(map)) {
      const cell = cellIn(place, map[key]);
      const old = oldForm(cell);
      if (old === cell) { next[key] = map[key]; continue; }
      cells[place + '/' + key] = { v: categoryOf(cell), at: cell.at };
      next[key] = place === 'added' ? old : { ...map[key], category: old };
      any = true;
    }
    if (any) putAt(out, at, next);
  }
  const held = mapAt(out, ['flows', 'targets']);
  if (held && Object.keys(held).some(isNew)) {
    const rest = {};
    for (const key of Object.keys(held)) (isNew(key) ? targets : rest)[key] = held[key];
    putAt(out, ['flows', 'targets'], Object.keys(rest).length ? rest : undefined);
    if (!Object.keys(out.flows).length) delete out.flows;
  }
  const section = {};
  if (Object.keys(cells).length) section.cells = cells;
  if (Object.keys(targets).length) section.targets = targets;
  if (Object.keys(section).length) out[SECTION] = section;
  return out;
}

/**
 * A file just parsed (untrusted), with its newer categories back in their places and the section gone; null when the
 * section is not one. What it names is put back unchecked: the sections' own readers check every cell after this.
 */
export function fromStandIns(raw) {
  if (!isObject(raw) || raw[SECTION] === undefined) return raw;
  const section = raw[SECTION];
  if (!isObject(section)) return null;
  const { cells = {}, targets = {} } = section;
  if (!isObject(cells) || !isObject(targets) || Object.keys(cells).length > MAX_CELLS) return null;
  const out = { ...raw };
  delete out[SECTION];
  for (const [place, at] of PLACES) {
    const map = mapAt(out, at);
    if (!map) continue;
    let next = null;
    for (const key of Object.keys(map)) {
      const name = place + '/' + key;
      if (!Object.hasOwn(cells, name)) continue;
      const note = cells[name];
      if (!isObject(note) || typeof note.v !== 'string' || !(Number.isFinite(note.at) && note.at >= 0 && note.at <= MAX_STAMP)) return null;
      const cell = cellIn(place, map[key]);
      // (a category a later build added is not known here either: its stand-in stands)
      if (!isNew(note.v) || !isObject(cell) || cell.at !== note.at || categoryOf(cell) !== STAND_IN[note.v]) continue;
      if (!next) next = { ...map };
      next[key] = place === 'added' ? { ...cell, v: { ...cell.v, category: note.v } } : { ...map[key], category: { ...cell, v: note.v } };
    }
    if (next) putAt(out, at, next);
  }
  const known = Object.keys(targets).filter(isNew);
  if (known.length) {
    if (out.flows !== undefined && !isObject(out.flows)) return null;
    const held = isObject(out.flows) ? out.flows.targets : undefined;
    if (held !== undefined && !isObject(held)) return null;
    const next = { ...held };
    for (const key of known) next[key] = targets[key];
    out.flows = { ...out.flows, targets: next };
  }
  return out;
}

/* ------------------------------------------------------------------ helpers */

/** Where the file holds a category, by the name its place has in the section. */
const PLACES = [
  ['rules', ['corrections', 'rules']], ['out', ['flowRules', 'out']], ['in', ['flowRules', 'in']],
  ['moves', ['corrections', 'moves']], ['added', ['flows', 'added']],
];

function cellIn(place, entry) {
  if (place === 'added') return entry;
  return isObject(entry) ? entry.category : undefined;
}

function categoryOf(cell) {
  return isObject(cell.v) ? cell.v.category : cell.v;
}

function mapAt(file, [part, name]) {
  return isObject(file[part]) && isObject(file[part][name]) ? file[part][name] : null;
}

/** Put a map back, copying what holds it (the file given is never changed); undefined takes the map out. */
function putAt(file, [part, name], map) {
  file[part] = { ...file[part], [name]: map };
  if (map === undefined) delete file[part][name];
}

function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}
