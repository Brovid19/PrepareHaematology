// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleNotion } from '../server/notion.js';
import { fakeNotion } from './fake-notion.mjs';

const env = { NOTION_TOKEN: 'secret', NOTION_DATABASE_ID: 'https://www.notion.so/Study-plan-0123456789abcdef0123456789abcdef?v=1', NOTION_ACCESS_CODE: 'code' };
const post = (body, code = 'code') => new Request('https://x/api/notion', { method: 'POST', headers: { 'x-access-code': code }, body: JSON.stringify(body) });
const items = n => Array.from({ length: n }, (_, i) => ({ id: 'item' + i, title: 'Item ' + i, week: 1, weekOf: '2026-12-07', minutes: 30, source: 'BSH', type: 'guideline', url: 'https://b-s-h.org.uk/x', done: i === 0, doneOn: i === 0 ? '2026-12-02' : null }));

test('rejects a wrong access code and a missing setup', async () => {
  const f = fakeNotion();
  assert.equal((await handleNotion(post({ action: 'sync' }, 'nope'), env, f.fetchImpl)).status, 401);
  assert.equal((await handleNotion(post({ action: 'sync' }), {}, f.fetchImpl)).status, 503);
  assert.equal(f.calls.length, 0);
});

test('setup adds columns, creates missing rows only, and uses the database id from a link', async () => {
  const f = fakeNotion({ titleName: 'Task' });
  let res = await handleNotion(post({ action: 'setup', items: items(3) }), env, f.fetchImpl);
  let data = await res.json();
  assert.equal(res.status, 200);
  assert.equal(data.created, 3);
  assert.ok(f.calls[0].path.includes('0123456789abcdef0123456789abcdef'));
  assert.ok(f.db.properties['Done'] && f.db.properties['Item ID'] && f.db.properties['Week of']);
  assert.equal(f.pages[0].properties['Task'].title[0].plain_text, 'Item 0');
  assert.deepEqual(data.rows.find(r => r.id === 'item0'), { id: 'item0', done: true, doneOn: '2026-12-02', edited: data.rows[0].edited });
  res = await handleNotion(post({ action: 'setup', items: items(4) }), env, f.fetchImpl);
  data = await res.json();
  assert.equal(data.created, 1);
  assert.equal(f.pages.length, 4);
});

test('setup refuses a column of the wrong type', async () => {
  const f = fakeNotion({ columns: { 'Done': { type: 'select' } } });
  const res = await handleNotion(post({ action: 'setup', items: items(1) }), env, f.fetchImpl);
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /Done/);
});

test('sync applies newer app ticks and keeps newer Notion edits', async () => {
  const f = fakeNotion();
  await handleNotion(post({ action: 'setup', items: items(3) }), env, f.fetchImpl);
  const later = Date.parse('2026-12-02T12:00:00Z');
  // item2 was unticked in Notion after the app ticked it.
  f.editInNotion('item2', false, later + 5 * 60000);
  const res = await handleNotion(post({ action: 'sync', changes: [
    { id: 'item1', done: true, at: later },
    { id: 'item2', done: true, at: later },
    { id: 'gone', done: true, at: later },
    { id: 'item0', done: true, at: later }
  ] }), env, f.fetchImpl);
  const data = await res.json();
  const status = Object.fromEntries(data.results.map(r => [r.id, r.status]));
  assert.deepEqual(status, { item1: 'applied', item2: 'notion-newer', gone: 'missing', item0: 'same' });
  const rows = Object.fromEntries(data.rows.map(r => [r.id, r]));
  assert.equal(rows.item1.done, true);
  assert.equal(rows.item1.doneOn, '2026-12-02');
  assert.equal(rows.item2.done, false);
});

test('sync reads every page of a large database', async () => {
  const f = fakeNotion();
  for (let i = 0; i < 130; i += 25) await handleNotion(post({ action: 'setup', items: items(130).slice(i, i + 25) }), env, f.fetchImpl);
  const data = await (await handleNotion(post({ action: 'sync', changes: [] }), env, f.fetchImpl)).json();
  assert.equal(data.rows.length, 130);
});

test('retries when Notion rate-limits', async () => {
  const f = fakeNotion();
  let first = true;
  const flaky = async (url, init) => {
    if (first) { first = false; return new Response('{}', { status: 429, headers: { 'retry-after': '0.01' } }); }
    return f.fetchImpl(url, init);
  };
  const res = await handleNotion(post({ action: 'sync', changes: [] }), env, flaky);
  assert.equal(res.status, 200);
});
