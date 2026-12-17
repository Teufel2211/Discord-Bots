const crypto = require('node:crypto');

const BUCKET = 'bww-recurring-images';
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

function getStorageConfig() {
  const url = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
  const key = process.env.SUPABASE_SECRET_KEY || '';
  if (!url || !key) throw new Error('Supabase Storage ist nicht konfiguriert.');
  return { url, key };
}

function extensionFor(contentType) {
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' };
  const extension = extensions[mime];
  if (!extension) throw new Error('Bitte ein PNG-, JPG-, GIF-, WEBP- oder AVIF-Bild hochladen.');
  return { mime, extension };
}

async function uploadBuffer(buffer, contentType, guildId) {
  if (!Buffer.isBuffer(buffer) || !buffer.length || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Das Bild darf maximal 10 MB groß sein.');
  }
  const { mime, extension } = extensionFor(contentType);
  const { url, key } = getStorageConfig();
  const filePath = guildId + '/' + crypto.randomUUID() + '.' + extension;
  const response = await fetch(url + '/storage/v1/object/' + BUCKET + '/' + filePath, {
    method: 'POST',
    headers: {
      apikey: key,
      Authorization: 'Bearer ' + key,
      'Content-Type': mime,
      'x-upsert': 'false',
      'cache-control': '31536000'
    },
    body: buffer
  });
  if (!response.ok) throw new Error('Bild konnte nicht dauerhaft gespeichert werden (Storage HTTP ' + response.status + ').');
  return url + '/storage/v1/object/public/' + BUCKET + '/' + filePath;
}

async function saveDiscordAttachment(attachment, guildId) {
  if (!attachment?.url) return '';
  if (attachment.size && attachment.size > MAX_IMAGE_BYTES) throw new Error('Das Bild darf maximal 10 MB groß sein.');
  const response = await fetch(attachment.url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error('Discord-Bild konnte nicht geladen werden (HTTP ' + response.status + ').');
  const contentType = response.headers.get('content-type') || attachment.contentType || '';
  const buffer = Buffer.from(await response.arrayBuffer());
  return uploadBuffer(buffer, contentType, guildId);
}

async function migrateDiscordImageUrl(imageUrl, guildId) {
  if (!imageUrl || !/^https?:\/\/(?:cdn\.discordapp\.com|cdn\.discordapp\.net|media\.discordapp\.net)\//i.test(imageUrl)) return imageUrl || '';
  const response = await fetch(imageUrl, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error('Das bisherige Discord-Bild ist bereits abgelaufen und kann nicht mehr übernommen werden.');
  const contentType = response.headers.get('content-type') || '';
  const buffer = Buffer.from(await response.arrayBuffer());
  return uploadBuffer(buffer, contentType, guildId);
}

async function persistEmbedImages(payload, guildId) {
  const result = JSON.parse(JSON.stringify(payload || {}));
  const cache = new Map();

  async function persist(value) {
    if (typeof value !== 'string' || !value) return value || '';
    if (!cache.has(value)) cache.set(value, migrateDiscordImageUrl(value, guildId));
    return cache.get(value);
  }

  for (const key of ['image', 'thumbnail', 'imageUrl', 'topImageUrl']) {
    if (typeof result[key] === 'string') result[key] = await persist(result[key]);
  }

  for (const component of Array.isArray(result.components) ? result.components : []) {
    if (component?.type === 'media_gallery' && Array.isArray(component.items)) {
      for (const item of component.items) {
        if (item?.url) item.url = await persist(item.url);
      }
    }
    if (component?.type === 'section' && component.accessory?.type === 'thumbnail' && component.accessory.url) {
      component.accessory.url = await persist(component.accessory.url);
    }
  }

  return result;
}

module.exports = { saveDiscordAttachment, migrateDiscordImageUrl, persistEmbedImages, MAX_IMAGE_BYTES, BUCKET };
