const fs = require('node:fs/promises');
const path = require('node:path');

const BUCKET = 'bww-server-backups';
const ROOT = path.resolve(process.env.BWW_BACKUP_DIR || path.join(process.cwd(), 'data', 'server-backups'));
const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || '';

function safeName(value) {
  return String(value || '').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 180);
}
function headers(extra = {}) {
  return { apikey: SUPABASE_KEY, Authorization: 'Bearer ' + SUPABASE_KEY, ...extra };
}
function storageConfigured() { return Boolean(SUPABASE_URL && SUPABASE_KEY); }
async function ensureBucket() {
  const response = await fetch(SUPABASE_URL + '/storage/v1/bucket/' + BUCKET, { headers: headers() });
  if (response.ok) return;
  const create = await fetch(SUPABASE_URL + '/storage/v1/bucket', {
    method: 'POST', headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: 25165824, allowed_mime_types: ['application/gzip', 'application/octet-stream'] })
  });
  if (!create.ok && create.status !== 409) throw new Error('Supabase Storage Bucket konnte nicht vorbereitet werden: HTTP ' + create.status);
}
function objectPath(guildId, filename) { return encodeURIComponent(String(guildId)) + '/' + encodeURIComponent(safeName(filename)); }
async function saveLocal(guildId, filename, buffer, summary) {
  const dir = path.join(ROOT, safeName(guildId));
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, safeName(filename));
  await fs.writeFile(file, buffer, { flag: 'wx' });
  await fs.writeFile(file + '.json', JSON.stringify({ filename: safeName(filename), guildId: String(guildId), createdAt: new Date().toISOString(), size: buffer.length, summary: summary || {} }, null, 2));
  return { filename: safeName(filename), storage: 'katabump', createdAt: new Date().toISOString(), size: buffer.length, summary: summary || {} };
}
async function saveServerBackup(guildId, filename, buffer, summary = {}) {
  const name = safeName(filename);
  if (storageConfigured()) {
    try {
      await ensureBucket();
      const response = await fetch(SUPABASE_URL + '/storage/v1/object/' + BUCKET + '/' + objectPath(guildId, name), {
        method: 'POST',
        headers: headers({ 'Content-Type': 'application/gzip', 'x-upsert': 'false' }),
        body: buffer
      });
      if (!response.ok) throw new Error('Supabase Storage Upload fehlgeschlagen: HTTP ' + response.status + ' ' + (await response.text()).slice(0, 250));
      return { filename: name, storage: 'supabase', createdAt: new Date().toISOString(), size: buffer.length, summary };
    } catch (error) {
      console.warn('[BWW Backup] Supabase Storage nicht verfügbar, lokaler Fallback:', error.message);
    }
  }
  return saveLocal(guildId, name, buffer, summary);
}
async function listLocal(guildId) {
  const dir = path.join(ROOT, safeName(guildId));
  let names = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const results = [];
  for (const name of names.filter(item => item.endsWith('.json.gz'))) {
    try {
      const file = path.join(dir, name);
      const stat = await fs.stat(file);
      let meta = {};
      try { meta = JSON.parse(await fs.readFile(file + '.json', 'utf8')); } catch {}
      results.push({ filename: name, storage: 'katabump', createdAt: meta.createdAt || stat.mtime.toISOString(), size: stat.size, summary: meta.summary || {} });
    } catch {}
  }
  return results;
}
async function listServerBackups(guildId) {
  const local = await listLocal(guildId);
  if (!storageConfigured()) return local.sort((a,b) => new Date(b.createdAt)-new Date(a.createdAt));
  try {
    await ensureBucket();
    const response = await fetch(SUPABASE_URL + '/storage/v1/object/list/' + BUCKET, {
      method: 'POST', headers: headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefix: String(guildId), limit: 100, offset: 0, sortBy: { column: 'created_at', order: 'desc' } })
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const rows = await response.json();
    const remote = (Array.isArray(rows) ? rows : []).filter(row => row.name?.endsWith('.json.gz')).map(row => ({
      filename: row.name, storage: 'supabase', createdAt: row.created_at || row.updated_at || null,
      size: Number(row.metadata?.size || 0), summary: {}
    }));
    return [...remote, ...local].sort((a,b) => new Date(b.createdAt || 0)-new Date(a.createdAt || 0)).slice(0, 25);
  } catch (error) {
    console.warn('[BWW Backup] Supabase Backup-Liste nicht verfügbar:', error.message);
    return local.sort((a,b) => new Date(b.createdAt)-new Date(a.createdAt));
  }
}
async function getServerBackup(guildId, filename, storageType) {
  const name = safeName(filename);
  if (storageType === 'supabase' && storageConfigured()) {
    const response = await fetch(SUPABASE_URL + '/storage/v1/object/authenticated/' + BUCKET + '/' + objectPath(guildId, name), { headers: headers() });
    if (!response.ok) throw new Error('Backup konnte nicht aus Supabase geladen werden (HTTP ' + response.status + ').');
    return Buffer.from(await response.arrayBuffer());
  }
  const file = path.join(ROOT, safeName(guildId), name);
  const resolved = path.resolve(file);
  if (!resolved.startsWith(path.resolve(ROOT) + path.sep)) throw new Error('Ungültiger Backup-Pfad.');
  return fs.readFile(resolved);
}
module.exports = { saveServerBackup, listServerBackups, getServerBackup };
