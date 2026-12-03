import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const idPattern = /^[a-f0-9]{64}$/;

/** Checks that a record is associated with a full Docker container ID. */
export function isContainerId(id) {
  return typeof id === 'string' && idPattern.test(id);
}

/** Validates a partial edit. Empty strings clear individual fields. */
export function parseSettingsEdit(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const fields = Object.keys(body);
  if (!fields.length || fields.some(field => !['note', 'username', 'password'].includes(field))) return null;
  const edit = {};
  for (const field of fields) {
    const value = body[field];
    if (typeof value !== 'string' || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(value)) return null;
    if (field === 'note') {
      if (value.length > 512 || [...segmenter.segment(value)].length > 20) return null;
      edit.note = value.trim();
    } else {
      if (value.length > 2048) return null;
      edit[field] = value;
    }
  }
  return edit;
}

async function readOptional(file, encoding) {
  try {
    return await readFile(file, encoding);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

async function atomicWrite(file, data) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temporary, file);
  } finally {
    await rm(temporary, { force: true });
  }
}

function encrypt(value, key, id) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(id));
  const content = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), content]).toString('base64');
}

function decrypt(value, key, id) {
  const data = Buffer.from(value, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12));
  decipher.setAAD(Buffer.from(id));
  decipher.setAuthTag(data.subarray(12, 28));
  return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
}

function summary(record) {
  return { note: record.note ?? '', hasUsername: Boolean(record.username), hasPassword: Boolean(record.password) };
}

/** Stores notes and encrypted credentials in a persistent, single-instance data directory. */
export function createSettingsStore(directory) {
  const file = path.join(directory, 'containers.json');
  const keyFile = path.join(directory, 'credentials.key');
  let writes = Promise.resolve();

  async function readRecords() {
    const raw = await readOptional(file, 'utf8');
    if (raw === null) return {};
    const records = JSON.parse(raw);
    if (!records || typeof records !== 'object' || Array.isArray(records) ||
      Object.entries(records).some(([id, record]) => !isContainerId(id) || !record ||
        typeof record !== 'object' || Array.isArray(record) ||
        Object.values(record).some(value => typeof value !== 'string'))) {
      throw new Error('Invalid settings file');
    }
    return records;
  }

  async function readKey(create = false) {
    const existing = await readOptional(keyFile);
    if (existing?.length === 32) return existing;
    if (existing !== null || !create) throw new Error('Invalid or missing credentials key');
    const key = randomBytes(32);
    await atomicWrite(keyFile, key);
    return key;
  }

  return {
    async summaries() {
      const records = await readRecords();
      return Object.fromEntries(Object.entries(records).map(([id, record]) => [id, summary(record)]));
    },
    async credential(id, field) {
      const value = (await readRecords())[id]?.[field];
      return value ? decrypt(value, await readKey(), `${id}:${field}`) : null;
    },
    update(id, edit) {
      const operation = writes.then(async () => {
        const records = await readRecords();
        const record = records[id] ?? {};
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const needsKey = ['username', 'password'].some(field => edit[field]);
        const hasCiphertext = Object.values(records).some(item => item.username || item.password);
        const key = needsKey ? await readKey(!hasCiphertext) : null;
        for (const [field, value] of Object.entries(edit)) {
          if (!value) delete record[field];
          else record[field] = field === 'note' ? value : encrypt(value, key, `${id}:${field}`);
        }
        if (Object.keys(record).length) records[id] = record;
        else delete records[id];
        await atomicWrite(file, JSON.stringify(records));
        return summary(record);
      });
      writes = operation.catch(() => {});
      return operation;
    },
  };
}
