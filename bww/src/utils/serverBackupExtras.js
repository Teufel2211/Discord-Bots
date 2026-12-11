const { ChannelType, PermissionFlagsBits, AttachmentBuilder } = require('discord.js');

const MAX_MESSAGES_PER_CHANNEL = 2000;
const MAX_MESSAGES_TOTAL = 15000;
const MAX_ATTACHMENT_BYTES = 2 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 12 * 1024 * 1024;

function cleanJson(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch { return null; }
}

async function captureMessages(guild, limitPerChannel = 1000, onProgress = null) {
  const channels = [];
  let totalMessages = 0;
  let attachmentBytes = 0;
  const warnings = [];
  const candidateMap = new Map([...guild.channels.cache.values()]
    .filter(channel => channel.isTextBased?.() && channel.messages && channel.type !== ChannelType.GuildVoice)
    .map(channel => [channel.id, channel]));
  for (const parent of guild.channels.cache.values()) {
    if (!parent.threads?.fetchActive) continue;
    try {
      const active = await parent.threads.fetchActive();
      for (const thread of active.threads.values()) candidateMap.set(thread.id, thread);
    } catch (error) { warnings.push('Aktive Threads in #' + parent.name + ' konnten nicht gelesen werden: ' + error.message); }
    try {
      const archived = await parent.threads.fetchArchived({ type: 'public', limit: 100 });
      for (const thread of archived.threads.values()) candidateMap.set(thread.id, thread);
    } catch {}
  }
  const candidates = [...candidateMap.values()].filter(channel => channel.messages && channel.isTextBased?.());
  try { await onProgress?.('Nachrichtenarchiv: ' + candidates.length + ' Textkanäle und Threads werden geprüft …'); } catch {}

  for (const channel of candidates) {
    if (totalMessages >= MAX_MESSAGES_TOTAL) {
      warnings.push('Nachrichtenlimit von ' + MAX_MESSAGES_TOTAL + ' erreicht; weitere Kanäle wurden nicht archiviert.');
      break;
    }
    const saved = [];
    let before;
    const maxForChannel = Math.min(MAX_MESSAGES_PER_CHANNEL, Math.max(1, Number(limitPerChannel) || 1000));
    try {
      while (saved.length < maxForChannel && totalMessages < MAX_MESSAGES_TOTAL) {
        const batch = await channel.messages.fetch({ limit: Math.min(100, maxForChannel - saved.length), ...(before ? { before } : {}) });
        try { await onProgress?.('Nachrichtenarchiv: #' + channel.name + ' · ' + (saved.length + batch.size) + '/' + maxForChannel + ' Nachrichten, insgesamt ' + totalMessages + ' …'); } catch {}
        if (!batch.size) break;
        const ordered = [...batch.values()].sort((a, b) => a.createdTimestamp - b.createdTimestamp);
        const batchSaved = [];
        for (const message of ordered) {
          const attachments = [];
          for (const file of message.attachments.values()) {
            const item = {
              id: file.id, name: file.name || 'datei', contentType: file.contentType || null,
              size: file.size, url: file.url, description: file.description || null,
              data: null
            };
            if (file.size <= MAX_ATTACHMENT_BYTES && attachmentBytes + file.size <= MAX_TOTAL_ATTACHMENT_BYTES) {
              try {
                const response = await fetch(file.url, { signal: AbortSignal.timeout(10_000) });
                const declaredLength = Number(response.headers.get('content-length') || 0);
                if (response.ok && (!declaredLength || declaredLength <= MAX_ATTACHMENT_BYTES)) {
                  const bytes = Buffer.from(await response.arrayBuffer());
                  if (bytes.length && bytes.length <= MAX_ATTACHMENT_BYTES && attachmentBytes + bytes.length <= MAX_TOTAL_ATTACHMENT_BYTES) {
                    item.data = bytes.toString('base64');
                    attachmentBytes += bytes.length;
                  }
                }
              } catch {}
            }
            attachments.push(item);
          }
          batchSaved.push({
            id: message.id,
            author: {
              id: message.author?.id || null,
              username: message.author?.username || 'Unbekannt',
              globalName: message.author?.globalName || null,
              bot: Boolean(message.author?.bot),
              displayName: message.member?.displayName || message.author?.globalName || message.author?.username || 'Unbekannt'
            },
            content: message.content || '',
            createdAt: message.createdAt?.toISOString?.() || null,
            editedAt: message.editedAt?.toISOString?.() || null,
            pinned: Boolean(message.pinned),
            type: message.type,
            embeds: message.embeds.map(embed => cleanJson(embed.toJSON())),
            attachments,
            stickers: message.stickers?.map(sticker => ({ id: sticker.id, name: sticker.name })) || [],
            reactions: message.reactions?.cache?.map(reaction => ({
              emoji: reaction.emoji?.name || 'emoji',
              emojiId: reaction.emoji?.id || null,
              count: reaction.count,
              me: reaction.me
            })) || [],
            reference: message.reference ? {
              messageId: message.reference.messageId || null,
              channelId: message.reference.channelId || null
            } : null
          });
          totalMessages++;
          if (totalMessages >= MAX_MESSAGES_TOTAL) break;
        }
        saved.unshift(...batchSaved);
        before = batch.last()?.id;
        if (batch.size < Math.min(100, maxForChannel - saved.length + batch.size) || !before) break;
      }
      if (saved.length) channels.push({
        sourceChannelId: channel.id,
        name: channel.name,
        type: channel.type,
        topic: channel.topic || null,
        messages: saved
      });
    } catch (error) {
      warnings.push('Nachrichten aus #' + channel.name + ' konnten nicht vollständig gelesen werden: ' + error.message);
    }
  }
  return { channels, totalMessages, attachmentBytes, warnings };
}

async function captureMembers(guild, onProgress = null) {
  try { await onProgress?.('Mitgliederliste wird gesichert …'); } catch {}
  const warnings = [];
  try {
    const members = await guild.members.fetch();
    return {
      members: [...members.values()].map(member => ({
        id: member.id,
        username: member.user?.username || null,
        nickname: member.nickname || null,
        roleIds: [...member.roles.cache.keys()].filter(id => id !== guild.id),
        joinedAt: member.joinedAt?.toISOString?.() || null,
        timeoutUntil: member.communicationDisabledUntil?.toISOString?.() || null,
        pending: Boolean(member.pending)
      })),
      warnings
    };
  } catch (error) {
    return { members: [], warnings: ['Mitglieder konnten nicht vollständig gesichert werden: ' + error.message] };
  }
}

async function captureExtendedGuildData(guild, onProgress = null) {
  try { await onProgress?.('Einladungen, Events, Bans, AutoMod und Webhooks werden gesichert …'); } catch {}
  const extras = { invites: [], scheduledEvents: [], bans: [], webhooks: [], autoModerationRules: [] };
  const warnings = [];
  try {
    const invites = await guild.invites.fetch();
    extras.invites = [...invites.values()].map(invite => ({
      code: invite.code, channelId: invite.channelId, inviterId: invite.inviterId || null,
      inviterTag: invite.inviter?.tag || null, maxAge: invite.maxAge, maxUses: invite.maxUses,
      temporary: invite.temporary, uses: invite.uses, createdAt: invite.createdAt?.toISOString?.() || null
    }));
  } catch (error) { warnings.push('Einladungen konnten nicht gelesen werden: ' + error.message); }
  try {
    const events = await guild.scheduledEvents.fetch();
    extras.scheduledEvents = [...events.values()].map(event => ({
      name: event.name, description: event.description || null, entityType: event.entityType,
      privacyLevel: event.privacyLevel, channelId: event.channelId || null,
      entityMetadata: cleanJson(event.entityMetadata),
      scheduledStartAt: event.scheduledStartAt?.toISOString?.() || null,
      scheduledEndAt: event.scheduledEndAt?.toISOString?.() || null,
      status: event.status
    }));
  } catch (error) { warnings.push('Geplante Events konnten nicht gelesen werden: ' + error.message); }
  try {
    const bans = await guild.bans.fetch();
    extras.bans = [...bans.values()].map(ban => ({
      userId: ban.user.id, username: ban.user.username, reason: ban.reason || null
    }));
  } catch (error) { warnings.push('Ban-Liste konnte nicht gelesen werden: ' + error.message); }
  try {
    const rules = await guild.autoModerationRules.fetch();
    extras.autoModerationRules = [...rules.values()].map(rule => ({
      name: rule.name, eventType: rule.eventType, triggerType: rule.triggerType,
      triggerMetadata: cleanJson(rule.triggerMetadata), actions: cleanJson(rule.actions),
      enabled: rule.enabled, exemptRoles: [...rule.exemptRoles.keys()],
      exemptChannels: [...rule.exemptChannels.keys()]
    }));
  } catch (error) { warnings.push('AutoMod-Regeln konnten nicht gelesen werden: ' + error.message); }
  let webhookChannelIndex = 0;
  for (const channel of guild.channels.cache.values()) {
    if (!channel.fetchWebhooks) continue;
    webhookChannelIndex++;
    try { await onProgress?.('Webhooks werden geprüft: #' + channel.name + ' (' + webhookChannelIndex + ') …'); } catch {}
    try {
      const hooks = await channel.fetchWebhooks();
      for (const hook of hooks.values()) {
        let avatar = null;
        const avatarUrl = hook.avatarURL({ extension: 'png', size: 256 });
        if (avatarUrl) {
          try {
            const response = await fetch(avatarUrl, { signal: AbortSignal.timeout(10_000) });
            const declaredLength = Number(response.headers.get('content-length') || 0);
            if (response.ok && (!declaredLength || declaredLength <= 512 * 1024)) {
              const bytes = Buffer.from(await response.arrayBuffer());
              if (bytes.length && bytes.length <= 512 * 1024) avatar = bytes.toString('base64');
            }
          } catch {}
        }
        extras.webhooks.push({ name: hook.name || 'BWW-Webhook', channelId: channel.id, avatar, type: hook.type });
      }
    } catch (error) { warnings.push('Webhooks in #' + channel.name + ' konnten nicht gelesen werden: ' + error.message); }
  }
  return { extras, warnings };
}

async function createExtrasSnapshot(guild, options = {}) {
  const extras = {};
  const warnings = [];
  if (options.includeMessages !== false && options.messageContentEnabled === false) {
    warnings.push('Nachrichten wurden nicht exportiert: Der Message Content Intent ist nicht aktiviert. Setze BWW_MESSAGE_CONTENT_INTENT=true und aktiviere Message Content Intent zusätzlich im Discord Developer Portal.');
  } else if (options.includeMessages !== false) {
    const result = await captureMessages(guild, options.messageLimitPerChannel, options.onProgress);
    extras.messageArchive = result.channels;
    extras.messageCount = result.totalMessages;
    extras.attachmentBytes = result.attachmentBytes;
    warnings.push(...result.warnings);
  }
  if (options.includeMembers !== false) {
    const result = await captureMembers(guild, options.onProgress);
    extras.members = result.members;
    warnings.push(...result.warnings);
  }
  if (options.includeExtended !== false) {
    const result = await captureExtendedGuildData(guild, options.onProgress);
    Object.assign(extras, result.extras);
    warnings.push(...result.warnings);
  }
  extras.captureWarnings = warnings;
  return extras;
}

function safeName(value) {
  return String(value || 'channel').toLowerCase().replace(/[^a-z0-9-_]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'channel';
}

function splitBuffer(buffer, maxBytes = 7 * 1024 * 1024) {
  const parts = [];
  for (let offset = 0; offset < buffer.length; offset += maxBytes) {
    parts.push(buffer.subarray(offset, Math.min(buffer.length, offset + maxBytes)));
  }
  return parts;
}

async function restoreMessageArchive(guild, archive, counts) {
  if (!Array.isArray(archive) || !archive.length) return;
  const everyone = guild.roles.everyone;
  let category = guild.channels.cache.find(channel =>
    channel.type === ChannelType.GuildCategory && channel.name === 'Archivierte Verläufe'
  );
  if (!category) {
    category = await guild.channels.create({
      name: 'Archivierte Verläufe',
      type: ChannelType.GuildCategory,
      permissionOverwrites: [{ id: everyone.id, deny: [PermissionFlagsBits.ViewChannel] }],
      reason: 'BWW-Server-Backup: geschütztes Nachrichtenarchiv'
    });
  }
  await category.permissionOverwrites.set([{ id: everyone.id, deny: [PermissionFlagsBits.ViewChannel] }], 'Nachrichtenarchive nur für Administratoren sichtbar');
  for (const source of archive) {
    const channelName = 'archiv-' + safeName(source.name).slice(0, 55) + '-' + String(source.sourceChannelId || '').slice(-6);
    let channel = guild.channels.cache.find(item => item.parentId === category.id && item.name === channelName);
    if (!channel) {
      channel = await guild.channels.create({
        name: channelName.slice(0, 100),
        type: ChannelType.GuildText,
        parent: category.id,
        permissionOverwrites: [{ id: everyone.id, deny: [PermissionFlagsBits.ViewChannel] }],
        topic: ('Privates Nachrichtenarchiv von #' + source.name + '. Originalnachrichten werden als Exportdatei bereitgestellt.').slice(0, 1024),
        reason: 'BWW-Server-Backup: Nachrichtenarchiv'
      });
    }
    await channel.permissionOverwrites.set([{ id: everyone.id, deny: [PermissionFlagsBits.ViewChannel] }], 'Nachrichtenarchive nur für Administratoren sichtbar');
    const exportData = {
      format: 'BWW_MESSAGE_ARCHIVE',
      version: 1,
      sourceChannel: { id: source.sourceChannelId, name: source.name, type: source.type, topic: source.topic },
      messages: source.messages || []
    };
    const buffer = Buffer.from(JSON.stringify(exportData, null, 2), 'utf8');
    const parts = splitBuffer(buffer);
    const readableTranscript = (source.messages || []).map(message => {
      const author = message.author?.displayName || message.author?.username || 'Unbekannt';
      const header = '[' + (message.createdAt || 'Zeit unbekannt') + '] ' + author + ' (' + (message.author?.id || 'keine ID') + ')';
      const attachments = (message.attachments || []).map(file => 'Anhang: ' + (file.name || 'Datei') + ' (' + (file.size || 0) + ' Bytes)' + (file.data ? ' [Datei im JSON-Archiv eingebettet]' : ' ' + (file.url || ''))).join('\n');
      const embeds = (message.embeds || []).length ? 'Embeds: ' + JSON.stringify(message.embeds) : '';
      return [header, message.content || '[kein Textinhalt]', attachments, embeds].filter(Boolean).join('\n');
    }).join('\n\n');
    const textParts = splitBuffer(Buffer.from(readableTranscript || 'Keine Nachrichten im Export enthalten.', 'utf8'));
    for (let index = 0; index < textParts.length; index++) {
      const textSuffix = textParts.length > 1 ? '-' + String(index + 1).padStart(3, '0') : '';
      await channel.send({
        content: '📄 **Lesbares Nachrichtenprotokoll: #' + source.name + '** · Teil ' + (index + 1) + '/' + textParts.length,
        files: [new AttachmentBuilder(textParts[index], { name: safeName(source.name) + textSuffix + '.messages.txt' })]
      });
    }
    for (let index = 0; index < parts.length; index++) {
      const suffix = parts.length > 1 ? '-' + String(index + 1).padStart(3, '0') : '';
      await channel.send({
        content: '📦 **Nachrichtenarchiv: #' + source.name + '** · Teil ' + (index + 1) + '/' + parts.length +
          '\nOriginalautoren und Zeitstempel stehen in der JSON-Datei. Nachrichten werden nicht als echte Originalnachrichten wiederveröffentlicht.',
        files: [new AttachmentBuilder(parts[index], { name: safeName(source.name) + suffix + '.messages.json' })]
      });
    }
    counts.archivedMessages += (source.messages || []).length;
    counts.archiveChannels++;
  }
}

async function restoreExtras(guild, extras, roleMap, channelMap) {
  const counts = {
    restoredMembers: 0, skippedMembers: 0, restoredInvites: 0,
    restoredEvents: 0, restoredAutoModRules: 0, restoredWebhooks: 0,
    archivedMessages: 0, archiveChannels: 0, warnings: []
  };
  if (!extras || typeof extras !== 'object') return counts;

  if (Array.isArray(extras.members)) {
    for (const saved of extras.members) {
      try {
        const member = await guild.members.fetch(saved.id).catch(() => null);
        if (!member) { counts.skippedMembers++; continue; }
        const roles = (saved.roleIds || []).map(id => roleMap.get(id)).filter(id => id && guild.roles.cache.has(id));
        if (roles.length) await member.roles.add(roles, 'BWW-Server-Backup: Mitgliedsrollen wiederherstellen');
        if (member.manageable && saved.nickname !== undefined) {
          await member.setNickname(saved.nickname || null, 'BWW-Server-Backup: Nickname wiederherstellen');
        }
        if (saved.timeoutUntil && member.moderatable) {
          const until = new Date(saved.timeoutUntil);
          if (Number.isFinite(until.getTime()) && until.getTime() > Date.now()) {
            await member.timeout(until.getTime() - Date.now(), 'BWW-Server-Backup: Timeout wiederherstellen');
          }
        }
        counts.restoredMembers++;
      } catch (error) {
        counts.warnings.push('Mitglied ' + saved.id + ': ' + error.message);
      }
    }
  }

  for (const saved of extras.bans || []) {
    try {
      await guild.members.ban(saved.userId, { reason: ('BWW-Server-Backup: ' + (saved.reason || 'Gesperrter Benutzer aus Backup')).slice(0, 512) });
      counts.restoredBans = (counts.restoredBans || 0) + 1;
    } catch (error) { counts.warnings.push('Ban ' + saved.userId + ': ' + error.message); }
  }

  for (const saved of extras.scheduledEvents || []) {
    try {
      if (!saved.scheduledStartAt || new Date(saved.scheduledStartAt).getTime() <= Date.now()) continue;
      const channelId = saved.channelId ? channelMap.get(saved.channelId) : null;
      await guild.scheduledEvents.create({
        name: String(saved.name).slice(0, 100),
        description: saved.description || undefined,
        entityType: saved.entityType,
        privacyLevel: saved.privacyLevel,
        channel: channelId || undefined,
        entityMetadata: saved.entityMetadata || undefined,
        scheduledStartTime: new Date(saved.scheduledStartAt),
        scheduledEndTime: saved.scheduledEndAt ? new Date(saved.scheduledEndAt) : undefined
      });
      counts.restoredEvents++;
    } catch (error) { counts.warnings.push('Event "' + saved.name + '": ' + error.message); }
  }

  for (const saved of extras.invites || []) {
    try {
      const channelId = channelMap.get(saved.channelId) || saved.channelId;
      const channel = guild.channels.cache.get(channelId);
      if (!channel?.createInvite) continue;
      await channel.createInvite({
        maxAge: Math.max(0, Number(saved.maxAge) || 0),
        maxUses: Math.max(0, Number(saved.maxUses) || 0),
        temporary: Boolean(saved.temporary),
        unique: true,
        reason: 'BWW-Server-Backup: Einladung als neue Einladung wiederherstellen'
      });
      counts.restoredInvites++;
    } catch (error) { counts.warnings.push('Einladung ' + saved.code + ': ' + error.message); }
  }

  let existingAutoModRules = null;
  try { existingAutoModRules = await guild.autoModerationRules.fetch(); } catch {}
  for (const saved of extras.autoModerationRules || []) {
    try {
      if (existingAutoModRules?.some(rule => rule.name === saved.name)) continue;
      await guild.autoModerationRules.create({
        name: String(saved.name).slice(0, 100),
        eventType: saved.eventType,
        triggerType: saved.triggerType,
        triggerMetadata: saved.triggerMetadata || {},
        actions: saved.actions || [],
        enabled: Boolean(saved.enabled),
        exemptRoles: (saved.exemptRoles || []).map(id => roleMap.get(id)).filter(Boolean),
        exemptChannels: (saved.exemptChannels || []).map(id => channelMap.get(id)).filter(Boolean),
        reason: 'BWW-Server-Backup: AutoMod-Regel wiederherstellen'
      });
      counts.restoredAutoModRules++;
    } catch (error) { counts.warnings.push('AutoMod-Regel "' + saved.name + '": ' + error.message); }
  }

  for (const saved of extras.webhooks || []) {
    try {
      const channelId = channelMap.get(saved.channelId) || saved.channelId;
      const channel = guild.channels.cache.get(channelId);
      if (!channel?.createWebhook) continue;
      const existing = await channel.fetchWebhooks();
      if ([...existing.values()].some(hook => hook.name === saved.name)) continue;
      await channel.createWebhook({
        name: String(saved.name).slice(0, 80),
        avatar: saved.avatar ? Buffer.from(saved.avatar, 'base64') : undefined,
        reason: 'BWW-Server-Backup: neuen Webhook erstellen'
      });
      counts.restoredWebhooks++;
    } catch (error) { counts.warnings.push('Webhook "' + saved.name + '": ' + error.message); }
  }

  try {
    await restoreMessageArchive(guild, extras.messageArchive, counts);
  } catch (error) {
    counts.warnings.push('Nachrichtenarchiv konnte nicht vollständig wiederhergestellt werden: ' + error.message);
  }

  return counts;
}

module.exports = { createExtrasSnapshot, restoreExtras };
