/**
 * The plan's section, from the page's markup back to plain text: the form plan-states.txt is written in, so a test can
 * set the page beside it word for word. It reads our own templates' output, which is well formed.
 */

const VOID = new Set(['input', 'br', 'hr', 'img']);
const ENTITIES = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };
const decode = (text) => text.replace(/&(?:amp|lt|gt|quot|#39);/g, (one) => ENTITIES[one]);

/** A tree of { tag, attrs, children } and strings. */
export function parse(markup) {
  const root = { tag: '', attrs: {}, children: [] };
  const stack = [root];
  for (const m of markup.matchAll(/<\/([\w-]+)>|<([\w-]+)((?:\s+[\w:.-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (m[1]) { if (top.tag !== m[1]) throw new Error('</' + m[1] + '> closes <' + top.tag + '>'); stack.pop(); continue; }
    if (m[5] !== undefined) { top.children.push(decode(m[5])); continue; }
    const attrs = {};
    for (const a of m[3].matchAll(/([\w:.-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = decode(a[2] === undefined ? '' : a[2]);
    const node = { tag: m[2], attrs, children: [] };
    top.children.push(node);
    if (!VOID.has(m[2]) && !m[4]) stack.push(node);
  }
  if (stack.length !== 1) throw new Error('<' + stack[stack.length - 1].tag + '> is not closed');
  return root;
}

const has = (node, cls) => (' ' + (node.attrs.class || '') + ' ').includes(' ' + cls + ' ');
const nodes = (node) => node.children.filter((one) => typeof one === 'object');

/** Every node under `node` that passes, in order. */
export function all(node, test) {
  return nodes(node).flatMap((one) => [...(test(one) ? [one] : []), ...all(one, test)]);
}
export const first = (node, test) => all(node, test)[0] || null;
export const byClass = (node, cls) => all(node, (one) => has(one, cls));

/** What a reader sees of a node: a separator is " · ", and what `skip` names is left out. */
export function textOf(node, skip = () => false) {
  const raw = (one) => (typeof one === 'string' ? one : skip(one) ? '' : one.tag === 'i' && has(one, 'sep') ? ' · ' : one.children.map(raw).join(''));
  return raw(node).replace(/\s+/g, ' ').trim();
}

/** The plan's section of a page, parsed; null when the page has none. */
export function planOf(page) {
  return first(parse(page), (one) => one.attrs.id === 'fl-plan');
}

/** The section as plan-states.txt writes it. */
export function planText(page) {
  const section = planOf(page);
  const out = [];
  const row = (a, b) => out.push(a.padEnd(26) + b);
  const isEm = (one) => one.tag === 'em';
  const value = (node) => { const v = byClass(node, 'fl-p-fig')[0]; return v ? textOf(v) : ''; };
  const head = first(section, (one) => one.tag === 'h2');
  const tag = first(section, (one) => has(one, 'sec-head')).children.some((one) => typeof one === 'object' && has(one, 'an-scn'));
  row(textOf(head).toUpperCase(), '   ' + (tag ? '[SCENARIO]' : ''));
  const clear = (li) => out.push('  ' + textOf(first(li, (one) => one.tag === 'p'), (one) => one.tag === 'button') + '   (' + textOf(first(li, (one) => one.tag === 'button')) + ')');
  const visit = (node) => {
    for (const one of nodes(node)) {
      if (has(one, 'sec-head')) continue;
      if (has(one, 'fl-p-lead') || has(one, 'fl-note')) out.push('  ' + textOf(one));
      else if (one.tag === 'li' && has(one, 'row')) {
        const label = byClass(one, 'row-label')[0];
        row(textOf(label, isEm), value(one));
        for (const note of all(label, isEm)) out.push('  ' + textOf(note));
      } else if (has(one, 'fl-p-way')) {
        const act = first(byClass(one, 'fl-p-way-act')[0], (x) => x.tag === 'button' || x.tag === 'summary');
        out.push('  [' + textOf(byClass(one, 'fl-p-way-name')[0]) + '] ' + textOf(byClass(one, 'fl-s-why')[0]) + '   (' + textOf(act) + ')');
      } else if (one.tag === 'h3') out.push(textOf(one).toUpperCase());
      else if (has(one, 'fl-p-goal')) {
        const focus = byClass(one, 'fl-in-focus')[0];
        row(textOf(first(one, (x) => x.tag === 'button')) + (focus ? ' [' + textOf(focus) + ']' : ''), value(one));
        const [rate, gap] = byClass(one, 'fl-s-why').map((x) => textOf(x));
        const bar = byClass(one, 'bar')[0];
        out.push('  [' + (nodes(bar).length ? /^(.*?%)/.exec(bar.attrs['aria-label'])[1] : 'empty') + ' bar] ' + rate);
        if (gap) out.push('  ' + gap);
      } else if (one.tag === 'li' && has(one, 'fl-s-item')) {
        const input = first(one, (x) => x.tag === 'input');
        if (!input) { clear(one); continue; }
        row(textOf(byClass(one, 'fl-p-name')[0], (x) => has(x, 'an-in')) + '  $[' + input.attrs.value + ']', value(one));
        out.push('  ' + textOf(byClass(one, 'fl-s-why')[0]));
      } else if (has(one, 'fl-s-new')) out.push('  ' + textOf(one));
      else if (has(one, 'fl-p-none')) out.push(textOf(one));
      else if (has(one, 'fl-p-total')) row(textOf(byClass(one, 'fl-p-if')[0]), textOf(byClass(one, 'fl-p-month')[0]) + ' · ' + textOf(byClass(one, 'fl-p-year')[0]));
      else if (has(one, 'fl-p-pick')) out.push('  + ' + textOf(first(one, (x) => x.tag === 'summary')));
      else if (has(one, 'fl-p-bridge')) out.push('[' + textOf(byClass(one, 'an-scn')[0]).toUpperCase() + '] ' + textOf(byClass(one, 'fl-p-bridge-line')[0]));
      else if (has(one, 'fl-p-ladder')) {
        // every source has a goal: the brief's text says that no button follows them
        if (byClass(section, 'fl-p-goal').length && !byClass(section, 'fl-p-pick').length) out.splice(out.findIndex((x) => x.startsWith('[SCENARIO]')) < 0 ? out.length : out.findIndex((x) => x.startsWith('[SCENARIO]')), 0, '  + (no button: every source has one)');
        const line = byClass(one, 'fl-p-ladder-line')[0];
        out.push(textOf(first(line, (x) => has(x, 'lab'))) + ' · ' + textOf(byClass(line, 'fl-p-ladder-text')[0]));
        const how = byClass(one, 'fl-p-how')[0];
        if (how) out.push('  + ' + textOf(first(one, (x) => x.tag === 'summary')) + ': ' + textOf(how));
      } else visit(one);
    }
  };
  visit(section);
  return out.join('\n');
}
