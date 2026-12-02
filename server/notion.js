// POST /api/notion
// Two-way sync of study plan ticks with a Notion database (one row per plan item).
//
// One handler for both hosts (Web-standard Request/Response):
//   Vercel     api/notion.js  -> handleNotion(request, process.env)
//   Cloudflare worker.js      -> handleNotion(request, env)
//
// Configuration (server-side environment variables; never sent to the browser):
//   NOTION_TOKEN         required. The Notion integration's internal secret.
//   NOTION_DATABASE_ID   required. The database the integration has been given access to.
//   NOTION_ACCESS_CODE   optional. The code typed in the app. Falls back to SYNTH_ACCESS_CODE,
//                        so the same code can unlock both features.
//
// Actions (JSON body):
//   { action: 'setup', items: [...] }   adds any missing columns to the database and creates a
//                                       row for each item that has none yet (max 25 per call).
//   { action: 'sync', changes: [...] }  applies ticks made in the app ({ id, done, at }, max 50
//                                       per call), then returns every row so the app can take
//                                       up ticks made in Notion.
//
// Clashes: a change from the app is applied only if the Notion row has not been edited since
// the change was made (Notion's last_edited_time, which Notion rounds down to the minute).
// Otherwise the Notion value wins and the app takes it up from the returned rows.

const NOTION_API = 'https://api.notion.com/v1';
const NOTION_VERSION = '2022-06-28';
const MAX_SETUP_ITEMS = 25;
const MAX_CHANGES = 50;

// Columns the sync needs, besides the database's title column (which holds the item title).
export const COLUMNS = {
  'Done': { checkbox: {} },
  'Done on': { date: {} },
  'Item ID': { rich_text: {} },
  'Week': { number: { format: 'number' } },
  'Week of': { date: {} },
  'Minutes': { number: { format: 'number' } },
  'Source': { select: {} },
  'Type': { select: {} },
  'Link': { url: {} }
};

function json(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

function sameSecret(a, b) {
  const x = new TextEncoder().encode(String(a || ''));
  const y = new TextEncoder().encode(String(b || ''));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const isoDay = v => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const text = (v, max) => String(v == null ? '' : v).slice(0, max);

class NotionError extends Error {
  constructor(status, message, notionStatus) { super(message); this.status = status; this.notionStatus = notionStatus; }
}

function notionClient(env, fetchImpl) {
  return async function call(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetchImpl(NOTION_API + path, {
        method,
        headers: {
          'authorization': `Bearer ${env.NOTION_TOKEN}`,
          'notion-version': NOTION_VERSION,
          'content-type': 'application/json'
        },
        body: body ? JSON.stringify(body) : undefined
      });
      // Notion allows about 3 requests a second; on 429 it says how long to wait.
      if ((res.status === 429 || res.status >= 500) && attempt < 3) {
        const wait = Math.min(10, parseFloat(res.headers.get('retry-after')) || attempt + 1);
        await sleep(wait * 1000);
        continue;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        let message = data.message || `Notion returned ${res.status}.`;
        if (res.status === 401) message = 'Notion did not accept the integration token (NOTION_TOKEN).';
        if (res.status === 404) message = 'Notion could not find the database. Check NOTION_DATABASE_ID, and share the database with the integration (••• menu, Connections).';
        throw new NotionError(502, message, res.status);
      }
      return data;
    }
  };
}

// The 32-character ID from a bare ID, a dashed ID, or a Notion link such as
// notion.so/workspace/Study-plan-<id>?v=<view>. The ID is the hex run at the end of the path,
// so a title ending in a hex letter (Untitled, Table) is not taken as part of it.
export function databaseIdFrom(value) {
  const path = String(value || '').trim().split(/[?#]/)[0].replace(/\/+$/, '');
  const dashed = path.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  if (dashed) return bare(dashed[0]);
  const tail = path.match(/[0-9a-f]{32}$/i);
  if (tail) return tail[0];
  return bare(path);
}

const titleOf = db => (db.title || []).map(t => t.plain_text).join('') || 'Untitled';
const bare = id => String(id || '').replace(/-/g, '');

// The database to use. If NOTION_DATABASE_ID is not a database the integration can open (for
// example it is the page that holds an inline database), looks through the databases shared
// with the integration: a database inside that page, or else the only one shared, is used.
async function resolveDatabase(call, dbId) {
  try {
    await call('GET', `/databases/${dbId}`);
    return dbId;
  } catch (e) {
    if (!(e instanceof NotionError) || e.notionStatus !== 404) throw e;
  }
  const found = await call('POST', '/search', { filter: { property: 'object', value: 'database' }, page_size: 100 });
  const dbs = (found.results || []).filter(d => !d.archived && !d.in_trash);
  const inside = dbs.find(d => d.parent && bare(d.parent.page_id) === bare(dbId));
  if (inside) return bare(inside.id);
  if (dbs.length === 1) return bare(dbs[0].id);
  if (!dbs.length) {
    throw new NotionError(502, 'The Notion integration cannot see any database yet. In Notion, open the database as a full page, choose the ••• menu, then Connections, and add the integration.');
  }
  throw new NotionError(502, `NOTION_DATABASE_ID does not match a database the integration can open. It can see: ${dbs.map(titleOf).join(', ')}. Set NOTION_DATABASE_ID to the link of the one to use.`);
}

// Finds the title column and adds any missing sync columns. Returns the title column's name.
async function ensureColumns(call, dbId) {
  const db = await call('GET', `/databases/${dbId}`);
  const props = db.properties || {};
  const titleName = Object.keys(props).find(k => props[k].type === 'title') || 'Name';
  const missing = {};
  for (const [name, spec] of Object.entries(COLUMNS)) {
    const have = props[name];
    if (!have) missing[name] = spec;
    else if (have.type !== Object.keys(spec)[0]) {
      throw new NotionError(409, `The Notion column "${name}" must be of type ${Object.keys(spec)[0]}, but it is ${have.type}. Rename or delete that column and try again.`);
    }
  }
  if (Object.keys(missing).length) await call('PATCH', `/databases/${dbId}`, { properties: missing });
  return titleName;
}

function readRow(page) {
  const p = page.properties || {};
  const id = ((p['Item ID'] && p['Item ID'].rich_text) || []).map(t => t.plain_text).join('').trim();
  return {
    id,
    pageId: page.id,
    done: !!(p['Done'] && p['Done'].checkbox),
    doneOn: isoDay(p['Done on'] && p['Done on'].date && p['Done on'].date.start),
    edited: page.last_edited_time || null
  };
}

// Every row with an Item ID. If an item has more than one row, the most recently edited wins.
async function allRows(call, dbId) {
  const byId = new Map();
  let cursor;
  do {
    const data = await call('POST', `/databases/${dbId}/query`, { page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) });
    for (const page of data.results || []) {
      if (page.archived || page.in_trash) continue;
      const row = readRow(page);
      if (!row.id) continue;
      const prev = byId.get(row.id);
      if (!prev || Date.parse(row.edited) > Date.parse(prev.edited)) byId.set(row.id, row);
    }
    cursor = data.has_more ? data.next_cursor : null;
  } while (cursor);
  return byId;
}

function publicRows(byId) {
  return [...byId.values()].map(({ id, done, doneOn, edited }) => ({ id, done, doneOn, edited }));
}

async function setup(call, dbId, body) {
  const items = Array.isArray(body.items) ? body.items.slice(0, MAX_SETUP_ITEMS) : [];
  const titleName = await ensureColumns(call, dbId);
  const byId = await allRows(call, dbId);
  let created = 0;
  for (const it of items) {
    const id = text(it.id, 200).trim();
    if (!id || byId.has(id)) continue;
    const done = !!it.done;
    const doneOn = isoDay(it.doneOn);
    const props = {
      [titleName]: { title: [{ text: { content: text(it.title, 2000) || id } }] },
      'Item ID': { rich_text: [{ text: { content: id } }] },
      'Done': { checkbox: done },
      'Done on': { date: done && doneOn ? { start: doneOn } : null },
      'Minutes': { number: Number.isFinite(+it.minutes) ? +it.minutes : null },
      'Week': { number: Number.isFinite(+it.week) ? +it.week : null },
      'Week of': { date: isoDay(it.weekOf) ? { start: isoDay(it.weekOf) } : null },
      'Link': { url: /^https:\/\//.test(it.url || '') ? text(it.url, 2000) : null }
    };
    if (it.source) props['Source'] = { select: { name: text(it.source, 100).replace(/,/g, ' ') } };
    if (it.type) props['Type'] = { select: { name: text(it.type, 100).replace(/,/g, ' ') } };
    const page = await call('POST', '/pages', { parent: { database_id: dbId }, properties: props });
    byId.set(id, readRow(page));
    created++;
  }
  return json(200, { created, rows: publicRows(byId) });
}

async function sync(call, dbId, body) {
  const changes = Array.isArray(body.changes) ? body.changes.slice(0, MAX_CHANGES) : [];
  const byId = await allRows(call, dbId);
  const results = [];
  for (const ch of changes) {
    const id = text(ch && ch.id, 200);
    const row = byId.get(id);
    const at = Number(ch && ch.at) || 0;
    if (!row) { results.push({ id, status: 'missing' }); continue; }
    const done = !!ch.done;
    if (row.done === done) { results.push({ id, status: 'same' }); continue; }
    // Notion was edited after this tick was made: Notion wins.
    if (row.edited && Date.parse(row.edited) > at) { results.push({ id, status: 'notion-newer' }); continue; }
    const doneOn = done ? (isoDay(ch.doneOn) || new Date(at || Date.now()).toISOString().slice(0, 10)) : null;
    const page = await call('PATCH', `/pages/${row.pageId}`, {
      properties: { 'Done': { checkbox: done }, 'Done on': { date: doneOn ? { start: doneOn } : null } }
    });
    byId.set(id, readRow(page));
    results.push({ id, status: 'applied' });
  }
  return json(200, { results, rows: publicRows(byId) });
}

export async function handleNotion(request, env, fetchImpl = fetch) {
  if (request.method !== 'POST') return json(405, { error: 'Use POST.' });
  const code = env.NOTION_ACCESS_CODE || env.SYNTH_ACCESS_CODE;
  if (!env.NOTION_TOKEN || !env.NOTION_DATABASE_ID || !code) {
    return json(503, { error: 'Notion sync is not set up on this site. The site owner needs to set NOTION_TOKEN, NOTION_DATABASE_ID and NOTION_ACCESS_CODE.' });
  }
  if (!sameSecret(request.headers.get('x-access-code'), code)) return json(401, { error: 'The access code is not correct.' });

  let body;
  try { body = await request.json(); } catch (e) { return json(400, { error: 'The request could not be read.' }); }
  const call = notionClient(env, fetchImpl);
  // Accepts the bare ID or the database's full Notion link.
  const dbId = databaseIdFrom(env.NOTION_DATABASE_ID);
  try {
    const id = await resolveDatabase(call, dbId);
    if (body.action === 'setup') return await setup(call, id, body);
    if (body.action === 'sync') return await sync(call, id, body);
    return json(400, { error: 'Unknown action.' });
  } catch (e) {
    if (e instanceof NotionError) return json(e.status, { error: e.message });
    return json(502, { error: 'Could not reach Notion.' });
  }
}
