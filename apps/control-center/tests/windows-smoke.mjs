/** Real OS checks use only a newly created config and a disposable timer process. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import assert from 'node:assert/strict';
import { ConfigStore } from '../server/config-store.mjs';
import { WindowsPlatform } from '../server/platform.mjs';
import { createLayout } from '../server/integrations.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
await fs.mkdir(path.join(appRoot, 'data'), { recursive: true });
const root = await fs.mkdtemp(path.join(appRoot, 'data', 'windows-smoke-'));
const layout = createLayout(appRoot), run = promisify(execFile);
const file = path.join(root, 'example.json');
await fs.writeFile(file, JSON.stringify({ enabled: false, accessToken: 'synthetic-os-smoke-token' }));
const acl = async () => (await run('powershell.exe', ['-NoProfile', '-File', path.join(appRoot, 'server/acl-fingerprint.ps1'), '-Path', file], { windowsHide: true })).stdout.trim();
const before = await acl();
const store = new ConfigStore({ backups: path.join(root, 'backups'), aclScript: path.join(appRoot, 'server/copy-acl.ps1') });
const old = await store.get(file);
await store.save(file, { ...old.value, enabled: true }, old.revision);
assert.equal(await acl(), before);
assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).accessToken, 'synthetic-os-smoke-token');
const dummy = path.join(root, 'disposable-bridge.mjs'); await fs.writeFile(dummy, 'setInterval(() => {}, 1000);\n');
const platform = new WindowsPlatform({ ...layout, bridgeEntry: dummy, snowEntry: path.join(root, 'absent-snow.mjs'), mainStart: path.join(root, 'absent-launcher.mjs'), wechatEntry: path.join(root, 'absent-wechat.py'), exportEntry: path.join(root, 'absent-export.py'), dshExe: path.join(root, 'absent-dsh.exe') });
const child = platform.start({ exe: layout.node, args: [dummy], cwd: root, log: path.join(root, 'timer.log') });
let owned;
try {
  await new Promise(resolve => setTimeout(resolve, 350));
  owned = (await platform.inspect(true)).find(item => item.pid === child.pid);
  assert.equal(owned?.role, 'qq-bridge');
  await assert.rejects(platform.stop({ ...owned, created: owned.created + 1000 }), /身份发生变化/);
  assert.ok((await platform.inspect(true)).some(item => item.pid === child.pid));
  assert.equal((await platform.stop(owned)).stopped, true);
  console.log(JSON.stringify({ configurationAclPreserved: true, credentialsPreserved: true, changedPidIdentityRefused: true, ownedFixtureStopped: true, realBridgeProcessesTouched: false }));
} finally {
  const pending = (await platform.inspect(true)).find(item => item.pid === child.pid);
  if (pending) await platform.stop(pending);
  // Only this self-created smoke directory is removed.
  if (root.startsWith(path.join(appRoot, 'data') + path.sep)) await fs.rm(root, { recursive: true, force: true });
}
