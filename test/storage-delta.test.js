// Storage deltas: after the first full snapshot, every storage mutation must
// reach Rust as an incremental { key: value | null } patch instead of the whole
// 1.2 MB storage map. These tests run the real storage-shim.js in a vm with a
// fake IndexedDB and a fake electronAPI that captures storageSaveBatch and
// storageSaveDelta calls, then check the Rust side wires the command up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const shimSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'modules', 'storage-shim.js'), 'utf8');
const electronShimSrc = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'electron-shim.js'), 'utf8');
const commandsRs = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'commands.rs'), 'utf8');
const libRs = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'lib.rs'), 'utf8');

function makeFakeIndexedDB(backing) {
  function makeRequest(result) {
    return { result, error: null, onsuccess: null, onerror: null, onblocked: null, onupgradeneeded: null };
  }
  function makeDb() {
    return {
      objectStoreNames: {
        contains(name) { return backing.has('__store__:' + name); }
      },
      transaction() {
        const tx = { oncomplete: null, onerror: null, onabort: null };
        tx.objectStore = () => ({
          getAllKeys() {
            const req = makeRequest([...backing.keys()].filter(k => !k.startsWith('__store__:')).sort());
            queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
            return req;
          },
          getAll() {
            const keys = [...backing.keys()].filter(k => !k.startsWith('__store__:')).sort();
            const req = makeRequest(keys.map(k => backing.get(k)));
            queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
            return req;
          },
          put(value, key) {
            backing.set(String(key), String(value));
            const req = makeRequest(undefined);
            queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
            return req;
          },
          delete(key) { backing.delete(String(key)); },
          clear() {
            for (const k of [...backing.keys()]) if (!k.startsWith('__store__:')) backing.delete(k);
          }
        });
        setImmediate(() => { if (tx.oncomplete) tx.oncomplete(); });
        return tx;
      }
    };
  }
  return {
    open() {
      const req = makeRequest(null);
      queueMicrotask(() => {
        const db = makeDb();
        req.result = db;
        if (!backing.has('__store__:kv')) {
          backing.set('__store__:kv', '1');
          if (req.onupgradeneeded) req.onupgradeneeded();
        }
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    }
  };
}

function makeNativeStorage(initial) {
  const m = new Map(Object.entries(initial || {}));
  return {
    get length() { return m.size; },
    key(i) { const ks = [...m.keys()]; return i >= 0 && i < ks.length ? ks[i] : null; },
    getItem(k) { k = String(k); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) { m.set(String(k), String(v)); },
    removeItem(k) { m.delete(String(k)); },
    clear() { m.clear(); }
  };
}

function tick() { return new Promise(r => setImmediate(r)); }
async function settle() { for (let i = 0; i < 6; i++) await tick(); }

async function bootSession({ withDelta = true } = {}) {
  const batchCalls = [];
  const deltaCalls = [];
  const deltaMode = { fail: false };
  const sandbox = {};
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.console = console;
  sandbox.queueMicrotask = queueMicrotask;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.setImmediate = setImmediate;
  sandbox.indexedDB = makeFakeIndexedDB(new Map());
  sandbox.localStorage = makeNativeStorage();
  sandbox.addEventListener = () => {};
  sandbox.document = { addEventListener() {}, visibilityState: 'visible' };
  sandbox.navigator = { userAgent: 'node-test' };
  const captureBatch = (data) => {
    batchCalls.push(JSON.parse(JSON.stringify(data || {})));
    return Promise.resolve(true);
  };
  const api = {
    readLegacyStorageJson: async () => ({}),
    storageSaveBatch: captureBatch,
    storageSaveSync: captureBatch
  };
  if (withDelta) {
    api.storageSaveDelta = (entries) => {
      deltaCalls.push(JSON.parse(JSON.stringify(entries || {})));
      return deltaMode.fail
        ? Promise.reject(new Error('simulated IPC failure'))
        : Promise.resolve(true);
    };
  }
  sandbox.electronAPI = api;
  vm.createContext(sandbox);
  vm.runInContext(shimSrc, sandbox, { filename: 'storage-shim.js' });
  assert.equal(await sandbox.initStorageShim(), true, 'shim must init');
  // Flush the boot heal immediately so its 200 ms timer cannot fire later and
  // pollute the call captures.
  sandbox.flushSync();
  await settle();
  return { sandbox, batchCalls, deltaCalls, deltaMode };
}

test('storage-shim sends only changed keys as a delta and clears them after success', async () => {
  const s = await bootSession();
  s.batchCalls.length = 0;
  s.deltaCalls.length = 0;

  const ls = s.sandbox.localStorage;
  ls.setItem('alpha', '1');
  ls.setItem('beta', '2');
  ls.setItem('beta', '2b');   // latest value wins
  ls.setItem('same', 'x');
  ls.setItem('same', 'x');    // unchanged write must not be marked
  s.sandbox.flushSync();
  await settle();

  assert.deepEqual(s.deltaCalls, [{ alpha: '1', beta: '2b', same: 'x' }],
    'one delta carrying only the changed keys');
  assert.equal(s.batchCalls.length, 0, 'no full-map send once delta support exists');

  s.sandbox.flushSync();
  await settle();
  assert.equal(s.deltaCalls.length, 1, 'dirty keys are cleared after a successful send');
});

test('removeItem sends JSON null so Rust deletes the key', async () => {
  const s = await bootSession();
  s.deltaCalls.length = 0;
  const ls = s.sandbox.localStorage;

  ls.setItem('gone', 'v');
  s.sandbox.flushSync();
  await settle();
  ls.removeItem('gone');
  s.sandbox.flushSync();
  await settle();

  assert.deepEqual(s.deltaCalls, [{ gone: 'v' }, { gone: null }]);
});

test('clear marks every existing key as removed in one delta', async () => {
  const s = await bootSession();
  const ls = s.sandbox.localStorage;
  ls.setItem('a', '1');
  ls.setItem('b', '2');
  s.sandbox.flushSync();
  await settle();
  s.deltaCalls.length = 0;

  ls.clear();
  s.sandbox.flushSync();
  await settle();

  assert.deepEqual(s.deltaCalls, [{ a: null, b: null }],
    'bulk clear must remove the old keys, not leave them behind in storage.json');
});

test('a failed delta send is re-marked and retried on the next flush', async () => {
  const s = await bootSession();
  s.deltaCalls.length = 0;
  s.deltaMode.fail = true;
  s.sandbox.localStorage.setItem('retry', 'payload');
  s.sandbox.flushSync();
  await settle();
  assert.equal(s.deltaCalls.length, 1, 'first attempt happened');

  s.deltaMode.fail = false;
  s.sandbox.flushSync();
  await settle();
  assert.deepEqual(s.deltaCalls, [{ retry: 'payload' }, { retry: 'payload' }],
    'failed keys must stay dirty and be sent again');
});

test('without storageSaveDelta the shim falls back to the full-map save', async () => {
  const s = await bootSession({ withDelta: false });
  s.batchCalls.length = 0;

  s.sandbox.localStorage.setItem('legacy', 'v');
  s.sandbox.flushSync();
  await settle();

  assert.equal(s.deltaCalls.length, 0);
  assert.equal(s.batchCalls.length, 1);
  assert.equal(s.batchCalls[0].legacy, 'v');
});

test('electron-shim exposes storageSaveDelta and keeps the legacy saves', () => {
  assert.ok(
    electronShimSrc.includes("storageSaveDelta: (entries) => invoke('storage_save_delta', { entries })"),
    'storageSaveDelta must invoke storage_save_delta with { entries }'
  );
  assert.ok(electronShimSrc.includes("storageSaveSync: (data) => invoke('storage_save_batch', { data })"));
  assert.ok(electronShimSrc.includes("storageSaveBatch: (data) => invoke('storage_save_batch', { data })"));
});

test('commands.rs implements storage_save_delta with null-remove handling', () => {
  assert.match(commandsRs, /#\[tauri::command\]\s*pub fn storage_save_delta\(entries: serde_json::Value, state: State<'_, Shared>\) -> bool/);
  const start = commandsRs.indexOf('pub fn storage_save_delta');
  assert.ok(start >= 0, 'storage_save_delta must exist');
  const body = commandsRs.slice(start, start + 1200);
  assert.ok(body.includes('value.is_null()'), 'null entries must be detected');
  assert.ok(body.includes('obj.remove(key)'), 'null entries must remove the key');
  assert.ok(body.includes('obj.insert('), 'string entries must update the key');
  assert.ok(body.includes('write_storage_atomic('), 'must reuse the atomic storage.json writer');
});

test('lib.rs registers storage_save_delta in the invoke handler', () => {
  assert.ok(libRs.includes('commands::storage_save_delta'), 'command must be registered');
});
