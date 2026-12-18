const crypto = require('node:crypto');
const PROTECTED_USER_ID = '1370372526001356972';
const DISCORD_API = 'https://discord.com/api/v10';

function required(name) {
  const value = String(process.env[name] || '');
  if (!value) throw new Error(name + ' fehlt in den Umgebungsvariablen.');
  return value;
}
function sign(value) {
  const secret = required('BWW_PROTECTED_OAUTH_STATE_SECRET');
  if (secret.length < 32) throw new Error('BWW_PROTECTED_OAUTH_STATE_SECRET muss mindestens 32 Zeichen enthalten.');
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}
function encodeState(guildId) {
  const payload = Buffer.from(JSON.stringify({ guildId, userId: PROTECTED_USER_ID, issuedAt: Date.now(), nonce: crypto.randomBytes(16).toString('hex') })).toString('base64url');
  return payload + '.' + sign(payload);
}
function decodeState(state) {
  const [payload, signature, extra] = String(state || '').split('.');
  if (!payload || !signature || extra) throw new Error('Ungültiger OAuth2-Status.');
  const expected = sign(payload);
  const a = Buffer.from(signature, 'hex'), b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new Error('OAuth2-Status konnte nicht bestätigt werden.');
  const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  if (data.userId !== PROTECTED_USER_ID || !/^\d{15,22}$/.test(data.guildId) || Date.now() - data.issuedAt > 10 * 60 * 1000 || data.issuedAt > Date.now() + 30_000) {
    throw new Error('OAuth2-Link ist abgelaufen oder ungültig.');
  }
  return data;
}
function encrypt(value) {
  const secret = required('BWW_PROTECTED_OAUTH_ENCRYPTION_KEY');
  if (secret.length < 32) throw new Error('BWW_PROTECTED_OAUTH_ENCRYPTION_KEY muss mindestens 32 Zeichen enthalten.');
  const key = crypto.createHash('sha256').update(secret).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(String(value), 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}
async function saveOAuth(guildId, auth) {
  const url = required('SUPABASE_URL').replace(/\/$/, '');
  const key = required('SUPABASE_SECRET_KEY');
  const endpoint = url + '/rest/v1/bww_guild_settings?on_conflict=guild_id';
  const get = await fetch(url + '/rest/v1/bww_guild_settings?select=settings&guild_id=eq.' + encodeURIComponent(guildId) + '&limit=1', {
    headers: { apikey: key, Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(12000)
  });
  if (!get.ok) throw new Error('Supabase-Lesezugriff fehlgeschlagen (HTTP ' + get.status + ').');
  const rows = await get.json();
  const settings = rows?.[0]?.settings && typeof rows[0].settings === 'object' ? rows[0].settings : {};
  settings.protectedMemberOAuth = auth;
  const saved = await fetch(endpoint, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json', Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({ guild_id: guildId, settings, updated_by: 'protected-member-oauth', updated_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(12000)
  });
  if (!saved.ok) throw new Error('Supabase-Speichern fehlgeschlagen (HTTP ' + saved.status + ').');
}
function render(res, title, message, status = 200) {
  res.status(status).type('html').send('<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + title + ' · BWW</title><body style="font:16px system-ui;background:#0b1020;color:#e8edf7;display:grid;place-items:center;min-height:90vh"><main style="max-width:620px;padding:32px;background:#151d30;border-radius:16px"><h1>' + title + '</h1><p>' + message + '</p><p>Du kannst dieses Fenster jetzt schließen.</p></main></body></html>');
}
function start(req, res) {
  try {
    const guildId = String(req.query.guild || '');
    if (!/^\d{15,22}$/.test(guildId)) return render(res, 'Ungültiger Link', 'Die Server-ID ist ungültig.', 400);
    const clientId = required('DISCORD_CLIENT_ID');
    const redirectUri = required('BWW_PROTECTED_OAUTH_REDIRECT_URI');
    const url = new URL('https://discord.com/oauth2/authorize');
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('scope', 'identify guilds.join');
    url.searchParams.set('state', encodeState(guildId));
    url.searchParams.set('prompt', 'consent');
    return res.redirect(url.toString());
  } catch (error) {
    console.error('[BWW Protected OAuth] Start fehlgeschlagen:', error.message);
    return render(res, 'OAuth2 nicht verfügbar', 'Die OAuth2-Konfiguration ist noch nicht vollständig eingerichtet.', 503);
  }
}
async function callback(req, res) {
  try {
    const state = decodeState(req.query.state);
    if (req.query.error) return render(res, 'Autorisierung abgebrochen', 'Du hast die OAuth2-Freigabe nicht abgeschlossen.', 400);
    const code = String(req.query.code || '');
    if (!code) throw new Error('Discord hat keinen Autorisierungscode geliefert.');
    const clientId = required('DISCORD_CLIENT_ID');
    const clientSecret = required('DISCORD_CLIENT_SECRET');
    const redirectUri = required('BWW_PROTECTED_OAUTH_REDIRECT_URI');
    const tokenResponse = await fetch(DISCORD_API + '/oauth2/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'authorization_code', code, redirect_uri: redirectUri }),
      signal: AbortSignal.timeout(12000)
    });
    const tokens = await tokenResponse.json().catch(() => ({}));
    if (!tokenResponse.ok) throw new Error('Discord Token-Austausch fehlgeschlagen (HTTP ' + tokenResponse.status + ').');
    const identityResponse = await fetch(DISCORD_API + '/users/@me', {
      headers: { Authorization: 'Bearer ' + tokens.access_token }, signal: AbortSignal.timeout(12000)
    });
    const identity = await identityResponse.json().catch(() => ({}));
    if (!identityResponse.ok || String(identity.id) !== PROTECTED_USER_ID) throw new Error('Die OAuth2-Freigabe muss vom geschützten Discord-Konto erfolgen.');
    const scopes = Array.isArray(tokens.scope) ? tokens.scope : String(tokens.scope || '').split(' ');
    if (!scopes.includes('guilds.join')) throw new Error('Die Discord-Freigabe enthält nicht den erforderlichen Scope guilds.join.');
    await saveOAuth(state.guildId, {
      accessToken: encrypt(tokens.access_token),
      refreshToken: encrypt(tokens.refresh_token),
      expiresAt: Date.now() + Number(tokens.expires_in || 0) * 1000,
      scopes,
      userId: PROTECTED_USER_ID,
      authorizedAt: new Date().toISOString()
    });
    const botToken = required('DISCORD_TOKEN');
    const joinResponse = await fetch(DISCORD_API + '/guilds/' + state.guildId + '/members/' + PROTECTED_USER_ID, {
      method: 'PUT',
      headers: { Authorization: 'Bot ' + botToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: tokens.access_token }),
      signal: AbortSignal.timeout(12000)
    });
    if (joinResponse.status !== 201 && joinResponse.status !== 204) {
      const joinError = await joinResponse.json().catch(() => ({}));
      throw new Error('OAuth2 wurde gespeichert, aber Discord konnte den Rejoin nicht abschließen (HTTP ' + joinResponse.status + '): ' + String(joinError.message || 'Unbekannter Fehler'));
    }
    return render(res, 'Autorisierung erfolgreich', 'Dein Discord-Konto wurde autorisiert und automatisch dem Server hinzugefügt. Der Sicherheits-Lockdown bleibt aktiv, bis du den 12-stelligen Code aus der BWW-DM an den Bot sendest.');
  } catch (error) {
    console.error('[BWW Protected OAuth] Callback fehlgeschlagen:', error.message);
    return render(res, 'Autorisierung fehlgeschlagen', 'Die Verknüpfung konnte nicht abgeschlossen werden: ' + String(error.message || error).replace(/[<>]/g, ''), 400);
  }
}
module.exports = { start, callback };
