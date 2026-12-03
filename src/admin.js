import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { isContainerId, parseSettingsEdit } from './settings.js';

const hash = value => createHash('sha256').update(value).digest();

/** Creates a same-origin API protected by the existing BASIC_AUTH credentials. */
export function createAdminRouter({ basicAuth, store, containerExists }) {
  const router = express.Router();
  const expected = typeof basicAuth === 'string' && /^[^:]+:.+$/s.test(basicAuth) ? hash(basicAuth) : null;

  function authenticated(req) {
    const match = /^Basic +([a-z0-9+/]+={0,2})$/i.exec(req.get('authorization') ?? '');
    return Boolean(expected && match && timingSafeEqual(expected, hash(Buffer.from(match[1], 'base64'))));
  }

  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  router.get('/login', (req, res) => {
    if (!expected) return res.sendStatus(404);
    if (authenticated(req)) return res.redirect(303, '/');
    res.set('WWW-Authenticate', 'Basic realm="nas-ports-view", charset="UTF-8"');
    res.status(401).send('Administrator authentication required');
  });

  router.use((req, res, next) => {
    // The custom header forces a CORS preflight for cross-origin callers.
    if (req.get('X-NPV-Request') !== '1' || ['cross-site', 'same-site'].includes(req.get('Sec-Fetch-Site'))) {
      return res.sendStatus(403);
    }
    next();
  });

  router.get('/settings', async (req, res) => {
    const loggedIn = authenticated(req);
    res.json({
      enabled: Boolean(expected),
      authenticated: loggedIn,
      ...(loggedIn && { settings: await store.summaries() }),
    });
  });

  router.use('/containers/:id', (req, res, next) => {
    if (!authenticated(req)) return res.sendStatus(expected ? 401 : 403);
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
