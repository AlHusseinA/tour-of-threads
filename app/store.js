// store.js — where the data lives.
// Primary: the artifact's private per-person store (syncs between your computers; nobody else can read it).
// Always: a copy in this browser, so the app opens instantly and keeps working if the store can't be reached.
// One document per thread plus one 'meta' document, so two devices never overwrite each other's whole state.

import { normaliseMeta, defaultMeta } from './core.js';

const CACHE_KEY = 'tot.v1.state';
const DIRTY_KEY = 'tot.v1.dirty';

function readLocal(key, fallback) { try { const v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; } }
function writeLocal(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} }

// status: 'loading' | 'synced' | 'device' (this device only) | 'retrying' (store not answering yet) | 'error'
export function createStore({ onChange, onStatus }) {
  const cached = readLocal(CACHE_KEY, null);
  const state = { threads: (cached && cached.threads) || {}, meta: normaliseMeta(cached && cached.meta) };
  let dirty = new Set(readLocal(DIRTY_KEY, []));   // docs changed here that the store has not taken yet
  let col = null, remoteReady = false, status = 'loading';
  const chains = new Map();                        // doc id -> promise chain (one write at a time per doc)
  const pending = new Map();                       // doc id -> queued write count

  function setStatus(s, detail) { status = s; onStatus(s, detail); }
  function docBody(id) { return id === 'meta' ? state.meta : state.threads[id]; }
  function persistLocal() { writeLocal(CACHE_KEY, state); writeLocal(DIRTY_KEY, [...dirty]); }

  function push(id) {
    const body = docBody(id);
    if (!body || !col) return;
    pending.set(id, (pending.get(id) || 0) + 1);
    const run = () => col.doc(id).set(JSON.parse(JSON.stringify(docBody(id) || body)))
      .then(() => { dirty.delete(id); if (remoteReady && status !== 'synced') setStatus('synced'); })
      .catch((e) => { dirty.add(id); setStatus('error', (e && e.code) || 'unavailable'); })
      .finally(() => { pending.set(id, pending.get(id) - 1); writeLocal(DIRTY_KEY, [...dirty]); });
    chains.set(id, (chains.get(id) || Promise.resolve()).then(run, run));
  }

  // Called by the app after any rule changed the state.
  function save(changedIds) {
    for (const id of changedIds) dirty.add(id);
    persistLocal();
    if (remoteReady) for (const id of changedIds) push(id);
    onChange(state, 'local');
  }

  function applySnapshot(snap) {
    const definitive = !snap.metadata.fromCache;
    if (!remoteReady && !definitive) return;        // wait for the store's real answer before trusting or writing anything
    const threads = {};
    let meta = null;
    for (const d of snap.docs) {
      const body = d.data();
      if (!body) continue;
      if (d.id === 'meta') meta = body; else if (body.kind) threads[d.id] = { ...body, id: d.id };
    }
    // Keep our own version of anything still waiting to be written (edits made offline, or writes in flight).
    for (const id of new Set([...dirty, ...[...pending].filter(([, n]) => n > 0).map(([k]) => k)])) {
      if (id === 'meta') meta = state.meta; else if (state.threads[id]) threads[id] = state.threads[id];
    }
    state.threads = threads;
    state.meta = meta === state.meta ? state.meta : normaliseMeta(meta || (remoteReady ? state.meta : defaultMeta()));
    if (!remoteReady) {
      remoteReady = true;
      for (const id of [...dirty]) push(id);         // send up what was changed while the store was out of reach
    }
    writeLocal(CACHE_KEY, state);
    if (status !== 'error' || !dirty.size) setStatus('synced');
    onChange(state, 'remote');
  }

  async function connect() {
    if (!window.claude || typeof window.claude.use !== 'function') { setStatus('device'); return; }
    const slow = setTimeout(() => { if (!remoteReady) setStatus('retrying'); }, 10000);
    try {
      const [db, user] = await Promise.all([window.claude.use('db'), window.claude.use('user')]);
      const uid = user ? await user.id() : null;
      if (!db || !uid) { clearTimeout(slow); setStatus('device'); return; }
      col = db.collection('data/users/' + uid);
      col.onSnapshot(
        (snap) => { if (!snap.metadata.fromCache) clearTimeout(slow); applySnapshot(snap); },
        (err) => { clearTimeout(slow); col = null; remoteReady = false; setStatus('device', (err && err.code) || ''); },
      );
    } catch (e) { clearTimeout(slow); setStatus('device'); }
  }

  return {
    state,
    get: () => state,
    save,
    connect,
    status: () => status,
    backup: () => JSON.stringify(state, null, 2),
  };
}
