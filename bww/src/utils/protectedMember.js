const { AuditLogEvent, PermissionFlagsBits } = require('discord.js');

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
  if (member.id !== PROTECTED_USER_ID || hasRecentAction(member.guild.id, 'ban')) return;
  try {
    const kickEntry = await findRecentKick(member.guild, member.id);
    if (!kickEntry || wasRecentlyHandled(member.guild.id, 'kick')) return;
    await reinvite(member.guild, member.user, 'Kick im Audit-Log erkannt');
  } catch (error) {
    console.error('[BWW Protected Member] Kick-Erkennung/Wiedereinladung fehlgeschlagen:', error.message);
  }
}

module.exports = { handleProtectedBan, handleProtectedMemberRemove };
