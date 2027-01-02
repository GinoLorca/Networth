/**
 * js/store.js: the last-chance copy written as the page goes away. Invented record.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.BroadcastChannel = undefined; // the store's channel between tabs would keep this process open

test('the last-chance copy is dated after the last save, so that the next load takes it', async () => {
  const kept = new Map();
  globalThis.localStorage = { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v); }, removeItem: (k) => { kept.delete(k); } };
  const { store } = await import('../js/store.js');
  const { defaultState } = await import('../js/model/schema.js');
  const doc = defaultState(Date.now() - 1000);
  const saved = Date.now() - 500;
  doc.meta.savedAt = saved;
  store.load(doc);
  store.mirror();
  assert.equal(kept.size, 0); // nothing changed since the last save: nothing to copy
  store.update((s) => { s.settings.theme = 'night'; });
  store.mirror();
  const copy = JSON.parse([...kept.values()][0]);
  assert.equal(copy.settings.theme, 'night');
  // with the time of the last save it would lose to the database's copy, which does not hold the change (db.js, loadDoc)
  assert.ok(copy.meta.savedAt > saved);
  await store.flush();
});
