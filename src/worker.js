// The whole compile/run pipeline lives in this worker so the UI stays alive.
import { compileProject } from './compiler.js';
import { runModule } from './runtime.js';
import { pushStdin, resetEvents } from './shared.js';

const send = (msg) => self.postMessage(msg);

// Warm the toolchain as soon as the worker starts so the first Run doesn't pay
// the full download/compile cost (and so the service worker can cache it).
const WARM = ['sysroot.tar', 'simplecpp.pch', 'simplecpp-ofast.pch', 'clang.wasm', 'clang.js', 'lld.wasm', 'lld.js'];
if (self.caches) {
  const base = new URL('../toolchain/', import.meta.url);
  caches.open('simplecpp-toolchain-v2').then(async (cache) => {
    await Promise.all(WARM.map(async (name) => {
      const u = new URL(name, base).href;
      if (await cache.match(u)) return;
      try { const r = await fetch(u); if (r.ok) await cache.put(u, r); } catch {}
    }));
  }).catch(() => {});
}

async function warmToolchain() {
  if (!self.caches) return;
  const base = new URL('../toolchain/', import.meta.url);
  const cache = await caches.open('simplecpp-toolchain-v2');
  await Promise.all(WARM.map(async (name) => {
    const u = new URL(name, base).href;
    if (await cache.match(u)) return;
    try { const r = await fetch(u); if (r.ok) await cache.put(u, r); } catch {}
  }));
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'warm') { warmToolchain().catch(() => {}); return; }
  if (msg.type !== 'run') return;
  const { files, eventSab, stdinSab, initialStdin, quality, sanitize } = msg;
  const t0 = performance.now();
  try {
    resetEvents(eventSab);
    if (initialStdin) pushStdin(stdinSab, initialStdin);
    const { module, error } = await compileProject(files, (text) => send({ type: 'status', text }), { quality, sanitize });
    if (!module) {
      send({ type: 'compileError', text: error });
      return;
    }
    const usesGraphics = WebAssembly.Module.imports(module)
      .some(i => i.module === 'env' && i.name === 'sc_initCanvas');
    send({ type: 'running', usesGraphics });
    const result = await runModule(module, {
      eventSab,
      stdinSab,
      onDraw: (cmd) => send({ type: 'draw', cmd }),
      onStdout: (text) => { if (text) send({ type: 'stdout', text }); },
      onStderr: (text) => { if (text) send({ type: 'stderr', text }); },
      onWaitingInput: (waiting) => send({ type: 'waitingInput', waiting }),
    });
    send({ type: 'done', ms: Math.round(performance.now() - t0), result });
  } catch (err) {
    if (err && Array.isArray(err.missingSymbols) && err.missingSymbols.length) {
      send({ type: 'compileError', text: err.message, missingSymbols: err.missingSymbols });
      return;
    }
    const text = (err && err.message) ? err.message : String(err);
    if (/unreachable|out of bounds|undefined element|function signature/i.test(text)) {
      send({ type: 'runtimeError', text: 'Runtime error: ' + text });
    } else {
      send({ type: 'runtimeError', text });
    }
  }
};
