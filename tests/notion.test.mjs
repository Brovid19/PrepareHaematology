// Run with: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleNotion, databaseIdFrom } from '../server/notion.js';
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

test('finds the database inside the page given as NOTION_DATABASE_ID', async () => {
  const f = fakeNotion({ dbId: 'ffffffffffffffffffffffffffffffff', parentPage: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', others: [{ id: 'eeee', title: [{ plain_text: 'Other' }], parent: { page_id: 'bbbb' } }] });
  const res = await handleNotion(post({ action: 'setup', items: items(2) }), { ...env, NOTION_DATABASE_ID: 'https://www.notion.so/My-page-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' }, f.fetchImpl);
  assert.equal(res.status, 200);
  assert.equal(f.pages.length, 2);
});

test('uses the only shared database when the ID is wrong', async () => {
  const f = fakeNotion({ dbId: 'ffffffffffffffffffffffffffffffff' });
  const res = await handleNotion(post({ action: 'sync', changes: [] }), env, f.fetchImpl);
  assert.equal(res.status, 200);
});

test('explains when no database is shared with the integration', async () => {
  const f = fakeNotion({ shared: false });
  const res = await handleNotion(post({ action: 'sync', changes: [] }), env, f.fetchImpl);
  assert.equal(res.status, 502);
  assert.match((await res.json()).error, /cannot see any database.*Connections/);
});

test('lists the shared databases when the ID matches none of several', async () => {
  const f = fakeNotion({ dbId: 'ffffffffffffffffffffffffffffffff', others: [{ id: 'eeee', title: [{ plain_text: 'Reading list' }], parent: {} }] });
  const res = await handleNotion(post({ action: 'sync', changes: [] }), env, f.fetchImpl);
  assert.match((await res.json()).error, /Study plan, Reading list/);
});

test('reads the database ID from the forms Notion gives', () => {
  const id = '0123456789abcdef0123456789abcdef';
  assert.equal(databaseIdFrom(id), id);
  assert.equal(databaseIdFrom('01234567-89ab-cdef-0123-456789abcdef'), id);
  assert.equal(databaseIdFrom(`https://www.notion.so/zuhair/${id}?v=fedcba9876543210fedcba9876543210&pvs=4`), id);
  assert.equal(databaseIdFrom(`https://www.notion.so/Untitled-${id}`), id);
  assert.equal(databaseIdFrom(`https://www.notion.so/Table-${id}/`), id);
});
