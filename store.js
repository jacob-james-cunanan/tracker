/* This device's saved settings and cached answers (IndexedDB). Shared by the page, the runtime and the service worker. */
self.Store = (() => {
  let open;
  const db = () => open ||= new Promise((ok, no) => {
    const r = indexedDB.open('tracker', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => ok(r.result);
    r.onerror = () => { open = null; no(r.error); };
  });
  const run = async (mode, fn) => {
    const t = (await db()).transaction('kv', mode), q = fn(t.objectStore('kv'));
    return new Promise((ok, no) => { t.oncomplete = () => ok(q.result); t.onerror = t.onabort = () => no(t.error); });
  };
  return {
    get: k => run('readonly', s => s.get(k)),
    set: (k, v) => run('readwrite', s => s.put(v, k)),
    clear: () => run('readwrite', s => s.clear()),
  };
})();
