import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
const apiWrappers = new WeakMap();

// Capture the evaluated bundle, not a later file installed underneath it.
// The controller can verify a live reload without trusting a process timestamp.
export const studioBundle = createHash('sha256').update(fs.readFileSync(fileURLToPath(import.meta.url))).digest('hex');

export function createStudioControl(moduleUrl, channel) {
  let directory = path.dirname(fileURLToPath(moduleUrl));
  for (;;) {
    let name; try { name = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8')).name; } catch {}
    if (name === 'dsh-bridge-studio') return createRequire(import.meta.url)(path.join(directory, 'packages/reply-control/core.cjs')).createGate(directory, channel);
    const parent = path.dirname(directory); if (parent === directory) return null; directory = parent;
  }
}

export function wrapStudioApi(gate, api) {
  if (!gate) return api;
  const cached = apiWrappers.get(api)?.get(gate); if (cached) return cached;
  const wrapped = new Proxy({}, { get(_target, key) {
    const value = Reflect.get(api, key, api);
    if (typeof value !== 'function') return value;
    if (!/^(send|upload)/.test(String(key))) return value.bind(api);
    return (options = {}) => gate.send(signal => value.call(api, { ...options, signal: options.signal ? AbortSignal.any([options.signal, signal]) : signal }), options.signal);
  } });
  const map = apiWrappers.get(api) || new Map(); map.set(gate, wrapped); apiWrappers.set(api, map); apiWrappers.set(wrapped, new Map([[gate, wrapped]])); return wrapped;
}

export function wrapStudioHarness(gate, harness, boundSessionId = null) {
  if (!gate) return harness;
  gate.ownedWork ??= new Set();
  return new Proxy({}, { get(_target, key) {
    const value = Reflect.get(harness, key, harness);
    if (typeof value !== 'function') return value;
    if (key === 'workspaceSession') return (...args) => wrapStudioHarness(gate, value.apply(harness, args), args[0]);
    if (key !== 'ask') return value.bind(harness);
    return (...args) => gate.operation(async () => {
      const sessionId = boundSessionId || args[0], index = boundSessionId ? 1 : 2;
      const options = typeof args[index] === 'object' && args[index] ? args[index] : {};
      const controller = new AbortController();
      const work = { sessionId, done: false, controller, stop: async () => {
        const stopOptions = { signal: AbortSignal.timeout(4500) };
        return boundSessionId ? harness.stopActiveTurn?.(options.control, stopOptions) : harness.stopActiveTurn?.(sessionId, options.control, stopOptions);
      } };
      gate.ownedWork.add(work);
      args[index] = { ...options, signal: options.signal ? AbortSignal.any([options.signal, controller.signal]) : controller.signal };
      try { return await value.apply(harness, args); }
      finally { work.done = true; gate.ownedWork.delete(work); }
    });
  } });
}

export async function stopStudioWork(gate) {
  await Promise.allSettled([...(gate?.ownedWork || [])].map(async work => {
    try {
      for (const until = Date.now() + 5000; !work.done && Date.now() < until;) {
        if (await work.stop()) break;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    } finally { work.controller.abort(Object.assign(new Error('Studio owner takeover'), { code: 'STUDIO_REPLY_PAUSED' })); }
  }));
}
