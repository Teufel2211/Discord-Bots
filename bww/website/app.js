const crypto = require('node:crypto');
const express = require('express');
const path = require('node:path');

// The dashboard runs in its own child process, so it must load the same BWW env file itself.
// Existing host environment variables take precedence over values in bww/.env.
const dashboardEnv = require('dotenv').config({ path: path.resolve(__dirname, '..', '.env') });
if (dashboardEnv.error && dashboardEnv.error.code !== 'ENOENT') {
  console.error('[BWW Dashboard] BWW-.env konnte nicht geladen werden:', dashboardEnv.error.message);
}
console.log('[BWW Dashboard] Supabase-Konfiguration:', {
  url: Boolean(process.env.SUPABASE_URL),
  secret: Boolean(process.env.SUPABASE_SECRET_KEY)
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.urlencoded({ extended: false, limit: '32kb' }));
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', etag: true, setHeaders(res, filePath) { if (/\.(?:css|js)$/i.test(filePath)) res.setHeader('Cache-Control', 'no-cache, must-revalidate'); } }));

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || '';
const COOKIE = 'bww_dashboard_session';
const SESSION_DAYS = 7;
const ACTIONS = new Set(['send_message', 'embed_send', 'embed_edit', 'embed_delete', 'raid_lockdown', 'raid_restore', 'dm_send', 'dm_thread', 'unit_roster_refresh', 'giveaway_create', 'giveaway_end', 'giveaway_reroll', 'giveaway_delete', 'role_request_panel_sync']);
const loginAttempts = new Map();

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
}
function hash(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); }
function cookieValue(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    if (part.slice(0, index).trim() === name) return decodeURIComponent(part.slice(index + 1).trim());
  }
  return '';
}
function configured() { return Boolean(SUPABASE_URL && SUPABASE_KEY); }
async function db(path, options = {}) {
  if (!configured()) throw new Error('Supabase ist für das Dashboard nicht konfiguriert.');
  const response = await fetch(SUPABASE_URL + '/rest/v1/' + path, {
    ...options,
    headers: {
      apikey: SUPABASE_KEY,
      Authorization: 'Bearer ' + SUPABASE_KEY,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(12000)
  });
  if (!response.ok) throw new Error('Datenbankfehler (' + response.status + '): ' + (await response.text()).slice(0, 300));
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}
function page(title, body, user) {
  const groups = [
    ['ÜBERSICHT', [['dashboard','01','Startseite']]],
    ['PERSONAL', [['personalakten','02','Personalakten'],['einheiten','03','Einheiten']]],
    ['SICHERHEIT', [['raid','04','Raid Protection']]],
    ['KOMMUNIKATION', [['dm','05','DM-Zentrale'],['embeds','06','Embed Studio']]],
    ['COMMUNITY', [['giveaways','07','Giveaways'],['rollen-anfragen','08','Rollen-Anfragen']]],
    ['SYSTEM', [['einstellungen','09','Einstellungen'],['protokoll','10','Aktivitätsprotokoll']]]
  ];
  const allLinks = groups.flatMap(([,items]) => items);
  const activeKey = allLinks.find(([key]) => title.toLowerCase().includes(key) || (key === 'dashboard' && title === 'Übersicht'))?.[0] || '';
  const navigation = groups.map(([label,items]) =>
    '<div class="nav-cluster"><span class="nav-label">' + label + '</span>' +
    items.map(([key,code,text]) => '<a class="nav-link ' + (activeKey===key?'active':'') + '" href="' + (key==='dashboard'?'/dashboard':'/'+key) + '" data-nav="' + key + '" ' + (activeKey===key?'aria-current="page"':'') + '><span class="nav-code">' + code + '</span><span>' + text + '</span></a>').join('') +
    '</div>').join('');
  const displayName = String(user.display_name || user.user_id || 'Unbekannt');
  const initials = displayName.trim().split(/\s+/).slice(0, 2).map(part => part[0] || '').join('').slice(0, 2).toUpperCase() || 'BW';
  const date = new Date().toLocaleDateString('de-DE',{weekday:'short',day:'2-digit',month:'short'});
  return '<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#090d18"><meta name="color-scheme" content="dark"><title>' + escapeHtml(title) + ' · BWW Control</title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;500;600&family=Fira+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet"><link rel="stylesheet" href="/style.css?v=20261211-3"><script defer src="/dashboard.js?v=20261211-3"></script></head><body class="control-app"><header class="masthead"><a class="brand" href="/dashboard"><span class="brand-symbol">B<span>W</span></span><span class="brand-name">BUNDESWEHR <b>WALDSTÄDT</b><small>COMMUNITY CONTROL SYSTEM</small></span></a><div class="masthead-center"><span class="system-tag">BWW / CONTROL</span><span class="system-divider">/</span><span class="system-context">ADMINISTRATION</span></div><div class="masthead-user"><span class="user-state"><i></i> SESSION</span><span class="user-date">' + date + '</span><span class="user-avatar">' + escapeHtml(initials) + '</span><span class="user-name" title="' + escapeHtml(user.user_id) + '">' + escapeHtml(displayName) + '</span><form method="post" action="/logout"><button class="logout-button" type="submit" aria-label="Abmelden" title="Abmelden">⟶</button></form></div></header><nav class="primary-nav" aria-label="Hauptnavigation"><div class="nav-inner">' + navigation + '</div></nav><main class="app-main"><div class="page-overline"><span class="overline-mark"></span> BWW CONTROL SYSTEM <span class="overline-separator">/</span> ' + escapeHtml(title.toUpperCase()) + '</div><header class="page-heading"><div><h1>' + escapeHtml(title) + '</h1><p class="page-subtitle">Verwaltung und Steuerung der Bundeswehr-Waldstädt-Community.</p></div><div class="page-reference"><span>CONTROL PANEL</span><strong>BW-OPS / 2026</strong></div></header><section class="page-content">' + body + '</section><footer class="app-footer"><span>BWW CONTROL SYSTEM <b>—</b> COMMUNITY ADMINISTRATION</span><span>AUTHENTICATED ACCESS <b>·</b> 7 DAYS</span></footer></main></body></html>';
}

function alertBox(message, type = 'ok') { return '<div class="notice ' + type + '"><span class="notice-mark"></span><span>' + escapeHtml(message) + '</span></div>'; }
function card(title, content) { return '<section class="panel"><div class="panel-heading"><span class="panel-kicker">BWW / MODULE</span><h2>' + escapeHtml(title) + '</h2><span class="panel-rule"></span></div><div class="panel-body">' + content + '</div></section>'; }
function table(headers, rows) {
  return '<div class="table-wrap"><table><thead><tr>' + headers.map((h) => '<th>' + h + '</th>').join('') + '</tr></thead><tbody>' + (rows.length ? rows.map((row) => '<tr>' + row.map((cell) => '<td>' + cell + '</td>').join('') + '</tr>').join('') : '<tr><td colspan="' + headers.length + '" class="empty-state"><span>—</span> Keine Einträge vorhanden.</td></tr>') + '</tbody></table></div>';
}
function field(label, name, value = '', type = 'text', required = false, placeholder = '') {
  return '<label class="field"><span>' + escapeHtml(label) + '</span><input name="' + name + '" type="' + type + '" value="' + escapeHtml(value) + '" ' + (required ? 'required' : '') + (placeholder ? ' placeholder="' + escapeHtml(placeholder) + '"' : '') + '></label>';
}
function textarea(label, name, value = '', required = false) {
  return '<label class="field"><span>' + escapeHtml(label) + '</span><textarea name="' + name + '" rows="4" ' + (required ? 'required' : '') + '>' + escapeHtml(value) + '</textarea></label>';
}
function select(label, name, options, selected = '') {
  return '<label class="field"><span>' + escapeHtml(label) + '</span><select name="' + name + '">' + options.map(([value, text]) => '<option value="' + escapeHtml(value) + '" ' + (value === selected ? 'selected' : '') + '>' + escapeHtml(text) + '</option>').join('') + '</select></label>';
}
function button(text, cls = '') { return '<button class="button ' + cls + '" type="submit">' + escapeHtml(text) + '<span aria-hidden="true">↗</span></button>'; }
function form(action, content, cls = '') { return '<form class="' + cls + '" method="post" action="' + action + '">' + content + '</form>'; }

const discordNameCache = new Map();
const discordChannelCache = new Map();
const discordRoleCache = new Map();
const discordMemberListCache = new Map();
const discordGuildResourcesInFlight = new Map();
const discordGuildResourcesCache = new Map();
const discordMemberListInFlight = new Map();
let discordRateLimitUntil = 0;
// Discord-Auswahldaten bleiben bis zum nächsten vollständigen Website-Reload im Prozesscache.
const DISCORD_NAME_CACHE_MS = 24 * 60 * 60 * 1000;
const DISCORD_API = 'https://discord.com/api/v10';
const SNOWFLAKE = /^\d{15,22}$/;

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function discordApi(pathname) {
  const token = process.env.DISCORD_TOKEN || '';
  if (!token) throw new Error('DISCORD_TOKEN fehlt.');

  // Nie einen HTTP-Request auf eine lange Discord-Sperrzeit warten lassen:
  // Dashboard-Seiten müssen auch bei einem Discord-Rate-Limit sofort rendern.
  const remaining = discordRateLimitUntil - Date.now();
  if (remaining > 0) {
    const seconds = Math.ceil(remaining / 1000);
    const error = new Error('Discord API ist rate-limited. Erneuter Versuch in ca. ' + seconds + ' Sekunden.');
    error.status = 429;
    error.retryAfter = seconds;
    throw error;
  }

  const response = await fetch(DISCORD_API + pathname, {
    headers: { Authorization: 'Bot ' + token },
    signal: AbortSignal.timeout(8000)
  });

  if (response.status === 429) {
    let payload = {};
    try { payload = await response.json(); } catch {}
    const retryAfter = Math.max(1, Number(payload.retry_after || response.headers.get('retry-after') || 1));
    // Nicht künstlich auf 30 Sekunden kürzen: Discords retry_after ist maßgeblich.
    discordRateLimitUntil = Math.max(discordRateLimitUntil, Date.now() + Math.ceil(retryAfter * 1000) + 250);
    const error = new Error('Discord API HTTP 429 (Rate Limit; erneuter Versuch in ca. ' + Math.ceil(retryAfter) + ' Sekunden).');
    error.status = 429;
    error.retryAfter = retryAfter;
    console.warn('[BWW Dashboard] Discord Rate Limit; Dashboard bleibt verfügbar. Retry nach ' + Math.ceil(retryAfter) + ' s (' + pathname + ').');
    throw error;
  }

  if (!response.ok) {
    const error = new Error('Discord API HTTP ' + response.status);
    error.status = response.status;
    throw error;
  }
  return response.json();
}

async function resolveDiscordUserNames(session, userIds = []) {
  const ids = [...new Set(userIds.map(value => String(value || '')).filter(value => SNOWFLAKE.test(value)))];
  const names = new Map(ids.map(id => [id, id]));
  if (!ids.length || !SNOWFLAKE.test(String(session.guild_id || '')) || !process.env.DISCORD_TOKEN) return names;

  const guildId = String(session.guild_id);
  for (const id of ids) {
    const cached = discordNameCache.get(guildId + ':' + id);
    if (cached && cached.expiresAt > Date.now()) names.set(id, cached.name);
  }

  // Beim ersten vollständigen Laden wird die Mitgliederliste parallel vorab geladen.
  // Namensauflösungen warten auf diese eine Anfrage, statt eine zweite API-Abfrage auszulösen.
  const memberListRequest = discordMemberListInFlight.get(guildId);
  if (memberListRequest) {
    try {
      const members = await memberListRequest;
      for (const member of members) {
        discordNameCache.set(guildId + ':' + member.id, { name: member.name, expiresAt: Date.now() + DISCORD_NAME_CACHE_MS });
        if (names.has(member.id)) names.set(member.id, member.name);
      }
    } catch { /* Fallback auf die normale Namensauflösung. */ }
  }

  const missing = ids.filter(id => {
    const cached = discordNameCache.get(guildId + ':' + id);
    if (cached && cached.expiresAt > Date.now()) {
      names.set(id, cached.name);
      return false;
    }
    return true;
  });
  if (!missing.length) return names;

  try {
    // One bulk request covers the newest 1,000 guild members; individual lookups
    // are used only for IDs not included in that page.
    const members = await discordApi('/guilds/' + session.guild_id + '/members?limit=1000');
    for (const member of members) {
      const id = String(member.user?.id || '');
      if (!SNOWFLAKE.test(id)) continue;
      const name = String(member.nick || member.user?.global_name || member.user?.username || id).slice(0, 80);
      discordNameCache.set(session.guild_id + ':' + id, { name, expiresAt: Date.now() + DISCORD_NAME_CACHE_MS });
      if (names.has(id)) names.set(id, name);
    }
  } catch (error) {
    console.warn('[BWW Dashboard] Discord-Mitglieder konnten nicht gesammelt werden:', error.message);
  }

  const unresolved = missing.filter(id => {
    const cached = discordNameCache.get(session.guild_id + ':' + id);
    return names.get(id) === id && (!cached || cached.expiresAt <= Date.now());
  });
  await Promise.all(unresolved.map(async id => {
    try {
      const member = await discordApi('/guilds/' + session.guild_id + '/members/' + id);
      const name = String(member.nick || member.user?.global_name || member.user?.username || id).slice(0, 80);
      discordNameCache.set(session.guild_id + ':' + id, { name, expiresAt: Date.now() + DISCORD_NAME_CACHE_MS });
      names.set(id, name);
    } catch { /* Keep the original ID as a safe fallback. */ }
  }));
  for (const id of ids) {
    const cached = discordNameCache.get(session.guild_id + ':' + id);
    if (cached && cached.expiresAt > Date.now()) names.set(id, cached.name);
  }
  // Keep the preloaded guild member names cached until the next full page load.
  return names;
}

async function resolveDiscordChannelNames(session, channelIds = []) {
  const ids = [...new Set(channelIds.map(value => String(value || '')).filter(value => SNOWFLAKE.test(value)))];
  const names = new Map(ids.map(id => [id, id]));
  if (!ids.length || !SNOWFLAKE.test(String(session.guild_id || '')) || !process.env.DISCORD_TOKEN) return names;
  const cacheKey = String(session.guild_id);
  let cached = discordChannelCache.get(cacheKey);
  if (!cached || cached.expiresAt <= Date.now()) {
    try {
      const channels = await discordApi('/guilds/' + session.guild_id + '/channels');
      cached = { names: new Map(channels.map(channel => [String(channel.id), String(channel.name || channel.id)])), expiresAt: Date.now() + DISCORD_NAME_CACHE_MS };
      discordChannelCache.set(cacheKey, cached);
    } catch (error) {
      console.warn('[BWW Dashboard] Discord-Kanäle konnten nicht geladen werden:', error.message);
      return names;
    }
  }
  for (const id of ids) names.set(id, cached.names.get(id) || id);
  return names;
}

async function resolveDiscordRoleNames(session, roleIds = []) {
  const ids = [...new Set(roleIds.map(value => String(value || '')).filter(value => SNOWFLAKE.test(value)))];
  const names = new Map(ids.map(id => [id, id]));
  if (!ids.length || !SNOWFLAKE.test(String(session.guild_id || '')) || !process.env.DISCORD_TOKEN) return names;
  const cacheKey = String(session.guild_id);
  let cached = discordRoleCache.get(cacheKey);
  if (!cached || cached.expiresAt <= Date.now()) {
    try {
      const roles = await discordApi('/guilds/' + session.guild_id + '/roles');
      cached = { names: new Map(roles.map(role => [String(role.id), String(role.name || role.id)])), expiresAt: Date.now() + DISCORD_NAME_CACHE_MS };
      discordRoleCache.set(cacheKey, cached);
    } catch (error) {
      console.warn('[BWW Dashboard] Discord-Rollen konnten nicht geladen werden:', error.message);
      return names;
    }
  }
  for (const id of ids) names.set(id, cached.names.get(id) || id);
  return names;
}

async function getDiscordDisplayName(session) {
  const fallback = String(session.user_id || 'Unbekannt');
  const names = await resolveDiscordUserNames(session, [fallback]);
  return names.get(fallback) || fallback;
}

function collectSnowflakes(value, output = new Set()) {
  if (Array.isArray(value)) value.forEach(item => collectSnowflakes(item, output));
  else if (value && typeof value === 'object') Object.values(value).forEach(item => collectSnowflakes(item, output));
  else if (typeof value === 'string' && SNOWFLAKE.test(value)) output.add(value);
  return [...output];
}

async function getDiscordGuildResources(session) {
  const guildId = String(session.guild_id || '');
  if (!SNOWFLAKE.test(guildId) || !process.env.DISCORD_TOKEN) {
    return { channels: [], roles: [] };
  }

  const cachedResources = discordGuildResourcesCache.get(guildId);
  if (cachedResources?.expiresAt > Date.now()) return cachedResources.resources;
  if (discordGuildResourcesInFlight.has(guildId)) return discordGuildResourcesInFlight.get(guildId);

  const request = (async () => {
    const [channels, roles] = await Promise.all([
      discordApi('/guilds/' + guildId + '/channels'),
      discordApi('/guilds/' + guildId + '/roles')
    ]);
    const textChannels = channels
      .filter(channel => [0, 5].includes(Number(channel.type)))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), 'de'));
    const selectableRoles = roles
      .filter(role => String(role.id) !== guildId)
      .sort((a, b) => Number(b.position || 0) - Number(a.position || 0));
    const expiresAt = Date.now() + DISCORD_NAME_CACHE_MS;
    discordChannelCache.set(guildId, {
      names: new Map(channels.map(channel => [String(channel.id), String(channel.name || channel.id)])),
      expiresAt
    });
    discordRoleCache.set(guildId, {
      names: new Map(roles.map(role => [String(role.id), String(role.name || role.id)])),
      expiresAt
    });
    const resources = { channels: textChannels, roles: selectableRoles };
    discordGuildResourcesCache.set(guildId, { resources, expiresAt });
    return resources;
  })();
  discordGuildResourcesInFlight.set(guildId, request);
  try { return await request; }
  catch (error) {
    // Abgelaufene Daten bleiben bei einem Discord-Ausfall als Fallback nutzbar.
    const stale = discordGuildResourcesCache.get(guildId);
    if (stale) {
      console.warn('[BWW Dashboard] Nutze zwischengespeicherte Discord-Kanäle/Rollen:', error.message);
      return stale.resources;
    }
    throw error;
  }
  finally { discordGuildResourcesInFlight.delete(guildId); }
}

async function getDiscordGuildMembers(session) {
  const guildId = String(session.guild_id || '');
  if (!SNOWFLAKE.test(guildId)) throw new Error('Ungültige Discord-Server-ID.');
  if (!process.env.DISCORD_TOKEN) throw new Error('DISCORD_TOKEN fehlt im Dashboard-Prozess.');
  const cached = discordMemberListCache.get(guildId);
  if (cached && cached.expiresAt > Date.now()) return cached.members;
  if (discordMemberListInFlight.has(guildId)) return discordMemberListInFlight.get(guildId);

  const request = (async () => {
  const members = [];
  let after = '';
  // Discord paginiert Mitglieder in Seiten von maximal 1.000; begrenze die
  // Dropdown-Liste auf 10.000 Einträge, damit das Dashboard nicht endlos lädt.
  for (let page = 0; page < 10; page++) {
    const query = '?limit=1000' + (after ? '&after=' + encodeURIComponent(after) : '');
    const batch = await discordApi('/guilds/' + guildId + '/members' + query);
    if (!Array.isArray(batch)) throw new Error('Discord hat eine ungültige Mitgliederliste zurückgegeben.');
    members.push(...batch.filter(member => SNOWFLAKE.test(String(member.user?.id || ''))));
    if (batch.length < 1000) break;
    after = String(batch[batch.length - 1]?.user?.id || '');
    if (!SNOWFLAKE.test(after)) break;
  }

  const result = members.map(member => ({
    id: String(member.user.id),
    name: String(member.nick || member.user.global_name || member.user.username || member.user.id),
    username: String(member.user.username || '')
  })).sort((a, b) => a.name.localeCompare(b.name, 'de'));
  const expiresAt = Date.now() + DISCORD_NAME_CACHE_MS;
  for (const member of result) {
    discordNameCache.set(guildId + ':' + member.id, { name: member.name, expiresAt });
  }
  discordMemberListCache.set(guildId, { members: result, expiresAt });
  return result;
  })();
  discordMemberListInFlight.set(guildId, request);
  try { return await request; }
  finally { discordMemberListInFlight.delete(guildId); }
}

function settingsPathName(path) {
  return 'setting:' + encodeURIComponent(JSON.stringify(path));
}

const SETTINGS_GROUPS = {
  welcome: ['Willkommenssystem', 'Steuert Begrüßungsnachrichten und den zugehörigen Kanal.'],
  verify: ['Verifizierung', 'Legt den Verifizierungskanal und die Rolle nach erfolgreicher Prüfung fest.'],
  status: ['Bot-Status', 'Konfiguriert den Statuskanal.'],
  logs: ['Protokollierung', 'Bestimmt, wohin Bot- und Command-Protokolle gesendet werden.'],
  permissions: ['Command-Berechtigungen', 'Wählt aus, welche Rollen einzelne Befehle verwenden dürfen.'],
  raidProtection: ['Raid-Schutz', 'Kanäle und Rollen für den Schutz vor Join-Raids.'],
  unitRoster: ['Einheitenübersicht', 'Kanal für die veröffentlichte Einheitenübersicht.'],
  selfRoles: ['Self-Roles', 'Kanäle der veröffentlichten Self-Role-Panels.'],
  joinRoles: ['Automatische Join-Rollen', 'Diese Rollen werden neuen Mitgliedern direkt beim Beitritt automatisch zugewiesen.'],
  roleRequests: ['Rollen-Anfragen', 'Kanäle und Bearbeiterrollen für Rollen-Anfrage-Panels.']
};
const SETTINGS_FIELD_LABELS = {
  channelId: 'Discord-Kanal',
  botChannelId: 'Bot-Log-Kanal',
  commandChannelId: 'Command-Log-Kanal',
  roleId: 'Discord-Rolle',
  roleIds: 'Zugewiesene Rollen',
  enabled: 'Aktiviert',
  autoLockdown: 'Automatische Sperre',
  joinThreshold: 'Join-Grenzwert',
  windowSeconds: 'Zeitfenster (Sekunden)',
  minAccountAgeDays: 'Mindestalter des Kontos (Tage)'
};
function settingsHumanize(value) {
  return String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').replace(/^./, char => char.toUpperCase());
}
function renderSettingsControls(value, resources, path = []) {
  if (Array.isArray(value)) {
    const key = String(path[path.length - 1] || '');
    const isRoleList = key === 'roleIds' || path[0] === 'permissions';
    if (isRoleList && value.every(item => typeof item === 'string')) {
      const selected = new Set(value.map(String));
      const name = settingsPathName(path);
      const options = resources.roles.map(role =>
        '<label class="settings-role-option"><input type="checkbox" name="' + name + '" value="' + escapeHtml(role.id) + '" ' + (selected.has(String(role.id)) ? 'checked' : '') + '><span>' + escapeHtml(role.name) + '</span></label>'
      ).join('');
      return '<div class="settings-field settings-role-field" data-settings-label="' + escapeHtml(path.map(settingsHumanize).join(' ')).toLowerCase() + '"><div class="settings-field-heading"><span>' + escapeHtml(path.map(settingsHumanize).join(' · ')) + '</span><small>' + selected.size + ' ausgewählt</small></div><input class="settings-role-search" type="search" placeholder="Rolle suchen …" aria-label="Rollen suchen" data-role-search><input type="hidden" name="' + name + '" value=""><div class="settings-role-list">' + (options || '<p class="muted">Keine Rollen verfügbar.</p>') + '</div></div>';
    }
    return '';
  }
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([key, item]) => {
      if (['panels', 'pending', 'messageId', 'imageMessageId', 'topImageMessageId', 'imageChannelId'].includes(key)) return '';
      return renderSettingsControls(item, resources, [...path, key]);
    }).join('');
  }
  const key = String(path[path.length - 1] || '');
  const normalized = key.toLowerCase();
  const label = SETTINGS_FIELD_LABELS[key] || settingsHumanize(key);
  if (typeof value !== 'string') return '';
  if (/^(channelid|channel_id)$/.test(normalized)) {
    const exists = resources.channels.some(channel => String(channel.id) === value);
    const options = resources.channels.map(channel =>
      '<option value="' + escapeHtml(channel.id) + '" ' + (String(channel.id) === value ? 'selected' : '') + '>#' + escapeHtml(channel.name) + '</option>'
    ).join('');
    return '<label class="field settings-field" data-settings-label="' + escapeHtml((path.map(settingsHumanize).join(' ') + ' ' + label).toLowerCase()) + '"><span>' + escapeHtml(label) + '</span><select name="' + settingsPathName(path) + '">' +
      (value && !exists ? '<option value="' + escapeHtml(value) + '" selected>Nicht mehr verfügbar (alte Zuordnung)</option>' : '') +
      '<option value="">Nicht festgelegt</option>' + options + '</select><small>' + escapeHtml(path.slice(0, -1).map(settingsHumanize).join(' · ')) + '</small></label>';
  }
  if (/^(roleid|role_id)$/.test(normalized)) {
    const exists = resources.roles.some(role => String(role.id) === value);
    const options = resources.roles.map(role =>
      '<option value="' + escapeHtml(role.id) + '" ' + (String(role.id) === value ? 'selected' : '') + '>' + escapeHtml(role.name) + '</option>'
    ).join('');
    return '<label class="field settings-field" data-settings-label="' + escapeHtml((path.map(settingsHumanize).join(' ') + ' ' + label).toLowerCase()) + '"><span>' + escapeHtml(label) + '</span><select name="' + settingsPathName(path) + '">' +
      (value && !exists ? '<option value="' + escapeHtml(value) + '" selected>Nicht mehr verfügbar (alte Zuordnung)</option>' : '') +
      '<option value="">Nicht festgelegt</option>' + options + '</select><small>' + escapeHtml(path.slice(0, -1).map(settingsHumanize).join(' · ')) + '</small></label>';
  }
  return '';
}
function setNestedSetting(target, path, value) {
  let current = target;
  for (let index = 0; index < path.length - 1; index++) {
    const key = path[index];
    if (current == null || typeof current !== 'object' || !(key in current)) throw new Error('Ungültiger Einstellungs-Pfad.');
    current = current[key];
  }
  const last = path[path.length - 1];
  if (!path.length || current == null || typeof current !== 'object' || !(last in current)) throw new Error('Ungültiger Einstellungs-Pfad.');
  current[last] = value;
}

function replaceSnowflakes(value, maps) {
  if (Array.isArray(value)) return value.map(item => replaceSnowflakes(item, maps));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, replaceSnowflakes(item, maps)]));
  if (typeof value === 'string' && SNOWFLAKE.test(value)) {
    for (const map of maps) if (map.has(value) && map.get(value) !== value) return map.get(value);
  }
  return value;
}

function resetDiscordGuildCache(guildId) {
  const key = String(guildId || '');
  if (!key) return;
  discordChannelCache.delete(key);
  discordRoleCache.delete(key);
  discordGuildResourcesCache.delete(key);
  discordGuildResourcesInFlight.delete(key);
  discordMemberListCache.delete(key);
  discordMemberListInFlight.delete(key);
  for (const cacheKey of discordNameCache.keys()) {
    if (cacheKey.startsWith(key + ':')) discordNameCache.delete(cacheKey);
  }
}

async function loadSession(req) {
  const token = cookieValue(req, COOKIE);
  if (!token || token.length < 40) return null;
  const rows = await db('bww_dashboard_sessions?select=id,guild_id,user_id,expires_at&token_hash=eq.' + hash(token) + '&revoked_at=is.null&expires_at=gt.' + encodeURIComponent(new Date().toISOString()) + '&limit=1', { headers: { Prefer: 'return=representation' } });
  return rows?.[0] || null;
}

// Twitch-Giveaway-API: eigene Bearer-Authentifizierung in den Handlern.
// Diese Routen müssen vor der BWW-Dashboard-Session-Prüfung registriert sein.
const giveawayApi = require('./api/giveaway');
const watchtimeApi = require('./api/watchtime');
app.all('/api/giveaway', (req, res) => giveawayApi(req, res));
app.all('/api/watchtime', (req, res) => watchtimeApi(req, res));

// Öffentlicher OAuth2-Callback: Discord muss nach der expliziten Nutzerfreigabe hierher zurückkehren.
const protectedMemberOAuth = require('./protected-member-oauth');
app.get('/protected-member/oauth/start', (req, res) => protectedMemberOAuth.start(req, res));
app.get('/protected-member/oauth/callback', (req, res) => protectedMemberOAuth.callback(req, res));

app.use(async (req, res, next) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  if (req.path === '/login' || req.path === '/health' || req.path === '/style.css' || req.path === '/protected-member/oauth/start' || req.path === '/protected-member/oauth/callback') return next();
  try {
    req.dashboardSession = await loadSession(req);
    if (!req.dashboardSession) return res.redirect('/login');
    // SPA-Tabwechsel senden X-Requested-With: dashboard-nav und behalten den Cache.
    // Ein echter Seitenaufruf/Reload lädt die Discord-Auswahldaten einmal frisch.
    if (req.method === 'GET' && req.path !== '/' && req.headers['x-requested-with'] !== 'dashboard-nav') {
      resetDiscordGuildCache(req.dashboardSession.guild_id);
      // Kanäle, Rollen und Mitglieder genau einmal im Hintergrund laden.
      // Tabwechsel verwenden diese Daten; ein vollständiger Reload startet sie neu.
      const preloadSession = { guild_id: req.dashboardSession.guild_id };
      Promise.allSettled([
        getDiscordGuildResources(preloadSession),
        getDiscordGuildMembers(preloadSession)
      ]).then(results => {
        for (const result of results) {
          if (result.status === 'rejected') {
            console.warn('[BWW Dashboard] Discord-Auswahldaten konnten nicht vorab geladen werden:', result.reason?.message || result.reason);
          }
        }
      });
    }
    req.dashboardSession.display_name = await getDiscordDisplayName(req.dashboardSession);
    next();
  } catch (error) {
    console.error('[BWW Dashboard] Session-Prüfung fehlgeschlagen:', error.message);
    res.status(503).send('Dashboard-Datenbank vorübergehend nicht erreichbar.');
  }
});
function requireSession(req, res, next) {
  if (!req.dashboardSession) return res.redirect('/login');
  next();
}
async function queueAction(req, action, payload) {
  if (!ACTIONS.has(action)) throw new Error('Nicht erlaubte Aktion.');
  await db('bww_dashboard_actions', { method: 'POST', body: JSON.stringify({ guild_id: req.dashboardSession.guild_id, action, payload, created_by: req.dashboardSession.user_id }) });
}
async function getSettings(guildId) {
  const rows = await db('bww_guild_settings?select=settings&guild_id=eq.' + guildId + '&limit=1', { headers: { Prefer: 'return=representation' } });
  return rows?.[0]?.settings || {};
}
async function audit(guildId, userId, actorId, eventType, oldValue, newValue, details = {}) {
  await db('bww_personalakte_events', { method: 'POST', body: JSON.stringify({ guild_id: guildId, user_id: userId, actor_id: actorId, event_type: eventType, old_value: oldValue, new_value: newValue, details }) });
}

app.get('/health', (_req, res) => res.json({ ok: true }));
app.get('/', (_req, res) => res.redirect('/dashboard'));
app.get('/login', (_req, res) => res.send('<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="dark"><title>BWW Control · Login</title><link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=Fira+Code:wght@400;500;600&family=Fira+Sans:wght@400;500;600;700;800&display=swap" rel="stylesheet"><link rel="stylesheet" href="/style.css?v=20261211-3"></head><body class="login-page"><main class="login-shell"><section class="login-visual"><div class="visual-grid"></div><div class="visual-orbit orbit-one"></div><div class="visual-orbit orbit-two"></div><div class="visual-brand"><span class="brand-symbol large">B<span>W</span></span><span>BUNDESWEHR<br>WALDSTÄDT</span></div><div class="visual-bottom"><span>COMMUNITY CONTROL SYSTEM</span><strong>01 <i>/</i> SECURE ACCESS</strong></div></section><section class="login-content"><div class="login-kicker"><span></span> ADMINISTRATOR AUTHENTICATION</div><h1>Zugang zum<br><em>Kontrollzentrum.</em></h1><p>Gib deinen einmaligen Zugangscode ein, den du über Discord erhalten hast.</p><form method="post" action="/login"><label class="field"><span>12-STELLIGER ZUGANGSCODE</span><input name="code" maxlength="12" minlength="12" autocomplete="one-time-code" placeholder="XXXX XXXX XXXX" required autofocus></label><button class="button" type="submit">Sicher anmelden <span>→</span></button></form><div class="login-security"><span class="security-icon">⌑</span><span>Einmalcode · 5 Minuten gültig<br><b>Verschlüsselte Sitzung</b></span></div></section></main></body></html>'));
app.post('/login', async (req, res) => {
  try {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0];
    const state = loginAttempts.get(ip) || { count: 0, resetAt: Date.now() + 10 * 60 * 1000 };
    if (state.resetAt < Date.now()) { state.count = 0; state.resetAt = Date.now() + 10 * 60 * 1000; }
    if (state.count >= 8) return res.status(429).send('Zu viele Login-Versuche. Bitte später erneut versuchen.');
    state.count += 1; loginAttempts.set(ip, state);
    const code = String(req.body.code || '').trim().toUpperCase();
    if (!/^[A-F0-9]{12}$/.test(code)) return res.status(400).send('Ungültiger Login-Code.');
    const rows = await db('bww_dashboard_logins?code_hash=eq.' + hash(code) + '&used_at=is.null&expires_at=gt.' + encodeURIComponent(new Date().toISOString()), { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ used_at: new Date().toISOString() }) });
    const login = rows?.[0];
    if (!login) return res.status(401).send('Der Code ist ungültig, abgelaufen oder wurde bereits verwendet. <a href="/login">Zurück</a>');
    const token = crypto.randomBytes(32).toString('hex');
    await db('bww_dashboard_sessions', { method: 'POST', body: JSON.stringify({ token_hash: hash(token), guild_id: login.guild_id, user_id: login.created_by, expires_at: new Date(Date.now() + SESSION_DAYS * 86400000).toISOString() }) });
    res.setHeader('Set-Cookie', COOKIE + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + (SESSION_DAYS * 86400) + (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
    res.redirect('/dashboard');
  } catch (error) {
    console.error('[BWW Dashboard] Login fehlgeschlagen:', error.message);
    res.status(503).send('Login derzeit nicht möglich. Bitte später erneut versuchen.');
  }
});
app.post('/logout', requireSession, async (req, res) => {
  await db('bww_dashboard_sessions?token_hash=eq.' + hash(cookieValue(req, COOKIE)), { method: 'PATCH', body: JSON.stringify({ revoked_at: new Date().toISOString() }) }).catch(() => {});
  res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' + (process.env.NODE_ENV === 'production' ? '; Secure' : ''));
  res.redirect('/login');
});

app.get('/dashboard', requireSession, async (req, res) => {
  const g = req.dashboardSession.guild_id;
  const [guilds, units, personnel, giveaways, status] = await Promise.all([
    db('bww_guilds?select=name,member_count&guild_id=eq.' + g + '&limit=1', { headers: { Prefer: 'return=representation' } }).catch(() => []),
    db('bww_units?select=id&guild_id=eq.' + g, { headers: { Prefer: 'return=representation' } }).catch(() => []),
    db('bww_personalakten?select=user_id&guild_id=eq.' + g, { headers: { Prefer: 'return=representation' } }).catch(() => []),
    db('bww_giveaways?select=id&guild_id=eq.' + g + '&status=eq.active', { headers: { Prefer: 'return=representation' } }).catch(() => []),
    db('bww_bot_status?select=status,updated_at,ping_ms,uptime_seconds&id=eq.primary&limit=1', { headers: { Prefer: 'return=representation' } }).catch(() => [])
  ]);
  const guild = guilds?.[0] || {};
  const bot = status?.[0] || {};
  let channelOptions = [['', 'Kanal auswählen']];
  let channelError = '';
  try {
    const resources = await getDiscordGuildResources(req.dashboardSession);
    channelOptions = [['', 'Kanal auswählen'], ...resources.channels.map(channel => [channel.id, '#' + channel.name])];
  } catch (error) {
    channelError = '<p class="muted">Kanäle konnten nicht geladen werden: ' + escapeHtml(error.message) + '</p>';
  }
  const quickActionForm = form('/actions/send', select('Discord-Kanal','channel_id',channelOptions) + textarea('Nachricht','content','',true) + button('Nachricht senden'), 'form-grid');
  const body = '<div class="stats"><div class="stat"><small>Mitglieder</small><strong>' + (guild.member_count ?? '—') + '</strong></div><div class="stat"><small>Personalakten</small><strong>' + personnel.length + '</strong></div><div class="stat"><small>Einheiten</small><strong>' + units.length + '</strong></div><div class="stat"><small>Aktive Giveaways</small><strong>' + giveaways.length + '</strong></div></div>' + card('Serverstatus', '<div class="status-row"><span class="status ' + (bot.status === 'online' ? '' : 'off') + '"><i></i> ' + escapeHtml(bot.status || 'Unbekannt') + '</span><span class="muted">Letztes Update: ' + escapeHtml(bot.updated_at ? new Date(bot.updated_at).toLocaleString('de-DE') : 'Keine Daten') + '</span><span class="muted">Ping: ' + escapeHtml(bot.ping_ms ?? '—') + ' ms</span></div>') + card('Schnellaktionen', '<div class="actions">' + channelError + quickActionForm + form('/actions/raid-lockdown','<p>Alle Textkanäle für @everyone sperren.</p>' + button('Lockdown aktivieren','danger')) + form('/actions/raid-restore','<p>Gespeicherte Kanalrechte wiederherstellen.</p>' + button('Lockdown aufheben')) + '</div>');
  res.send(page('Übersicht', body, req.dashboardSession));
});

app.post('/actions/send', requireSession, async (req,res) => {
  const channelId=String(req.body.channel_id||'').trim(), content=String(req.body.content||'').trim().slice(0,1900);
  if(!/^\d{15,22}$/.test(channelId)||!content)return res.status(400).send('Bitte einen Kanal auswählen und eine Nachricht eingeben.');
  let resources;
  try { resources=await getDiscordGuildResources(req.dashboardSession); }
  catch(error) { return res.status(503).send('Discord-Kanäle konnten nicht überprüft werden: '+escapeHtml(error.message)); }
  if(!resources.channels.some(channel=>String(channel.id)===channelId))return res.status(400).send('Der ausgewählte Kanal gehört nicht zu diesem Server.');
  await queueAction(req,'send_message',{channel_id:channelId,content});
  res.redirect('/dashboard');
});
app.post('/actions/raid-lockdown', requireSession, async (req,res) => {
  await queueAction(req,'raid_lockdown',{reason:'Dashboard-Lockdown durch '+req.dashboardSession.user_id});
  res.redirect('/dashboard');
});
app.post('/actions/raid-restore', requireSession, async (req,res) => {
  await queueAction(req,'raid_restore',{});
  res.redirect('/dashboard');
});

app.get('/personalakten', requireSession, async (req, res) => {
  const g = req.dashboardSession.guild_id;
  const [rows, units] = await Promise.all([
    db('bww_personalakten?select=user_id,rank,joined_at,unit_id,last_activity_at,updated_at&guild_id=eq.' + g + '&order=updated_at.desc&limit=100', { headers: { Prefer: 'return=representation' } }),
    db('bww_units?select=id,name&guild_id=eq.' + g + '&order=name.asc&limit=100', { headers: { Prefer: 'return=representation' } })
  ]);
  const options = [['','Keine Einheit'], ...units.map((u) => [u.id,u.name])];
  const userNames = await resolveDiscordUserNames(req.dashboardSession, rows.map(r => r.user_id));
  let members=[], memberError='';
  try { members=await getDiscordGuildMembers(req.dashboardSession); }
  catch(error) { memberError='Discord-Mitglieder konnten nicht geladen werden: '+error.message; }
  const memberOptions=[['','Mitglied auswählen'],...members.map(member=>[member.id,member.name+(member.username&&member.username!==member.name?' (@'+member.username+')':'')])];
  const rowsHtml = rows.map((r) => [escapeHtml(userNames.get(String(r.user_id)) || r.user_id),escapeHtml(r.rank),escapeHtml(r.joined_at || '—'),escapeHtml(units.find((u) => u.id === r.unit_id)?.name || '—'),escapeHtml(r.last_activity_at ? new Date(r.last_activity_at).toLocaleDateString('de-DE') : '—')]);
  const body = card('Personalakte anlegen / aktualisieren', (memberError?alertBox(memberError,'error'):'')+form('/personalakten/save', select('Discord-Mitglied','user_id',memberOptions) + field('Rang','rank','Rekrut','text',true) + field('Eintrittsdatum','joined_at','','date') + select('Einheit','unit_id',options) + button('Akte speichern'), 'form-grid')) + card('Verlaufseintrag hinzufügen', form('/personalakten/event', select('Discord-Mitglied','user_id',memberOptions) + select('Eintragstyp','event_type',[['promotion','Beförderung'],['warning','Verwarnung'],['activity','Aktivität']]) + field('Neuer Rang / Grund / Aktivität','value','','text',true) + button('Eintrag speichern'),'form-grid')) + card('Soldatenakten', table(['Mitglied','Rang','Eintritt','Einheit','Letzte Aktivität'], rowsHtml));
  res.send(page('Personalakten', body, req.dashboardSession));
});
app.post('/personalakten/save', requireSession, async (req, res) => {
  const g = req.dashboardSession.guild_id, userId = String(req.body.user_id || '').trim(), rank = String(req.body.rank || 'Rekrut').trim().slice(0,100), joined = String(req.body.joined_at || '').trim() || null, unit = String(req.body.unit_id || '').trim() || null;
  if (!/^\d{15,22}$/.test(userId) || (joined && !/^\d{4}-\d{2}-\d{2}$/.test(joined))) return res.status(400).send('Bitte ein Mitglied auswählen und ein gültiges Datum eingeben.');
  let members; try { members=await getDiscordGuildMembers(req.dashboardSession); } catch(error) { return res.status(503).send('Discord-Mitglieder konnten nicht überprüft werden: '+escapeHtml(error.message)); }
  if(!members.some(member=>member.id===userId)) return res.status(400).send('Das ausgewählte Mitglied gehört nicht zu diesem Server.');
  const old = await db('bww_personalakten?select=rank&guild_id=eq.' + g + '&user_id=eq.' + userId + '&limit=1', { headers: { Prefer: 'return=representation' } });
  await db('bww_personalakten?on_conflict=guild_id,user_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ guild_id:g,user_id:userId,rank,joined_at:joined,unit_id:unit,updated_by:req.dashboardSession.user_id }) });
  await audit(g,userId,req.dashboardSession.user_id,'rank_change',old?.[0]?.rank || null,rank,{source:'dashboard'});
  res.redirect('/personalakten');
});
app.post('/personalakten/event', requireSession, async (req, res) => {
  const g=req.dashboardSession.guild_id, userId=String(req.body.user_id||''), type=String(req.body.event_type||''), value=String(req.body.value||'').slice(0,1000);
  if (!/^\d{15,22}$/.test(userId) || !['promotion','warning','activity'].includes(type) || !value) return res.status(400).send('Bitte ein Mitglied auswählen und einen gültigen Eintrag eingeben.');
  let members; try { members=await getDiscordGuildMembers(req.dashboardSession); } catch(error) { return res.status(503).send('Discord-Mitglieder konnten nicht überprüft werden: '+escapeHtml(error.message)); }
  if(!members.some(member=>member.id===userId)) return res.status(400).send('Das ausgewählte Mitglied gehört nicht zu diesem Server.');
  const current=await db('bww_personalakten?select=rank&guild_id=eq.'+g+'&user_id=eq.'+userId+'&limit=1',{headers:{Prefer:'return=representation'}});
  if (!current.length) return res.status(404).send('Personalakte nicht gefunden.');
  if (type==='promotion') await db('bww_personalakten?guild_id=eq.'+g+'&user_id=eq.'+userId,{method:'PATCH',body:JSON.stringify({rank:value,updated_by:req.dashboardSession.user_id,updated_at:new Date().toISOString()})});
  if (type==='activity') await db('bww_personalakten?guild_id=eq.'+g+'&user_id=eq.'+userId,{method:'PATCH',body:JSON.stringify({last_activity_at:new Date().toISOString()})});
  await audit(g,userId,req.dashboardSession.user_id,type,current[0].rank,type==='promotion'?value:value,{source:'dashboard'});
  res.redirect('/personalakten');
});

app.get('/einheiten', requireSession, async (req,res) => {
  const g=req.dashboardSession.guild_id;
  const [units,settings]=await Promise.all([db('bww_units?select=id,name,unit_type,parent_id,responsibilities&guild_id=eq.'+g+'&order=unit_type.asc,name.asc&limit=100',{headers:{Prefer:'return=representation'}}),getSettings(g)]);
  const options=[['','Keine übergeordnete Einheit'],...units.map(u=>[u.id,u.name+' ('+u.unit_type+')'])];
  let members=[], memberError='';
  try { members=await getDiscordGuildMembers(req.dashboardSession); }
  catch(error) { memberError='Discord-Mitglieder konnten nicht geladen werden: '+error.message; }
  const memberOptions=[['','Mitglied auswählen'],...members.map(member=>[member.id,member.name+(member.username&&member.username!==member.name?' (@'+member.username+')':'')])];
  const roster=settings.unitRoster||{};
  const rosterChannels = await resolveDiscordChannelNames(req.dashboardSession, [roster.channelId]);
  const rosterChannelName = rosterChannels.get(String(roster.channelId || '')) || roster.channelId;
  const rosterCard=card('Permanente öffentliche Einheitenliste','<p class="muted">' + (roster.channelId ? 'Die automatisch gepflegte Liste ist für alle Mitglieder in <strong>#' + escapeHtml(rosterChannelName) + '</strong> veröffentlicht.' : 'Noch kein öffentlicher Listen-Kanal eingerichtet.') + '</p><p class="muted">Zum Einrichten oder Wechseln des Kanals im Discord <code>/einheit-kanal</code> verwenden. Die Liste zeigt Kommandeure, Stellvertretungen und Mitglieder und wird nach Änderungen automatisch aktualisiert.</p>');
  const body=rosterCard+card('Neue Einheit',form('/einheiten/create',select('Typ','unit_type',[['kompanie','Kompanie'],['zug','Zug'],['gruppe','Gruppe']]) + field('Name','name','','text',true) + select('Übergeordnete Einheit','parent_id',options) + field('Zuständigkeit','responsibilities') + button('Einheit erstellen'),'form-grid'))+card('Mitglied zuweisen',(memberError?alertBox(memberError,'error'):'')+form('/einheiten/member',select('Einheit','unit_id',units.map(u=>[u.id,u.name]))+select('Discord-Mitglied','user_id',memberOptions)+select('Position','position',[['mitglied','Mitglied'],['leiter','Kommandeur'],['stellvertreter','Stellvertretender Kommandeur']])+button('Mitglied zuweisen'),'form-grid'))+card('Einheitenstruktur',table(['Name','Typ','Übergeordnet','Zuständigkeit'],units.map(u=>[escapeHtml(u.name),escapeHtml(u.unit_type),escapeHtml(units.find(p=>p.id===u.parent_id)?.name||'—'),escapeHtml(u.responsibilities||'—')])));
  res.send(page('Einheiten',body,req.dashboardSession));
});
app.post('/einheiten/create',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id, type=String(req.body.unit_type||''), name=String(req.body.name||'').trim(), parent=String(req.body.parent_id||'').trim()||null;
  if(!['kompanie','zug','gruppe'].includes(type)||!name||name.length>100)return res.status(400).send('Ungültige Einheit.');
  if(type==='kompanie' && parent)return res.status(400).send('Eine Kompanie darf keine übergeordnete Einheit haben.');
  if(type!=='kompanie'){
    if(!parent)return res.status(400).send('Ein Zug benötigt eine Kompanie, eine Gruppe benötigt einen Zug.');
    const parents=await db('bww_units?select=id,unit_type&guild_id=eq.'+g+'&id=eq.'+parent+'&limit=1',{headers:{Prefer:'return=representation'}});
    if(!parents.length || parents[0].unit_type!==(type==='zug'?'kompanie':'zug'))return res.status(400).send('Die übergeordnete Einheit passt nicht zur Hierarchie.');
  }
  await db('bww_units',{method:'POST',body:JSON.stringify({guild_id:g,unit_type:type,name,parent_id:parent,responsibilities:String(req.body.responsibilities||'').slice(0,1000),created_by:req.dashboardSession.user_id})});
  const rosterSettings=await getSettings(g); if(rosterSettings.unitRoster?.channelId) await queueAction(req,'unit_roster_refresh',{});
  res.redirect('/einheiten');
});

app.post('/einheiten/member',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id,unitId=String(req.body.unit_id||''),userId=String(req.body.user_id||''),position=String(req.body.position||'mitglied');
  if(!/^\d{15,22}$/.test(userId)||!['mitglied','leiter','stellvertreter'].includes(position))return res.status(400).send('Bitte ein Mitglied und eine gültige Position auswählen.');
  let members; try { members=await getDiscordGuildMembers(req.dashboardSession); } catch(error) { return res.status(503).send('Discord-Mitglieder konnten nicht überprüft werden: '+escapeHtml(error.message)); }
  if(!members.some(member=>member.id===userId))return res.status(400).send('Das ausgewählte Mitglied gehört nicht zu diesem Server.');
  const unit=await db('bww_units?select=id&guild_id=eq.'+g+'&id=eq.'+unitId+'&limit=1',{headers:{Prefer:'return=representation'}});
  if(!unit.length)return res.status(404).send('Einheit nicht gefunden.');
  await db('bww_unit_members?on_conflict=unit_id,user_id',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({guild_id:g,unit_id:unitId,user_id:userId,position,assigned_by:req.dashboardSession.user_id})});
  await db('bww_unit_audit_logs',{method:'POST',body:JSON.stringify({guild_id:g,unit_id:unitId,actor_id:req.dashboardSession.user_id,action:'member_assigned_dashboard',details:{userId,position}})});
  const rosterSettings=await getSettings(g); if(rosterSettings.unitRoster?.channelId) await queueAction(req,'unit_roster_refresh',{});
  res.redirect('/einheiten');
});

app.get('/raid',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id,[settings,events,lockdowns]=await Promise.all([getSettings(g),db('bww_raid_events?select=event_type,user_id,details,created_at&guild_id=eq.'+g+'&order=created_at.desc&limit=50',{headers:{Prefer:'return=representation'}}),db('bww_raid_lockdowns?select=reason,created_at,restored_at&guild_id=eq.'+g+'&order=created_at.desc&limit=10',{headers:{Prefer:'return=representation'}})]);
  const raid=settings.raidProtection||{};
  const raidUsers = await resolveDiscordUserNames(req.dashboardSession, events.map(event => event.user_id));
  const body=card('Raid-Schutz Einstellungen',form('/raid/settings', '<label class="check"><input type="checkbox" name="enabled" value="true" '+(raid.enabled?'checked':'')+'> Automatische Join-Raid-Erkennung aktiv</label>'+field('Join-Schwelle','joinThreshold',raid.joinThreshold??6,'number',true)+field('Zeitfenster in Sekunden','windowSeconds',raid.windowSeconds??12,'number',true)+field('Mindest-Kontoalter in Tagen (0 = aus)','minAccountAgeDays',raid.minAccountAgeDays??0,'number',true)+button('Einstellungen speichern'))) + card('Raid-Ereignisse',table(['Zeit','Ereignis','Nutzer','Details'],events.map(e=>[escapeHtml(new Date(e.created_at).toLocaleString('de-DE')),escapeHtml(e.event_type),escapeHtml(raidUsers.get(String(e.user_id || '')) || e.user_id || '—'),escapeHtml(JSON.stringify(e.details||{}))])))+ card('Lockdown-Verlauf',table(['Grund','Gestartet','Status'],lockdowns.map(l=>[escapeHtml(l.reason),escapeHtml(new Date(l.created_at).toLocaleString('de-DE')),l.restored_at?'Aufgehoben':'<strong>Aktiv</strong>'])));
  res.send(page('Raid Protection',body,req.dashboardSession));
});
app.post('/raid/settings',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id, settings=await getSettings(g);
  settings.raidProtection={...(settings.raidProtection||{}),enabled:req.body.enabled==='true',joinThreshold:Math.max(2,Math.min(30,Number(req.body.joinThreshold)||6)),windowSeconds:Math.max(5,Math.min(120,Number(req.body.windowSeconds)||12)),minAccountAgeDays:Math.max(0,Math.min(365,Number(req.body.minAccountAgeDays)||0)),autoLockdown:true};
  await db('bww_guild_settings?on_conflict=guild_id',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({guild_id:g,settings,updated_by:req.dashboardSession.user_id,updated_at:new Date().toISOString()})});
  res.redirect('/raid');
});

function berlinLocalToIso(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Bitte ein gültiges Datum mit Uhrzeit angeben.');
  const [datePart,timePart]=value.split('T'),[year,month,day]=datePart.split('-').map(Number),[hour,minute]=timePart.split(':').map(Number);
  const target=Date.UTC(year,month-1,day,hour,minute);
  let guess=target;
  const formatter=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  for(let i=0;i<3;i++){
    const parts=Object.fromEntries(formatter.formatToParts(new Date(guess)).map(p=>[p.type,p.value]));
    const represented=Date.UTC(Number(parts.year),Number(parts.month)-1,Number(parts.day),Number(parts.hour),Number(parts.minute));
    guess+=target-represented;
  }
  const check=Object.fromEntries(formatter.formatToParts(new Date(guess)).map(p=>[p.type,p.value]));
  if(Number(check.year)!==year||Number(check.month)!==month||Number(check.day)!==day||Number(check.hour)!==hour||Number(check.minute)!==minute) throw new Error('Diese Uhrzeit existiert in Europe/Berlin wegen der Zeitumstellung nicht.');
  return new Date(guess).toISOString();
}
app.get('/embeds',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id;
  const [records,scheduled]=await Promise.all([
    db('bww_embed_messages?select=id,message_id,payload,updated_at&guild_id=eq.'+g+'&order=updated_at.desc&limit=50',{headers:{Prefer:'return=representation'}}),
    db('bww_scheduled_embeds?select=id,channel_id,payload,schedule_type,interval_minutes,next_run_at,status,last_sent_at,last_error,created_at&guild_id=eq.'+g+'&order=created_at.desc&limit=100',{headers:{Prefer:'return=representation'}})
  ]);
  const embedChannels = await resolveDiscordChannelNames(req.dashboardSession, scheduled.map(item => item.channel_id));
  const rows=records.map(r=>[escapeHtml(r.payload?.title||'Ohne Titel'),escapeHtml(new Date(r.updated_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'})),form('/embeds/edit',field('Embed-ID','id',r.id,'hidden')+field('Titel','title',r.payload?.title||'')+textarea('Text','description',r.payload?.description||'')+field('Bild-URL','image',r.payload?.image||'')+field('Ping vor dem Embed','ping',r.payload?.ping||'')+button('Änderungen einreihen'))+' '+form('/embeds/delete',field('Embed-ID','id',r.id,'hidden')+button('Embed löschen','danger'))]);
  const scheduledRows=scheduled.map(item=>[
    escapeHtml(item.payload?.title||item.payload?.description?.slice(0,55)||'Ohne Titel'),
    escapeHtml(embedChannels.has(String(item.channel_id)) ? '#' + embedChannels.get(String(item.channel_id)) : item.channel_id),
    escapeHtml(item.schedule_type==='once'?'Einmalig':'Wiederkehrend ('+item.interval_minutes+' Min.)'),
    escapeHtml(item.next_run_at?new Date(item.next_run_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'}):'—'),
    escapeHtml(item.status==='sent'?'Gesendet':item.status==='cancelled'?'Abgebrochen':item.status==='active'?'Aktiv':item.status),
    escapeHtml(item.last_error||'—'),
    item.status==='active'?form('/embeds/cancel',field('Plan-ID','id',item.id,'hidden')+button('Abbrechen','danger')):'—'
  ]);
  let embedResources={channels:[],roles:[]};
  let embedResourceError='';
  try { embedResources=await getDiscordGuildResources(req.dashboardSession); }
  catch(error) { embedResourceError='Discord-Kanäle konnten nicht geladen werden: '+error.message; }
  const body=card('Embed erstellen und planen',(embedResourceError?alertBox(embedResourceError,'error'):'')+form('/embeds/send',
    select('Kanal','channel_id',[['','Kanal auswählen'], ...embedResources.channels.map(channel=>[channel.id,'#'+channel.name])]) + field('Titel','title')+textarea('Text','description','',true)+field('Bild-URL','image')+field('Ping vor dem Embed (optional)','ping','','text',false)+field('Farbe (HEX)','color','#2F3136')+
    select('Versandart','schedule_type',[['now','Sofort senden'],['once','Einmalig planen'],['recurring','Wiederkehrend senden']],'now')+
    field('Datum und Uhrzeit (Europe/Berlin)','scheduled_at','','datetime-local')+
    field('Wiederholung alle X Minuten','interval_minutes',60,'number')+
    button('Embed speichern / senden'),'form-grid')+
    '<p class="muted">Bei einmaligem Versand wird das Embed zum gewählten Zeitpunkt gesendet. Wiederkehrende Embeds werden anschließend im eingestellten Minutenabstand erneut gesendet. Zeitzone: Europe/Berlin.</p>')+
    card('Geplante und wiederkehrende Embeds',table(['Embed','Kanal','Zeitplan','Nächster Versand','Status','Letzter Fehler','Aktion'],scheduledRows))+
    card('Gespeicherte Embeds bearbeiten',table(['Titel','Aktualisiert','Bearbeiten'],rows));
  res.send(page('Embeds',body,req.dashboardSession));
});
app.post('/embeds/send',requireSession,async(req,res)=>{
  const channelId=String(req.body.channel_id||'').trim();
  const embed={title:String(req.body.title||'').slice(0,256),description:String(req.body.description||'').trim().slice(0,4000),image:String(req.body.image||'').trim().slice(0,1000),color:String(req.body.color||'#2F3136').trim(),ping:String(req.body.ping||'').trim().slice(0,1900)};
  const mode=String(req.body.schedule_type||'now');
  if(!SNOWFLAKE.test(channelId)||!embed.description)return res.status(400).send('Bitte einen gültigen Kanal auswählen und einen Text eingeben.');
  let availableChannels;
  try { availableChannels=await getDiscordGuildResources(req.dashboardSession); }
  catch(error) { return res.status(503).send('Discord-Kanäle konnten nicht überprüft werden: '+escapeHtml(error.message)); }
  if(!availableChannels.channels.some(channel=>String(channel.id)===channelId))return res.status(400).send('Der ausgewählte Kanal gehört nicht zu diesem Server.');
  if(!/^#[0-9a-fA-F]{6}$/.test(embed.color))return res.status(400).send('Die Embed-Farbe muss ein HEX-Wert wie #2F3136 sein.');
  if(mode==='now'){
    await queueAction(req,'embed_send',{channel_id:channelId,embed});
    return res.redirect('/embeds');
  }
  if(!['once','recurring'].includes(mode))return res.status(400).send('Ungültige Versandart.');
  let nextRun;
  try { nextRun=berlinLocalToIso(String(req.body.scheduled_at||'')); } catch(error) { return res.status(400).send(escapeHtml(error.message)); }
  if(new Date(nextRun).getTime()<=Date.now())return res.status(400).send('Der geplante Zeitpunkt muss in der Zukunft liegen.');
  let intervalMinutes=null;
  if(mode==='recurring'){
    const raw=String(req.body.interval_minutes||'60');
    intervalMinutes=Number(raw);
    if(!/^\d{1,6}$/.test(raw)||!Number.isInteger(intervalMinutes)||intervalMinutes<1||intervalMinutes>525600)return res.status(400).send('Der Wiederholungsabstand muss zwischen 1 und 525600 Minuten liegen.');
  }
  await db('bww_scheduled_embeds',{method:'POST',body:JSON.stringify({guild_id:req.dashboardSession.guild_id,channel_id:channelId,payload:embed,schedule_type:mode,interval_minutes:intervalMinutes,next_run_at:nextRun,status:'active',created_by:req.dashboardSession.user_id})});
  res.redirect('/embeds');
});
app.post('/embeds/cancel',requireSession,async(req,res)=>{
  const id=String(req.body.id||'');
  await db('bww_scheduled_embeds?id=eq.'+encodeURIComponent(id)+'&guild_id=eq.'+req.dashboardSession.guild_id+'&status=eq.active',{method:'PATCH',body:JSON.stringify({status:'cancelled',cancelled_at:new Date().toISOString()})});
  res.redirect('/embeds');
});
app.post('/embeds/delete',requireSession,async(req,res)=>{
  const id=String(req.body.id||'').trim();
  if(!id||id.length>100)return res.status(400).send('Ungültige Embed-ID.');
  const exists=await db('bww_embed_messages?select=id&guild_id=eq.'+req.dashboardSession.guild_id+'&id=eq.'+encodeURIComponent(id)+'&limit=1',{headers:{Prefer:'return=representation'}});
  if(!exists.length)return res.status(404).send('Embed nicht gefunden.');
  await queueAction(req,'embed_delete',{id});
  res.redirect('/embeds');
});

app.post('/embeds/edit',requireSession,async(req,res)=>{
  const id=String(req.body.id||''),embed={title:String(req.body.title||'').slice(0,256),description:String(req.body.description||'').slice(0,4000),image:String(req.body.image||'').slice(0,1000),ping:String(req.body.ping||'').trim().slice(0,1900)};
  const exists=await db('bww_embed_messages?select=id&guild_id=eq.'+req.dashboardSession.guild_id+'&id=eq.'+id+'&limit=1',{headers:{Prefer:'return=representation'}});
  if(!exists.length)return res.status(404).send('Embed nicht gefunden.');
  await queueAction(req,'embed_edit',{id,embed});
  res.redirect('/embeds');
});

app.get('/dm',requireSession,async(req,res)=>{
  const threads=await db('bww_dm_threads?select=id,requester_id,recipient_id,status,last_message_at,created_at,reply_count,max_replies&guild_id=eq.'+req.dashboardSession.guild_id+'&status=eq.open&order=last_message_at.desc&limit=50',{headers:{Prefer:'return=representation'}});
  const threadUsers = await resolveDiscordUserNames(req.dashboardSession, threads.flatMap(thread => [thread.requester_id, thread.recipient_id]));
  let members=[], memberError='';
  try { members=await getDiscordGuildMembers(req.dashboardSession); }
  catch(error) { memberError='Discord-Mitglieder konnten nicht geladen werden: '+error.message; }
  const memberOptions=members.map(member=>'<option value="'+escapeHtml(member.id)+'">'+escapeHtml(member.name)+(member.username&&member.username!==member.name?' (@'+escapeHtml(member.username)+')':'')+'</option>').join('');
  const rows=threads.map(t=>[escapeHtml(threadUsers.get(String(t.requester_id)) || t.requester_id),escapeHtml(threadUsers.get(String(t.recipient_id)) || t.recipient_id),escapeHtml((Number(t.reply_count)||0)+' / '+(Number(t.max_replies)===0?'∞':Number(t.max_replies)||5)),escapeHtml(t.last_message_at?new Date(t.last_message_at).toLocaleString('de-DE'):'—'),form('/dm/close',field('Dialog-ID','id',t.id,'hidden')+button('Dialog schließen','danger'))]);
  const memberSelect='<label class="field"><span>Discord-Mitglied</span><select name="user_id" required><option value="">Mitglied auswählen</option>'+memberOptions+'</select></label>';
  const body=card('Nachricht über den Bot senden',(memberError?alertBox(memberError,'error'):'')+form('/dm/send',memberSelect+textarea('Nachricht','content','',true)+field('Maximale Antworten des Nutzers (0 = unbegrenzt)','max_replies',5,'number',true)+button('DM-Dialog starten'),'form-grid')+'<p class="muted">Das Limit zählt nur Antworten des angeschriebenen Nutzers. Mitarbeiter können weiterhin unbegrenzt antworten. Bei erreichtem Limit wird der Dialog automatisch geschlossen.</p>')+card('Offene DM-Dialoge',table(['Mitarbeiter','Empfänger','Antworten','Letzte Nachricht','Aktion'],rows));
  res.send(page('DM-System',body,req.dashboardSession));
});
app.post('/dm/close',requireSession,async(req,res)=>{
  const id=String(req.body.id||'');
  await db('bww_dm_threads?id=eq.'+id+'&guild_id=eq.'+req.dashboardSession.guild_id+'&status=eq.open',{method:'PATCH',body:JSON.stringify({status:'closed',closed_at:new Date().toISOString()})});
  res.redirect('/dm');
});
app.post('/dm/send',requireSession,async(req,res)=>{
  const userId=String(req.body.user_id||'').trim(),content=String(req.body.content||'').trim().slice(0,1800),rawLimit=String(req.body.max_replies??'5').trim(),maxReplies=Number(rawLimit);
  if(!/^\d{15,22}$/.test(userId)||!content)return res.status(400).send('Bitte ein Discord-Mitglied auswählen und eine Nachricht eingeben.');
  if(!/^\d{1,4}$/.test(rawLimit)||!Number.isInteger(maxReplies)||maxReplies<0||maxReplies>1000)return res.status(400).send('Das Antwortlimit muss zwischen 0 und 1000 liegen.');
  let members;
  try { members=await getDiscordGuildMembers(req.dashboardSession); } catch(error) { return res.status(503).send('Discord-Mitglieder konnten nicht überprüft werden: '+escapeHtml(error.message)); }
  if(!members.some(member=>member.id===userId))return res.status(400).send('Das ausgewählte Mitglied gehört nicht zu diesem Discord-Server.');
  await queueAction(req,'dm_thread',{user_id:userId,content,max_replies:maxReplies});
  res.redirect('/dm');
});
app.get('/giveaways',requireSession,async(req,res)=>{
  const [rows, resourcesResult] = await Promise.all([
    db('bww_giveaways?select=id,prize,status,winner_count,end_at,current_winners,created_at&guild_id=eq.'+req.dashboardSession.guild_id+'&order=created_at.desc&limit=100',{headers:{Prefer:'return=representation'}}),
    getDiscordGuildResources(req.dashboardSession).then(resources=>({resources})).catch(error=>({error}))
  ]);
  const winnerIds = rows.flatMap(g => Array.isArray(g.current_winners) ? g.current_winners : []);
  const winnerNames = await resolveDiscordUserNames(req.dashboardSession, winnerIds);
  const resources = resourcesResult.resources || {channels:[],roles:[]};
  const channelOptions = [['','Kanal auswählen'], ...resources.channels.map(channel=>[channel.id,'#'+channel.name])];
  const roleOptions = [['','Keine Rolle erforderlich'], ...resources.roles.map(role=>[role.id,'@'+role.name])];
  const bonusRoleOptions = [['','Kein Rollenbonus'], ...resources.roles.map(role=>[role.id,'@'+role.name])];
  const formContent = (resourcesResult.error ? alertBox('Discord-Kanäle und Rollen konnten nicht geladen werden: '+resourcesResult.error.message,'error') : '') +
    '<p class="muted">Erstelle ein Giveaway direkt im Dashboard. Der Bot veröffentlicht die Teilnahme-Nachricht im ausgewählten Kanal.</p>' +
    select('Discord-Kanal','channel_id',channelOptions) +
    field('Gewinn / Preis','prize','', 'text', true, 'z. B. Discord Nitro') +
    '<div class="form-grid">' + field('Dauer (Minuten)','duration_minutes','60','number',true) + field('Anzahl Gewinner','winner_count','1','number',true) + '</div>' +
    textarea('Teilnahmebedingungen (optional)','conditions','') +
    select('Pflichtrolle (optional)','required_role_id',roleOptions) +
    '<div class="form-grid">' + select('Bonusrolle (optional)','bonus_role_id',bonusRoleOptions) + field('Zusätzliche Lose','bonus_entries','0','number') + '</div>' +
    button('Giveaway erstellen');
  const createForm = form('/giveaways/create',formContent,'form-grid');
  const rowsHtml = rows.map(g => {
    const active = g.status === 'active';
    const id = escapeHtml(g.id);
    const actionForm = (path,label,cls,confirmText) => '<form method="post" action="'+path+'" onsubmit="return confirm(\''+confirmText+'\')"><input type="hidden" name="id" value="'+id+'"><button class="button '+cls+'" type="submit">'+label+' <span aria-hidden="true">↗</span></button></form>';
    const controls = [
      active ? actionForm('/giveaways/end','Beenden','secondary','Dieses Giveaway jetzt beenden und Gewinner ziehen?') : actionForm('/giveaways/reroll','Neu ziehen','secondary','Neue Gewinner für dieses Giveaway ziehen?'),
      actionForm('/giveaways/delete','Löschen','danger','Dieses Giveaway und seine Discord-Nachricht endgültig löschen?')
    ].join('');
    const winners = (Array.isArray(g.current_winners) ? g.current_winners : []).map(id => winnerNames.get(String(id)) || id).join(', ') || '—';
    return [escapeHtml(g.prize),active?'<strong>Aktiv</strong>':'Beendet',escapeHtml(g.winner_count),escapeHtml(g.end_at?new Date(g.end_at).toLocaleString('de-DE'):'—'),escapeHtml(winners),'<div class="actions">'+controls+'</div>'];
  });
  const body=card('Neues Giveaway',createForm)+card('Aktive und vergangene Giveaways',table(['Preis','Status','Gewinner','Ende','Aktuelle Gewinner','Aktionen'],rowsHtml));
  res.send(page('Giveaways',body,req.dashboardSession));
});
app.post('/giveaways/create',requireSession,async(req,res)=>{
  const channelId=String(req.body.channel_id||'').trim();
  const prize=String(req.body.prize||'').trim().slice(0,256);
  const durationMinutes=Number(req.body.duration_minutes);
  const winnerCount=Number(req.body.winner_count);
  const conditions=String(req.body.conditions||'').trim().slice(0,1000);
  const requiredRoleId=String(req.body.required_role_id||'').trim();
  const bonusRoleId=String(req.body.bonus_role_id||'').trim();
  const bonusEntries=Number(req.body.bonus_entries||0);
  if(!SNOWFLAKE.test(channelId)) return res.status(400).send('Bitte einen gültigen Discord-Textkanal auswählen.');
  if(!prize) return res.status(400).send('Bitte einen Gewinn / Preis eingeben.');
  if(!Number.isInteger(durationMinutes)||durationMinutes<1||durationMinutes>525600) return res.status(400).send('Die Dauer muss zwischen 1 und 525600 Minuten liegen.');
  if(!Number.isInteger(winnerCount)||winnerCount<1||winnerCount>100) return res.status(400).send('Die Gewinnerzahl muss zwischen 1 und 100 liegen.');
  if(!Number.isInteger(bonusEntries)||bonusEntries<0||bonusEntries>20) return res.status(400).send('Zusätzliche Lose müssen zwischen 0 und 20 liegen.');
  if(bonusEntries>0&&!SNOWFLAKE.test(bonusRoleId)) return res.status(400).send('Bitte eine gültige Bonusrolle auswählen, wenn zusätzliche Lose vergeben werden sollen.');
  let resources;
  try { resources=await getDiscordGuildResources(req.dashboardSession); }
  catch(error) { return res.status(503).send('Discord-Kanäle und Rollen konnten nicht überprüft werden: '+escapeHtml(error.message)); }
  if(!resources.channels.some(channel=>String(channel.id)===channelId)) return res.status(400).send('Der ausgewählte Kanal gehört nicht zu diesem Server.');
  if(requiredRoleId&&!resources.roles.some(role=>String(role.id)===requiredRoleId)) return res.status(400).send('Die ausgewählte Pflichtrolle gehört nicht zu diesem Server.');
  if(bonusRoleId&&!resources.roles.some(role=>String(role.id)===bonusRoleId)) return res.status(400).send('Die ausgewählte Bonusrolle gehört nicht zu diesem Server.');
  await queueAction(req,'giveaway_create',{channel_id:channelId,prize,duration_ms:durationMinutes*60*1000,winner_count:winnerCount,conditions,required_role_id:requiredRoleId,bonus_role_id:bonusRoleId,bonus_entries:bonusEntries});
  res.redirect('/giveaways');
});
async function queueGiveawayControl(req,res,action,allowedStatus) {
  const id=String(req.body.id||'').trim();
  if(!id||id.length>120)return res.status(400).send('Ungültige Giveaway-ID.');
  const rows=await db('bww_giveaways?select=id,status&guild_id=eq.'+req.dashboardSession.guild_id+'&id=eq.'+encodeURIComponent(id)+'&limit=1',{headers:{Prefer:'return=representation'}});
  const giveaway=rows?.[0];
  if(!giveaway)return res.status(404).send('Giveaway nicht gefunden.');
  if(allowedStatus && giveaway.status!==allowedStatus)return res.status(409).send('Der Status des Giveaways hat sich geändert. Bitte lade die Seite neu.');
  await queueAction(req,action,{id});
  res.redirect('/giveaways');
}
app.post('/giveaways/end',requireSession,async(req,res)=>queueGiveawayControl(req,res,'giveaway_end','active'));
app.post('/giveaways/reroll',requireSession,async(req,res)=>queueGiveawayControl(req,res,'giveaway_reroll','ended'));
app.post('/giveaways/delete',requireSession,async(req,res)=>queueGiveawayControl(req,res,'giveaway_delete',null));


app.get('/rollen-anfragen',requireSession,async(req,res)=>{
 const settings=await getSettings(req.dashboardSession.guild_id),panels=settings.roleRequests?.panels||{};
 let resources={channels:[],roles:[]},error='';try{resources=await getDiscordGuildResources(req.dashboardSession)}catch(e){error=e.message}
 const editor=(id,p={})=>{
  const selected=p.roleIds||[];
  const rows=resources.roles.filter(r=>!r.managed).map(r=>{const cfg=p.roleSettings?.[r.id]||{},reviewers=cfg.reviewerRoleIds||[];
   return '<div class="role-request-config-row"><label class="settings-role-option"><input type="checkbox" name="role_ids" value="'+escapeHtml(r.id)+'" '+(selected.includes(r.id)?'checked':'')+'><span>'+escapeHtml(r.name)+'</span></label><label class="field"><span>Bearbeiterrollen (Mehrfachauswahl)</span><select name="reviewers_'+escapeHtml(r.id)+'" multiple size="3">'+resources.roles.map(x=>'<option value="'+escapeHtml(x.id)+'" '+(reviewers.includes(x.id)?'selected':'')+'>'+escapeHtml(x.name)+'</option>').join('')+'</select></label><label class="field"><span>Eigener Ziel-/Log-Kanal (optional)</span><select name="channel_'+escapeHtml(r.id)+'"><option value="">Standardkanal verwenden</option>'+resources.channels.map(c=>'<option value="'+escapeHtml(c.id)+'" '+(String(cfg.logChannelId||'')===String(c.id)?'selected':'')+'>#'+escapeHtml(c.name)+'</option>').join('')+'</select></label></div>';
  }).join('');
  return '<form method="post" action="/rollen-anfragen/save" class="role-request-editor"><input type="hidden" name="panel_id" value="'+escapeHtml(id)+'"><div class="role-request-main-grid"><section class="role-request-panel-fields"><h3>Panel-Einstellungen</h3><label class="field"><span>Panel-Titel</span><input name="title" maxlength="200" required value="'+escapeHtml(p.title||'Rollen anfragen')+'"></label><label class="field"><span>Beschreibung</span><textarea name="description" rows="4" maxlength="3500">'+escapeHtml(p.description||'Wähle eine Rolle aus der Liste und begründe deine Anfrage. Das zuständige Team prüft sie.')+'</textarea></label><label class="field"><span>Panel-Kanal</span><select name="channel_id" required><option value="">Kanal auswählen</option>'+resources.channels.map(c=>'<option value="'+escapeHtml(c.id)+'" '+(String(p.channelId||'')===String(c.id)?'selected':'')+'>#'+escapeHtml(c.name)+'</option>').join('')+'</select></label><label class="field"><span>Standard-Logkanal</span><select name="log_channel_id" required>'+resources.channels.map(c=>'<option value="'+escapeHtml(c.id)+'" '+(String(p.logChannelId||'')===String(c.id)?'selected':'')+'>#'+escapeHtml(c.name)+'</option>').join('')+'</select></label></section><section class="role-request-roles"><div class="role-request-roles-heading"><div><h3>Verfügbare Rollen und Zuständigkeiten</h3><p class="muted">Aktiviere die Rollen, die Mitglieder anfragen dürfen. Lege anschließend pro Rolle die zuständigen Bearbeiterrollen fest. Mehrfachauswahl: Strg oder Cmd gedrückt halten.</p></div><span class="role-request-role-count">'+selected.length+' ausgewählt</span></div><div class="role-request-config-list">'+rows+'</div></section></div><div class="role-request-submit">'+button(id?'Panel speichern':'Panel erstellen')+'</div></form>';
 };
 const existing=Object.entries(panels).map(([id,p])=>card('Panel · '+id,'<div class="role-request-panel-meta"><span>'+escapeHtml(resources.channels.find(c=>c.id===p.channelId)?.name||p.channelId||'Kanal unbekannt')+'</span><span>'+(p.roleIds||[]).length+' Rollen</span></div>'+editor(id,p)+'<form method="post" action="/rollen-anfragen/delete" ><input type="hidden" name="panel_id" value="'+escapeHtml(id)+'">'+button('Panel löschen','danger')+'</form>')).join('');
 const body=(error?alertBox('Discord-Ressourcen konnten nicht geladen werden: '+error,'error'):'')+card('Neues Rollen-Anfrage-Panel',editor('',{}))+(existing||card('Gespeicherte Panels','<p class="muted">Noch keine Panels vorhanden.</p>'));
 res.send(page('Rollen-Anfragen',body,req.dashboardSession));
});
app.post('/rollen-anfragen/save',requireSession,async(req,res)=>{
 const panelId=String(req.body.panel_id||'').trim(),title=String(req.body.title||'').trim().slice(0,200),description=String(req.body.description||'').trim().slice(0,3500),channelId=String(req.body.channel_id||''),logChannelId=String(req.body.log_channel_id||'');
 const roleIds=[...new Set((Array.isArray(req.body.role_ids)?req.body.role_ids:[req.body.role_ids]).filter(Boolean).map(String))];
 if(!title||!channelId||!logChannelId||!roleIds.length)return res.status(400).send('Titel, Panel-Kanal, Standard-Logkanal und mindestens eine Rolle sind erforderlich.');
 let resources;try{resources=await getDiscordGuildResources(req.dashboardSession)}catch(e){return res.status(503).send('Discord-Ressourcen nicht erreichbar: '+escapeHtml(e.message))}
 const channelSet=new Set(resources.channels.map(x=>String(x.id))),roleSet=new Set(resources.roles.map(x=>String(x.id)));
 if(!channelSet.has(channelId)||!channelSet.has(logChannelId)||roleIds.length>250||roleIds.some(x=>!roleSet.has(x)))return res.status(400).send('Ungültige Kanal- oder Rollenauswahl (maximal 250 Rollen).');
 const roleSettings={};
 for(const rid of roleIds){const raw=req.body['reviewers_'+rid],reviewerRoleIds=[...new Set((Array.isArray(raw)?raw:[raw]).filter(Boolean).map(String))],own=String(req.body['channel_'+rid]||'');if(!reviewerRoleIds.length||reviewerRoleIds.some(x=>!roleSet.has(x)))return res.status(400).send('Für jede ausgewählte Rolle mindestens eine gültige Bearbeiterrolle wählen.');if(own&&!channelSet.has(own))return res.status(400).send('Ungültiger Zielkanal.');roleSettings[rid]={reviewerRoleIds,logChannelId:own||logChannelId};}
 if(panelId&&!/^[a-f0-9]{8,32}$/i.test(panelId))return res.status(400).send('Ungültige Panel-ID.');
 await queueAction(req,'role_request_panel_sync',{operation:panelId?'update':'create',panel_id:panelId,title,description,channel_id:channelId,log_channel_id:logChannelId,role_ids:roleIds,role_settings:roleSettings});
 res.redirect('/rollen-anfragen');
});
app.post('/rollen-anfragen/delete',requireSession,async(req,res)=>{
 const id=String(req.body.panel_id||'');if(!/^[a-f0-9]{8,32}$/i.test(id))return res.status(400).send('Ungültige Panel-ID.');
 const settings=await getSettings(req.dashboardSession.guild_id);if(!settings.roleRequests?.panels?.[id])return res.status(404).send('Panel nicht gefunden.');
 await queueAction(req,'role_request_panel_sync',{operation:'delete',panel_id:id});res.redirect('/rollen-anfragen');
});

app.get('/einstellungen',requireSession,async(req,res)=>{
  const settings=await getSettings(req.dashboardSession.guild_id);
  let resources={channels:[],roles:[]};
  let resourceError='';
  try { resources=await getDiscordGuildResources(req.dashboardSession); }
  catch(error) { resourceError='Discord-Kanäle und -Rollen konnten nicht geladen werden: '+error.message; }
  const sections=Object.entries(settings).map(([key,value])=>{
    const controls=renderSettingsControls(value,resources,[key]);
    if(!controls.trim()) return '';
    const [title,description]=SETTINGS_GROUPS[key]||[settingsHumanize(key),'Einstellungen dieses Bereichs.'];
    const count=(controls.match(/class="field settings-field|class="settings-field settings-role-field/g)||[]).length;
    return '<details class="settings-section" open data-settings-section><summary><span class="settings-section-title">'+escapeHtml(title)+'</span><span class="settings-section-description">'+escapeHtml(description)+'</span><span class="settings-section-count">'+count+'</span></summary><div class="settings-section-body">'+controls+'</div></details>';
  }).join('');
  const channelCount=(sections.match(/<select name="setting:/g)||[]).length;
  const roleCount=(sections.match(/settings-role-field/g)||[]).length;
  const body='<div class="settings-intro"><div><span class="settings-eyebrow">SYSTEMKONFIGURATION</span><h2>Server-Einstellungen zentral verwalten</h2><p>Ordne Discord-Kanäle und Rollen den BWW-Funktionen zu. Die Auswahl wird direkt mit deinem Server abgeglichen.</p></div><div class="settings-summary"><div><strong>'+channelCount+'</strong><span>Kanal-Zuordnungen</span></div><div><strong>'+roleCount+'</strong><span>Rollen-Gruppen</span></div><div><strong>'+resources.roles.length+'</strong><span>Verfügbare Rollen</span></div></div></div>'+
    (resourceError?alertBox(resourceError,'error'):'')+
    '<section class="settings-toolbar"><label class="settings-search-wrap"><span>FINDEN</span><input type="search" placeholder="Einstellung oder Funktion suchen …" data-settings-search></label><span class="settings-hint">Änderungen werden erst nach dem Speichern übernommen.</span></section>'+
    form('/einstellungen/save','<div class="settings-sections">'+(sections||'<p class="muted">Keine bearbeitbaren Kanal- oder Rollen-Zuordnungen gefunden.</p>')+'</div><div class="settings-savebar"><span>Prüfe deine Auswahl vor dem Speichern.</span>'+button('Änderungen speichern')+'</div>','settings-form');
  res.send(page('Einstellungen',body,req.dashboardSession));
});
app.post('/einstellungen/save',requireSession,async(req,res)=>{
  const guildId=req.dashboardSession.guild_id;
  const settings=await getSettings(guildId);
  let resources;
  try { resources=await getDiscordGuildResources(req.dashboardSession); }
  catch(error) { return res.status(503).send('Discord-Kanäle und -Rollen sind derzeit nicht erreichbar: '+escapeHtml(error.message)); }
  const channelIds=new Set(resources.channels.map(channel=>String(channel.id)));
  const roleIds=new Set(resources.roles.map(role=>String(role.id)));
  try {
    for(const [fieldName,raw] of Object.entries(req.body||{})) {
      if(!fieldName.startsWith('setting:')) continue;
      const path=JSON.parse(decodeURIComponent(fieldName.slice('setting:'.length)));
      if(!Array.isArray(path)||!path.length) throw new Error('Ungültiger Einstellungs-Pfad.');
      const key=String(path[path.length-1]).toLowerCase();
      const isChannel=/^(channelid|channel_id)$/.test(key);
      const isRole=/^(roleid|role_id)$/.test(key);
      const isRoleList=key==='roleids'||path[0]==='permissions';
      if(!isChannel&&!isRole&&!isRoleList) throw new Error('Dieses Feld darf nicht geändert werden.');
      const values=Array.isArray(raw)?raw:[raw];
      if(isChannel) {
        const value=String(raw||'');
        let previous=settings;
        for(const segment of path) previous=previous?.[segment];
        if(value&&value!==String(previous||'')&&!channelIds.has(value)) throw new Error('Der ausgewählte Kanal gehört nicht zu diesem Server.');
        setNestedSetting(settings,path,value);
      } else if(isRole) {
        const value=String(raw||'');
        let previous=settings;
        for(const segment of path) previous=previous?.[segment];
        if(value&&value!==String(previous||'')&&!roleIds.has(value)) throw new Error('Die ausgewählte Rolle gehört nicht zu diesem Server.');
        setNestedSetting(settings,path,value);
      } else {
        const selected=[...new Set(values.map(String).filter(Boolean))];
        let previous=settings;
        for(const segment of path) previous=previous?.[segment];
        const allowedRoles=new Set([...roleIds,...(Array.isArray(previous)?previous.map(String):[])]);
        if(selected.some(id=>!allowedRoles.has(id))) throw new Error('Eine ausgewählte Rolle gehört nicht zu diesem Server.');
        setNestedSetting(settings,path,selected);
      }
    }
  } catch(error) {
    return res.status(400).send(escapeHtml(error.message));
  }
  await db('bww_guild_settings?on_conflict=guild_id',{
    method:'POST',
    headers:{Prefer:'resolution=merge-duplicates,return=minimal'},
    body:JSON.stringify({guild_id:guildId,settings,updated_by:req.dashboardSession.user_id,updated_at:new Date().toISOString()})
  });
  res.redirect('/einstellungen');
});

app.get('/protokoll',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id;
  const [actions,personnel,raid]=await Promise.all([
    db('bww_dashboard_actions?select=action,status,error,created_by,created_at,processed_at&guild_id=eq.'+g+'&order=created_at.desc&limit=50',{headers:{Prefer:'return=representation'}}),
    db('bww_personalakte_events?select=user_id,actor_id,event_type,new_value,created_at&guild_id=eq.'+g+'&order=created_at.desc&limit=50',{headers:{Prefer:'return=representation'}}),
    db('bww_raid_events?select=user_id,event_type,created_at&guild_id=eq.'+g+'&order=created_at.desc&limit=50',{headers:{Prefer:'return=representation'}})
  ]);
  const logUsers = await resolveDiscordUserNames(req.dashboardSession, [
    ...actions.map(a => a.created_by), ...personnel.flatMap(e => [e.user_id, e.actor_id]), ...raid.map(e => e.user_id)
  ]);
  const displayUser = id => logUsers.get(String(id || '')) || id || '—';
  const rows=[...actions.map(a=>[new Date(a.created_at).toLocaleString('de-DE'),'Dashboard: '+a.action,a.status,a.error||displayUser(a.created_by)]),...personnel.map(e=>[new Date(e.created_at).toLocaleString('de-DE'),'Personalakte: '+e.event_type,displayUser(e.user_id),'Bearbeitet von: '+displayUser(e.actor_id)+' · '+(e.new_value||'—')]),...raid.map(e=>[new Date(e.created_at).toLocaleString('de-DE'),'Raid: '+e.event_type,displayUser(e.user_id),'—'])].sort((a,b)=>new Date(b[0].split('.').reverse().join('-'))-new Date(a[0].split('.').reverse().join('-'))).slice(0,100);
  res.send(page('Protokoll',card('Letzte Aktionen',table(['Zeit','Aktion','Status / Nutzer','Details'],rows.map(r=>r.map(escapeHtml)))),req.dashboardSession));
});

app.use((error,req,res,_next)=>{console.error('[BWW Dashboard]',error.stack||error.message);res.status(500).send('Interner Dashboard-Fehler.');});
module.exports = app;
if (require.main === module) {
  const port=Number(process.env.PORT)||3000;
  app.listen(port,()=>console.log('[BWW Dashboard] Lauscht auf Port '+port));
}
