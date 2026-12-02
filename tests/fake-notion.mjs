// In-memory stand-in for the parts of the Notion API that server/notion.js uses.
export function fakeNotion({ titleName = 'Name', columns = {}, dbId = '0123456789abcdef0123456789abcdef', shared = true, parentPage = null, others = [] } = {}) {
  const db = { id: dbId, title: [{ plain_text: 'Study plan' }], parent: parentPage ? { type: 'page_id', page_id: parentPage } : { type: 'workspace' }, properties: { [titleName]: { type: 'title' }, ...columns } };
  const pages = [];
  let n = 0, clock = Date.parse('2026-12-02T10:00:00Z');
  const calls = [];
  const minute = t => new Date(Math.floor(t / 60000) * 60000).toISOString();
  const now = () => (clock += 1000);
  function toProps(p) {
    const out = {};
    for (const [k, v] of Object.entries(p)) {
      if ('title' in v) out[k] = { type: 'title', title: v.title.map(t => ({ plain_text: t.text.content })) };
      else if ('rich_text' in v) out[k] = { type: 'rich_text', rich_text: v.rich_text.map(t => ({ plain_text: t.text.content })) };
      else out[k] = { type: Object.keys(v)[0], ...v };
    }
    return out;
  }
  const view = pg => ({ id: pg.id, archived: false, last_edited_time: minute(pg.edited), properties: pg.properties });
  async function fetchImpl(url, init) {
    const path = url.replace('https://api.notion.com/v1', '');
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ method: init.method, path, body });
    const ok = data => new Response(JSON.stringify(data), { status: 200 });
    const notFound = () => new Response(JSON.stringify({ message: 'Could not find database' }), { status: 404 });
    if (path.startsWith('/databases/') && (!shared || path.split('/')[2] !== dbId)) return notFound();
    if (init.method === 'POST' && path === '/search') return ok({ results: [...(shared ? [db] : []), ...others] });
    if (init.method === 'GET' && path.startsWith('/databases/')) return ok(db);
    if (init.method === 'PATCH' && path.startsWith('/databases/')) {
      for (const [k, v] of Object.entries(body.properties)) db.properties[k] = { type: Object.keys(v)[0] };
      return ok(db);
    }
    if (init.method === 'POST' && path.endsWith('/query')) {
      const start = body.start_cursor ? parseInt(body.start_cursor, 10) : 0;
      const slice = pages.slice(start, start + body.page_size);
      const more = start + body.page_size < pages.length;
      return ok({ results: slice.map(view), has_more: more, next_cursor: more ? String(start + body.page_size) : null });
    }
    if (init.method === 'POST' && path === '/pages') {
      const pg = { id: 'page' + (++n), edited: now(), properties: toProps(body.properties) };
      pages.push(pg);
      return ok(view(pg));
    }
    if (init.method === 'PATCH' && path.startsWith('/pages/')) {
      const pg = pages.find(p => p.id === path.split('/')[2]);
      Object.assign(pg.properties, toProps(body.properties));
      pg.edited = now();
      return ok(view(pg));
    }
    return new Response('{}', { status: 404 });
  }
  // Simulates Zuhair ticking or unticking a row in Notion itself.
  function editInNotion(itemId, done, at) {
    const pg = pages.find(p => p.properties['Item ID'].rich_text[0].plain_text === itemId);
    pg.properties['Done'] = { type: 'checkbox', checkbox: done };
    pg.edited = at || now();
  }
  return { fetchImpl, pages, calls, db, editInNotion, setClock: t => { clock = t; } };
}
