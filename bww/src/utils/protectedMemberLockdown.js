const { PermissionFlagsBits } = require('discord.js');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { createServerBackup, restoreServerBackup } = require('./serverBackup');
const { saveServerBackup, getServerBackup } = require('./serverBackupStorage');
const { getGuildSettings, saveGuildSettings } = require('./database');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const PROTECTED_USER_ID = '1370372526001356972';
const startPromises = new Map();
const settingsQueues = new Map();

function hashProtectedLockdownCode(guildId, code) {
  return crypto.createHash('sha256').update(String(guildId) + ':' + String(code)).digest('hex');
}

async function sendProtectedLockdownCode(guild, { rotate = false } = {}) {
  const settings = await getGuildSettings(guild.id);
  const state = getLockdown(settings);
  if (!state.active) throw new Error('Der Sicherheits-Lockdown ist nicht aktiv.');
  if (state.codeHash && !rotate) return false;
  const code = String(crypto.randomInt(10_000_000, 100_000_000));
  await updateLockdown(guild.id, current => ({
    ...current,
    active: true,
    codeHash: hashProtectedLockdownCode(guild.id, code),
    codeIssuedAt: new Date().toISOString(),
    codeFailures: 0
  }));
  try {
    const user = await guild.client.users.fetch(PROTECTED_USER_ID);
    await user.send('🔐 **BWW-Sicherheitscode**\n\nFür den Server **' + guild.name + '** ist ein Sicherheits-Lockdown aktiv. Dein einmaliger Code lautet:\n\n`' + code + '`\n\nGib ihn nach deinem Beitritt mit `/lockdown-code` ein. Erst nach erfolgreicher Prüfung wird der Lockdown aufgehoben und der Serverzustand zurückgesetzt. Teile den Code mit niemandem.');
    await updateLockdown(guild.id, current => ({ ...current, codeDelivery: 'sent', codeDeliveryAt: new Date().toISOString() }));
    console.log('[BWW Protected Lockdown] Sicherheitscode per DM an das geschützte Mitglied gesendet.');
  } catch (error) {
    await updateLockdown(guild.id, current => ({ ...current, codeDelivery: 'failed', codeDeliveryError: String(error.message || error).slice(0, 300) })).catch(() => {});
    console.error('[BWW Protected Lockdown] Sicherheitscode konnte nicht per DM zugestellt werden:', error.message);
    throw new Error('Sicherheitscode wurde gespeichert, konnte aber nicht per DM zugestellt werden. Prüfe deine Discord-DM-Einstellungen und fordere ihn nach dem Beitritt mit /lockdown-code erneut an.');
  }
  return true;
}

async function verifyProtectedLockdownCode(guild, userId, submittedCode) {
  if (String(userId) !== PROTECTED_USER_ID) throw new Error('Du bist nicht für diesen Sicherheits-Lockdown freigeschaltet.');
  const code = String(submittedCode || '').trim();
  if (!/^\d{8}$/.test(code)) throw new Error('Der Sicherheitscode muss aus genau 8 Ziffern bestehen.');
  const settings = await getGuildSettings(guild.id);
  const state = getLockdown(settings);
  if (!state.active) throw new Error('Es ist kein aktiver Sicherheits-Lockdown vorhanden.');
  if (!state.codeHash) throw new Error('Es ist kein Sicherheitscode hinterlegt. Fordere mit `/lockdown-code` einen neuen Code per DM an.');
  const expected = Buffer.from(String(state.codeHash), 'hex');
  const actual = Buffer.from(hashProtectedLockdownCode(guild.id, code), 'hex');
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    await updateLockdown(guild.id, current => ({ ...current, codeFailures: Number(current.codeFailures || 0) + 1, lastCodeFailureAt: new Date().toISOString() }));
    throw new Error('Der Sicherheitscode ist falsch. Der Lockdown bleibt aktiv.');
  }
  await restoreProtectedMemberLockdown(guild);
  await updateLockdown(guild.id, current => ({ ...current, active: false, phase: 'restored', codeHash: null, codeUsedAt: new Date().toISOString(), codeDelivery: 'used' }));
  return true;
}

function getLockdown(settings) {
  const value = settings?.protectedMemberLockdown;
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : { active: false, phase: 'idle', snapshot: null, blockedUserIds: [] };
}

async function updateLockdown(guildId, updater) {
  const previous = settingsQueues.get(guildId) || Promise.resolve();
  const current = previous.catch(() => {}).then(async () => {
    const settings = await getGuildSettings(guildId);
    const lockdown = getLockdown(settings);
    const nextLockdown = await updater(lockdown, settings);
    await saveGuildSettings(guildId, {
      ...settings,
      protectedMemberLockdown: nextLockdown
    }, 'protected-member-lockdown');
    return nextLockdown;
  });
  settingsQueues.set(guildId, current.catch(() => {}));
  return current;
}

function requirePermissions(guild) {
  const botMember = guild.members.me;
  if (!botMember) throw new Error('Bot-Mitglied konnte nicht geladen werden.');
  const required = [
    PermissionFlagsBits.ManageRoles,
    PermissionFlagsBits.ManageChannels,
    PermissionFlagsBits.ManageGuild,
    PermissionFlagsBits.BanMembers
  ];
  const missing = required.filter(permission => !botMember.permissions.has(permission));
  if (missing.length) {
    throw new Error('Für den geschützten Lockdown fehlen dem Bot Berechtigungen: ' +
      missing.map(permission => Object.entries(PermissionFlagsBits).find(([, value]) => value === permission)?.[0] || String(permission)).join(', '));
  }
  return botMember;
}

async function startProtectedMemberLockdown(guild) {
  if (!guild) return false;
  if (startPromises.has(guild.id)) return startPromises.get(guild.id);

  const task = (async () => {
    const initialSettings = await getGuildSettings(guild.id);
    const initialState = getLockdown(initialSettings);
    if (initialState.active && initialState.snapshot?.filename) {
      if (!initialState.codeHash) await sendProtectedLockdownCode(guild);
      return true;
    }

    const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
    if (!botMember) throw new Error('Bot-Mitglied konnte nicht geladen werden.');
    requirePermissions(guild);

    await updateLockdown(guild.id, state => ({
      ...state,
      active: true,
      phase: 'capturing',
      startedAt: state.startedAt || new Date().toISOString(),
      protectedUserId: PROTECTED_USER_ID,
      snapshot: null,
      blockedUserIds: Array.isArray(state.blockedUserIds) ? state.blockedUserIds : []
    }));

    try {
      console.warn('[BWW Protected Lockdown] Lockdown für Server ' + guild.id + ' aktiviert; neue Beitritte werden gesperrt.');
      const settings = await getGuildSettings(guild.id);
      const backup = await createServerBackup(guild, settings, {
        includeMessages: false,
        includeMembers: true,
        includeExtended: false
      });
      const warnings = backup.summary?.warnings || [];
      const memberCaptureFailed = warnings.some(item => /Mitglieder konnten nicht vollständig gesichert werden/i.test(String(item)));
      const snapshotJson = await gunzip(backup.buffer);
      const snapshotData = JSON.parse(snapshotJson.toString('utf8'));
      if (memberCaptureFailed || !Array.isArray(snapshotData.extras?.members)) {
        throw new Error('Mitglieder-/Rollen-Zuweisungen konnten nicht vollständig gesichert werden. Rollback-Snapshot wird nicht freigegeben.');
      }

      const filename = 'protected-lockdown-' + Date.now() + '.json.gz';
      const stored = await saveServerBackup(guild.id, filename, backup.buffer, {
        type: 'protected-member-rollback',
        members: backup.summary?.members || 0,
        roles: backup.summary?.roles || 0,
        channels: backup.summary?.channels || 0
      });
      await updateLockdown(guild.id, state => ({
        ...state,
        active: true,
        phase: 'active',
        snapshot: {
          filename: stored.filename,
          storage: stored.storage,
          createdAt: stored.createdAt,
          size: stored.size
        }
      }));
      console.log('[BWW Protected Lockdown] Snapshot gespeichert: ' + stored.storage + '/' + stored.filename);
      await sendProtectedLockdownCode(guild);
      return true;
    } catch (error) {
      await updateLockdown(guild.id, state => ({
        ...state,
        active: true,
        phase: 'snapshot-failed',
        error: String(error.message || error).slice(0, 1000)
      })).catch(() => {});
      console.error('[BWW Protected Lockdown] Snapshot fehlgeschlagen; Lockdown bleibt aktiv:', error.message);
      throw error;
    }
  })();

  startPromises.set(guild.id, task);
  try { return await task; }
  finally { if (startPromises.get(guild.id) === task) startPromises.delete(guild.id); }
}

function decodeAsset(asset) {
  if (!asset?.data) return null;
  const bytes = Buffer.from(asset.data, 'base64');
  return bytes.length && bytes.length <= 10 * 1024 * 1024 ? bytes : null;
}

function findRestoredChannel(guild, backup, channelId) {
  if (!channelId) return null;
  const exact = guild.channels.cache.get(channelId);
  if (exact) return exact;
  const saved = backup.channels?.find(channel => channel.id === channelId);
  if (!saved) return null;
  return guild.channels.cache.find(channel => channel.name === saved.name && channel.type === saved.type) || null;
}

async function restoreNullableGuildSettings(guild, backup) {
  const saved = backup.guildSettings || {};
  const edit = {};
  for (const key of [
    'verificationLevel', 'defaultMessageNotifications', 'explicitContentFilter',
    'afkTimeout', 'preferredLocale', 'description', 'premiumProgressBarEnabled'
  ]) {
    if (Object.prototype.hasOwnProperty.call(saved, key)) edit[key] = saved[key];
  }
  for (const [sourceKey, targetKey] of [
    ['afkChannelId', 'afkChannel'],
    ['systemChannelId', 'systemChannel'],
    ['rulesChannelId', 'rulesChannel'],
    ['publicUpdatesChannelId', 'publicUpdatesChannel']
  ]) {
    if (Object.prototype.hasOwnProperty.call(saved, sourceKey)) {
      edit[targetKey] = saved[sourceKey] ? findRestoredChannel(guild, backup, saved[sourceKey]) : null;
    }
  }
  if (backup.sourceGuild && Object.prototype.hasOwnProperty.call(backup.sourceGuild, 'name')) {
    edit.name = backup.sourceGuild.name;
  }
  for (const [sourceKey, targetKey] of [['icon', 'icon'], ['banner', 'banner'], ['splash', 'splash']]) {
    if (backup.sourceGuild && Object.prototype.hasOwnProperty.call(backup.sourceGuild, sourceKey)) {
      edit[targetKey] = decodeAsset(backup.sourceGuild[sourceKey]);
    }
  }
  if (!Object.keys(edit).length) return;
  await guild.edit(edit, 'BWW: Serverzustand vor Verlassen des geschützten Mitglieds wiederherstellen');
}

function buildRoleMap(guild, savedRoles) {
  const available = [...guild.roles.cache.values()].filter(role => role.id !== guild.id && !role.managed);
  const used = new Set();
  const map = new Map();
  for (const saved of savedRoles || []) {
    let role = guild.roles.cache.get(saved.id);
    if (!role || role.managed || used.has(role.id)) {
      role = available.find(item => !used.has(item.id) && item.name === saved.name) || null;
    }
    if (role) {
      map.set(saved.id, role.id);
      used.add(role.id);
    }
  }
  return map;
}

async function restoreMemberRoleAssignments(guild, savedMembers, savedRoles, botMember) {
  if (!Array.isArray(savedMembers)) throw new Error('Im Rollback-Snapshot fehlen die Mitglieder-Rollenzuweisungen.');
  const members = await guild.members.fetch();
  const roleMap = buildRoleMap(guild, savedRoles);
  let updated = 0;
  const warnings = [];

  for (const saved of savedMembers) {
    const member = members.get(saved.id);
    if (!member) continue;
    const desired = new Set((saved.roleIds || []).map(id => roleMap.get(id)).filter(Boolean));
    const currentAssignable = member.roles.cache.filter(role => role.id !== guild.id && !role.managed);
    const removable = currentAssignable.filter(role =>
      !desired.has(role.id) && role.position < botMember.roles.highest.position
    ).map(role => role.id);
    const addable = [...desired].filter(id => {
      const role = guild.roles.cache.get(id);
      return role && !member.roles.cache.has(id) && role.editable &&
        role.position < botMember.roles.highest.position;
    });

    const unmanageableCurrent = currentAssignable.filter(role =>
      !desired.has(role.id) && role.position >= botMember.roles.highest.position
    );
    if (unmanageableCurrent.size) {
      warnings.push('Mitglied ' + saved.id + ': ' + unmanageableCurrent.size + ' nicht verwaltbare Rollen konnten nicht entfernt werden.');
    }
    const unmanageableDesired = [...desired].filter(id => {
      const role = guild.roles.cache.get(id);
      return role && !role.editable && !member.roles.cache.has(id);
    });
    if (unmanageableDesired.length) {
      warnings.push('Mitglied ' + saved.id + ': ' + unmanageableDesired.length + ' Rollen konnten wegen der Bot-Rollenposition nicht zugewiesen werden.');
    }

    try {
      if (removable.length) await member.roles.remove(removable, 'BWW: Rollenstand vor dem geschützten Lockdown wiederherstellen');
      if (addable.length) await member.roles.add(addable, 'BWW: Rollenstand vor dem geschützten Lockdown wiederherstellen');
      if (removable.length || addable.length) updated++;
    } catch (error) {
      warnings.push('Mitglied ' + saved.id + ': ' + error.message);
    }
  }
  return { updated, warnings };
}

async function enforceProtectedLockdownMembers(guild, state) {
  if (!state?.snapshot?.filename) return;
  const raw = await getServerBackup(guild.id, state.snapshot.filename, state.snapshot.storage);
  const json = raw[0] === 0x1f && raw[1] === 0x8b ? await gunzip(raw) : raw;
  const backup = JSON.parse(json.toString('utf8'));
  const allowedIds = new Set((backup.extras?.members || []).map(member => member.id));
  const members = await guild.members.fetch();
  for (const member of members.values()) {
    if (member.id === PROTECTED_USER_ID || allowedIds.has(member.id)) continue;
    await updateLockdown(guild.id, current => ({
      ...current,
      active: true,
      blockedUserIds: [...new Set([...(current.blockedUserIds || []), member.id])]
    }));
    try {
      await guild.members.ban(member.id, {
        reason: 'BWW-Sicherheits-Lockdown: Beitritte sind bis zur Rückkehr des geschützten Mitglieds gesperrt.'
      });
      console.warn('[BWW Protected Lockdown] Nicht im Snapshot enthaltenes Mitglied ' + member.id + ' gesperrt.');
    } catch (error) {
      console.error('[BWW Protected Lockdown] Mitglied ' + member.id + ' konnte beim Startabgleich nicht gesperrt werden:', error.message);
    }
  }
}

async function restoreProtectedMemberLockdown(guild) {
  const settings = await getGuildSettings(guild.id);
  const state = getLockdown(settings);
  if (!state.active) return false;
  if (state.phase === 'capturing' && !state.snapshot?.filename) {
    const pending = startPromises.get(guild.id);
    if (pending) await pending;
  }
  const refreshed = await getGuildSettings(guild.id);
  const currentState = getLockdown(refreshed);
  if (!currentState.snapshot?.filename) {
    throw new Error('Kein vollständiger Rollback-Snapshot vorhanden. Lockdown bleibt aktiv.');
  }

  const botMember = guild.members.me || await guild.members.fetchMe().catch(() => null);
  requirePermissions(guild);
  await updateLockdown(guild.id, current => ({ ...current, active: true, phase: 'restoring' }));

  const raw = await getServerBackup(guild.id, currentState.snapshot.filename, currentState.snapshot.storage);
  const json = raw[0] === 0x1f && raw[1] === 0x8b ? await gunzip(raw) : raw;
  const backup = JSON.parse(json.toString('utf8'));
  if (backup?.format !== 'BWW_DISCORD_SERVER_BACKUP' || !Array.isArray(backup.roles) || !Array.isArray(backup.channels)) {
    throw new Error('Der Rollback-Snapshot ist beschädigt oder unvollständig.');
  }

  const savedMembers = backup.extras?.members;
  const structuralBackup = {
    ...backup,
    extras: {},
    emojis: [],
    stickers: []
  };
  delete structuralBackup.bwwSettings;
  const structuralBuffer = await gzip(Buffer.from(JSON.stringify(structuralBackup), 'utf8'), { level: 9 });
  const result = await restoreServerBackup(guild, structuralBuffer, { mode: 'exact' });
  const criticalWarnings = (result.warnings || []).filter(message =>
    /^(Rolle|Kategorie|Kanal|Zusätzlicher Kanal|Zusätzliche Rolle|Exakte Bereinigung)/i.test(String(message))
  );
  if (criticalWarnings.length) {
    throw new Error('Serverstruktur konnte nicht vollständig zurückgesetzt werden: ' + criticalWarnings.slice(0, 5).join(' | '));
  }

  await restoreNullableGuildSettings(guild, backup);
  const memberResult = await restoreMemberRoleAssignments(guild, savedMembers, backup.roles, botMember);
  if (memberResult.warnings.length) {
    throw new Error('Mitglieder-Rollenzuweisungen konnten nicht vollständig zurückgesetzt werden: ' + memberResult.warnings.slice(0, 5).join(' | '));
  }

  const releasedState = await updateLockdown(guild.id, current => ({
    ...current,
    active: false,
    phase: 'restored',
    restoredAt: new Date().toISOString()
  }));
  const stillBlocked = [];
  for (const userId of (releasedState.blockedUserIds || [])) {
    try {
      const existingBan = await guild.bans.fetch(userId).catch(() => null);
      if (!existingBan) continue;
      if (!String(existingBan.reason || '').includes('BWW-Sicherheits-Lockdown')) {
        stillBlocked.push(userId);
        continue;
      }
      await guild.members.unban(userId, 'BWW: temporäre Lockdown-Sperre nach Rückkehr des geschützten Mitglieds aufheben');
    } catch (error) {
      if (error.code !== 10026) {
        stillBlocked.push(userId);
        console.warn('[BWW Protected Lockdown] Temporäre Sperre für ' + userId + ' konnte nicht aufgehoben werden:', error.message);
      }
    }
  }
  await updateLockdown(guild.id, current => ({ ...current, blockedUserIds: stillBlocked }));
  console.log('[BWW Protected Lockdown] Rollback abgeschlossen: ' + result.roles + ' Rollen, ' +
    result.channels + ' Kanäle neu erstellt; ' + result.updated + ' Strukturelemente aktualisiert; ' +
    memberResult.updated + ' Mitglieder-Rollenzuweisungen angepasst.');
  return true;
}

async function handleProtectedLockdownJoin(member) {
  const settings = await getGuildSettings(member.guild.id);
  const state = getLockdown(settings);
  if (!state.active) return true;

  if (member.id === PROTECTED_USER_ID) {
    console.log('[BWW Protected Lockdown] Geschütztes Mitglied ist zurück. Lockdown bleibt bis zur Eingabe des Sicherheitscodes aktiv.');
    return true;
  }

  await updateLockdown(member.guild.id, current => ({
    ...current,
    active: true,
    blockedUserIds: [...new Set([...(current.blockedUserIds || []), member.id])]
  }));
  try {
    await member.guild.members.ban(member.id, {
      reason: 'BWW-Sicherheits-Lockdown: Beitritte sind bis zur Rückkehr des geschützten Mitglieds gesperrt.'
    });
    console.warn('[BWW Protected Lockdown] Beitritt von ' + member.id + ' während Lockdown automatisch gesperrt.');
  } catch (error) {
    console.error('[BWW Protected Lockdown] Beitritt konnte nicht gesperrt werden:', member.id, error.message);
    await member.kick('BWW-Sicherheits-Lockdown: Beitritte sind vorübergehend gesperrt.').catch(() => {});
  }
  return false;
}

async function reconcileProtectedLockdownOnReady(client) {
  for (const guild of client.guilds.cache.values()) {
    try {
      const settings = await getGuildSettings(guild.id);
      const state = getLockdown(settings);
      const member = await guild.members.fetch(PROTECTED_USER_ID).catch(() => null);
      if (!state.active) {
        const hasSavedDeparture = Boolean(settings.protectedMemberRolesSavedAt) &&
          ((settings.protectedMemberRoles || []).length > 0 || (settings.protectedMemberRoleNames || []).length > 0);
        if (!member && hasSavedDeparture) {
          console.warn('[BWW Protected Lockdown] Geschütztes Mitglied war beim Bot-Neustart bereits abwesend; Lockdown wird nachträglich aktiviert.');
          await startProtectedMemberLockdown(guild);
        }
        continue;
      }
      if (member && !state.snapshot?.filename) {
        console.error('[BWW Protected Lockdown] Server ' + guild.id + ' bleibt gesperrt: Snapshot fehlt nach Neustart.');
      } else if (member) {
        if (!state.codeHash) await sendProtectedLockdownCode(guild);
        await enforceProtectedLockdownMembers(guild, state);
      } else if (!state.snapshot?.filename) {
        console.error('[BWW Protected Lockdown] Server ' + guild.id + ' bleibt gesperrt: Snapshot fehlt nach Neustart.');
      } else {
        await enforceProtectedLockdownMembers(guild, state);
      }
    } catch (error) {
      console.error('[BWW Protected Lockdown] Startabgleich für Server ' + guild.id + ' fehlgeschlagen:', error.message);
    }
  }
}

module.exports = {
  startProtectedMemberLockdown,
  restoreProtectedMemberLockdown,
  handleProtectedLockdownJoin,
  reconcileProtectedLockdownOnReady,
  getLockdown,
  sendProtectedLockdownCode,
  verifyProtectedLockdownCode,
  hashProtectedLockdownCode
};
