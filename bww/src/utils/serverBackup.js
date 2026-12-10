const { ChannelType } = require('discord.js');

const BACKUP_VERSION = 1;
const MAX_BACKUP_BYTES = 24 * 1024 * 1024;

function permissionValue(value) {
  try { return BigInt(value || 0).toString(); } catch { return '0'; }
}

async function createServerBackup(guild, settings) {
  await Promise.all([
    guild.roles.fetch(),
    guild.channels.fetch(),
    guild.emojis.fetch(),
    guild.stickers.fetch()
  ]);

  const roles = guild.roles.cache
    .filter(role => role.id !== guild.id && !role.managed)
    .map(role => ({
      id: role.id,
      name: role.name,
      color: role.color,
      hoist: role.hoist,
      mentionable: role.mentionable,
      permissions: role.permissions.bitfield.toString(),
      position: role.position
    }))
    .sort((a, b) => a.position - b.position);

  const channels = guild.channels.cache
    .filter(channel => channel.type !== ChannelType.DM)
    .map(channel => ({
      id: channel.id,
      name: channel.name,
      type: channel.type,
      parentId: channel.parentId || null,
      position: channel.position,
      topic: channel.topic ?? null,
      nsfw: Boolean(channel.nsfw),
      rateLimitPerUser: channel.rateLimitPerUser ?? 0,
      bitrate: channel.bitrate ?? null,
      userLimit: channel.userLimit ?? null,
      rtcRegion: channel.rtcRegion ?? null,
      permissionOverwrites: channel.permissionOverwrites?.cache?.map(overwrite => ({
        id: overwrite.id,
        type: overwrite.type,
        allow: permissionValue(overwrite.allow.bitfield),
        deny: permissionValue(overwrite.deny.bitfield)
      })) || []
    }))
    .sort((a, b) => a.type === ChannelType.GuildCategory ? -1 : b.type === ChannelType.GuildCategory ? 1 : a.position - b.position);

  const emojis = guild.emojis.cache.map(emoji => ({
    name: emoji.name,
    url: emoji.imageURL(),
    roles: [...emoji.roles.cache.keys()]
  }));
  const stickers = guild.stickers.cache.map(sticker => ({
    name: sticker.name,
    description: sticker.description || '',
    tags: sticker.tags || sticker.name,
    url: sticker.url,
    format: sticker.format
  }));

  const backup = {
    format: 'BWW_DISCORD_SERVER_BACKUP',
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    sourceGuild: { id: guild.id, name: guild.name },
    guildSettings: {
      description: guild.description || null,
      verificationLevel: guild.verificationLevel,
      defaultMessageNotifications: guild.defaultMessageNotifications,
      explicitContentFilter: guild.explicitContentFilter,
      afkTimeout: guild.afkTimeout,
      preferredLocale: guild.preferredLocale
    },
    roles,
    channels,
    emojis,
    stickers,
    bwwSettings: settings
  };

  const buffer = Buffer.from(JSON.stringify(backup, null, 2), 'utf8');
  if (buffer.length > MAX_BACKUP_BYTES) {
    throw new Error('Das Backup ist größer als 24 MB. Entferne sehr viele Server-Emojis/Sticker oder teile den Export auf.');
  }
  return buffer;
}

function mapSettingsReferences(value, channelMap, roleMap, key = '') {
  if (Array.isArray(value)) {
    if (/roles?ids?$/i.test(key)) return value.map(item => roleMap.get(item) || item);
    if (/channels?ids?$/i.test(key)) return value.map(item => channelMap.get(item) || item);
    return value.map(item => mapSettingsReferences(item, channelMap, roleMap, key));
  }
  if (!value || typeof value !== 'object') {
    if (typeof value !== 'string') return value;
    if (/channel(id)?$/i.test(key) && channelMap.has(value)) return channelMap.get(value);
    if (/role(id)?$/i.test(key) && roleMap.has(value)) return roleMap.get(value);
    return value;
  }
  const output = {};
  for (const [childKey, childValue] of Object.entries(value)) {
    output[childKey] = mapSettingsReferences(childValue, channelMap, roleMap, childKey);
  }
  return output;
}

async function downloadAsset(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error('Eine Servergrafik konnte nicht geladen werden: HTTP ' + response.status);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('Eine Servergrafik ist leer oder größer als 10 MB.');
  return bytes;
}

async function restoreServerBackup(guild, attachmentUrl) {
  await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.emojis.fetch(), guild.stickers.fetch()]);
  const response = await fetch(attachmentUrl);
  if (!response.ok) throw new Error('Die Backup-Datei konnte nicht heruntergeladen werden.');
  const raw = Buffer.from(await response.arrayBuffer());
  if (raw.length > MAX_BACKUP_BYTES) throw new Error('Die Backup-Datei ist größer als 24 MB.');
  let backup;
  try { backup = JSON.parse(raw.toString('utf8')); } catch { throw new Error('Die Datei enthält kein gültiges JSON-Backup.'); }
  if (backup?.format !== 'BWW_DISCORD_SERVER_BACKUP' || backup.version !== BACKUP_VERSION) {
    throw new Error('Unbekanntes Backup-Format oder nicht unterstützte Backup-Version.');
  }
  if (!Array.isArray(backup.roles) || !Array.isArray(backup.channels)) throw new Error('Das Backup ist unvollständig (Rollen/Kanäle fehlen).');

  const counts = { roles: 0, channels: 0, emojis: 0, stickers: 0, skipped: 0, warnings: [] };
  const roleMap = new Map([[backup.sourceGuild?.id, guild.id]]);
  const channelMap = new Map();
  const roleByName = new Map(guild.roles.cache.map(role => [role.name.toLowerCase(), role]));

  for (const saved of backup.roles) {
    let role = roleByName.get(String(saved.name).toLowerCase());
    if (!role) {
      try {
        role = await guild.roles.create({
          name: String(saved.name).slice(0, 100),
          color: Number(saved.color) || 0,
          hoist: Boolean(saved.hoist),
          mentionable: Boolean(saved.mentionable),
          permissions: permissionValue(saved.permissions),
          reason: 'BWW-Server-Backup wiederherstellen'
        });
        counts.roles++;
        roleByName.set(role.name.toLowerCase(), role);
      } catch (error) {
        counts.warnings.push('Rolle "' + saved.name + '": ' + error.message);
        continue;
      }
    } else {
      counts.skipped++;
    }
    roleMap.set(saved.id, role.id);
  }

  const savedChannels = [...backup.channels];
  const categoryMap = new Map();
  const existingChannels = [...guild.channels.cache.values()];
  const findExisting = (saved, parentId) => existingChannels.find(channel =>
    channel.name === saved.name && channel.type === saved.type &&
    (saved.type === ChannelType.GuildCategory || (channel.parentId || null) === (parentId || null))
  );

  const categories = savedChannels.filter(channel => channel.type === ChannelType.GuildCategory);
  for (const saved of categories) {
    let channel = findExisting(saved, null);
    if (!channel) {
      try {
        channel = await guild.channels.create({
          name: String(saved.name).slice(0, 100),
          type: ChannelType.GuildCategory,
          reason: 'BWW-Server-Backup wiederherstellen'
        });
        counts.channels++;
      } catch (error) {
        counts.warnings.push('Kategorie "' + saved.name + '": ' + error.message);
        continue;
      }
    } else counts.skipped++;
    channelMap.set(saved.id, channel.id);
    categoryMap.set(saved.id, channel.id);
  }

  const supportedTypes = new Set([
    ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildAnnouncement,
    ChannelType.GuildStageVoice, ChannelType.GuildForum, ChannelType.GuildMedia
  ]);
  for (const saved of savedChannels.filter(channel => channel.type !== ChannelType.GuildCategory)) {
    if (!supportedTypes.has(saved.type)) { counts.skipped++; continue; }
    const parentId = saved.parentId ? categoryMap.get(saved.parentId) || null : null;
    const existing = findExisting(saved, parentId);
    if (existing) {
      channelMap.set(saved.id, existing.id);
      counts.skipped++;
      continue;
    }

    const permissionOverwrites = [];
    for (const overwrite of saved.permissionOverwrites || []) {
      let targetId = null;
      if (overwrite.id === backup.sourceGuild?.id) targetId = guild.id;
      else if (roleMap.has(overwrite.id)) targetId = roleMap.get(overwrite.id);
      if (!targetId) continue;
      permissionOverwrites.push({
        id: targetId,
        type: overwrite.type,
        allow: permissionValue(overwrite.allow),
        deny: permissionValue(overwrite.deny)
      });
    }

    const options = {
      name: String(saved.name).slice(0, 100),
      type: saved.type,
      parent: parentId || undefined,
      permissionOverwrites,
      reason: 'BWW-Server-Backup wiederherstellen'
    };
    if (saved.topic != null && [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(saved.type)) options.topic = String(saved.topic).slice(0, 1024);
    if ([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(saved.type)) {
      options.nsfw = Boolean(saved.nsfw);
      options.rateLimitPerUser = Math.max(0, Number(saved.rateLimitPerUser) || 0);
    }
    if ([ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(saved.type)) {
      options.bitrate = saved.bitrate || undefined;
      options.userLimit = saved.userLimit || undefined;
      options.rtcRegion = saved.rtcRegion || undefined;
    }
    try {
      const channel = await guild.channels.create(options);
      channelMap.set(saved.id, channel.id);
      counts.channels++;
    } catch (error) {
      counts.warnings.push('Kanal "' + saved.name + '": ' + error.message);
    }
  }

  for (const saved of backup.emojis || []) {
    if (!saved.url || guild.emojis.cache.some(emoji => emoji.name === saved.name)) { counts.skipped++; continue; }
    try {
      const bytes = await downloadAsset(saved.url);
      const roles = (saved.roles || []).map(id => roleMap.get(id)).filter(Boolean);
      await guild.emojis.create({ attachment: bytes, name: String(saved.name).slice(0, 32), roles, reason: 'BWW-Server-Backup wiederherstellen' });
      counts.emojis++;
    } catch (error) {
      counts.warnings.push('Emoji "' + saved.name + '": ' + error.message);
    }
  }

  for (const saved of backup.stickers || []) {
    if (!saved.url || guild.stickers.cache.some(sticker => sticker.name === saved.name)) { counts.skipped++; continue; }
    try {
      const bytes = await downloadAsset(saved.url);
      await guild.stickers.create({
        file: bytes,
        name: String(saved.name).slice(0, 30),
        description: String(saved.description || '').slice(0, 100),
        tags: String(saved.tags || saved.name).slice(0, 30),
        reason: 'BWW-Server-Backup wiederherstellen'
      });
      counts.stickers++;
    } catch (error) {
      counts.warnings.push('Sticker "' + saved.name + '": ' + error.message);
    }
  }

  if (backup.guildSettings && typeof backup.guildSettings === 'object') {
    const allowed = {};
    for (const key of ['verificationLevel', 'defaultMessageNotifications', 'explicitContentFilter', 'afkTimeout', 'preferredLocale', 'description']) {
      if (backup.guildSettings[key] !== undefined && backup.guildSettings[key] !== null) allowed[key] = backup.guildSettings[key];
    }
    if (Object.keys(allowed).length) {
      try { await guild.edit(allowed, 'BWW-Server-Backup wiederherstellen'); }
      catch (error) { counts.warnings.push('Servereinstellungen: ' + error.message); }
    }
  }

  if (backup.bwwSettings && typeof backup.bwwSettings === 'object') {
    const remapped = mapSettingsReferences(backup.bwwSettings, channelMap, roleMap);
    if (remapped.permissions && typeof remapped.permissions === 'object') {
      for (const [commandName, roleIds] of Object.entries(remapped.permissions)) {
        if (Array.isArray(roleIds)) remapped.permissions[commandName] = roleIds.map(id => roleMap.get(id) || id);
      }
    }
    try {
      const { saveGuildSettings } = require('./database');
      await saveGuildSettings(guild.id, remapped, 'server-backup-restore');
    } catch (error) {
      counts.warnings.push('BWW-Bot-Einstellungen konnten nicht gespeichert werden: ' + error.message);
    }
  }

  return counts;
}

module.exports = { createServerBackup, restoreServerBackup, MAX_BACKUP_BYTES };
