const crypto = require('node:crypto');
const DISCORD_API = 'https://discord.com/api/v10';
const TOKEN_URL = 'https://discord.com/api/v10/oauth2/token';

function encryptionKey() {
  const secret = process.env.BWW_PROTECTED_OAUTH_ENCRYPTION_KEY || '';
  if (secret.length < 32) throw new Error('BWW_PROTECTED_OAUTH_ENCRYPTION_KEY fehlt oder ist zu kurz (mindestens 32 Zeichen).');
  return crypto.createHash('sha256').update(secret).digest();
}
function decrypt(value) {
  if (!value || typeof value !== 'object') throw new Error('Keine OAuth2-Verknüpfung vorhanden.');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(value.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]).toString('utf8');
}
function encrypt(value) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
async function requestToken(body) {
  const clientId = process.env.DISCORD_CLIENT_ID || process.env.DISCORD_APPLICATION_ID || '';
  const clientSecret = process.env.DISCORD_CLIENT_SECRET || '';
  if (!clientId || !clientSecret) throw new Error('DISCORD_CLIENT_ID und DISCORD_CLIENT_SECRET müssen gesetzt sein.');
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...body }),
    signal: AbortSignal.timeout(12000)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Discord OAuth2 Token-Request fehlgeschlagen (HTTP ' + response.status + '): ' + String(payload.error_description || payload.error || 'Unbekannter Fehler'));
  return payload;
}
async function getValidProtectedAccessToken(guildId, settings, saveGuildSettings) {
  const auth = settings.protectedMemberOAuth;
  if (!auth?.refreshToken) throw new Error('Das geschützte Mitglied hat OAuth2 noch nicht autorisiert.');
  const scopes = Array.isArray(auth.scopes) ? auth.scopes : String(auth.scopes || '').split(' ');
  if (!scopes.includes('guilds.join')) throw new Error('Die gespeicherte OAuth2-Freigabe enthält nicht den erforderlichen Scope guilds.join.');
  if (!process.env.DISCORD_TOKEN) throw new Error('DISCORD_TOKEN fehlt.');
  let accessToken = decrypt(auth.accessToken);
  const refreshToken = decrypt(auth.refreshToken);
  if (Number(auth.expiresAt || 0) > Date.now() + 60_000) return accessToken;
  const refreshed = await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken });
  const next = {
    ...auth,
    accessToken: encrypt(refreshed.access_token),
    refreshToken: encrypt(refreshed.refresh_token || refreshToken),
    expiresAt: Date.now() + Number(refreshed.expires_in || 0) * 1000,
    updatedAt: new Date().toISOString()
  };
  await saveGuildSettings(guildId, { ...settings, protectedMemberOAuth: next }, 'protected-member-oauth-refresh');
  return refreshed.access_token;
}
async function addProtectedMember(guild, settings, saveGuildSettings, userId) {
  if (String(userId) !== '1370372526001356972') throw new Error('OAuth2-Rejoin ist nur für das geschützte Mitglied erlaubt.');
  const accessToken = await getValidProtectedAccessToken(guild.id, settings, saveGuildSettings);
  const response = await fetch(DISCORD_API + '/guilds/' + guild.id + '/members/' + userId, {
    method: 'PUT',
    headers: { Authorization: 'Bot ' + process.env.DISCORD_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ access_token: accessToken }),
    signal: AbortSignal.timeout(12000)
  });
  if (response.status === 201 || response.status === 204) return true;
  const payload = await response.json().catch(() => ({}));
  throw new Error('Discord konnte das Mitglied nicht per OAuth2 hinzufügen (HTTP ' + response.status + '): ' + String(payload.message || 'Unbekannter Fehler'));
}
module.exports = { encrypt, decrypt, addProtectedMember };
