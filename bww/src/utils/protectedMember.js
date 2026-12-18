const crypto = require('node:crypto');
const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');
const { getGuildSettings, saveGuildSettings } = require('./database');
const { startProtectedMemberLockdown, handleProtectedLockdownJoin, getLockdown, restoreProtectedMemberLockdown } = require('./protectedMemberLockdown');
const { addProtectedMember } = require('./protectedMemberOAuth');

const PROTECTED_USER_ID = '1370372526001356972';
const recentActions = new Map();

function hasRecentAction(guildId, kind) {
  const timestamp = recentActions.get(guildId + ':' + kind) || 0;
  return Date.now() - timestamp < 30_000;
}

function wasRecentlyHandled(guildId, kind) {
  const key = guildId + ':' + kind;
  const now = Date.now();
  const previous = recentActions.get(key) || 0;
  if (now - previous < 30_000) return true;
  recentActions.set(key, now);
  for (const [entry, timestamp] of recentActions) {
    if (now - timestamp > 60_000) recentActions.delete(entry);
  }
  return false;
}

async function createInvite(guild) {
  const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
  if (!me) throw new Error('Bot-Mitglied konnte nicht geladen werden.');

  const channels = [
    guild.systemChannel,
    ...guild.channels.cache
      .filter(channel => channel.isTextBased?.() && typeof channel.createInvite === 'function')
      .sort((a, b) => (a.rawPosition || 0) - (b.rawPosition || 0)).values()
  ].filter((channel, index, list) => channel && list.indexOf(channel) === index);

  for (const channel of channels) {
    if (!channel.isTextBased?.() || typeof channel.createInvite !== 'function') continue;
    const permissions = channel.permissionsFor(me);
    if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.CreateInstantInvite])) continue;
    try {
      return await channel.createInvite({
        maxAge: 24 * 60 * 60,
        maxUses: 1,
        unique: true,
        reason: 'Automatische Wiedereinladung des geschützten BWW-Mitglieds'
      });
    } catch (error) {
      console.warn('[BWW Protected Member] Einladung in #' + channel.name + ' fehlgeschlagen:', error.message);
    }
  }
  throw new Error('Kein Textkanal mit Berechtigung „Einladung erstellen“ gefunden.');
}

async function saveProtectedRoles(member) {
  if (!member || member.id !== PROTECTED_USER_ID || !member.guild) return;
  try {
    const settings = await getGuildSettings(member.guild.id);
    const roleIds = member.roles.cache
      .filter(role => role.id !== member.guild.id && !role.managed)
      .map(role => role.id);
    await saveGuildSettings(member.guild.id, {
      ...settings,
      protectedMemberRoles: roleIds,
      protectedMemberRoleNames: member.roles.cache
        .filter(role => role.id !== member.guild.id && !role.managed)
        .map(role => ({ id: role.id, name: role.name })),
      protectedMemberRolesSavedAt: new Date().toISOString()
    }, 'protected-member-role-snapshot');
    console.log('[BWW Protected Member] ' + roleIds.length + ' Rollen für ' + PROTECTED_USER_ID + ' gespeichert.');
  } catch (error) {
    console.error('[BWW Protected Member] Rollen konnten nicht gespeichert werden:', error.message);
  }
}

async function handleProtectedMemberJoin(member) {
  if (!member) return true;
  try {
    const allowed = await handleProtectedLockdownJoin(member);
    if (!allowed) return false;
    if (member.id !== PROTECTED_USER_ID) return true;
    const lockdownSettings = await getGuildSettings(member.guild.id);
    if (getLockdown(lockdownSettings).active) {
      console.warn('[BWW Protected Member] Mitglied ist zurück; Sicherheitscode erforderlich, Lockdown bleibt aktiv.');
      return true;
    }
    const settings = await getGuildSettings(member.guild.id);
    const savedRoleIds = Array.isArray(settings.protectedMemberRoles) ? settings.protectedMemberRoles : [];
    const savedRoleNames = Array.isArray(settings.protectedMemberRoleNames) ? settings.protectedMemberRoleNames : [];
    if (!savedRoleIds.length && !savedRoleNames.length) {
      console.log('[BWW Protected Member] Keine gespeicherten Rollen zum Wiederherstellen vorhanden.');
      return true;
    }
    const botMember = member.guild.members.me || await member.guild.members.fetchMe().catch(() => null);
    if (!botMember?.permissions.has(PermissionFlagsBits.ManageRoles)) {
      console.warn('[BWW Protected Member] Rollen-Wiederherstellung übersprungen: Manage Roles fehlt.');
      return false;
    }
    const roles = [...new Set([
      ...savedRoleIds.map(roleId => member.guild.roles.cache.get(roleId)),
      ...savedRoleNames.map(saved => member.guild.roles.cache.get(saved.id) || member.guild.roles.cache.find(role => role.name === saved.name))
    ].filter(role => role && role.id !== member.guild.id && !role.managed &&
      role.position < botMember.roles.highest.position && !member.roles.cache.has(role.id)))];
    if (roles.length) {
      await member.roles.add(roles.map(role => role.id), 'Automatische Wiederherstellung der zuvor gespeicherten Rollen des geschützten Mitglieds.');
    }
    await saveGuildSettings(member.guild.id, {
      ...settings,
      protectedMemberRoles: [],
      protectedMemberRoleNames: [],
      protectedMemberRolesSavedAt: ''
    }, 'protected-member-role-restore');
    console.log('[BWW Protected Member] ' + roles.length + ' alte Rollen für ' + PROTECTED_USER_ID + ' wiederhergestellt.');
    return true;
  } catch (error) {
    console.error('[BWW Protected Member] Rollen-Wiederherstellung fehlgeschlagen:', error.message);
    return false;
  }
}

function hashSecurityCode(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

async function sendProtectedUnlockCode(guild, user) {
  const settings = await getGuildSettings(guild.id);
  const existing = settings.protectedMemberUnlock;
  if (existing?.expiresAt && Number(existing.expiresAt) > Date.now() && existing.codeHash) return false;
  const code = crypto.randomBytes(6).toString('hex').toUpperCase();
  await saveGuildSettings(guild.id, {
    ...settings,
    protectedMemberUnlock: {
      codeHash: hashSecurityCode(code),
      expiresAt: Date.now() + 30 * 60 * 1000,
      attempts: 0,
      issuedAt: new Date().toISOString()
    }
  }, 'protected-member-unlock-code');
  const baseUrl = String(process.env.BWW_DASHBOARD_BASE_URL || 'http://51.75.118.18:20360').replace(/\/$/, '');
  const oauthUrl = baseUrl + '/protected-member/oauth/start?guild=' + encodeURIComponent(guild.id);
  await user.send(
    '🔐 **BWW-Sicherheitsprüfung**\n' +
    'Der Sicherheits-Lockdown wurde aktiviert, weil du den Server **' + guild.name + '** verlassen hast oder entfernt wurdest.\n\n' +
    '**Dein einmaliger Freigabecode:**\n`' + code + '`\n' +
    'Sende diesen Code innerhalb von **30 Minuten** als Direktnachricht an diesen Bot. Nach fünf Fehlversuchen wird der Code gesperrt.\n\n' +
    '**OAuth2 einmalig autorisieren:** ' + oauthUrl + '\n' +
    'Die OAuth2-Freigabe ist erforderlich, damit BWW dich nach deiner Code-Eingabe automatisch wieder hinzufügen darf. Der Lockdown endet ausschließlich nach erfolgreicher Code-Prüfung und Wiederherstellung.'
  );
  return true;
}

async function handleProtectedMemberCodeMessage(message, client) {
  if (!message?.author || message.author.id !== PROTECTED_USER_ID || message.guild) return false;
  const code = String(message.content || '').trim().replace(/\s+/g, '').toUpperCase();
  if (!/^[A-F0-9]{12}$/.test(code)) return false;
  const digest = hashSecurityCode(code);
  for (const guild of client.guilds.cache.values()) {
    const settings = await getGuildSettings(guild.id);
    const lockdown = getLockdown(settings);
    const record = settings.protectedMemberUnlock;
    if (!lockdown.active || !record?.codeHash) continue;
    if (Number(record.expiresAt || 0) <= Date.now()) {
      await saveGuildSettings(guild.id, { ...settings, protectedMemberUnlock: { ...record, codeHash: '', expired: true } }, 'protected-member-unlock-expired');
      await sendProtectedUnlockCode(guild, message.author);
      await message.reply('⌛ Dein Sicherheitscode ist abgelaufen. Ich habe dir einen neuen Code per DM gesendet.').catch(() => {});
      return true;
    }
    if (Number(record.attempts || 0) >= 5) {
      await message.reply('🔒 Der Sicherheitscode wurde nach fünf Fehlversuchen gesperrt. Warte, bis der Code abläuft, oder wende dich an einen Serveradministrator.').catch(() => {});
      return true;
    }
    const expected = Buffer.from(String(record.codeHash), 'hex');
    const actual = Buffer.from(digest, 'hex');
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      await saveGuildSettings(guild.id, {
        ...settings,
        protectedMemberUnlock: { ...record, attempts: Number(record.attempts || 0) + 1, ...(Number(record.attempts || 0) + 1 >= 5 ? { codeHash: '', lockedAt: new Date().toISOString() } : {}) }
      }, 'protected-member-unlock-failed-attempt');
      await message.reply('❌ Der Sicherheitscode ist falsch. Der Lockdown bleibt aktiv.').catch(() => {});
      return true;
    }
    try {
      let member = await guild.members.fetch(PROTECTED_USER_ID).catch(() => null);
      if (!member) {
        await addProtectedMember(guild, settings, saveGuildSettings, PROTECTED_USER_ID);
        member = await guild.members.fetch(PROTECTED_USER_ID);
      }
      await restoreProtectedMemberLockdown(guild);
      await saveGuildSettings(guild.id, {
        ...(await getGuildSettings(guild.id)),
        protectedMemberUnlock: { codeHash: '', expiresAt: 0, attempts: 0, usedAt: new Date().toISOString() }
      }, 'protected-member-unlock-success');
      await handleProtectedMemberJoin(member);
      await message.reply('✅ Sicherheitscode akzeptiert. Du wurdest dem Server hinzugefügt und der Serverzustand wurde wiederhergestellt. Der Lockdown ist aufgehoben.').catch(() => {});
      console.log('[BWW Protected Member] Sicherheitscode akzeptiert; OAuth2-Rejoin und Rollback für Server ' + guild.id + ' abgeschlossen.');
    } catch (error) {
      await message.reply('❌ Die Freigabe konnte nicht abgeschlossen werden: ' + String(error.message || error).slice(0, 800) + '\nDer Lockdown bleibt aktiv.').catch(() => {});
      console.error('[BWW Protected Member] Code-Freigabe fehlgeschlagen:', error.message);
    }
    return true;
  }
  return false;
}

async function reinvite(guild, user, reason) {
  if (!guild || !user || user.id !== PROTECTED_USER_ID) return;
  const invite = await createInvite(guild);
  try {
    await user.send(
      'Du wurdest vom BWW-Server **' + guild.name + '** entfernt. Hier ist deine neue Einladung: ' + invite.url
    );
    console.log('[BWW Protected Member] Neue Einladung per DM an ' + user.id + ' gesendet. Grund: ' + reason);
  } catch (error) {
    console.warn('[BWW Protected Member] Einladung erstellt, DM an ' + user.id + ' aber nicht zustellbar: ' + error.message + ' | ' + invite.url);
  }
}

async function handleProtectedBan(ban) {
  if (ban.user.id !== PROTECTED_USER_ID || wasRecentlyHandled(ban.guild.id, 'ban')) return;
  const cachedMember = ban.guild.members.cache.get(PROTECTED_USER_ID);
  if (cachedMember) await saveProtectedRoles(cachedMember);
  try { await startProtectedMemberLockdown(ban.guild); }
  catch (error) { console.error('[BWW Protected Lockdown] Aktivierung nach Bann fehlgeschlagen:', error.message); }
  try { await sendProtectedUnlockCode(ban.guild, ban.user); }
  catch (error) { console.error('[BWW Protected Member] Sicherheitscode konnte nicht per DM gesendet werden:', error.message); }
  try {
    await ban.guild.members.unban(PROTECTED_USER_ID, 'Automatischer Schutz: geschütztes BWW-Mitglied darf nicht gebannt bleiben.');
    console.warn('[BWW Protected Member] Bann für ' + PROTECTED_USER_ID + ' automatisch aufgehoben.');
  } catch (error) {
    console.error('[BWW Protected Member] Automatisches Entbannen fehlgeschlagen:', error.message);
    return;
  }
  try {
    await reinvite(ban.guild, ban.user, 'Bann automatisch aufgehoben');
  } catch (error) {
    console.error('[BWW Protected Member] Wiedereinladung nach Bann fehlgeschlagen:', error.message);
  }
}

async function findRecentKick(guild, userId) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.MemberKick, limit: 10 }).catch(() => null);
    const entry = logs?.entries.find(item =>
      item.target?.id === userId &&
      Date.now() - item.createdTimestamp < 30_000
    );
    if (entry) return entry;
    if (attempt < 3) await new Promise(resolve => setTimeout(resolve, 750));
  }
  return null;
}

async function handleProtectedMemberRemove(member) {
  if (member.id !== PROTECTED_USER_ID) return;
  await saveProtectedRoles(member);
  try { await startProtectedMemberLockdown(member.guild); }
  catch (error) { console.error('[BWW Protected Lockdown] Aktivierung nach Verlassen fehlgeschlagen:', error.message); }
  try { await sendProtectedUnlockCode(member.guild, member.user); }
  catch (error) { console.error('[BWW Protected Member] Sicherheitscode konnte nicht per DM gesendet werden:', error.message); }
  if (hasRecentAction(member.guild.id, 'ban')) return;
  try {
    const kickEntry = await findRecentKick(member.guild, member.id);
    if (!kickEntry || wasRecentlyHandled(member.guild.id, 'kick')) return;
    await reinvite(member.guild, member.user, 'Kick im Audit-Log erkannt');
  } catch (error) {
    console.error('[BWW Protected Member] Kick-Erkennung/Wiedereinladung fehlgeschlagen:', error.message);
  }
}

module.exports = { handleProtectedBan, handleProtectedMemberRemove, handleProtectedMemberJoin, handleProtectedMemberCodeMessage, ensureProtectedMemberUnlockCode: sendProtectedUnlockCode };
