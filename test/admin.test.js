import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { createAdminRouter } from '../src/admin.js';
import { createSettingsStore, parseSettingsEdit } from '../src/settings.js';

const id = '0'.repeat(64);
const anotherId = '1'.repeat(64);

test('备注按可见字符计数，拒绝未知字段与多行文本', () => {
  assert.deepEqual(parseSettingsEdit({ note: '备注'.repeat(10) }), { note: '备注'.repeat(10) });
  assert.equal(parseSettingsEdit({ note: '中'.repeat(21) }), null);
  assert.deepEqual(parseSettingsEdit({ note: 'e\u0301'.repeat(20) }), { note: 'e\u0301'.repeat(20) });
  assert.equal(parseSettingsEdit({ note: '第一行\n第二行' }), null);
  assert.equal(parseSettingsEdit({ hostIp: 'other' }), null);
});

test('加密持久化、并发写入、写入失败和清空', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'npv-settings-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const store = createSettingsStore(directory);
  const password = 'synthetic-record-password';
  await Promise.all([
    store.update(id, { username: 'synthetic-record-user', password }),
    store.update(id, { note: 'NAS 相册' }),
    store.update(anotherId, { note: '另一个容器' }),
  ]);
  const file = path.join(directory, 'containers.json');
  const saved = await readFile(file, 'utf8');
  assert.doesNotMatch(saved, /synthetic-record/);
  const reloaded = createSettingsStore(directory);
  assert.equal(await reloaded.credential(id, 'password'), password);
  assert.deepEqual((await reloaded.summaries())[id], { note: 'NAS 相册', hasUsername: true, hasPassword: true });
  assert.equal((await reloaded.summaries())[anotherId].note, '另一个容器');

  const key = await readFile(path.join(directory, 'credentials.key'));
  await rm(path.join(directory, 'credentials.key'));
  await assert.rejects(reloaded.update(id, { password: 'new-value' }), /credentials key/);
  assert.equal(await readFile(file, 'utf8'), saved);
  await writeFile(path.join(directory, 'credentials.key'), key);
  await reloaded.update(id, { username: '', password: '' });
  assert.equal(await reloaded.credential(id, 'password'), null);
  assert.equal((await reloaded.summaries())[id].note, 'NAS 相册');
});

test('管理员 API 保持匿名浏览并保护读取、修改和逐项复制', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'npv-admin-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  const app = express();
  const store = createSettingsStore(directory);
  const authKey = 'fixture-auth-key';
  let instant = Date.now();
  const routerOptions = { authKey, store, containerExists: async value => value === id, now: () => instant };
  app.get('/api/containers', (_req, res) => res.json({ containers: [{ id }] }));
  app.use('/api/admin', createAdminRouter(routerOptions));
  app.use('/restarted', createAdminRouter(routerOptions));
  app.use('/disabled', createAdminRouter({ ...routerOptions, authKey: '' }));
  const server = await new Promise(resolve => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = '/api/admin';
  const record = `${api}/containers/${id}`;
  const headers = { 'X-NPV-Request': '1' };
  const jsonRequest = (method, url, auth, body) => fetch(base + url, {
    method, headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const patch = (url, auth, body) => jsonRequest('PATCH', url, auth, body);
  const login = (key, auth = headers, prefix = api) => jsonRequest('POST', prefix + '/login', auth, { key });

  assert.equal((await fetch(base + '/api/containers')).status, 200);
  assert.deepEqual(await (await fetch(base + api + '/settings', { headers })).json(), { enabled: true, authenticated: false });
  assert.equal((await fetch(base + api + '/login', { headers })).status, 404);
  assert.equal((await login('', headers)).status, 400);
  assert.equal((await login(authKey, {}, api)).status, 403);
  assert.equal((await login(authKey, { ...headers, 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await login(authKey, headers, '/disabled')).status, 403);
  for (let attempts = 0; attempts < 5; attempts += 1) {
    const denied = await login('wrong-key');
    assert.equal(denied.status, 401);
    assert.equal(denied.headers.get('Set-Cookie'), null);
  }
  const limited = await login(authKey);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('Retry-After'), '60');
  instant += 60_000;
  const authorized = await login(authKey);
  const sessionCookie = authorized.headers.get('Set-Cookie');
  assert.equal(authorized.status, 200);
  assert.deepEqual(await authorized.json(), { expiresInMs: 28_800_000 });
  assert.match(sessionCookie, /^npv_session=[a-f0-9]{64};/);
  assert.match(sessionCookie, /; Path=\/api\/admin/);
  assert.match(sessionCookie, /; HttpOnly/);
  assert.match(sessionCookie, /; SameSite=Strict/);
  assert.doesNotMatch(sessionCookie, /; Secure/);
  const adminHeaders = { ...headers, Cookie: sessionCookie.split(';')[0] };
  assert.equal((await patch(record, headers, { note: '禁止保存' })).status, 401);
  assert.equal((await patch(record, { ...headers, Authorization: 'Basic YWRtaW46Zml4dHVyZQ==' }, { note: '禁止保存' })).status, 401);
  assert.equal((await patch(record, { Cookie: adminHeaders.Cookie }, { note: '禁止保存' })).status, 403);
  assert.equal((await patch(record, { ...adminHeaders, 'Sec-Fetch-Site': 'same-site' }, { note: '禁止保存' })).status, 403);
  assert.equal((await patch(record, adminHeaders, { note: 'a'.repeat(21) })).status, 400);
  assert.equal((await patch(`${api}/containers/${anotherId}`, adminHeaders, { note: '不存在' })).status, 404);
  assert.equal((await patch(`/disabled/containers/${id}`, adminHeaders, { note: '禁用' })).status, 403);

  const stored = await patch(record, adminHeaders, { note: '已保存', username: 'ja', password: 'pw' });
  assert.deepEqual(await stored.json(), { note: '已保存', hasUsername: true, hasPassword: true });
  const summary = await fetch(base + api + '/settings', { headers: adminHeaders });
  assert.deepEqual((await summary.json()).settings[id], { note: '已保存', hasUsername: true, hasPassword: true });
  const copy = field => fetch(`${base}${record}/credential/${field}`, { headers: adminHeaders });
  const credential = await copy('password');
  assert.equal(credential.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await credential.json(), { value: 'pw' });
  assert.deepEqual(await (await copy('username')).json(), { value: 'ja' });
  assert.equal((await fetch(`${base}${record}/credential/password`, { headers })).status, 401);
  assert.equal((await fetch(`${base}/restarted/containers/${id}/credential/password`, { headers: adminHeaders })).status, 401);

  const secure = await login(authKey, { ...headers, Origin: 'https://nas.example' });
  assert.match(secure.headers.get('Set-Cookie'), /; Secure/);
  const secureHeaders = { ...headers, Cookie: secure.headers.get('Set-Cookie').split(';')[0] };
  const exited = await jsonRequest('POST', api + '/logout', adminHeaders);
  assert.equal(exited.status, 200);
  assert.match(exited.headers.get('Set-Cookie'), /^npv_session=;/);
  assert.equal((await copy('password')).status, 401);
  instant += 28_800_000;
  assert.equal((await patch(record, secureHeaders, { note: '禁止保存' })).status, 401);
  assert.deepEqual(await (await fetch(base + api + '/settings', { headers: secureHeaders })).json(), { enabled: true, authenticated: false });
});
