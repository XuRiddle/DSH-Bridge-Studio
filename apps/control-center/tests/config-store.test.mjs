import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ConfigStore, MASK, redact, restoreSecrets } from '../server/config-store.mjs';

test('credential fields are hidden, preserved when omitted, and cannot be overwritten by a mask', () => {
  const original = { port: 3000, accessToken: 'test-only-credential', nested: { password: 'test-only-password' } };
  const publicValue = redact(original);
  assert.equal(publicValue.accessToken, MASK);
  assert.ok(!JSON.stringify(publicValue).includes('test-only-credential'));
  assert.deepEqual(restoreSecrets({ ...publicValue, port: 3002 }, original), { ...original, port: 3002 });
  assert.equal(restoreSecrets({ port: 3010 }, original).accessToken, original.accessToken);
  assert.deepEqual(restoreSecrets({ port: 3010 }, original).nested, original.nested);
  assert.throws(() => restoreSecrets({ accessToken: 'replacement' }, original), /原生控制台/);
});
test('reordered named OneBot rows keep the credential of their own row', () => {
  const original = [{ name: 'a', accessToken: 'test-a' }, { name: 'b', accessToken: 'test-b' }];
  const value = restoreSecrets([{ name: 'b', accessToken: MASK }, { name: 'a', accessToken: MASK }], original);
  assert.deepEqual(value.map(row => row.accessToken), ['test-b', 'test-a']);
  assert.throws(() => restoreSecrets([{ name: 'missing', accessToken: MASK }], original), /销毁原凭据/);
  assert.throws(() => restoreSecrets({ name: 'missing', accessToken: MASK }, undefined), /原值/);
});
test('credential-bearing connection deletion and ambiguous names are rejected', () => {
  assert.throws(() => restoreSecrets([], [{ name: 'a', accessToken: 'test-a' }]), /销毁原凭据/);
  assert.throws(() => restoreSecrets([{ name: 'a', accessToken: MASK }], [{ name: 'a', accessToken: 'test-a' }, { name: 'a', accessToken: 'test-b' }]), /不唯一/);
});
test('optimistic config updates preserve secrets, refuse stale edits, and back up only redacted values', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-config-test-'));
  try {
    const file = path.join(root, 'config.json');
    await fs.writeFile(file, JSON.stringify({ enabled: true, accessToken: 'test-private-value' }));
    const store = new ConfigStore({ backups: path.join(root, 'backups'), windows: false });
    const first = await store.get(file);
    const next = await store.save(file, { ...first.value, enabled: false }, first.revision);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).accessToken, 'test-private-value');
    assert.equal(next.value.enabled, false);
    const backup = await fs.readFile(path.join(root, 'backups', next.backup), 'utf8');
    assert.ok(!backup.includes('test-private-value'));
    await assert.rejects(store.save(file, first.value, first.revision), /其他窗口/);
    const unchanged = await fs.readFile(file, 'utf8');
    await assert.rejects(store.save(file, next.value, next.revision, () => { throw new Error('invalid'); }), /invalid/);
    assert.equal(await fs.readFile(file, 'utf8'), unchanged);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
test('prototype pollution keys cannot enter configuration', () => {
  assert.throws(() => restoreSecrets(JSON.parse('{"__proto__":{"polluted":true}}'), {}), /不允许/);
  assert.equal({}.polluted, undefined);
});
test('a malformed YAML error exposes a location without echoing private source text', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-yaml-test-'));
  try {
    const file = path.join(root, 'settings.yaml'); await fs.writeFile(file, 'password: [test-private-unclosed');
    const store = new ConfigStore({ backups: path.join(root, 'backups'), windows: false });
    await assert.rejects(store.get(file), error => error.status === 422 && !error.message.includes('test-private-unclosed') && error.message.includes('第'));
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
