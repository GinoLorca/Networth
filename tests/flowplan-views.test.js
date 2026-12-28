/**
 * Money in and out, pass 4: the plan's section on the page (views/flowplan.js) in every state of the brief, both word
 * modes, set beside plan-states.txt word for word; cover mode; the form and the field; and what the plan took from Where
 * it went, Analysis and the Board. Every name and figure is invented.
 */

import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { PHRASES, TERMS, phrase, placeholders, say, term } from '../js/model/words.js';
import { CATEGORIES, categoryLabel } from '../js/model/schema.js';
import { all, byClass, first, parse, planOf, planText, textOf } from './helpers/plan-text.mjs';

const MODES = ['chess', 'finance'];
const EVERYTHING = 'everything: the sample as this pass leaves it, its cafe target kept to show the row';
const helper = (name) => fileURLToPath(new URL('./helpers/' + name, import.meta.url));
const run = async (name, ...args) => JSON.parse((await promisify(execFile)(process.execPath, [helper(name), ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })).stdout);

/** The section of every state as the brief gives it: '{name} · {mode}' -> its text. */
const WANT = {};
const pages = {};
const renderPlan = async (...args) => {
  const key = args.join(' ');
  if (!pages[key]) pages[key] = run('render-plan.mjs', ...args);
  return pages[key];
};
/** One state's page: from the run of them all in a mode, or on its own when the page is asked for another way. */
const page = async (state, mode, ...args) => {
  const markup = (await (args.length ? renderPlan(mode, ...args, 'only=' + state) : renderPlan(mode)))[state];
  assert.ok(markup && !markup.startsWith('ERROR'), state + ': ' + markup);
  return markup;
};
const readable = (markup) => textOf(parse(markup));

before(async () => {
  const text = await readFile(new URL('./helpers/plan-states.txt', import.meta.url), 'utf8');
  for (const block of text.split(/\n?=== /).filter(Boolean)) {
    const at = block.indexOf('\n');
    WANT[block.slice(0, at)] = block.slice(at + 1).replace(/\n+$/, '');
  }
  assert.equal(Object.keys(WANT).length, 24, '12 states, two modes');
});

/** Set the page's section beside the brief's text, both modes, and give its parsed section to `more`. */
async function reads(state, more = () => {}) {
  for (const mode of MODES) {
    const markup = await page(state, mode);
    assert.equal(planText(markup), WANT[state + ' · ' + mode], state + ', ' + mode);
    more(planOf(markup), mode, markup);
  }
}

const EMPTY = ['nothing set', 'nothing set, no source named', 'nothing on record', '130 days, nothing set, the pace under the win line'];
/** The heads of the parts ("Targets", "Objectives"), not the names of the three ways. */
const headings = (section) => all(section, (one) => one.tag === 'h3' && (one.attrs.class || '').split(' ').includes('fl-grp-head')).map((one) => textOf(one));

/* ------------------------------------------------------------------ the states */

test('V1: nothing set reads as an invitation: the lead, three ways in with one button each, no head for an empty part, no total, no bridge, no $0', async () => {
  for (const state of EMPTY) await reads(state, (section, mode) => {
    const ways = byClass(section, 'fl-p-way');
    assert.equal(ways.length, 3, state);
    for (const one of ways) assert.equal(all(one, (x) => x.tag === 'button' && !(x.attrs.class || '').split(' ').includes('chip')).length + all(one, (x) => x.tag === 'summary').length, 1, state + ': one button');
    assert.deepEqual(headings(section), [], state);
    for (const cls of ['fl-p-total', 'fl-p-bridge', 'fl-p-goal', 'bar']) assert.equal(byClass(section, cls).length, 0, state + ': ' + cls);
    assert.doesNotMatch(textOf(section), /\$0(?![.\d])/, state);
    assert.ok(textOf(section).includes(phrase('flows.plan.lead.add', mode)), state);
  });
});

test('V2: with no source named the third way adds one, a suggestion pointed at when one is shown; nothing on record gives no figure at all', async () => {
  await reads('nothing set, no source named', (section) => {
    const goal = byClass(section, 'fl-p-way')[2];
    assert.deepEqual(all(goal, (one) => one.tag === 'button').map((one) => [one.attrs['data-action'], one.attrs['data-sheet'], one.attrs['data-id']]), [['app.sheet', 'inlet', undefined]]);
  });
  await reads('nothing on record', (section) => {
    assert.equal(all(section, (one) => 'data-fig' in one.attrs || (one.attrs.class || '').split(' ').includes('fig')).length, 0, 'no amount');
    assert.equal(byClass(section, 'an-scn').length, 0);
  });
  // with sources, the way opens on a chip for each, and a chip opens that source's sheet at its goal
  await reads('nothing set', (section) => {
    const chips = byClass(byClass(section, 'fl-p-way')[2], 'chip');
    assert.ok(chips.length >= 4 && chips.every((one) => one.attrs['data-sheet'] === 'inlet' && one.attrs['data-at'] === 'goal' && one.attrs['data-id']));
  });
});

for (const [name, state] of [['V3: only cuts', 'only cuts'], ['V4: only targets', 'only targets'], ['V5: only objectives', 'only goals (one met, one a year, a prospect)'], ['V6: everything', EVERYTHING],
  ['V7: 9 days on record', 'a record of 9 days'], ['V7: 20 days on record', 'a record of 20 days'], ['V7: a pace inside the win line with every target held', '130 days, the pace under the win line, the target held, a goal short'],
  ['V7: a cut that stopped, and a One-off', 'a cut that stopped, a One-off with a goal']]) {
  test(name + ' reads as the brief gives it, in both word modes', async () => { await reads(state); });
}

test('the rows beside the brief\'s states: a cut before a pace, a win line before one, three names of many, pending money, a year with nothing in it', async () => {
  const text = async (state) => planText(await page(state, 'chess'));
  const young = await text('a cut before a pace');
  assert.match(young, /^Marked to cut +≈\$45 a month\n {2}Larkspur Yoga no charge yet$/m);
  assert.doesNotMatch(young, /^If |≈\$45 a month more/m, 'no total and no bridge from 13 days');
  assert.match(young, /\[SCENARIO\]/, 'what a cut would free is a what-if figure');
  assert.match(await text('a win line before a pace'), /^The daily game +—\n {2}win line \$7 a day · a pace is read from day 14 on record; 9 so far$/m);
  // a target on the daily game's category alone is named in the invitation too, where it can be cleared
  const only = await text('only a daily-game target');
  assert.match(only, /\[A cut\]/);
  assert.match(only, /^ {2}Coffee & cafes, \$120: part of the daily game, .*\(Clear it\)$/m);
  const many = await text('many lines marked');
  assert.match(many, /^ {2}[^·\n]+ · [^·\n]+ · [^·\n]+ · and 2 more$/m, 'three lines to cut, then the rest counted');
  assert.match(many, /^ {2}[^·\n]+ · [^·\n]+ · [^·\n]+ · and 2 more · counted once you mark it Cut$/m);
  assert.doesNotMatch(many, /Auto loan|Card payment/i, 'the loan on record and a card\'s payment, marked as well, are in neither count');
  assert.match(await text('pending money'), /≈\$22,000 came in; ≈\$22,000 of it is steady pay/, 'a paycheck not posted is no certain figure');
  const quiet = await text('quiet for a year');
  assert.match(quiet, /\[empty bar\] ≈\$0 a month, over the last 365 days, last paid Jun\s1,\s2025$/m);
  assert.doesNotMatch(quiet, /no money on record yet/, 'the source was paid, 17 months ago');
  assert.match(await text('quiet for a year, a goal a year'), /\[empty bar\] \$0 in the last 365 days, last paid Jun\s1,\s2025$/m);
  assert.doesNotMatch(await text(EVERYTHING), /last paid/, 'nothing is said of a source that is paid still');
});

test('a cut that frees nothing is counted nowhere and said for what it is, on the plan and on the Book; a day of another year says its year', async () => {
  const state = 'cut lines that free nothing';
  for (const mode of MODES) {
    const text = planText(await page(state, mode));
    // two lines of $60.00 a month and $120.00 a year; the yearly one is next charged in another year
    assert.match(text, /^Marked to cut +≈\$70 a month\n {2}Harbor Gym next Dec 4 · Tern Weather next Mar 2, 2027\n {2}Stopped, and no longer counted: Lantern Radio, last charged Aug 8; Larkspur Yoga, never charged; Copperleaf Video, last charged Dec 8, 2025\n {2}Not counted: Car loan pays down a debt; Card autopay pays a card$/m, mode);
    assert.doesNotMatch(text, /Under review|Willow/, 'a line under review that stopped is nothing to free');
    assert.match(text, /^If the cuts hold +≈\$70 a month · ≈\$840 a year$/m);
    // the Book's two rows count the same lines, and name the others apart; a verdict that frees nothing has no amount
    const rows = Object.fromEntries(all(parse(await page(state, mode, 'view=book')), (one) => one.tag === 'li' && ['review', 'cut'].includes(one.attrs['data-key'])).map((one) => [one.attrs['data-key'], textOf(one)]));
    assert.deepEqual(rows, { review: 'Under review 1 stopped', cut: 'Marked to cut 2 lines · ≈$840.00 a year · 3 stopped · 2 toward a debt ≈$70.00' }, mode);
  }
  // Hanging pieces names a charge after a cut by the same rule, and so do the bills' next days
  const code = await readFile(new URL('../js/views/flows.js', import.meta.url), 'utf8');
  assert.doesNotMatch(code, /fmtDate\((?:c\.day|c\.cut|line\.next|item\.next)/, 'each of them says its year when it is not this one');
});

test('a line whose cut would free nothing says why, on its sheet and in the plan, in the same words; any other says that it counts', async () => {
  const state = 'only lines that free nothing';
  for (const mode of MODES) {
    // the owner has just marked them: the plan names both, counts neither, and no longer invites a cut it would not count
    const text = planText(await page(state, mode));
    assert.match(text, /^Marked to cut +\n {2}Not counted: Alderline Equip Finance Loan Pymt pays down a debt; Scheduled Transfer To Northlight Visa pays a card$/m, mode);
    assert.doesNotMatch(text, /its cost a month joins the plan|If the cuts/, mode);
    const says = async (name) => /A note to yourself[^]*?(?=\s*(?:Counts for|Purpose|Paid toward|Account|<|$))/.exec(textOf(parse(await page(state, mode, 'sheet=' + name)))) || [''];
    assert.match((await says('Alderline Equip Finance Loan Pymt'))[0], /^A note to yourself, and no figure changes\. Not counted in the plan: this line pays down a debt\./, mode);
    assert.match((await says('Scheduled Transfer To Northlight Visa'))[0], /^A note to yourself, and no figure changes\. Not counted in the plan: this line pays a card\./, mode);
    assert.match((await says('Netflix'))[0], /^A note to yourself\. A line marked Cut counts in the plan until it stops, and changes no other figure;/, mode);
    // each reason reads as a sentence after a line's name, in both places
    for (const why of ['payment', 'transfer', 'debt', 'game']) assert.match(phrase('book.idle.' + why, mode), /^(?:pays|goes|is) [a-z ]+$/);
  }
});

test('a cut line on an account the owner has hidden is counted, and nothing is said of its days, which no page shows', async () => {
  for (const mode of MODES) {
    const text = planText(await page('lines on a hidden card', mode));
    assert.match(text, /^Marked to cut +≈\$13 a month\n {2}Kitefield Cloud\n {2}Stopped, and no longer counted: Lantern Radio$/m, mode);
    assert.doesNotMatch(text, /no charge yet|never charged/, mode);
  }
});

test('marking a line to cut changes no share under Where it went: the money was spent; the plan\'s own row leaves it out and says so', async () => {
  const share = (markup) => (/(\d+%) of the target/.exec(textOf(byClass(parse(markup), 'fl-cat').find((one) => one.attrs['data-key'] === 'entertainment'))) || [])[1];
  const kept = await page('a target, its line kept', 'chess');
  const cut = await page('a target, its line marked cut', 'chess');
  assert.equal(share(kept), '80%');
  assert.equal(share(cut), '80%');
  assert.match(planText(cut), /^Entertainment +\$\[50\] +held\n {2}pace ≈\$0 a month · under it by ≈\$50 a month · without the lines marked to cut$/m);
});

/* ------------------------------------------------------------------ honesty and cover */

/** An amount as the page prints one: a figure of a row (.fig), or one inside a sentence (data-fig). */
const isFigure = (one) => one.tag === 'span' && ('data-fig' in one.attrs || (one.attrs.class || '').split(' ').includes('fig')) && !('data-cover-keep' in one.attrs);

/** Every amount of a page's section that is not in an element cover mode covers. */
function bareAmounts(section) {
  const covered = (one) => !('data-cover-keep' in one.attrs) && ('data-fig' in one.attrs || ['fig', 'row-value'].some((cls) => (one.attrs.class || '').split(' ').includes(cls)));
  return (textOf(section, covered).match(/\$\s?\d[\d,.]*/g) || []);
}

test('V8: under cover no amount is left in the section, its fields or its labels; what cover keeps holds none', async () => {
  for (const mode of MODES) for (const [state, markup] of Object.entries(await renderPlan(mode, 'cover'))) {
    const section = planOf(markup);
    assert.deepEqual(bareAmounts(section), [], state);
    for (const one of all(section, () => true)) {
      if ('data-cover-keep' in one.attrs) assert.doesNotMatch(textOf(one), /\$/, state);
      for (const name of ['aria-label', 'title']) if (one.attrs[name]) assert.doesNotMatch(one.attrs[name], /\$\s?\d/, state + ': ' + one.attrs[name]);
      if (one.tag === 'input' && one.attrs.value && one.attrs['data-field'] !== 'takeHome') assert.ok('data-fig' in one.attrs, state + ': a filled amount field');
    }
  }
});

test('V8: every estimate is italic with ≈, and SCENARIO stands on the head only while a what-if figure shows, on the bridge always', async () => {
  for (const mode of MODES) for (const [state, markup] of Object.entries(await renderPlan(mode))) {
    const section = planOf(markup);
    const figures = all(section, isFigure);
    assert.ok(figures.length || state === 'nothing on record', state);
    for (const one of figures) assert.equal(textOf(one).startsWith('≈'), (one.attrs.class || '').split(' ').includes('est'), state + ': ' + textOf(one));
    const head = byClass(section, 'sec-head')[0];
    const marked = byClass(head, 'an-scn').length === 1;
    const text = planText(markup);
    const supposed = /would free ≈|^Marked to cut +≈|^If .*≈|short ≈/m.test(text);
    assert.equal(marked, supposed, state + ', ' + mode);
    const bridge = byClass(section, 'fl-p-bridge');
    assert.ok(bridge.length <= 1 && bridge.every((one) => byClass(one, 'an-scn').length === 1), state);
    assert.equal(byClass(section, 'an-scn').length, (marked ? 1 : 0) + bridge.length, state);
  }
  // roman: the owner's own amounts, the win lines and a charge the bank posted
  const roman = all(planOf(await page(EVERYTHING, 'chess')), (one) => isFigure(one) && !(one.attrs.class || '').split(' ').includes('est')).map((one) => textOf(one));
  assert.deepEqual(roman, ['$9.99', '$8', '$6', '$120', '$1,000', '$100,000', '$49,056', '$735']);
});

/* ------------------------------------------------------------------ the form and the field */

test('V9: a target set, changed, cleared and refused, each its own Undo; the form, its category chosen from Where it went', async () => {
  const steps = Object.fromEntries((await run('plan-actions.mjs')).map((one) => [one.label, one]));
  const at = (label) => steps[label];
  const bad = phrase('flows.toast.target.bad', 'chess');
  const none = phrase('flows.toast.target.none', 'chess');
  assert.deepEqual([at('changed').targets, at('changed').toast], [{ entertainment: 8550, cafe: 12000 }, { message: 'Target set: Entertainment.', action: 'Undo' }]);
  assert.deepEqual(at('changed, undone').targets, { entertainment: 6000, cafe: 12000 });
  assert.deepEqual([at('changed, undone').cell.v, at('changed, undone').cell.undo, at('changed, undone').toast.message], [6000, true, 'Undone: Target changed.'], 'and the Undo travels');
  assert.deepEqual([at('the same amount').toasts, at('the same amount').field], [0, '60'], 'nothing to say');
  for (const label of ['no amount', 'more than any amount']) assert.deepEqual([at(label).targets.entertainment, at(label).toast, at(label).field], [6000, { message: bad, action: null }, '60'], label);
  assert.deepEqual([at('emptied').targets, at('emptied').toast.message], [{ cafe: 12000 }, 'No target now: Entertainment.']);
  assert.equal(at('emptied, undone').targets.entertainment, 6000);
  assert.deepEqual(at('set to 0').targets, { cafe: 12000 });
  assert.deepEqual([at('Clear it').targets, at('Clear it').toast.message], [{}, 'No target now: Coffee & cafes.']);
  for (const label of ['Clear it again', 'no such category']) assert.deepEqual([at(label).targets, at(label).toasts], [{}, 0], label);
  // a target that leaves the page takes no focus with it: it goes to the target after it, else to the way to add one; and
  // it stays where the owner has moved it to
  for (const label of ['emptied', 'set to 0', 'Clear it']) assert.deepEqual(at(label).seen, ['focus add'], label);
  assert.deepEqual([at('emptied, a target after it').seen, at('emptied, the focus moved on').seen], [['focus the target after it'], []]);
  // the form: opened on its first field, and its category is its own from then on, the one it opened on or the one chosen
  assert.deepEqual([at('the form').seen, at('the form').form], [['scroll form', 'focus category'], { cat: 'shopping' }]);
  assert.deepEqual([at('its category chosen by hand').form, at('no such category to choose').form, at('its button').form, at('a choice with no form open').form], [{ cat: 'transit' }, { cat: 'transit' }, null, null]);
  // from Where it went with the category chosen, on the amount
  assert.deepEqual([at('the form from Where it went').form, at('the form from Where it went').select, at('the form from Where it went').seen], [{ cat: 'transit' }, 'transit', ['scroll form', 'focus amount']]);
  for (const label of ['saved with no amount', 'saved with 0', 'saved with words', 'saved on the daily game']) assert.deepEqual([at(label).targets, at(label).toast.message, at(label).form], [{}, none, { cat: 'transit' }], label + ': refused, the form stays');
  for (const label of ['saved with no amount', 'saved with 0', 'saved with words']) assert.deepEqual(at(label).seen, ['focus amount'], label + ': to type it');
  assert.ok(none !== bad && !/leave it empty/.test(none), 'an empty form asks for an amount, and never says to leave it empty');
  assert.deepEqual([at('saved').targets, at('saved').toast.message, at('saved').form, at('saved').seen], [{ transit: 125050 }, 'Target set: Transit.', null, ['focus add']]);
  assert.deepEqual(at('saved, undone').targets, {});
  assert.deepEqual([at('cancelled').form, at('cancelled').seen], [null, ['focus add']]);
  assert.deepEqual([at('its own button').form, at('its own button again').form], [{ cat: null }, null], 'the button it opens under closes it');
  // the amount typed is held as the category is, so the form keeps both when it moves with what is around it
  assert.deepEqual([at('an amount typed').form, at('another category, the amount kept').form, at('asked for from Where it went, the amount kept').form, at('an amount with no form open').form],
    [{ cat: 'transit', amount: '300' }, { cat: 'gifts', amount: '300' }, { cat: 'transit', amount: '300' }, null]);
  // no amount in any toast, under cover or not
  for (const one of [...Object.values(steps), ...(await run('plan-actions.mjs', 'cover'))]) if (one.toast) assert.doesNotMatch(one.toast.message, /\$/, one.label);
});

test('V9: the amount typed is covered as every amount is, an empty field draws no bar, and it stays through a redraw, in the invitation and in the plan', async () => {
  for (const mode of MODES) for (const state of ['nothing set', EVERYTHING]) {
    const field = async (...args) => first(first(planOf(await page(state, mode, 'form=groceries', ...args)), (one) => one.tag === 'form'), (one) => one.attrs.name === 'amount').attrs;
    const [empty, typed] = [await field(), await field('amount=300')];
    assert.deepEqual([empty.value, typed.value], ['', '300'], state);
    for (const attrs of [empty, typed]) {
      assert.ok('data-fig' in attrs, 'cover mode covers a field that is marked');
      assert.ok(attrs.placeholder, 'and leaves one that shows its placeholder: nothing is in it');
      assert.equal(attrs['data-input'], 'flows.target-amount');
    }
  }
  // the rule those two marks answer to, and the section's other amount fields
  const css = await readFile(new URL('../css/components.css', import.meta.url), 'utf8');
  assert.match(css, /\[data-cover\] :is\(\.money-input, input\[data-fig\]\):not\(:focus\):not\(:placeholder-shown\) \{/);
  assert.match(css, /\[data-cover\] :is\(\.fig, [^{]*\[data-fig\]\):not\(\[data-cover-keep\], \.x-legend > \*, input\) \{\n {2}color: transparent/, 'and what is typed can be read while it is typed');
  for (const name of ['sheet-inlet', 'sheet-recurring', 'flowplan', 'parts']) {
    const code = await readFile(new URL('../js/views/' + name + '.js', import.meta.url), 'utf8');
    for (const [input] of code.matchAll(/<input[^\n]*inputmode="decimal"[^\n]*/g)) assert.match(input, / data-fig[ >]/, name + ': ' + input.slice(0, 90));
  }
});

test('V9: the form offers every category with no target outside the daily game and Uncategorized, by class, the one asked for chosen', async () => {
  const states = ['nothing set', EVERYTHING, 'a record of 9 days'];
  for (const mode of MODES) for (const [state, markup] of Object.entries(await renderPlan(mode, 'form', ...states.map((one) => 'only=' + one)))) {
    const form = first(planOf(markup), (one) => one.tag === 'form');
    assert.ok(form, state);
    const keys = all(form, (one) => one.tag === 'option').map((one) => one.attrs.value);
    const held = all(planOf(markup), (one) => one.attrs['data-change'] === 'flows.target').map((one) => one.attrs['data-cat']);
    const want = Object.keys(CATEGORIES).filter((key) => key !== 'other' && CATEGORIES[key].klass !== 'game' && !held.includes(key));
    assert.deepEqual([...keys].sort(), want.sort(), state);
    assert.deepEqual(all(form, (one) => one.tag === 'optgroup').map((one) => CATEGORIES[all(one, (x) => x.tag === 'option')[0].attrs.value].klass), ['want', 'need', 'oneoff', 'book'], state);
    assert.deepEqual(all(form, (one) => 'selected' in one.attrs).map((one) => one.attrs.value), ['gifts'], state);
    // in the invitation the form opens under its own way, elsewhere under its button
    const way = byClass(planOf(markup), 'fl-p-way')[1];
    if (way) assert.ok(first(way, (one) => one.tag === 'form'), state);
    const button = first(planOf(markup), (one) => one.attrs.id === 'fl-target-add');
    assert.equal(button.attrs['aria-expanded'], 'true', state);
  }
});

test('V9: the form\'s category is the one it opened on, over any period and whatever another device has set since; its button names the one it opens on', async () => {
  for (const mode of MODES) for (const period of ['p=30', 'p=365']) {
    for (const kept of ['insurance', 'entertainment']) { // entertainment holds a target in this state: set on another device while the form was open
      const form = first(planOf(await page(EVERYTHING, mode, 'form=' + kept, period)), (one) => one.tag === 'form');
      const select = first(form, (one) => one.tag === 'select');
      assert.deepEqual(all(form, (one) => 'selected' in one.attrs).map((one) => one.attrs.value), [kept], kept + ', ' + period);
      assert.equal(select.attrs['data-change'], 'flows.target-cat', 'a category chosen by hand is kept too');
    }
    // the button carries the category the form begins with: the widest with no target now
    const closed = planOf(await page(EVERYTHING, mode, period));
    const button = first(closed, (one) => one.attrs.id === 'fl-target-add');
    assert.ok(Object.hasOwn(CATEGORIES, button.attrs['data-first']) && CATEGORIES[button.attrs['data-first']].klass !== 'game', button.attrs['data-first']);
    assert.ok(!('data-cat' in button.attrs), 'and the focus begins on the category, not on the amount');
  }
});

test('a sheet that took the button it was opened from off the page gives the focus to the heading of its section, never to nothing', async () => {
  const left = await run('sheet-home-focus.mjs');
  assert.deepEqual(left, { stays: ['the sheet', 'the button'], gone: ['the sheet', 'the heading'], nowhere: ['the sheet', 'nothing'], untouched: ['the sheet', 'nothing'] });
  // the plan's heading is one that can take it, and a target of the daily game's category can take the focus of one cleared before it
  const plan = planOf(await page(EVERYTHING, 'chess'));
  assert.equal(first(plan, (one) => one.tag === 'h2' && one.attrs.id === 'fl-plan-h').attrs.tabindex, '-1');
  assert.equal(first(plan, (one) => one.attrs.id === 'fl-t-cafe').attrs.tabindex, '-1');
});

/* ------------------------------------------------------------------ what the plan took from other places */

test('V10: Where it went has no field: a category outside the daily game sets its target in the plan or names the one it has, and its share is the plan\'s pace', async () => {
  for (const mode of MODES) for (const period of ['30', '365']) {
    const markup = await page(EVERYTHING, mode, 'p=' + period);
    const went = first(parse(markup), (one) => (one.attrs.class || '').split(' ').includes('fl-went'));
    assert.equal(all(went, (one) => one.tag === 'input' && one.attrs.name !== 'exp-scope').length, 0);
    const rows = byClass(went, 'fl-cat');
    assert.ok(rows.length > 6);
    const linked = Object.fromEntries(rows.map((one) => [one.attrs['data-key'], byClass(one, 'fl-target').map((x) => first(x, (y) => y.tag === 'button'))[0] || null]));
    for (const [key, button] of Object.entries(linked)) {
      if (key === 'other' || CATEGORIES[key].klass === 'game') { assert.equal(button, null, key + ': its one budget is the win line'); continue; }
      if (key === 'entertainment') {
        assert.deepEqual([textOf(button), button.attrs['data-action'], button.attrs['data-to']], [say('flows.went.target.have', mode, { amount: '$60' }), 'flows.go', 'fl-t-entertainment']);
      } else assert.deepEqual([textOf(button), button.attrs['data-action'], button.attrs['data-cat']], [phrase('flows.plan.way.target.go', mode), 'flows.target-new', key]);
    }
    // the share: the plan's pace over the target, whatever the period; the daily game's target has none
    const pace = Number(/pace ≈\$(\d+) a month(?! · under)/.exec(planText(markup).split('Entertainment')[1])[1]);
    const share = (key) => (/(\d+)% of the target/.exec(textOf(rows.find((one) => one.attrs['data-key'] === key))) || [])[1];
    assert.equal(Number(share('entertainment')), Math.round(pace / 60 * 100), period + ' days');
    assert.equal(share('cafe'), undefined);
    // the target's row takes the focus the link gives it
    assert.ok('tabindex' in first(planOf(markup), (one) => one.attrs.id === 'fl-t-entertainment').attrs);
  }
});

test('V10: Analysis has no ladder and no target; the Board draws the ladder still, an estimate while money in it is not at the bank, and leads to the plan', async () => {
  for (const mode of MODES) {
    const analysis = await page(EVERYTHING, mode, 'view=analysis');
    assert.doesNotMatch(readable(analysis), /Income ladder|Take-home share/);
    assert.doesNotMatch(analysis, /analysis\.target|an-ladder|takeHome/);
    for (const [state, est] of [[EVERYTHING, true], ['a record of 20 days', false], ['130 days, nothing set, the pace under the win line', false], ['pending money', true]]) {
      const board = parse(await page(state, mode, 'view=board'));
      const band = first(board, (one) => one.attrs['aria-labelledby'] === 'b-ladder');
      const link = first(band, (one) => one.tag === 'a');
      assert.deepEqual([textOf(link), link.attrs.href, link.attrs['data-action'], link.attrs['data-go'], link.attrs['data-to']], [phrase('flows.plan', mode), '#/flows', 'flows.go', '#/flows', 'fl-plan-h']);
      const got = first(byClass(band, 'rung-note')[0], (one) => 'data-fig' in one.attrs);
      assert.equal(textOf(got).startsWith('≈'), est, state);
      assert.equal((got.attrs.class || '').includes('est'), est, state);
      assert.ok(byClass(band, 'rung').length >= 5, 'every rung and You');
    }
    // one figure, one window: the Board and the plan's line call it by the same words
    assert.match(readable(await page(EVERYTHING, mode, 'view=board')), /received in the last 365 days, grossed up for what is withheld\./);
    assert.match(planText(await page(EVERYTHING, mode)), /^Income ladder · .* gross a year, over the last 365 days/m);
  }
});

test('V10: the contents line leads to Out, In and Plan by their headings, and each can take the focus', async () => {
  for (const mode of MODES) {
    const markup = await page('nothing set', mode);
    const tree = parse(markup);
    const nav = byClass(tree, 'fl-contents')[0];
    assert.equal(nav.attrs['aria-label'], phrase('flows.contents.aria', mode));
    assert.deepEqual(all(nav, (one) => one.tag === 'button').map((one) => [textOf(one), one.attrs['data-action'], one.attrs['data-to']]),
      [['Out', 'flows.go', 'fl-went-h'], ['In', 'flows.go', 'fl-in-h'], ['Plan', 'flows.go', 'fl-plan-h']]);
    assert.doesNotMatch(markup, /href="#fl-/, 'the hash is the router\'s');
    for (const id of ['fl-went-h', 'fl-in-h', 'fl-plan-h', 'fl-subs-h']) assert.equal(first(tree, (one) => one.attrs.id === id).attrs.tabindex, '-1', id);
    // the section is the page's last, under both columns
    const last = parse(markup).children.filter((one) => typeof one === 'object')[0].children.filter((one) => typeof one === 'object').pop();
    assert.equal(last.attrs.id, 'fl-plan');
  }
  const steps = Object.fromEntries((await run('plan-actions.mjs')).map((one) => [one.label, one.seen]));
  assert.deepEqual(steps['to the plan'], ['scroll plan', 'focus plan']);
  assert.deepEqual(steps['to the plan from the Board'], ['open #/flows', 'scroll plan', 'focus plan']);
  assert.deepEqual(steps['to a part that is not there'], []);
});

test('a goal opened from the plan opens its source\'s sheet at the goal; a chip that opens one wraps its name', async () => {
  const sheet = await readFile(new URL('../js/views/sheet-inlet.js', import.meta.url), 'utf8');
  assert.match(sheet, /name="goal"[^\n]*autofocus: !!\(params && params\.at === 'goal'\)/);
  const css = await readFile(new URL('../css/views/flows.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.fl-q-chips \.chip \{[^}]*white-space: normal/);
  const picks = byClass(planOf(await page('only cuts', 'chess')), 'fl-p-pick');
  assert.ok(picks.length === 1 && byClass(picks[0], 'fl-q-chips').length === 1);
});

test('the ladder says what the rest is only when there is a rest, each of its sentences whole; a goal\'s days are the ones it is read over', async () => {
  for (const mode of MODES) {
    const how = async (state, ...args) => textOf(byClass(planOf(await page(state, mode, ...args)), 'fl-p-how')[0]);
    const rest = phrase('flows.plan.ladder.rest', mode);
    // the sample: steady pay and more beside it, some of it cash
    const all3 = await how(EVERYTHING);
    assert.ok(all3.includes('. ' + rest + ' '), all3);
    // steady pay alone: there is no rest to count
    const steady = await how('130 days, nothing set, the pace under the win line');
    assert.ok(!steady.includes(rest) && /\.$/.test(steady), steady);
    for (const one of [all3, steady]) assert.doesNotMatch(one, /\. ·|· \S[^·]*\.$/, 'a sentence is never strung on a dot');
    // one amount for one stretch: the goal and the ladder both read the last 365 days
    assert.match(phrase('flows.plan.goal.year', mode) + phrase('flows.plan.goal.got', mode), /last 365 days.*last 365 days/s);
    assert.doesNotMatch(planText(await page(EVERYTHING, mode)), /12 months/);
  }
});

test('the bar of an objective is drawn in the page\'s ink; the plus signs of the section are one; Analysis starts its count of moves at the left', async () => {
  const bars = byClass(planOf(await page(EVERYTHING, 'chess')), 'fl-p-bar');
  assert.ok(bars.length && bars.every((one) => one.attrs.class.split(' ').includes('bar-ink')));
  const flows = await readFile(new URL('../css/views/flows.css', import.meta.url), 'utf8');
  assert.match(flows, /\.fl-plan \.fl-s-gone > summary::before \{ font: inherit; color: inherit; \}/);
  const analysis = await readFile(new URL('../css/views/analysis.css', import.meta.url), 'utf8');
  // the wider gap stands only where the section has the room: on a phone with the type enlarged it made the page slide
  assert.match(analysis, /\n@container \(min-width: 600px\) \{\n {2}\.an-opp-tally \{ justify-content: start; column-gap: var\(--s-6\); \}\n\}/);
  assert.doesNotMatch(analysis, /\n\.an-opp-tally \{[^}]*(?:justify-content|column-gap)/);
});

/* ------------------------------------------------------------------ the words */

test('V11: every phrase of the plan is on the page or in its actions, in both modes, and the glossary names it as the page does', async () => {
  const code = await readFile(new URL('../js/views/flowplan.js', import.meta.url), 'utf8');
  // a key built from a part of the state is spelled by its stem
  const stems = [...code.matchAll(/'(flows\.(?:plan|contents|toast\.target)\.(?:[\w.]*\.)?)' \+/g)].map((m) => m[1]);
  for (const key of Object.keys(PHRASES).filter((one) => /^flows\.(plan|contents|toast\.target|undo\.target)(\.|$)/.test(one))) {
    const heads = ['flows.plan.targets.note', 'flows.plan.goals.note'];
    assert.ok(code.includes("'" + key + "'") || stems.some((stem) => key.startsWith(stem)) || heads.includes(key), key + ' is used');
    assert.deepEqual(placeholders(PHRASES[key].finance), placeholders(PHRASES[key].chess), key);
  }
  for (const mode of MODES) {
    const text = readable(await page(EVERYTHING, mode));
    assert.equal(term('plan', mode), phrase('flows.plan', mode));
    assert.ok(text.includes(term('plan', mode)));
    // the glossary's Target is one of the page's Targets, and the button's
    assert.ok(phrase('flows.plan.targets', mode).startsWith(term('category-target', mode)));
    assert.equal(term('objective', mode) + 's', phrase('flows.plan.goals', mode));
    assert.ok(text.includes(categoryLabel('entertainment')));
  }
  assert.match(TERMS.find((one) => one.key === 'flows').meaning, /the income sources and the plan\.$/);
  assert.doesNotMatch(TERMS.find((one) => one.key === 'analysis').meaning, /ladder/);
});

test('V11: the Book and a line\'s sheet no longer say that a verdict changes no figure', async () => {
  const book = readable(await page(EVERYTHING, 'chess', 'view=book'));
  assert.match(book, /A verdict is a note to yourself: a line marked Cut counts in the plan while cutting it would free money, and no other figure changes; tap it again to clear it\./);
  for (const mode of MODES) assert.match(phrase('recurring.verdict', mode), /A line marked Cut counts in the plan until it stops, and changes no other figure/);
});
