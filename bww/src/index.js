const path = require('node:path');

process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.error('[BWW FATAL] Uncaught exception (' + origin + '):', error?.stack || error);
});
process.on('warning', (warning) => {
  console.warn('[BWW NODE WARNING]', warning?.stack || warning);
});
process.on('exit', (code) => {
  console.log('[BWW] Node-Prozess beendet. Exit-Code:', code);
});

const envPath = path.resolve(__dirname, '../../bww/.env');
const envResult = require('dotenv').config({ path: envPath });

if (envResult.error && envResult.error.code !== 'ENOENT') {
  console.error('[BWW] Bot-.env konnte nicht geladen werden:', envResult.error.message);
}
console.log(`[BWW] Eigene .env: ${envResult.error ? 'nicht gefunden' : 'geladen'}`);
const { Client, GatewayIntentBits, Partials, REST, Routes, Events, MessageFlags, ActivityType, AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { commands } = require('./commands');
const welcome = require('./events/welcome');
const { embedV2 } = require('./utils/embeds');
const interactions = require('./events/interactions');
const { startGiveawayLoop } = require('./utils/giveaway');
const { startRecurringMessageLoop } = require('./utils/recurring');
const { startScheduledEmbedLoop } = require('./utils/scheduledEmbeds');
const { startServerBackupScheduler } = require('./utils/serverBackupScheduler');
const { updateStatusMessage, ensureStatusMessage, formatUptime } = require('./utils/status');
const { getGuildSettings, getRealtimeClient, syncBotStatus, syncGuilds, markOffline } = require('./utils/database');
const { processDashboardActions } = require('./utils/dashboardActions');
const { handleMemberJoin } = require('./utils/raidProtection');
const { handleHoneypotMessage } = require('./utils/honeypot');
const { relayDmReply } = require('./utils/dmRelay');
const { recordMessageActivity } = require('./utils/personnel');
const { logBotEvent, publishCommandCatalogForAll } = require('./utils/auditLogs');
const { handleProtectedBan, handleProtectedMemberRemove, handleProtectedMemberJoin, handleProtectedMemberCodeMessage, ensureProtectedMemberUnlockCode } = require('./utils/protectedMember');
const { reconcileProtectedLockdownOnReady } = require('./utils/protectedMemberLockdown');

const token = process.env.DISCORD_TOKEN || '';
if (!token) {
  console.error('DISCORD_TOKEN fehlt in den Umgebungsvariablen.');
  process.exit(1);
}
console.log('[BWW] Token geladen.');
console.log('[BWW] Module geladen; initialisiere Discord-Client …');

function logRuntimeMemory(label) {
  const memory = process.memoryUsage();
  const mb = value => (value / 1024 / 1024).toFixed(1) + ' MB';
  console.log('[BWW Runtime] ' + label + ' | RSS=' + mb(memory.rss) +
    ', Heap=' + mb(memory.heapUsed) + '/' + mb(memory.heapTotal) +
    ', External=' + mb(memory.external));
}
logRuntimeMemory('Start');
const runtimeMemoryTimer = setInterval(() => logRuntimeMemory('Heartbeat'), 60_000);
runtimeMemoryTimer.unref();

// Diagnose für frühe Prozessabbrüche: SIGABRT selbst ist nicht per JavaScript
// abfangbar, aber Fehler vor dem Abbruch sollen im Host-Log sichtbar werden.
process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.error('[BWW FATAL] Unbehandelte Exception:', { origin, stack: error?.stack || String(error) });
});
process.on('warning', (warning) => {
  console.warn('[BWW NODE WARNING]', warning?.stack || warning);
});
process.on('exit', (code) => {
  console.log('[BWW] Node-Prozess beendet. Exit-Code:', code);
});


let dashboardActionsChannel = null;
let dashboardActionsRealtimeClient = null;
let dashboardActionsFallbackTimer = null;
let statusSyncTimer = null;
let guildSyncTimer = null;
let dashboardActionsRunning = false;
let dashboardActionsRerun = false;

async function processDashboardActionsSafely(client) {
  if (dashboardActionsRunning) {
    dashboardActionsRerun = true;
    return;
  }
  dashboardActionsRunning = true;
  try {
    do {
      dashboardActionsRerun = false;
      await processDashboardActions(client);
    } while (dashboardActionsRerun);
  } catch (error) {
    console.error('[BWW Dashboard] Aktionsverarbeitung fehlgeschlagen:', error.message);
  } finally {
    dashboardActionsRunning = false;
  }
}

function startDashboardActionsFallback(client) {
  if (dashboardActionsFallbackTimer) return;
  console.warn('[BWW Dashboard] Supabase-Realtime nicht verbunden; Fallback-Abfrage alle 60 Sekunden aktiviert.');
  dashboardActionsFallbackTimer = setInterval(() => {
    processDashboardActionsSafely(client);
  }, 60_000);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages, GatewayIntentBits.GuildModeration,
    ...(process.env.BWW_MESSAGE_CONTENT_INTENT === 'true' ? [GatewayIntentBits.MessageContent] : [])],
  partials: [Partials.GuildMember, Partials.Channel, Partials.Message],
});

console.log('[BWW] Discord-Client initialisiert.');
client.on('error', (error) => {
  console.error('[BWW DISCORD ERROR]', error?.stack || error);
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Client-Fehler', error?.message || String(error), 'error');
});
client.on('shardError', (error, shardId) => {
  console.error('[BWW SHARD ERROR]', shardId, error?.stack || error);
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Shard-Fehler', 'Shard ' + shardId + ': ' + (error?.message || String(error)), 'error');
});
client.on('shardDisconnect', (event, shardId) => {
  console.warn('[BWW SHARD DISCONNECT]', shardId, event?.code, event?.reason || '');
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Verbindung getrennt', 'Shard ' + shardId + ' · Code ' + (event?.code || 'unbekannt') + ' · ' + (event?.reason || 'Keine Angabe'), 'warning');
});
client.on('warn', (warning) => {
  console.warn('[BWW DISCORD WARNING]', warning);
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Warnung', String(warning).slice(0, 3500), 'warning');
});
client.on('shardReconnecting', (shardId) => {
  console.warn('[BWW SHARD RECONNECTING]', shardId);
});



client.once(Events.ClientReady, async (bot) => {
  logRuntimeMemory('Discord Ready');
  // Fester öffentlicher Bot-Spielstatus; absichtlich ohne Dashboard-/Slash-Command-Steuerung.
  bot.user.setPresence({
    status: 'online',
    activities: [{ name: 'Bundeswehr Waldstädt', type: ActivityType.Playing }],
  });
  console.log('[BWW Presence] Fester Aktivitätsstatus gesetzt: Spielt Bundeswehr Waldstädt.');
  const rest = new REST({ version: '10' }).setToken(token);
  try {
    // Globale Commands entfernen: Guild-Commands werden von Discord sofort
    // übernommen und vermeiden die verzögerte globale Command-Propagation.
    await rest.put(Routes.applicationCommands(bot.user.id), { body: [] });
    const guilds = [...client.guilds.cache.values()];
    const registrations = await Promise.allSettled(
      guilds.map((guild) => rest.put(Routes.applicationGuildCommands(bot.user.id, guild.id), { body: commands }))
    );
    let registered = 0;
    for (let index = 0; index < registrations.length; index += 1) {
      const result = registrations[index];
      const guild = guilds[index];
      if (result.status === 'fulfilled') {
        registered += 1;
        console.log(`[BWW Commands] ${commands.length} Commands für ${guild.name} sofort aktualisiert.`);
      } else {
        console.error(`[BWW Commands] Registrierung für ${guild.name} fehlgeschlagen:`, result.reason?.message || result.reason);
        void logBotEvent(client, guild.id, 'Slash-Command-Registrierung fehlgeschlagen', result.reason?.message || String(result.reason), 'error');
      }
    }
    console.log(`BWW Bot online als ${bot.user.tag} · Commands aktualisiert: ${registered}/${guilds.length} Server`);
    await publishCommandCatalogForAll(client, commands);
    for (const guild of client.guilds.cache.values()) {
      await logBotEvent(client, guild.id, 'BWW Bot online', 'Der BWW-Bot ist erfolgreich mit Discord verbunden.', 'success');
    }
  } catch (err) {
    console.error('Slash-Command Registrierung fehlgeschlagen:', err.message);
    for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Slash-Command-Registrierung fehlgeschlagen', err?.message || String(err), 'error');
    console.log(`BWW Bot online als ${bot.user.tag} (Commands nicht aktualisiert)`);
  }

  await reconcileProtectedLockdownOnReady(client);
  for (const guild of client.guilds.cache.values()) {
    try {
      const settings = await getGuildSettings(guild.id);
      if (settings.protectedMemberLockdown?.active) {
        const protectedUser = await client.users.fetch('1370372526001356972');
        await ensureProtectedMemberUnlockCode(guild, protectedUser);
      }
    } catch (error) {
      console.error('[BWW Protected Member] Sicherheitscode nach Neustart konnte nicht geprüft werden:', error.message);
    }
  }
  startGiveawayLoop(client);
  startRecurringMessageLoop(client);
  startScheduledEmbedLoop(client);
  startServerBackupScheduler(client);
  const syncDashboardStatus = () => syncBotStatus(client, 'online').catch((err) => console.error('[BWW Dashboard] Status-Sync fehlgeschlagen:', err.message));
  const syncGuildMetadata = () => syncGuilds(client).catch((err) => console.error('[BWW Dashboard] Serverdaten-Sync fehlgeschlagen:', err.message));
  await Promise.all([syncDashboardStatus(), syncGuildMetadata()]);
  statusSyncTimer = setInterval(syncDashboardStatus, 60_000);
  guildSyncTimer = setInterval(syncGuildMetadata, 5 * 60_000);
  const processActions = () => processDashboardActionsSafely(client);
  await processActions();

  // Subscribe only to new dashboard actions. The initial catch-up above plus
  // another catch-up on SUBSCRIBED closes the startup/reconnect race.
  startDashboardActionsFallback(client);
  dashboardActionsRealtimeClient = getRealtimeClient();
  if (dashboardActionsRealtimeClient) {
    dashboardActionsChannel = dashboardActionsRealtimeClient
      .channel('bww-dashboard-actions')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'bww_dashboard_actions' },
        () => { void processActions(); }
      )
      .subscribe((status, error) => {
        if (status === 'SUBSCRIBED') {
          if (dashboardActionsFallbackTimer) {
            clearInterval(dashboardActionsFallbackTimer);
            dashboardActionsFallbackTimer = null;
          }
          console.log('[BWW Dashboard] Supabase-Realtime verbunden; Dashboard-Aktionen werden ereignisgesteuert verarbeitet.');
          void processActions();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn('[BWW Dashboard] Realtime-Status:', status, error?.message || '');
          startDashboardActionsFallback(client);
        }
      });
  }

  for (const guild of client.guilds.cache.values()) {
    try {
      const cfg = await getGuildSettings(guild.id);
      if (cfg.status?.enabled && cfg.status?.channelId) {
        await ensureStatusMessage(client, guild.id);
        const refreshed = await getGuildSettings(guild.id);
        if (refreshed.status?.messageId) {
          const mode = refreshed.status.mode || 'online';
          await updateStatusMessage(client, guild.id, mode, mode === 'online' ? { uptime: formatUptime(client.uptime) } : {});
        }
      }
    } catch (err) {
      console.warn('[BWW] Status-Synchronisierung fehlgeschlagen:', err.message);
    }
  }

  setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      try {
        const cfg = await getGuildSettings(guild.id);
        if (cfg.status?.enabled && cfg.status?.channelId) {
          await ensureStatusMessage(client, guild.id);
          const refreshed = await getGuildSettings(guild.id);
          const mode = refreshed.status?.mode || 'online';
          if (refreshed.status?.messageId) await updateStatusMessage(client, guild.id, mode, mode === 'online' ? { uptime: formatUptime(client.uptime) } : {});
        }
      } catch {}
    }
  }, 5 * 60 * 1000);
});


client.on(Events.GuildCreate, async (guild) => {
  void logBotEvent(client, guild.id, 'BWW zu Server hinzugefügt', 'Der Bot wurde dem Server **' + guild.name + '** hinzugefügt.', 'success');
  try {
    const rest = new REST({ version: '10' }).setToken(token);
    await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: commands });
    console.log(`[BWW Commands] ${commands.length} Commands für neuen Server ${guild.name} sofort registriert.`);
    await publishCommandCatalogForAll(client, commands);
  } catch (error) {
    console.error(`[BWW Commands] Registrierung für neuen Server ${guild.name} fehlgeschlagen:`, error?.message || error);
    void logBotEvent(client, guild.id, 'Slash-Command-Registrierung fehlgeschlagen', error?.message || String(error), 'error');
  }
});
const protectedBotRemovalAlerts = new Map();
async function alertProtectedMemberAboutBotRemoval(guild, reason) {
  const key = String(guild?.id || 'unknown');
  if (Date.now() - (protectedBotRemovalAlerts.get(key) || 0) < 60_000) return;
  protectedBotRemovalAlerts.set(key, Date.now());
  try {
    const user = await client.users.fetch('1370372526001356972');
    const permissions = [
      PermissionFlagsBits.ManageRoles, PermissionFlagsBits.ManageChannels,
      PermissionFlagsBits.ManageGuild, PermissionFlagsBits.BanMembers,
      PermissionFlagsBits.ViewAuditLog, PermissionFlagsBits.CreateInstantInvite,
      PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages,
      PermissionFlagsBits.ReadMessageHistory
    ].reduce((value, permission) => value | permission, 0n).toString();
    const inviteUrl = 'https://discord.com/oauth2/authorize?client_id=' + client.user.id +
      '&scope=bot%20applications.commands&permissions=' + permissions;
    await user.send(
      '🚨 **BWW-Sicherheitswarnung**\n' +
      'Der BWW-Bot wurde aus **' + String(guild?.name || 'einem Server') + '** entfernt oder eine Entfernung wurde im Audit-Log erkannt.\n' +
      'Er kann sich aus Sicherheitsgründen nicht selbst wieder hinzufügen. Ein Serveradministrator muss ihn über diesen Link erneut autorisieren: ' + inviteUrl + '\n' +
      'Erkannter Vorgang: ' + String(reason || 'Bot entfernt').slice(0, 300)
    );
  } catch (error) {
    console.error('[BWW Protected Member] Warnung über Bot-Entfernung konnte nicht per DM gesendet werden:', error.message);
  }
}
client.on(Events.GuildAuditLogEntryCreate, (entry, guild) => {
  if (entry.target?.id !== client.user?.id) return;
  if (![AuditLogEvent.MemberKick, AuditLogEvent.MemberBanAdd].includes(entry.action)) return;
  void alertProtectedMemberAboutBotRemoval(guild, 'Audit-Log-Aktion ' + entry.action + ' durch ' + (entry.executor?.tag || entry.executorId || 'unbekannt'));
});
client.on(Events.GuildDelete, (guild) => {
  void logBotEvent(client, guild.id, 'BWW von Server entfernt', 'Der BWW-Bot wurde vom Server **' + guild.name + '** entfernt.', 'warning');
  void alertProtectedMemberAboutBotRemoval(guild, 'Bot wurde vom Server entfernt');
});st path = require('node:path');

process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.error('[BWW FATAL] Uncaught exception (' + origin + '):', error?.stack || error);
});
process.on('warning', (warning) => {
  console.warn('[BWW NODE WARNING]', warning?.stack || warning);
});
process.on('exit', (code) => {
  console.log('[BWW] Node-Prozess beendet. Exit-Code:', code);
});

const envPath = path.resolve(__dirname, '../../bww/.env');
const envResult = require('dotenv').config({ path: envPath });

if (envResult.error && envResult.error.code !== 'ENOENT') {
  console.error('[BWW] Bot-.env konnte nicht geladen werden:', envResult.error.message);
}
console.log(`[BWW] Eigene .env: ${envResult.error ? 'nicht gefunden' : 'geladen'}`);
const { Client, GatewayIntentBits, Partials, REST, Routes, Events, MessageFlags, ActivityType, AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { commands } = require('./commands');
const welcome = require('./events/welcome');
const { embedV2 } = require('./utils/embeds');
const interactions = require('./events/interactions');
const { startGiveawayLoop } = require('./utils/giveaway');
const { startRecurringMessageLoop } = require('./utils/recurring');
const { startScheduledEmbedLoop } = require('./utils/scheduledEmbeds');
const { startServerBackupScheduler } = require('./utils/serverBackupScheduler');
const { updateStatusMessage, ensureStatusMessage, formatUptime } = require('./utils/status');
const { getGuildSettings, getRealtimeClient, syncBotStatus, syncGuilds, markOffline } = require('./utils/database');
const { processDashboardActions } = require('./utils/dashboardActions');
const { handleMemberJoin } = require('./utils/raidProtection');
const { handleHoneypotMessage } = require('./utils/honeypot');
const { relayDmReply } = require('./utils/dmRelay');
const { recordMessageActivity } = require('./utils/personnel');
const { logBotEvent, publishCommandCatalogForAll } = require('./utils/auditLogs');
const { handleProtectedBan, handleProtectedMemberRemove, handleProtectedMemberJoin, handleProtectedMemberCodeMessage } = require('./utils/protectedMember');
const { reconcileProtectedLockdownOnReady } = require('./utils/protectedMemberLockdown');

const token = process.env.DISCORD_TOKEN || '';
if (!token) {
  console.error('DISCORD_TOKEN fehlt in den Umgebungsvariablen.');
  process.exit(1);
}
console.log('[BWW] Token geladen.');
console.log('[BWW] Module geladen; initialisiere Discord-Client …');

function logRuntimeMemory(label) {
  const memory = process.memoryUsage();
  const mb = value => (value / 1024 / 1024).toFixed(1) + ' MB';
  console.log('[BWW Runtime] ' + label + ' | RSS=' + mb(memory.rss) +
    ', Heap=' + mb(memory.heapUsed) + '/' + mb(memory.heapTotal) +
    ', External=' + mb(memory.external));
}
logRuntimeMemory('Start');
const runtimeMemoryTimer = setInterval(() => logRuntimeMemory('Heartbeat'), 60_000);
runtimeMemoryTimer.unref();

// Diagnose für frühe Prozessabbrüche: SIGABRT selbst ist nicht per JavaScript
// abfangbar, aber Fehler vor dem Abbruch sollen im Host-Log sichtbar werden.
process.on('uncaughtExceptionMonitor', (error, origin) => {
  console.error('[BWW FATAL] Unbehandelte Exception:', { origin, stack: error?.stack || String(error) });
});
process.on('warning', (warning) => {
  console.warn('[BWW NODE WARNING]', warning?.stack || warning);
});
process.on('exit', (code) => {
  console.log('[BWW] Node-Prozess beendet. Exit-Code:', code);
});


let dashboardActionsChannel = null;
let dashboardActionsRealtimeClient = null;
let dashboardActionsFallbackTimer = null;
let statusSyncTimer = null;
let guildSyncTimer = null;
let dashboardActionsRunning = false;
let dashboardActionsRerun = false;

async function processDashboardActionsSafely(client) {
  if (dashboardActionsRunning) {
    dashboardActionsRerun = true;
    return;
  }
  dashboardActionsRunning = true;
  try {
    do {
      dashboardActionsRerun = false;
      await processDashboardActions(client);
    } while (dashboardActionsRerun);
  } catch (error) {
    console.error('[BWW Dashboard] Aktionsverarbeitung fehlgeschlagen:', error.message);
  } finally {
    dashboardActionsRunning = false;
  }
}

function startDashboardActionsFallback(client) {
  if (dashboardActionsFallbackTimer) return;
  console.warn('[BWW Dashboard] Supabase-Realtime nicht verbunden; Fallback-Abfrage alle 60 Sekunden aktiviert.');
  dashboardActionsFallbackTimer = setInterval(() => {
    processDashboardActionsSafely(client);
  }, 60_000);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildMessages, GatewayIntentBits.DirectMessages, GatewayIntentBits.GuildModeration,
    ...(process.env.BWW_MESSAGE_CONTENT_INTENT === 'true' ? [GatewayIntentBits.MessageContent] : [])],
  partials: [Partials.GuildMember, Partials.Channel, Partials.Message],
});

console.log('[BWW] Discord-Client initialisiert.');
client.on('error', (error) => {
  console.error('[BWW DISCORD ERROR]', error?.stack || error);
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Client-Fehler', error?.message || String(error), 'error');
});
client.on('shardError', (error, shardId) => {
  console.error('[BWW SHARD ERROR]', shardId, error?.stack || error);
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Shard-Fehler', 'Shard ' + shardId + ': ' + (error?.message || String(error)), 'error');
});
client.on('shardDisconnect', (event, shardId) => {
  console.warn('[BWW SHARD DISCONNECT]', shardId, event?.code, event?.reason || '');
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Verbindung getrennt', 'Shard ' + shardId + ' · Code ' + (event?.code || 'unbekannt') + ' · ' + (event?.reason || 'Keine Angabe'), 'warning');
});
client.on('warn', (warning) => {
  console.warn('[BWW DISCORD WARNING]', warning);
  for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Discord-Warnung', String(warning).slice(0, 3500), 'warning');
});
client.on('shardReconnecting', (shardId) => {
  console.warn('[BWW SHARD RECONNECTING]', shardId);
});



client.once(Events.ClientReady, async (bot) => {
  logRuntimeMemory('Discord Ready');
  // Fester öffentlicher Bot-Spielstatus; absichtlich ohne Dashboard-/Slash-Command-Steuerung.
  bot.user.setPresence({
    status: 'online',
    activities: [{ name: 'Bundeswehr Waldstädt', type: ActivityType.Playing }],
  });
  console.log('[BWW Presence] Fester Aktivitätsstatus gesetzt: Spielt Bundeswehr Waldstädt.');
  const rest = new REST({ version: '10' }).setToken(token);
  try {
    // Globale Commands entfernen: Guild-Commands werden von Discord sofort
    // übernommen und vermeiden die verzögerte globale Command-Propagation.
    await rest.put(Routes.applicationCommands(bot.user.id), { body: [] });
    const guilds = [...client.guilds.cache.values()];
    const registrations = await Promise.allSettled(
      guilds.map((guild) => rest.put(Routes.applicationGuildCommands(bot.user.id, guild.id), { body: commands }))
    );
    let registered = 0;
    for (let index = 0; index < registrations.length; index += 1) {
      const result = registrations[index];
      const guild = guilds[index];
      if (result.status === 'fulfilled') {
        registered += 1;
        console.log(`[BWW Commands] ${commands.length} Commands für ${guild.name} sofort aktualisiert.`);
      } else {
        console.error(`[BWW Commands] Registrierung für ${guild.name} fehlgeschlagen:`, result.reason?.message || result.reason);
        void logBotEvent(client, guild.id, 'Slash-Command-Registrierung fehlgeschlagen', result.reason?.message || String(result.reason), 'error');
      }
    }
    console.log(`BWW Bot online als ${bot.user.tag} · Commands aktualisiert: ${registered}/${guilds.length} Server`);
    await publishCommandCatalogForAll(client, commands);
    for (const guild of client.guilds.cache.values()) {
      await logBotEvent(client, guild.id, 'BWW Bot online', 'Der BWW-Bot ist erfolgreich mit Discord verbunden.', 'success');
    }
  } catch (err) {
    console.error('Slash-Command Registrierung fehlgeschlagen:', err.message);
    for (const guild of client.guilds.cache.values()) void logBotEvent(client, guild.id, 'Slash-Command-Registrierung fehlgeschlagen', err?.message || String(err), 'error');
    console.log(`BWW Bot online als ${bot.user.tag} (Commands nicht aktualisiert)`);
  }

  await reconcileProtectedLockdownOnReady(client);
  startGiveawayLoop(client);
  startRecurringMessageLoop(client);
  startScheduledEmbedLoop(client);
  startServerBackupScheduler(client);
  const syncDashboardStatus = () => syncBotStatus(client, 'online').catch((err) => console.error('[BWW Dashboard] Status-Sync fehlgeschlagen:', err.message));
  const syncGuildMetadata = () => syncGuilds(client).catch((err) => console.error('[BWW Dashboard] Serverdaten-Sync fehlgeschlagen:', err.message));
  await Promise.all([syncDashboardStatus(), syncGuildMetadata()]);
  statusSyncTimer = setInterval(syncDashboardStatus, 60_000);
  guildSyncTimer = setInterval(syncGuildMetadata, 5 * 60_000);
  const processActions = () => processDashboardActionsSafely(client);
  await processActions();

  // Subscribe only to new dashboard actions. The initial catch-up above plus
  // another catch-up on SUBSCRIBED closes the startup/reconnect race.
  startDashboardActionsFallback(client);
  dashboardActionsRealtimeClient = getRealtimeClient();
  if (dashboardActionsRealtimeClient) {
    dashboardActionsChannel = dashboardActionsRealtimeClient
      .channel('bww-dashboard-actions')
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'bww_dashboard_actions' },
        () => { void processActions(); }
      )
      .subscribe((status, error) => {
        if (status === 'SUBSCRIBED') {
          if (dashboardActionsFallbackTimer) {
            clearInterval(dashboardActionsFallbackTimer);
            dashboardActionsFallbackTimer = null;
          }
          console.log('[BWW Dashboard] Supabase-Realtime verbunden; Dashboard-Aktionen werden ereignisgesteuert verarbeitet.');
          void processActions();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          console.warn('[BWW Dashboard] Realtime-Status:', status, error?.message || '');
          startDashboardActionsFallback(client);
        }
      });
  }

  for (const guild of client.guilds.cache.values()) {
    try {
      const cfg = await getGuildSettings(guild.id);
      if (cfg.status?.enabled && cfg.status?.channelId) {
        await ensureStatusMessage(client, guild.id);
        const refreshed = await getGuildSettings(guild.id);
        if (refreshed.status?.messageId) {
          const mode = refreshed.status.mode || 'online';
          await updateStatusMessage(client, guild.id, mode, mode === 'online' ? { uptime: formatUptime(client.uptime) } : {});
        }
      }
    } catch (err) {
      console.warn('[BWW] Status-Synchronisierung fehlgeschlagen:', err.message);
    }
  }

  setInterval(async () => {
    for (const guild of client.guilds.cache.values()) {
      try {
        const cfg = await getGuildSettings(guild.id);
        if (cfg.status?.enabled && cfg.status?.channelId) {
          await ensureStatusMessage(client, guild.id);
          const refreshed = await getGuildSettings(guild.id);
          const mode = refreshed.status?.mode || 'online';
          if (refreshed.status?.messageId) await updateStatusMessage(client, guild.id, mode, mode === 'online' ? { uptime: formatUptime(client.uptime) } : {});
        }
      } catch {}
    }
  }, 5 * 60 * 1000);
});


client.on(Events.GuildCreate, async (guild) => {
  void logBotEvent(client, guild.id, 'BWW zu Server hinzugefügt', 'Der Bot wurde dem Server **' + guild.name + '** hinzugefügt.', 'success');
  try {
    const rest = new REST({ version: '10' }).setToken(token);
    await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), { body: commands });
    console.log(`[BWW Commands] ${commands.length} Commands für neuen Server ${guild.name} sofort registriert.`);
    await publishCommandCatalogForAll(client, commands);
  } catch (error) {
    console.error(`[BWW Commands] Registrierung für neuen Server ${guild.name} fehlgeschlagen:`, error?.message || error);
    void logBotEvent(client, guild.id, 'Slash-Command-Registrierung fehlgeschlagen', error?.message || String(error), 'error');
  }
});
client.on(Events.GuildDelete, (guild) => {
  void logBotEvent(client, guild.id, 'BWW von Server entfernt', 'Der Bot wurde vom Server **' + guild.name + '** entfernt.', 'warning');
});

client.on(Events.GuildMemberRemove, (member) => {
  void logBotEvent(client, member.guild.id, 'Servermitglied verlassen', (member.user?.tag || member.id) + ' hat den Server verlassen.', 'warning');
});

client.on(Events.GuildBanAdd, (ban) => {
  void handleProtectedBan(ban);
});

client.on(Events.GuildMemberRemove, (member) => {
  void handleProtectedMemberRemove(member);
});

client.on(Events.GuildMemberAdd, (member) => {
  Promise.resolve(handleProtectedMemberJoin(member)).then((allowed) => {
    if (allowed === false) return;
    return Promise.all([
      welcome(member).catch((err) => console.error('Welcome Fehler:', err.message)),
      handleMemberJoin(member, client).catch((err) => console.error('[BWW Raid] Join-Prüfung fehlgeschlagen:', err.message))
    ]);
  }).catch((err) => console.error('[BWW Protected Member] Join-/Lockdown-Prüfung fehlgeschlagen:', err.message));
});

client.on(Events.MessageCreate, (message) => {
  if (!message.guild) {
    Promise.resolve(handleProtectedMemberCodeMessage(message, client)).then((handled) => {
      if (!handled) return relayDmReply(message, client);
    }).catch((err) => console.error('[BWW Protected Member] Sicherheitscode konnte nicht verarbeitet werden:', err.message));
  } else if (message.author.id !== client.user?.id) {
    Promise.resolve(handleHoneypotMessage(message)).then((handled) => {
      if (!handled && !message.author.bot) return recordMessageActivity(message.guild.id, message.author.id);
    }).catch((err) => console.error('[BWW Honeypot] Nachrichtenprüfung fehlgeschlagen:', err.message));
  }
});

client.on(Events.MessageDelete, (message) => {
  Promise.resolve(require('./utils/auditLogs').restoreDeletedBotLogMessage(client, message))
    .catch((err) => console.error('[BWW Audit] Gelöschter Bot-Log konnte nicht wiederhergestellt werden:', err.message));
});

client.on(Events.ChannelDelete, (channel) => {
  if (!channel.guild) return;
  Promise.resolve(require('./utils/auditLogs').restoreDeletedBotLogChannel(client, channel))
    .catch((err) => console.error('[BWW Audit] Bot-Logs-Kanal konnte nicht wiederhergestellt werden:', err.message));
});

client.on(Events.InteractionCreate, (interaction) => {
  Promise.resolve(interactions(interaction, client)).catch((err) => {
    console.error('Interaction Fehler:', err.stack || err.message);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      interaction.reply({ content: '❌ Unerwarteter Fehler.', flags: MessageFlags.Ephemeral }).catch(() => {});
    }
  });
});

async function shutdown(signal) {
  clearInterval(runtimeMemoryTimer);
  if (statusSyncTimer) clearInterval(statusSyncTimer);
  if (guildSyncTimer) clearInterval(guildSyncTimer);
  if (dashboardActionsFallbackTimer) clearInterval(dashboardActionsFallbackTimer);
  try { await markOffline(client); } catch (err) { console.error('[BWW Dashboard] Offline-Status fehlgeschlagen:', err.message); }
  if (dashboardActionsRealtimeClient && dashboardActionsChannel) {
    try { await dashboardActionsRealtimeClient.removeChannel(dashboardActionsChannel); } catch (err) {
      console.warn('[BWW Dashboard] Realtime-Kanal konnte nicht sauber geschlossen werden:', err.message);
    }
  }
  for (const guild of client.guilds.cache.values()) { try { await updateStatusMessage(client, guild.id, 'offline'); } catch {} }
  process.exit(signal === 'SIGINT' ? 130 : 143);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

console.log('[BWW] Starte Discord-Gateway-Login …');
client.login(token)
  .then(() => console.log('[BWW] Discord-Gateway-Login erfolgreich.'))
  .catch((err) => {
    console.error('[BWW] Login-Fehler:', err && (err.stack || err.message || err));
    process.exit(1);
  });
