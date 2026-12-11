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
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h', etag: true }));

const SUPABASE_URL = String(process.env.SUPABASE_URL || '').replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SECRET_KEY || '';
const COOKIE = 'bww_dashboard_session';
const SESSION_DAYS = 7;
const ACTIONS = new Set(['send_message', 'embed_send', 'embed_edit', 'raid_lockdown', 'raid_restore', 'dm_send', 'dm_thread', 'unit_roster_refresh']);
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
    ['COMMAND', [['dashboard','01','Übersicht']]],
    ['PERSONAL', [['personalakten','02','Personalakten'],['einheiten','03','Einheiten']]],
    ['SICHERHEIT', [['raid','04','Raid Protection']]],
    ['KOMMUNIKATION', [['dm','05','DM-Zentrale'],['embeds','06','Embed Studio']]],
    ['COMMUNITY', [['giveaways','07','Giveaways']]],
    ['SYSTEM', [['einstellungen','08','Einstellungen'],['protokoll','09','Aktivitätsprotokoll']]]
  ];
  const activeKey = groups.flatMap(([,items])=>items).find(([key]) => title.toLowerCase().includes(key) || (key === 'dashboard' && title === 'Übersicht'))?.[0] || '';
  const navigation = groups.map(([label,items]) =>
    '<div class="nav-group"><span class="nav-label">' + label + '</span>' +
    items.map(([key,code,text]) => '<a class="nav-link ' + (activeKey===key?'active':'') + '" href="' + (key==='dashboard'?'/dashboard':'/'+key) + '" data-nav="' + key + '" ' + (activeKey===key?'aria-current="page"':'') + '><span class="nav-index">' + code + '</span><span class="nav-text">' + text + '</span><span class="nav-arrow">↗</span></a>').join('') +
    '</div>').join('');
  const initials = String(user.user_id || 'BW').slice(-2).toUpperCase();
  const date = new Date().toLocaleDateString('de-DE',{weekday:'long',day:'2-digit',month:'long'});
  return '<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="theme-color" content="#171d1b"><meta name="color-scheme" content="light"><title>' + escapeHtml(title) + ' · BWW Operations</title><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Manrope:wght@400;500;600;700;800&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet"><link rel="stylesheet" href="/style.css"><script defer src="/dashboard.js"></script></head><body class="operations-app"><aside class="sidebar"><a class="brand" href="/dashboard"><span class="brand-mark"><span>BW</span><i></i></span><span class="brand-copy"><strong>WALDSTÄDT<span> / OPS</span></strong><small>COMMAND & ADMINISTRATION</small></span></a><div class="workspace-card"><div class="workspace-emblem">W</div><div class="workspace-copy"><small>AKTIVER SERVER</small><strong>Bundeswehr Waldstädt</strong><span><i></i> OPERATIONS SPACE</span></div><span class="workspace-chevron">⌄</span></div><div class="nav-caption">NAVIGATION <span>09 MODULE</span></div><nav aria-label="Hauptnavigation">' + navigation + '</nav><div class="sidebar-bottom"><div class="sidebar-classification"><span class="classification-mark">✳</span><div><strong>INTERN / BWW</strong><small>Geschützter Verwaltungsbereich</small></div></div><div class="sidebar-user"><div class="user-avatar">' + escapeHtml(initials) + '</div><div class="user-meta"><small>ANGEMELDETE IDENTITÄT</small><strong>' + escapeHtml(user.user_id) + '</strong></div><form method="post" action="/logout"><button class="logout-button" type="submit" aria-label="Abmelden" title="Abmelden">↗</button></form></div></div></aside><main class="app-main"><div class="topbar"><div class="breadcrumbs"><span>BWW</span><b>/</b><span>OPERATIONS</span><b>/</b><strong>' + escapeHtml(title.toUpperCase()) + '</strong></div><div class="topbar-right"><span class="live-indicator"><i></i> DASHBOARD-SESSION</span><span class="topbar-divider"></span><span class="topbar-date">' + date + '</span><span class="topbar-clock">DE</span></div></div><header class="page-heading"><div class="heading-copy"><div class="eyebrow"><span class="eyebrow-line"></span> BUNDESWEHR WALDSTÄDT <span class="eyebrow-slash">/</span> CONTROL CENTER</div><h1>' + escapeHtml(title) + '<span class="heading-period">.</span></h1><p class="page-subtitle">Zentrale Steuerung, Übersicht und Verwaltung deiner Discord-Infrastruktur.</p></div><div class="heading-meta"><span class="page-status"><i></i> VERWALTUNG AKTIV</span><span class="heading-date">BWW / INTERNAL SYSTEM</span></div></header><div class="page-content">' + body + '</div><footer class="app-footer"><span><b>BWW OPERATIONS</b><i>—</i> OFFIZIELLER BOT DER BUNDESWEHR WALDSTÄDT</span><span>SESSION GESICHERT <b>·</b> 7 TAGE</span></footer></main></body></html>';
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

app.use(async (req, res, next) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','strict-origin-when-cross-origin');
  if (req.path === '/login' || req.path === '/health' || req.path === '/style.css') return next();
  try {
    req.dashboardSession = await loadSession(req);
    if (!req.dashboardSession) return res.redirect('/login');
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
app.get('/login', (_req, res) => res.send('<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>BWW Operations · Login</title><link rel="preconnect" href="https://fonts.googleapis.com"><link href="https://fonts.googleapis.com/css2?family=DM+Mono:wght@400;500&family=Manrope:wght@400;500;600;700;800&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet"><link rel="stylesheet" href="/style.css"></head><body class="login-page"><main class="login"><div class="login-art"><span class="login-grid"></span><span class="login-emblem">BW<span>W</span></span><span class="login-art-label">BUNDESWEHR<br>WALDSTÄDT</span><span class="login-coordinate">CONTROL CENTER / 01</span></div><div class="login-content"><div class="brand"><span class="brand-mark"><span>BW</span><i></i></span><span class="brand-copy"><strong>WALDSTÄDT<span> / OPS</span></strong><small>COMMAND & ADMINISTRATION</small></span></div><span class="eyebrow">SICHERER SYSTEMZUGANG</span><h1>Willkommen<br>zurück<span>.</span></h1><p>Authentifiziere dich mit deinem einmaligen Zugangscode aus Discord.</p><form method="post" action="/login"><label class="field"><span>12-STELLIGER EINMALCODE</span><input name="code" maxlength="12" minlength="12" autocomplete="one-time-code" placeholder="•••• •••• ••••" required autofocus></label><button class="button" type="submit">Dashboard öffnen <span>↗</span></button></form><small class="login-footnote">Der Code ist einmalig und nur 5 Minuten gültig.</small></div></main></body></html>'));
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
  const body = '<div class="stats"><div class="stat"><small>Mitglieder</small><strong>' + (guild.member_count ?? '—') + '</strong></div><div class="stat"><small>Personalakten</small><strong>' + personnel.length + '</strong></div><div class="stat"><small>Einheiten</small><strong>' + units.length + '</strong></div><div class="stat"><small>Aktive Giveaways</small><strong>' + giveaways.length + '</strong></div></div>' + card('Serverstatus', '<div class="status-row"><span class="status ' + (bot.status === 'online' ? '' : 'off') + '"><i></i> ' + escapeHtml(bot.status || 'Unbekannt') + '</span><span class="muted">Letztes Update: ' + escapeHtml(bot.updated_at ? new Date(bot.updated_at).toLocaleString('de-DE') : 'Keine Daten') + '</span><span class="muted">Ping: ' + escapeHtml(bot.ping_ms ?? '—') + ' ms</span></div>') + card('Schnellaktionen', '<div class="actions">' + form('/actions/send', field('Kanal-ID','channel_id','','text',true) + textarea('Nachricht','content','',true) + button('Nachricht senden'), 'form-grid') + form('/actions/raid-lockdown','<p>Alle Textkanäle für @everyone sperren.</p>' + button('Lockdown aktivieren','danger')) + form('/actions/raid-restore','<p>Gespeicherte Kanalrechte wiederherstellen.</p>' + button('Lockdown aufheben')) + '</div>');
  res.send(page('Übersicht', body, req.dashboardSession));
});

app.post('/actions/send', requireSession, async (req,res) => {
  const channelId=String(req.body.channel_id||'').trim(), content=String(req.body.content||'').trim().slice(0,1900);
  if(!/^\d{15,22}$/.test(channelId)||!content)return res.status(400).send('Kanal-ID oder Nachricht ungültig.');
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
  const rowsHtml = rows.map((r) => ['<code>' + escapeHtml(r.user_id) + '</code>',escapeHtml(r.rank),escapeHtml(r.joined_at || '—'),escapeHtml(units.find((u) => u.id === r.unit_id)?.name || '—'),escapeHtml(r.last_activity_at ? new Date(r.last_activity_at).toLocaleDateString('de-DE') : '—')]);
  const body = card('Personalakte anlegen / aktualisieren', form('/personalakten/save', field('Discord User-ID','user_id','', 'text',true) + field('Rang','rank','Rekrut','text',true) + field('Eintrittsdatum','joined_at','','date') + select('Einheit','unit_id',options) + button('Akte speichern'), 'form-grid')) + card('Verlaufseintrag hinzufügen', form('/personalakten/event', field('Discord User-ID','user_id','','text',true) + select('Eintragstyp','event_type',[['promotion','Beförderung'],['warning','Verwarnung'],['activity','Aktivität']]) + field('Neuer Rang / Grund / Aktivität','value','','text',true) + button('Eintrag speichern'),'form-grid')) + card('Soldatenakten', table(['Discord-ID','Rang','Eintritt','Einheit','Letzte Aktivität'], rowsHtml));
  res.send(page('Personalakten', body, req.dashboardSession));
});
app.post('/personalakten/save', requireSession, async (req, res) => {
  const g = req.dashboardSession.guild_id, userId = String(req.body.user_id || '').trim(), rank = String(req.body.rank || 'Rekrut').trim().slice(0,100), joined = String(req.body.joined_at || '').trim() || null, unit = String(req.body.unit_id || '').trim() || null;
  if (!/^\d{15,22}$/.test(userId) || (joined && !/^\d{4}-\d{2}-\d{2}$/.test(joined))) return res.status(400).send('User-ID oder Datum ungültig.');
  const old = await db('bww_personalakten?select=rank&guild_id=eq.' + g + '&user_id=eq.' + userId + '&limit=1', { headers: { Prefer: 'return=representation' } });
  await db('bww_personalakten?on_conflict=guild_id,user_id', { method: 'POST', headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: JSON.stringify({ guild_id:g,user_id:userId,rank,joined_at:joined,unit_id:unit,updated_by:req.dashboardSession.user_id }) });
  await audit(g,userId,req.dashboardSession.user_id,'rank_change',old?.[0]?.rank || null,rank,{source:'dashboard'});
  res.redirect('/personalakten');
});
app.post('/personalakten/event', requireSession, async (req, res) => {
  const g=req.dashboardSession.guild_id, userId=String(req.body.user_id||''), type=String(req.body.event_type||''), value=String(req.body.value||'').slice(0,1000);
  if (!/^\d{15,22}$/.test(userId) || !['promotion','warning','activity'].includes(type) || !value) return res.status(400).send('Ungültiger Akteneintrag.');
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
  const roster=settings.unitRoster||{};
  const rosterCard=card('Permanente öffentliche Einheitenliste','<p class="muted">' + (roster.channelId ? 'Die automatisch gepflegte Liste ist für alle Mitglieder in <code>#' + escapeHtml(roster.channelId) + '</code> veröffentlicht.' : 'Noch kein öffentlicher Listen-Kanal eingerichtet.') + '</p><p class="muted">Zum Einrichten oder Wechseln des Kanals im Discord <code>/einheit-kanal</code> verwenden. Die Liste zeigt Kommandeure, Stellvertretungen und Mitglieder und wird nach Änderungen automatisch aktualisiert.</p>');
  const body=rosterCard+card('Neue Einheit',form('/einheiten/create',select('Typ','unit_type',[['kompanie','Kompanie'],['zug','Zug'],['gruppe','Gruppe']]) + field('Name','name','','text',true) + select('Übergeordnete Einheit','parent_id',options) + field('Zuständigkeit','responsibilities') + button('Einheit erstellen'),'form-grid'))+card('Mitglied zuweisen',form('/einheiten/member',select('Einheit','unit_id',units.map(u=>[u.id,u.name]))+field('Discord User-ID','user_id','','text',true)+select('Position','position',[['mitglied','Mitglied'],['leiter','Kommandeur'],['stellvertreter','Stellvertretender Kommandeur']])+button('Mitglied zuweisen'),'form-grid'))+card('Einheitenstruktur',table(['Name','Typ','Übergeordnet','Zuständigkeit'],units.map(u=>[escapeHtml(u.name),escapeHtml(u.unit_type),escapeHtml(units.find(p=>p.id===u.parent_id)?.name||'—'),escapeHtml(u.responsibilities||'—')])));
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
  if(!/^\d{15,22}$/.test(userId)||!['mitglied','leiter','stellvertreter'].includes(position))return res.status(400).send('Mitgliedsdaten ungültig.');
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
  const body=card('Raid-Schutz Einstellungen',form('/raid/settings', '<label class="check"><input type="checkbox" name="enabled" value="true" '+(raid.enabled?'checked':'')+'> Automatische Join-Raid-Erkennung aktiv</label>'+field('Join-Schwelle','joinThreshold',raid.joinThreshold??6,'number',true)+field('Zeitfenster in Sekunden','windowSeconds',raid.windowSeconds??12,'number',true)+field('Mindest-Kontoalter in Tagen (0 = aus)','minAccountAgeDays',raid.minAccountAgeDays??0,'number',true)+button('Einstellungen speichern'))) + card('Raid-Ereignisse',table(['Zeit','Ereignis','Nutzer','Details'],events.map(e=>[escapeHtml(new Date(e.created_at).toLocaleString('de-DE')),escapeHtml(e.event_type),escapeHtml(e.user_id||'—'),escapeHtml(JSON.stringify(e.details||{}))])))+card('Lockdown-Verlauf',table(['Grund','Gestartet','Status'],lockdowns.map(l=>[escapeHtml(l.reason),escapeHtml(new Date(l.created_at).toLocaleString('de-DE')),l.restored_at?'Aufgehoben':'<strong>Aktiv</strong>'])));
  res.send(page('Raid Protection',body,req.dashboardSession));
});
app.post('/raid/settings',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id, settings=await getSettings(g);
  settings.raidProtection={...(settings.raidProtection||{}),enabled:req.body.enabled==='true',joinThreshold:Math.max(2,Math.min(30,Number(req.body.joinThreshold)||6)),windowSeconds:Math.max(5,Math.min(120,Number(req.body.windowSeconds)||12)),minAccountAgeDays:Math.max(0,Math.min(365,Number(req.body.minAccountAgeDays)||0)),autoLockdown:true};
  await db('bww_guild_settings?on_conflict=guild_id',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify({guild_id:g,settings,updated_by:req.dashboardSession.user_id,updated_at:new Date().toISOString()})});
  res.redirect('/raid');
});

function berlinLocalToIso(value) {
  if (!/^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$/.test(value)) throw new Error('Bitte ein gültiges Datum mit Uhrzeit angeben.');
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
  const rows=records.map(r=>[escapeHtml(r.payload?.title||'Ohne Titel'),'<code>'+escapeHtml(r.message_id)+'</code>',escapeHtml(new Date(r.updated_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'})),form('/embeds/edit',field('Embed-ID','id',r.id,'hidden')+field('Titel','title',r.payload?.title||'')+textarea('Text','description',r.payload?.description||'')+field('Bild-URL','image',r.payload?.image||'')+field('Ping vor dem Embed','ping',r.payload?.ping||'')+button('Änderungen einreihen'))]);
  const scheduledRows=scheduled.map(item=>[
    escapeHtml(item.payload?.title||item.payload?.description?.slice(0,55)||'Ohne Titel'),
    '<code>'+escapeHtml(item.channel_id)+'</code>',
    escapeHtml(item.schedule_type==='once'?'Einmalig':'Wiederkehrend ('+item.interval_minutes+' Min.)'),
    escapeHtml(item.next_run_at?new Date(item.next_run_at).toLocaleString('de-DE',{timeZone:'Europe/Berlin'}):'—'),
    escapeHtml(item.status==='sent'?'Gesendet':item.status==='cancelled'?'Abgebrochen':item.status==='active'?'Aktiv':item.status),
    escapeHtml(item.last_error||'—'),
    item.status==='active'?form('/embeds/cancel',field('Plan-ID','id',item.id,'hidden')+button('Abbrechen','danger')):'—'
  ]);
  const body=card('Embed erstellen und planen',form('/embeds/send',
    field('Kanal-ID','channel_id','','text',true)+field('Titel','title')+textarea('Text','description','',true)+field('Bild-URL','image')+field('Ping vor dem Embed (optional)','ping','','text',false)+field('Farbe (HEX)','color','#2F3136')+
    select('Versandart','schedule_type',[['now','Sofort senden'],['once','Einmalig planen'],['recurring','Wiederkehrend senden']],'now')+
    field('Datum und Uhrzeit (Europe/Berlin)','scheduled_at','','datetime-local')+
    field('Wiederholung alle X Minuten','interval_minutes',60,'number')+
    button('Embed speichern / senden'),'form-grid')+
    '<p class="muted">Bei einmaligem Versand wird das Embed zum gewählten Zeitpunkt gesendet. Wiederkehrende Embeds werden anschließend im eingestellten Minutenabstand erneut gesendet. Zeitzone: Europe/Berlin.</p>')+
    card('Geplante und wiederkehrende Embeds',table(['Embed','Kanal','Zeitplan','Nächster Versand','Status','Letzter Fehler','Aktion'],scheduledRows))+
    card('Gespeicherte Embeds bearbeiten',table(['Titel','Nachrichten-ID','Aktualisiert','Bearbeiten'],rows));
  res.send(page('Embeds',body,req.dashboardSession));
});
app.post('/embeds/send',requireSession,async(req,res)=>{
  const channelId=String(req.body.channel_id||'').trim();
  const embed={title:String(req.body.title||'').slice(0,256),description:String(req.body.description||'').trim().slice(0,4000),image:String(req.body.image||'').trim().slice(0,1000),color:String(req.body.color||'#2F3136').trim(),ping:String(req.body.ping||'').trim().slice(0,1900)};
  const mode=String(req.body.schedule_type||'now');
  if(!/^\\d{15,22}$/.test(channelId)||!embed.description)return res.status(400).send('Kanal-ID und Text sind erforderlich.');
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
    if(!/^\\d{1,6}$/.test(raw)||!Number.isInteger(intervalMinutes)||intervalMinutes<1||intervalMinutes>525600)return res.status(400).send('Der Wiederholungsabstand muss zwischen 1 und 525600 Minuten liegen.');
  }
  await db('bww_scheduled_embeds',{method:'POST',body:JSON.stringify({guild_id:req.dashboardSession.guild_id,channel_id:channelId,payload:embed,schedule_type:mode,interval_minutes:intervalMinutes,next_run_at:nextRun,status:'active',created_by:req.dashboardSession.user_id})});
  res.redirect('/embeds');
});
app.post('/embeds/cancel',requireSession,async(req,res)=>{
  const id=String(req.body.id||'');
  await db('bww_scheduled_embeds?id=eq.'+encodeURIComponent(id)+'&guild_id=eq.'+req.dashboardSession.guild_id+'&status=eq.active',{method:'PATCH',body:JSON.stringify({status:'cancelled',cancelled_at:new Date().toISOString()})});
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
  const rows=threads.map(t=>[escapeHtml(t.requester_id),escapeHtml(t.recipient_id),escapeHtml((Number(t.reply_count)||0)+' / '+(Number(t.max_replies)===0?'∞':Number(t.max_replies)||5)),escapeHtml(t.last_message_at?new Date(t.last_message_at).toLocaleString('de-DE'):'—'),form('/dm/close',field('Dialog-ID','id',t.id,'hidden')+button('Dialog schließen','danger'))]);
  const body=card('Nachricht über den Bot senden',form('/dm/send',field('Discord User-ID','user_id','','text',true)+textarea('Nachricht','content','',true)+field('Maximale Antworten des Nutzers (0 = unbegrenzt)','max_replies',5,'number',true)+button('DM-Dialog starten'),'form-grid')+'<p class="muted">Das Limit zählt nur Antworten des angeschriebenen Nutzers. Mitarbeiter können weiterhin unbegrenzt antworten. Bei erreichtem Limit wird der Dialog automatisch geschlossen.</p>')+card('Offene DM-Dialoge',table(['Mitarbeiter','Empfänger','Antworten','Letzte Nachricht','Aktion'],rows));
  res.send(page('DM-System',body,req.dashboardSession));
});
app.post('/dm/close',requireSession,async(req,res)=>{
  const id=String(req.body.id||'');
  await db('bww_dm_threads?id=eq.'+id+'&guild_id=eq.'+req.dashboardSession.guild_id+'&status=eq.open',{method:'PATCH',body:JSON.stringify({status:'closed',closed_at:new Date().toISOString()})});
  res.redirect('/dm');
});
app.post('/dm/send',requireSession,async(req,res)=>{
  const userId=String(req.body.user_id||'').trim(),content=String(req.body.content||'').trim().slice(0,1800),rawLimit=String(req.body.max_replies??'5').trim(),maxReplies=Number(rawLimit);
  if(!/^\\d{15,22}$/.test(userId)||!content)return res.status(400).send('Nutzer-ID oder Nachricht ungültig.');
  if(!/^\\d{1,4}$/.test(rawLimit)||!Number.isInteger(maxReplies)||maxReplies<0||maxReplies>1000)return res.status(400).send('Das Antwortlimit muss zwischen 0 und 1000 liegen.');
  await queueAction(req,'dm_thread',{user_id:userId,content,max_replies:maxReplies});
  res.redirect('/dm');
});
app.get('/giveaways',requireSession,async(req,res)=>{
  const rows=await db('bww_giveaways?select=id,prize,status,winner_count,end_at,current_winners,created_at&guild_id=eq.'+req.dashboardSession.guild_id+'&order=created_at.desc&limit=100',{headers:{Prefer:'return=representation'}});
  const body=card('Giveaway-Verwaltung',table(['Preis','Status','Gewinner','Ende','Aktuelle Gewinner'],rows.map(g=>[escapeHtml(g.prize),escapeHtml(g.status),escapeHtml(g.winner_count),escapeHtml(g.end_at?new Date(g.end_at).toLocaleString('de-DE'):'—'),escapeHtml(JSON.stringify(g.current_winners||[]))])));
  res.send(page('Giveaways',body,req.dashboardSession));
});
app.get('/einstellungen',requireSession,async(req,res)=>{
  const settings=await getSettings(req.dashboardSession.guild_id);
  const body=card('Server-Einstellungen', '<p class="muted">Zentrale Konfiguration aus bww_guild_settings. Die sicherheitsrelevanten Bereiche werden in den jeweiligen Verwaltungsseiten geändert.</p><pre class="settings-json">'+escapeHtml(JSON.stringify(settings,null,2))+'</pre>');
  res.send(page('Einstellungen',body,req.dashboardSession));
});

app.get('/protokoll',requireSession,async(req,res)=>{
  const g=req.dashboardSession.guild_id;
  const [actions,personnel,raid]=await Promise.all([
    db('bww_dashboard_actions?select=action,status,error,created_by,created_at,processed_at&guild_id=eq.'+g+'&order=created_at.desc&limit=50',{headers:{Prefer:'return=representation'}}),
    db('bww_personalakte_events?select=user_id,actor_id,event_type,new_value,created_at&guild_id=eq.'+g+'&order=created_at.desc&limit=50',{headers:{Prefer:'return=representation'}}),
    db('bww_raid_events?select=user_id,event_type,created_at&guild_id=eq.'+g+'&order=created_at.desc&limit=50',{headers:{Prefer:'return=representation'}})
  ]);
  const rows=[...actions.map(a=>[new Date(a.created_at).toLocaleString('de-DE'),'Dashboard: '+a.action,a.status,a.error||'—']),...personnel.map(e=>[new Date(e.created_at).toLocaleString('de-DE'),'Personalakte: '+e.event_type,e.user_id,e.new_value||'—']),...raid.map(e=>[new Date(e.created_at).toLocaleString('de-DE'),'Raid: '+e.event_type,e.user_id||'—','—'])].sort((a,b)=>new Date(b[0].split('.').reverse().join('-'))-new Date(a[0].split('.').reverse().join('-'))).slice(0,100);
  res.send(page('Protokoll',card('Letzte Aktionen',table(['Zeit','Aktion','Status / Nutzer','Details'],rows.map(r=>r.map(escapeHtml)))),req.dashboardSession));
});

app.use((error,req,res,_next)=>{console.error('[BWW Dashboard]',error.stack||error.message);res.status(500).send('Interner Dashboard-Fehler.');});
module.exports = app;
if (require.main === module) {
  const port=Number(process.env.PORT)||3000;
  app.listen(port,()=>console.log('[BWW Dashboard] Lauscht auf Port '+port));
}
