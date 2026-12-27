/* Serves <this folder>/app/ from the private repository, using the read-only token saved on this device.
   Files are cached by their content id, so only changed files download again and the app opens offline. */
importScripts('store.js');
const APP = new URL('app/', registration.scope).pathname, API = 'https://api.github.com/repos/', FILES = 'files';
const TYPES = {html: 'text/html;charset=utf-8', js: 'text/javascript;charset=utf-8', css: 'text/css;charset=utf-8', json: 'application/json', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', svg: 'image/svg+xml', pdf: 'application/pdf', glb: 'model/gltf-binary', bin: 'application/octet-stream', mp3: 'audio/mpeg', mp4: 'video/mp4', woff2: 'font/woff2', wasm: 'application/wasm'};
// The app may only talk to itself, Google Fonts and Google Apps Script. Any call to Claude is blocked by the browser.
const CSP = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:; media-src 'self' data: blob:; connect-src 'self' data: blob: https://script.google.com https://script.googleusercontent.com; frame-src 'self' blob:; object-src 'self'; base-uri 'self'; form-action 'self'";

addEventListener('install', () => skipWaiting());
addEventListener('activate', e => e.waitUntil(clients.claim()));
addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (u.origin === location.origin && u.pathname.startsWith(APP) && e.request.method === 'GET') e.respondWith(serve(decodeURIComponent(u.pathname.slice(APP.length)) || 'index.html', e.request.mode === 'navigate'));
});

class Refused extends Error {}
async function github(cfg, path, accept) {
  const r = await fetch(API + cfg.repo + path, {headers: {authorization: 'Bearer ' + cfg.token, accept, 'x-github-api-version': '2022-11-28'}, cache: 'no-store'});
  const wait = r.status === 403 && (r.headers.get('x-ratelimit-remaining') === '0' || r.headers.has('retry-after')); // too many requests, not a bad token
  if ([401, 403, 404].includes(r.status) && !wait) throw new Refused('GitHub answered ' + r.status);
  if (!r.ok) throw new Error('GitHub answered ' + r.status);
  return r;
}

let checking = null;
const check = cfg => checking ||= (async () => {
  const old = await Store.get('files'), commit = (await (await github(cfg, '/commits/main', 'application/vnd.github.sha')).text()).trim();
  if (old?.commit === commit && old.repo === cfg.repo) return old;
  const t = await (await github(cfg, `/git/trees/${commit}?recursive=1`, 'application/vnd.github+json')).json(), tree = {};
  for (const f of t.tree) if (f.type === 'blob' && f.path.startsWith('app/')) tree[f.path.slice(4)] = f.sha;
  const now = {repo: cfg.repo, commit, tree};
  await Store.set('next', now);
  return now;
})().finally(() => { checking = null; });

// a new version starts only when the page opens, so one page never mixes files of two versions
async function use(files) {
  await Store.set('files', files);
  const keep = new Set(Object.values(files.tree)), c = await caches.open(FILES);
  for (const k of await c.keys()) if (!keep.has(k.url.split('/').pop())) await c.delete(k);
  return files;
}

async function serve(path, page) {
  const cfg = await Store.get('config'), home = why => Response.redirect(registration.scope + '?' + why, 302);
  if (!cfg) return page ? home('signin') : new Response('', {status: 403});
  try {
    let files = await Store.get('files');
    if (!files || files.repo !== cfg.repo) files = await use(await check(cfg));
    // opening the app looks for a new version; a slow or missing connection falls back to the saved one
    else if (page) {
      const next = await Store.get('next'), saved = next?.repo === cfg.repo ? next : files;
      const found = await Promise.race([check(cfg).catch(e => { if (e instanceof Refused) throw e; return saved; }), new Promise(r => setTimeout(r, 4000, saved))]);
      if (found.commit !== files.commit) files = await use(found);
    }
    const sha = files.tree[path];
    if (!sha) return new Response('Not found', {status: 404});
    const c = await caches.open(FILES), key = new URL('blob/' + sha, registration.scope).href;
    let hit = await c.match(key);
    if (!hit) { const r = await github(cfg, '/git/blobs/' + sha, 'application/vnd.github.raw+json'); hit = new Response(await r.blob()); await c.put(key, hit.clone()); }
    const ext = path.split('.').pop().toLowerCase(), headers = {'content-type': TYPES[ext] || 'application/octet-stream', 'cache-control': 'no-cache', 'referrer-policy': 'no-referrer'};
    if (ext !== 'html') return new Response(hit.body, {headers});
    const up = '../'.repeat(path.split('/').length);
    return new Response((await hit.text()).replace(/<head>/i, `<head><script src="${up}store.js"></script><script src="${up}runtime.js"></script>`), {headers: {...headers, 'content-security-policy': CSP}});
  } catch (e) {
    if (page) return home(e instanceof Refused ? 'github' : 'offline');
    return new Response('', {status: 503});
  }
}
