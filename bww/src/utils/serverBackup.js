const { ChannelType } = require('discord.js');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const BACKUP_VERSION = 2;
const MAX_BACKUP_BYTES = 24 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

function permissionValue(value) {
  try { return BigInt(value || 0).toString(); } catch { return '0'; }
}

function safeAssetExtension(contentType = '') {
  const match = String(contentType).toLowerCase().match(/image\/(png|jpeg|jpg|webp|gif|avif)/);
  return match ? (match[1] === 'jpeg' ? 'jpg' : match[1]) : 'png';
}

async function assetSnapshot(url) {
  if (!url) return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (!bytes.length || bytes.length > 10 * 1024 * 1024) return null;
    return { data: bytes.toString('base64'), extension: safeAssetExtension(response.headers.get('content-type')) };
  } catch {
    return null;
  }
}

function overwriteSnapshot(channel) {
  return channel.permissionOverwrites?.cache?.map(overwrite => ({
    id: overwrite.id,
    type: overwrite.type,
    allow: permissionValue(overwrite.allow.bitfield),
    deny: permissionValue(overwrite.deny.bitfield)
  })) || [];
}

function channelSnapshot(channel) {
  const saved = {
    id: channel.id,
    name: channel.name,
    type: channel.type,
    parentId: channel.parentId || null,
    position: channel.position,
    permissionOverwrites: overwriteSnapshot(channel)
  };
  for (const key of [
    'topic', 'nsfw', 'rateLimitPerUser', 'bitrate', 'userLimit', 'rtcRegion',
    'videoQualityMode', 'defaultAutoArchiveDuration', 'defaultThreadRateLimitPerUser',
    'defaultSortOrder', 'defaultForumLayout'
  ]) {
    if (channel[key] !== undefined) saved[key] = channel[key];
  }
  if (channel.availableTags) {
    saved.availableTags = channel.availableTags.map(tag => ({
      name: tag.name, moderated: Boolean(tag.moderated), emojiId: tag.emojiId || null, emojiName: tag.emojiName || null
    }));
  }
  if (channel.defaultReactionEmoji) {
    saved.defaultReactionEmoji = {
      emojiId: channel.defaultReactionEmoji.emojiId || null,
      emojiName: channel.defaultReactionEmoji.emojiName || null
    };
  }
  if (channel.type === ChannelType.GuildMedia && channel.topic !== undefined) saved.topic = channel.topic;
  return saved;
}

const MAX_MESSAGES_TOTAL = 5000;
const MAX_MESSAGES_PER_CHANNEL = 500;
const MAX_MESSAGE_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGE_ATTACHMENT_TOTAL = 12 * 1024 * 1024;

async function snapshotChannelMessages(channels) {
  const output = [];
  const warnings = [];
  let totalMessages = 0;
  let attachmentBytes = 0;
  let savedAttachments = 0;
  for (const channel of channels) {
    if (totalMessages >= MAX_MESSAGES_TOTAL) {
      warnings.push('Gesamtlimit von ' + MAX_MESSAGES_TOTAL + ' Nachrichten erreicht; weitere Kanäle wurden ausgelassen.');
      break;
    }
    if (!channel?.messages?.fetch || !channel.viewable) continue;
    const channelArchive = { channelId: channel.id, channelName: channel.name, messages: [] };
    let before;
    try {
      while (channelArchive.messages.length < MAX_MESSAGES_PER_CHANNEL && totalMessages < MAX_MESSAGES_TOTAL) {
        const batch = await channel.messages.fetch({ limit: Math.min(100, MAX_MESSAGES_PER_CHANNEL - channelArchive.messages.length, MAX_MESSAGES_TOTAL - totalMessages), ...(before ? { before } : {}) });
        if (!batch.size) break;
        const ordered = [...batch.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        for (const message of ordered) {
          const attachments = [];
          for (const attachment of message.attachments.values()) {
            const saved = {
              name: String(attachment.name || 'attachment').replace(/[\/\\\0]/g, '_').slice(0, 100),
              contentType: attachment.contentType || null,
              size: attachment.size || 0,
              description: attachment.description || null,
              data: null
            };
            if (attachment.size > MAX_MESSAGE_ATTACHMENT_BYTES || attachmentBytes + attachment.size > MAX_MESSAGE_ATTACHMENT_TOTAL) {
              saved.skipped = 'Anhang-Limit überschritten';
              attachments.push(saved);
              continue;
            }
            try {
              const response = await fetch(attachment.url, { signal: AbortSignal.timeout(10000) });
              if (!response.ok) throw new Error('HTTP ' + response.status);
              const bytes = Buffer.from(await response.arrayBuffer());
              if (!bytes.length || bytes.length > MAX_MESSAGE_ATTACHMENT_BYTES || attachmentBytes + bytes.length > MAX_MESSAGE_ATTACHMENT_TOTAL) {
                saved.skipped = 'Anhang zu groß oder Gesamtlimit überschritten';
              } else {
                saved.data = bytes.toString('base64');
                attachmentBytes += bytes.length;
                savedAttachments++;
              }
            } catch (error) {
              saved.skipped = 'Download fehlgeschlagen: ' + String(error.message || error).slice(0, 100);
            }
            attachments.push(saved);
          }
          channelArchive.messages.push({
            id: message.id,
            author: {
              id: message.author?.id || null,
              username: message.author?.username || 'Unbekannt',
              displayName: message.member?.displayName || message.author?.globalName || message.author?.username || 'Unbekannt',
              bot: Boolean(message.author?.bot)
            },
            content: message.content || '',
            createdAt: message.createdAt?.toISOString?.() || null,
            editedAt: message.editedAt?.toISOString?.() || null,
            pinned: Boolean(message.pinned),
            embeds: message.embeds.slice(0, 10).map(embed => embed.toJSON()),
            attachments,
            reactions: message.reactions.cache.map(reaction => ({
              id: reaction.emoji.id || null,
              name: reaction.emoji.name || null,
              animated: Boolean(reaction.emoji.animated)
            }))
          });
          totalMessages++;
        }
        before = batch.last()?.id;
        if (batch.size < 1 || !before) break;
      }
    } catch (error) {
      warnings.push('Nachrichten in #' + channel.name + ' konnten nicht vollständig gelesen werden: ' + String(error.message || error).slice(0, 180));
    }
    channelArchive.messages.sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
    if (channelArchive.messages.length) output.push(channelArchive);
    if (channelArchive.messages.length >= MAX_MESSAGES_PER_CHANNEL) {
      warnings.push('Limit von ' + MAX_MESSAGES_PER_CHANNEL + ' Nachrichten in #' + channel.name + ' erreicht.');
    }
  }
  return { channels: output, totalMessages, savedAttachments, attachmentBytes, warnings };
}

async function createServerBackup(guild, settings, { includeMessages = false } = {}) {
  await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.emojis.fetch(), guild.stickers.fetch()]);
  const roles = [];
  for (const role of guild.roles.cache
    .filter(item => item.id !== guild.id && !item.managed)
    .sort((a, b) => a.position - b.position)) {
    roles.push({
      id: role.id, name: role.name, color: role.color, hoist: role.hoist,
      mentionable: role.mentionable, permissions: role.permissions.bitfield.toString(),
      position: role.position, unicodeEmoji: role.unicodeEmoji || null,
      icon: await assetSnapshot(role.iconURL({ size: 256 }))
    });
  }

  const channels = [...guild.channels.cache.values()]
    .filter(channel => channel.type !== ChannelType.DM)
    .map(channelSnapshot)
    .sort((a, b) => a.position - b.position);

  const messageArchive = includeMessages
    ? await snapshotChannelMessages([...guild.channels.cache.values()].filter(channel =>
      [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)
    ).sort((a, b) => a.position - b.position))
    : { channels: [], totalMessages: 0, savedAttachments: 0, attachmentBytes: 0, warnings: [] };

  const emojis = [];
  for (const emoji of guild.emojis.cache.values()) {
    emojis.push({
      name: emoji.name, roles: [...emoji.roles.cache.keys()],
      asset: await assetSnapshot(emoji.imageURL({ extension: 'png', size: 256 }))
    });
  }
  const stickers = [];
  for (const sticker of guild.stickers.cache.values()) {
    stickers.push({
      name: sticker.name, description: sticker.description || '',
      tags: sticker.tags || sticker.name, format: sticker.format,
      asset: await assetSnapshot(sticker.url)
    });
  }

  const backup = {
    format: 'BWW_DISCORD_SERVER_BACKUP',
    version: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    sourceGuild: {
      id: guild.id, name: guild.name,
      icon: await assetSnapshot(guild.iconURL({ size: 512 })),
      banner: await assetSnapshot(guild.bannerURL({ size: 1024 })),
      splash: await assetSnapshot(guild.splashURL({ size: 1024 }))
    },
    guildSettings: {
      description: guild.description || null,
      verificationLevel: guild.verificationLevel,
      defaultMessageNotifications: guild.defaultMessageNotifications,
      explicitContentFilter: guild.explicitContentFilter,
      afkTimeout: guild.afkTimeout,
      afkChannelId: guild.afkChannelId || null,
      systemChannelId: guild.systemChannelId || null,
      rulesChannelId: guild.rulesChannelId || null,
      publicUpdatesChannelId: guild.publicUpdatesChannelId || null,
      preferredLocale: guild.preferredLocale,
      premiumProgressBarEnabled: guild.premiumProgressBarEnabled
    },
    roles, channels, emojis, stickers,
    messageArchive,
    bwwSettings: settings
  };

  const json = Buffer.from(JSON.stringify(backup), 'utf8');
  const compressed = await gzip(json, { level: 9, memLevel: 9 });
  if (compressed.length > MAX_BACKUP_BYTES) {
    throw new Error('Das komprimierte Backup ist größer als 24 MB. Teile den Export auf oder reduziere sehr große Servergrafiken.');
  }
  return { buffer: compressed, messageStats: messageArchive };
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

function assetBuffer(asset) {
  if (!asset?.data) return undefined;
  const bytes = Buffer.from(asset.data, 'base64');
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) return undefined;
  return bytes;
}

async function mapPermissionOverwrites(overwrites, sourceGuildId, guild, roleMap) {
  const mapped = [];
  for (const overwrite of overwrites || []) {
    let targetId = null;
    if (overwrite.id === sourceGuildId) targetId = guild.id;
    else if (roleMap.has(overwrite.id)) targetId = roleMap.get(overwrite.id);
    else if (overwrite.type === 1) {
      const member = await guild.members.fetch(overwrite.id).catch(() => null);
      if (member) targetId = member.id;
    }
    if (!targetId) continue;
    mapped.push({
      id: targetId,
      type: overwrite.type,
      allow: permissionValue(overwrite.allow),
      deny: permissionValue(overwrite.deny)
    });
  }
  return mapped;
}

async function restoreServerBackup(guild, attachmentUrl, { mode = 'merge', preserveChannelId = null, restoreMessages = true } = {}) {
  if (!['merge', 'exact'].includes(mode)) throw new Error('Unbekannter Wiederherstellungsmodus.');
  await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.emojis.fetch(), guild.stickers.fetch()]);
  const response = await fetch(attachmentUrl);
  if (!response.ok) throw new Error('Die Backup-Datei konnte nicht heruntergeladen werden.');
  const raw = Buffer.from(await response.arrayBuffer());
  if (raw.length > MAX_BACKUP_BYTES) throw new Error('Die Backup-Datei ist größer als 24 MB.');
  let json;
  try {
    json = raw[0] === 0x1f && raw[1] === 0x8b ? await gunzip(raw, { maxOutputLength: MAX_UNCOMPRESSED_BYTES }) : raw;
  } catch {
    throw new Error('Das Backup ist beschädigt oder überschreitet die erlaubte entpackte Größe.');
  }
  if (json.length > MAX_UNCOMPRESSED_BYTES) throw new Error('Das entpackte Backup ist größer als 100 MB.');
  let backup;
  try { backup = JSON.parse(json.toString('utf8')); } catch { throw new Error('Die Datei enthält kein gültiges Backup-JSON.'); }
  if (backup?.format !== 'BWW_DISCORD_SERVER_BACKUP' || ![1, BACKUP_VERSION].includes(backup.version)) {
    throw new Error('Unbekanntes Backup-Format oder nicht unterstützte Backup-Version.');
  }
  if (!Array.isArray(backup.roles) || !Array.isArray(backup.channels)) throw new Error('Das Backup ist unvollständig (Rollen/Kanäle fehlen).');

  const counts = { roles: 0, channels: 0, emojis: 0, stickers: 0, updated: 0, skipped: 0, deletedRoles: 0, deletedChannels: 0, messagesRestored: 0, messagesSkipped: 0, warnings: [] };
  let structureComplete = true;
  const roleMap = new Map([[backup.sourceGuild?.id, guild.id]]);
  const channelMap = new Map();
  const roleByName = [...guild.roles.cache.values()].filter(role => !role.managed && role.id !== guild.id);
  const usedRoleIds = new Set();

  for (const saved of backup.roles) {
    let role = guild.id === backup.sourceGuild?.id ? guild.roles.cache.get(saved.id) : null;
    if (!role || usedRoleIds.has(role.id)) role = roleByName.find(item => !usedRoleIds.has(item.id) && item.name.toLowerCase() === String(saved.name).toLowerCase()) || null;
    const roleOptions = {
      name: String(saved.name).slice(0, 100),
      color: Number(saved.color) || 0,
      hoist: Boolean(saved.hoist),
      mentionable: Boolean(saved.mentionable),
      permissions: permissionValue(saved.permissions),
      reason: 'BWW-Server-Backup wiederherstellen'
    };

    try {
      if (!role) {
        role = await guild.roles.create(roleOptions);
        counts.roles++;
        roleByName.push(role);
      } else if (role.editable) {
        await role.edit(roleOptions);
        counts.updated++;
      } else {
        counts.skipped++;
        structureComplete = false;
      }
      roleMap.set(saved.id, role.id);
      usedRoleIds.add(role.id);
      if (role.editable && saved.unicodeEmoji) {
        try { await role.edit({ unicodeEmoji: saved.unicodeEmoji, reason: 'BWW-Server-Backup: Rollenemoji wiederherstellen' }); }
        catch (error) { counts.warnings.push('Rollenemoji "' + saved.name + '": ' + error.message); }
      }
      const icon = assetBuffer(saved.icon);
      if (icon && role.editable) {
        try { await role.edit({ icon, reason: 'BWW-Server-Backup: Rollenicon wiederherstellen' }); }
        catch (error) { counts.warnings.push('Rollenicon "' + saved.name + '": ' + error.message); }
      }
    } catch (error) {
      structureComplete = false;
      counts.warnings.push('Rolle "' + saved.name + '": ' + error.message);
    }
  }

  const savedChannels = [...backup.channels].sort((a, b) => a.position - b.position);
  const categoryMap = new Map();
  const existingChannels = [...guild.channels.cache.values()];
  const usedChannelIds = new Set();
  const findExisting = (saved, parentId) => existingChannels.find(channel => !usedChannelIds.has(channel.id) &&
    channel.name === saved.name && channel.type === saved.type &&
    (saved.type === ChannelType.GuildCategory || (channel.parentId || null) === (parentId || null))
  );

  for (const saved of savedChannels.filter(channel => channel.type === ChannelType.GuildCategory)) {
    let channel = findExisting(saved, null);
    const permissionOverwrites = await mapPermissionOverwrites(saved.permissionOverwrites, backup.sourceGuild?.id, guild, roleMap);
    try {
      if (!channel) {
        channel = await guild.channels.create({
          name: String(saved.name).slice(0, 100), type: ChannelType.GuildCategory,
          permissionOverwrites,
          reason: 'BWW-Server-Backup wiederherstellen'
        });
        counts.channels++;
      } else {
        await channel.edit({ name: String(saved.name).slice(0, 100), permissionOverwrites, reason: 'BWW-Server-Backup wiederherstellen' });
        counts.updated++;
      }
      channelMap.set(saved.id, channel.id);
      categoryMap.set(saved.id, channel.id);
      usedChannelIds.add(channel.id);
    } catch (error) {
      structureComplete = false;
      counts.warnings.push('Kategorie "' + saved.name + '": ' + error.message);
    }
  }

  const supportedTypes = new Set([
    ChannelType.GuildText, ChannelType.GuildVoice, ChannelType.GuildAnnouncement,
    ChannelType.GuildStageVoice, ChannelType.GuildForum, ChannelType.GuildMedia
  ]);
  for (const saved of savedChannels.filter(channel => channel.type !== ChannelType.GuildCategory)) {
    if (!supportedTypes.has(saved.type)) { counts.skipped++; structureComplete = false; continue; }
    const parentId = saved.parentId ? categoryMap.get(saved.parentId) || null : null;
    let channel = findExisting(saved, parentId);
    const permissionOverwrites = await mapPermissionOverwrites(saved.permissionOverwrites, backup.sourceGuild?.id, guild, roleMap);

    const options = {
      name: String(saved.name).slice(0, 100),
      type: saved.type,
      parent: parentId || undefined,
      permissionOverwrites,
      reason: 'BWW-Server-Backup wiederherstellen'
    };
    if (saved.topic != null && [ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(saved.type)) options.topic = String(saved.topic).slice(0, 1024);
    if ([ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildMedia].includes(saved.type)) {
      options.nsfw = Boolean(saved.nsfw);
      options.rateLimitPerUser = Math.max(0, Number(saved.rateLimitPerUser) || 0);
    }
    for (const key of ['bitrate', 'userLimit', 'rtcRegion', 'videoQualityMode', 'defaultAutoArchiveDuration', 'defaultThreadRateLimitPerUser', 'defaultSortOrder', 'defaultForumLayout']) {
      if (saved[key] !== undefined && saved[key] !== null) options[key] = saved[key];
    }
    if (Array.isArray(saved.availableTags)) options.availableTags = saved.availableTags;
    if (saved.defaultReactionEmoji) options.defaultReactionEmoji = saved.defaultReactionEmoji;

    try {
      if (!channel) {
        channel = await guild.channels.create(options);
        counts.channels++;
      } else {
        await channel.edit(options);
        counts.updated++;
      }
      channelMap.set(saved.id, channel.id);
      usedChannelIds.add(channel.id);
    } catch (error) {
      structureComplete = false;
      counts.warnings.push('Kanal "' + saved.name + '": ' + error.message);
    }
  }

  // Exact mode removes only unmatched structural elements, and only after every backup role/channel was restored.
  if (mode === 'exact' && structureComplete) {
    for (const channel of [...guild.channels.cache.values()]) {
      if (usedChannelIds.has(channel.id) || channel.id === preserveChannelId) continue;
      try {
        await channel.delete('BWW-Server-Backup: nicht im exakten Backup enthalten');
        counts.deletedChannels++;
      } catch (error) {
        counts.warnings.push('Zusätzlicher Kanal "' + channel.name + '" konnte nicht gelöscht werden: ' + error.message);
      }
    }
    for (const role of [...guild.roles.cache.values()]) {
      if (role.id === guild.id || role.managed || usedRoleIds.has(role.id)) continue;
      try {
        if (!role.editable) throw new Error('Rolle liegt über der Bot-Rolle oder ist nicht verwaltbar.');
        await role.delete('BWW-Server-Backup: nicht im exakten Backup enthalten');
        counts.deletedRoles++;
      } catch (error) {
        counts.warnings.push('Zusätzliche Rolle "' + role.name + '" konnte nicht gelöscht werden: ' + error.message);
      }
    }
  } else if (mode === 'exact') {
    counts.warnings.push('Exakte Bereinigung wurde aus Sicherheitsgründen übersprungen, weil mindestens eine Backup-Rolle oder ein Backup-Kanal nicht vollständig wiederhergestellt werden konnte.');
  }

  // Reapply exact role and channel positions after all entities have been created/matched.
  const rolePositions = backup.roles
    .filter(saved => roleMap.has(saved.id))
    .map(saved => ({ role: roleMap.get(saved.id), position: saved.position }));
  if (rolePositions.length) {
    try { await guild.roles.setPositions(rolePositions); }
    catch (error) { counts.warnings.push('Rollenreihenfolge: ' + error.message); }
  }
  const channelPositions = savedChannels
    .filter(saved => channelMap.has(saved.id))
    .map(saved => ({ channel: channelMap.get(saved.id), position: saved.position }));
  if (channelPositions.length) {
    try { await guild.channels.setPositions(channelPositions); }
    catch (error) { counts.warnings.push('Kanalreihenfolge: ' + error.message); }
  }

  if (restoreMessages && Array.isArray(backup.messageArchive?.channels)) {
    await Promise.all(backup.messageArchive.channels.map(async savedChannel => {
      const targetId = channelMap.get(savedChannel.channelId) || (backup.sourceGuild?.id === guild.id ? savedChannel.channelId : null);
      const target = targetId ? await guild.channels.fetch(targetId).catch(() => null) : null;
      if (!target?.send) {
        counts.messagesSkipped += savedChannel.messages?.length || 0;
        counts.warnings.push('Nachrichtenkanal "' + (savedChannel.channelName || savedChannel.channelId) + '" wurde nicht gefunden oder ist nicht beschreibbar.');
        return;
      }
      for (const savedMessage of savedChannel.messages || []) {
        try {
          const files = [];
          for (const attachment of savedMessage.attachments || []) {
            if (!attachment.data) {
              if (attachment.skipped) counts.messagesSkipped++;
              continue;
            }
            const bytes = Buffer.from(attachment.data, 'base64');
            if (!bytes.length || bytes.length > MAX_MESSAGE_ATTACHMENT_BYTES) {
              counts.messagesSkipped++;
              continue;
            }
            files.push({ attachment: bytes, name: String(attachment.name || 'attachment').slice(0, 100), description: attachment.description || undefined });
          }
          const authorName = String(savedMessage.author?.displayName || savedMessage.author?.username || 'Unbekannt').replace(/@/g, '@\u200b').slice(0, 80);
          const timestamp = savedMessage.createdAt ? new Date(savedMessage.createdAt).toISOString() : 'Zeitstempel unbekannt';
          const archiveEmbed = {
            color: 0x5865F2,
            author: { name: 'Archivierte Nachricht von ' + authorName },
            footer: { text: 'Originalzeit: ' + timestamp + (savedMessage.author?.id ? ' · Benutzer-ID: ' + savedMessage.author.id : '') }
          };
          const embeds = [archiveEmbed, ...(savedMessage.embeds || []).slice(0, 9)];
          const created = await target.send({
            content: savedMessage.content || undefined,
            embeds,
            files: files.slice(0, 10),
            allowedMentions: { parse: [] }
          });
          for (const reaction of (savedMessage.reactions || []).slice(0, 20)) {
            const emoji = reaction.id ? (reaction.animated ? '<a:' + reaction.name + ':' + reaction.id + '>' : '<:' + reaction.name + ':' + reaction.id + '>') : reaction.name;
            if (emoji) await created.react(emoji).catch(() => {});
          }
          if (savedMessage.pinned) await created.pin().catch(() => {});
          counts.messagesRestored++;
        } catch (error) {
          counts.messagesSkipped++;
          if (counts.warnings.length < 50) counts.warnings.push('Nachricht aus #' + (savedChannel.channelName || savedChannel.channelId) + ' konnte nicht wiederhergestellt werden: ' + String(error.message || error).slice(0, 160));
        }
      }
    }));
  } else if (restoreMessages && backup.messageArchive?.channels?.length) {
    counts.warnings.push('Nachrichtenarchiv ist im Backup nicht vorhanden oder beschädigt.');
  }

  for (const saved of backup.emojis || []) {
    if (!saved.asset?.data || guild.emojis.cache.some(emoji => emoji.name === saved.name)) { counts.skipped++; continue; }
    try {
      const bytes = assetBuffer(saved.asset);
      if (!bytes) throw new Error('Emoji-Datei fehlt oder ist zu groß.');
      const roles = (saved.roles || []).map(id => roleMap.get(id)).filter(Boolean);
      await guild.emojis.create({ attachment: bytes, name: String(saved.name).slice(0, 32), roles, reason: 'BWW-Server-Backup wiederherstellen' });
      counts.emojis++;
    } catch (error) {
      counts.warnings.push('Emoji "' + saved.name + '": ' + error.message);
    }
  }

  for (const saved of backup.stickers || []) {
    if (!saved.asset?.data || guild.stickers.cache.some(sticker => sticker.name === saved.name)) { counts.skipped++; continue; }
    try {
      const bytes = assetBuffer(saved.asset);
      if (!bytes) throw new Error('Sticker-Datei fehlt oder ist zu groß.');
      await guild.stickers.create({
        file: bytes, name: String(saved.name).slice(0, 30),
        description: String(saved.description || '').slice(0, 100),
        tags: String(saved.tags || saved.name).slice(0, 30),
        reason: 'BWW-Server-Backup wiederherstellen'
      });
      counts.stickers++;
    } catch (error) {
      counts.warnings.push('Sticker "' + saved.name + '": ' + error.message);
    }
  }

  const settings = backup.guildSettings || {};
  const guildEdit = {};
  for (const key of ['verificationLevel', 'defaultMessageNotifications', 'explicitContentFilter', 'afkTimeout', 'preferredLocale', 'description', 'premiumProgressBarEnabled']) {
    if (settings[key] !== undefined && settings[key] !== null) guildEdit[key] = settings[key];
  }
  for (const [savedKey, targetKey] of [
    ['afkChannelId', 'afkChannel'], ['systemChannelId', 'systemChannel'],
    ['rulesChannelId', 'rulesChannel'], ['publicUpdatesChannelId', 'publicUpdatesChannel']
  ]) {
    if (settings[savedKey]) guildEdit[targetKey] = channelMap.get(settings[savedKey]) || null;
  }
  if (backup.sourceGuild?.name) guildEdit.name = String(backup.sourceGuild.name).slice(0, 100);
  try {
    if (Object.keys(guildEdit).length) await guild.edit(guildEdit, 'BWW-Server-Backup wiederherstellen');
  } catch (error) {
    counts.warnings.push('Servereinstellungen: ' + error.message);
  }
  const guildIcon = assetBuffer(backup.sourceGuild?.icon);
  const guildBanner = assetBuffer(backup.sourceGuild?.banner);
  const guildSplash = assetBuffer(backup.sourceGuild?.splash);
  for (const [label, value] of [['Servericon', guildIcon], ['Serverbanner', guildBanner], ['Server-Splash', guildSplash]]) {
    if (!value) continue;
    const key = label === 'Servericon' ? 'icon' : label === 'Serverbanner' ? 'banner' : 'splash';
    try { await guild.edit({ [key]: value }, 'BWW-Server-Backup: ' + label + ' wiederherstellen'); }
    catch (error) { counts.warnings.push(label + ': ' + error.message); }
  }

  if (backup.bwwSettings && typeof backup.bwwSettings === 'object') {
    const remapped = mapSettingsReferences(backup.bwwSettings, channelMap, roleMap);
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
