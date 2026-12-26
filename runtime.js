/* Stands in for the claude.ai page runtime. The app keeps calling claude.use('mcp') and claude.use('db');
   here those go to Jake's own Google Apps Script. Nothing in this file or behind it contacts Claude. */
(() => {
  const SAFE = 'tool_error', DOWN = 'server_unavailable', MIN_POLL = 60000;
  const err = (code, message, server) => Object.assign(new Error(message), {code, server});
  const cfg = Store.get('config');

  /* ---------- one request for everything asked within a moment ---------- */
  let queue = [], timer = 0;
  const send = (op, args) => new Promise((ok, no) => { queue.push({op, args, ok, no}); timer ||= setTimeout(flush, 25); });
  async function flush() {
    const batch = queue; queue = []; timer = 0;
    try {
      const c = await cfg;
      if (!c) throw err(SAFE, 'this device is not set up yet');
      const ctl = new AbortController(), stop = setTimeout(() => ctl.abort(), 60000);
      let out;
      try {
        // text/plain keeps this a simple request, which is the only kind Apps Script answers from a browser
        const r = await fetch(c.relay, {method: 'POST', headers: {'content-type': 'text/plain;charset=utf-8'}, body: JSON.stringify({key: c.key, calls: batch.map(({op, args}) => ({op, args}))}), signal: ctl.signal});
        out = await r.json();
      } catch (e) { throw err(DOWN, 'no answer'); } finally { clearTimeout(stop); }
      if (out.error === 'signed_out') { location.replace(new URL('../?signin', location.href)); throw err(SAFE, 'this device is signed out'); }
      if (out.error) throw err(SAFE, out.error);
      batch.forEach((b, i) => { const x = out.results[i]; x && 'ok' in x ? b.ok(x.ok) : b.no(err(SAFE, x?.error || 'no answer')); });
    } catch (e) { batch.forEach(b => b.no(e)); }
  }

  /* ---------- Sheets and Calendar ---------- */
  const ms = t => new Date(t).getTime(); // the page sends local times without a zone
  function request(server, tool, a) {
    if (tool === 'get_values') return ['get_values', {range: a.range}];
    if (tool === 'update_values') return ['update_values', {range: a.range, values: a.values}];
    if (tool === 'list_events') return ['list_events', {server, calendarId: a.calendarId, from: ms(a.startTime), to: ms(a.endTime), search: a.fullText, max: a.pageSize}];
    if (tool === 'create_event') return ['create_event', {summary: a.summary, from: ms(a.startTime), to: ms(a.endTime)}];
    throw err(SAFE, tool + ' is not available here', server);
  }
  let edits = 0; // reads that started before the latest save are asked again, so an old value never replaces a new one
  async function call(server, tool, args) {
    const write = tool === 'update_values' || tool === 'create_event';
    try {
      if (write) { edits++; try { return {payload: await send(...request(server, tool, args))}; } finally { edits++; } }
      for (;;) { const at = edits, payload = await send(...request(server, tool, args)); if (at === edits) return {payload}; }
    } catch (e) { throw err(e.code || SAFE, e.message, server); }
  }
  const watchers = new Set();
  function watchTool(server, tool, args, cb, opt = {}) {
    const key = 'cache:' + JSON.stringify([server, tool, args]), keep = opt.cache?.gcTime || 0;
    const w = {server, tool, busy: false, again: false, last: 0, every: opt.refetchInterval ? Math.max(MIN_POLL, opt.refetchInterval) : 0, on: true};
    let fresh = false;
    const emit = ev => { if (w.on) try { cb(ev); } catch (e) { console.error(e); } };
    w.fetch = async () => {
      if (w.busy) { w.again = true; return; }
      w.busy = true; w.last = Date.now();
      try {
        const r = await call(server, tool, args), storedAt = Date.now();
        fresh = true;
        emit({type: 'data', result: {...r, cache: {storedAt}}});
        if (keep) Store.set(key, {payload: r.payload, storedAt}).catch(() => {});
      } catch (error) { emit({type: 'error', error}); }
      w.busy = false;
      if (w.again && w.on) { w.again = false; w.fetch(); }
    };
    if (keep) Store.get(key).then(c => { if (c && !fresh && Date.now() - c.storedAt < keep) emit({type: 'data', result: {payload: c.payload, cache: {storedAt: c.storedAt}}}); }).catch(() => {});
    watchers.add(w); w.fetch();
    return () => { w.on = false; watchers.delete(w); };
  }
  setInterval(() => { if (!document.hidden) for (const w of watchers) if (w.every && Date.now() - w.last >= w.every) w.fetch(); }, 5000);
  const mcp = {callTool: call, watchTool, invalidate: async (server, tool) => { for (const w of watchers) if (w.server === server && (!tool || w.tool === tool)) w.fetch(); }};

  /* ---------- saved app data ---------- */
  let seeding;
  const seed = () => seeding ||= fetch('seed.json').then(r => r.ok ? r.json() : null).then(docs => docs && send('db_seed', {docs}));
  const read = async (op, args) => { let r = await send(op, args); if (r.empty) { await seed(); r = await send(op, args); } return r; };
  const db = {
    doc: path => ({
      get: async () => { const r = await read('db_get', {path}); return {id: path.split('/').pop(), exists: r.exists, data: () => r.exists ? r.data : undefined}; },
      set: data => send('db_set', {path, data}),
    }),
    collection: collection => ({get: async () => { const r = await read('db_list', {collection}); return {docs: r.docs.map(d => ({id: d.id, exists: true, data: () => d.data}))}; }}),
  };

  self.claude = {use: async what => ({mcp, db})[what] ?? null};
})();
