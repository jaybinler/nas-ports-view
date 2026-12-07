import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { isContainerId, parseSettingsEdit } from './settings.js';

const hash = value => createHash('sha256').update(value).digest();
const SESSION_MS = 8 * 60 * 60 * 1000;
const FAILURE_WINDOW_MS = 60 * 1000;
const MAX_FAILURES = 5;
const MAX_SESSIONS = 256;
const MAX_FAILURE_TRACKERS = 1024;
const COOKIE_NAME = 'npv_session';
const COOKIE_PATH = '/api/admin';

/** Creates the same-origin API and holds expiring administrator sessions in memory. */
export function createAdminRouter({ authKey, store, containerExists, now = Date.now }) {
  const router = express.Router();
  const expected = typeof authKey === 'string' && authKey.trim() && authKey.length <= 1024 ? hash(authKey) : null;
  const sessions = new Map();
  const failures = new Map();

  function tokenFrom(req) {
    return /(?:^|;\s*)npv_session=([a-f0-9]{64})(?=;|$)/.exec(req.get('cookie') || '')?.[1];
  }

  function remaining(req) {
    const token = tokenFrom(req);
    const expires = sessions.get(token);
    if (expires === undefined) return 0;
    const duration = expires - now();
    if (duration > 0) return duration;
    sessions.delete(token);
    return 0;
  }

  function cookieOptions(req) {
    // Browser POSTs carry the public origin even when TLS is terminated by a reverse proxy.
    const secure = req.secure || req.get('origin')?.startsWith('https://') === true;
    return { path: COOKIE_PATH, httpOnly: true, sameSite: 'strict', secure };
  }

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.use((req, res, next) => {
    // The custom header forces a CORS preflight for cross-origin callers.
    if (req.get('X-NPV-Request') !== '1' || ['cross-site', 'same-site'].includes(req.get('Sec-Fetch-Site'))) {
      return res.sendStatus(403);
    }
    next();
  });

  router.post('/login', express.json({ limit: '8kb' }), (req, res) => {
    if (!expected) return res.status(403).json({ error: 'NAS 尚未配置 AUTH_KEY。' });
    const instant = now();
    for (const [ip, failure] of failures) {
      if (failure.expires <= instant) failures.delete(ip);
    }
    const ip = req.ip;
    const failure = failures.get(ip);
    if (failure?.count >= MAX_FAILURES || (!failure && failures.size >= MAX_FAILURE_TRACKERS)) {
      const retryMs = failure ? failure.expires - instant : FAILURE_WINDOW_MS;
      const retrySeconds = Math.ceil(retryMs / 1000);
      return res.set('Retry-After', String(retrySeconds)).status(429).json({
        error: `认证尝试过多，请在 ${retrySeconds} 秒后重试。`,
      });
    }
    const key = req.body?.key;
    if (typeof key !== 'string' || !key.length || key.length > 1024) {
      return res.status(400).json({ error: '请输入有效的认证密钥。' });
    }
    if (!timingSafeEqual(expected, hash(key))) {
      failures.set(ip, { count: (failure?.count ?? 0) + 1, expires: failure?.expires ?? instant + FAILURE_WINDOW_MS });
      return res.status(401).json({ error: '认证密钥不正确。' });
    }
    failures.delete(ip);
    sessions.delete(tokenFrom(req));
    for (const [token, expires] of sessions) {
      if (expires <= instant) sessions.delete(token);
    }
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString('hex');
    sessions.set(token, instant + SESSION_MS);
    res.cookie(COOKIE_NAME, token, { ...cookieOptions(req), maxAge: SESSION_MS });
    res.json({ expiresInMs: SESSION_MS });
  });

  router.post('/logout', (req, res) => {
    sessions.delete(tokenFrom(req));
    res.clearCookie(COOKIE_NAME, cookieOptions(req));
    res.json({ authenticated: false });
  });

  router.get('/settings', async (req, res) => {
    const expiresInMs = remaining(req);
    res.json({
      enabled: Boolean(expected),
      authenticated: expiresInMs > 0,
      ...(expiresInMs > 0 && { expiresInMs, settings: await store.summaries() }),
    });
  });

  router.use('/containers/:id', (req, res, next) => {
    if (!remaining(req)) return res.sendStatus(expected ? 401 : 403);
    if (!isContainerId(req.params.id)) return res.sendStatus(404);
    next();
  });

  router.patch('/containers/:id', express.json({ limit: '32kb' }), async (req, res) => {
    const edit = parseSettingsEdit(req.body);
    if (!edit) return res.status(400).json({ error: '备注最多 20 个字符，凭据需为单行文本。' });
    if (!await containerExists(req.params.id)) return res.status(404).json({ error: '容器已不存在。' });
    res.json(await store.update(req.params.id, edit));
  });

  router.get('/containers/:id/credential/:field', async (req, res) => {
    const { id, field } = req.params;
    if (field !== 'username' && field !== 'password') return res.sendStatus(404);
    if (!await containerExists(id)) return res.status(404).json({ error: '容器已不存在。' });
    const value = await store.credential(id, field);
    if (value === null) return res.status(404).json({ error: '这项凭据尚未保存。' });
    res.json({ value });
  });

  router.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status === 400 || error.status === 413) {
      return res.status(error.status).json({ error: '提交内容格式无效或过长。' });
    }
    console.error('[/api/admin] Container settings operation failed', error.code || error.name);
    res.status(500).json({ error: '无法读取或保存容器设置，请检查 NAS 数据目录。' });
  });
  return router;
}
