const crypto = require('node:crypto');
const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { getGuildSettings, saveGuildSettings } = require('./database');

const COLORS = { info: 0x5865F2, success: 0x57F287, warning: 0xFEE75C, error: 0xED4245 };

async function fetchLogChannel(client, channelId) {
  if (!channelId) return null;
  const channel = client.channels.cache.get(channelId) || await client.channels.fetch(channelId).catch(() => null);
  if (!channel?.isTextBased?.() || !channel.messages) return null;
  return channel;
}

async function sendLog(client, guildId, channelId, embed) {
  try {
    const channel = await fetchLogChannel(client, channelId);
    if (!channel) return false;
    const permissions = channel.permissionsFor(client.user);
    if (permissions && !permissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return false;
    const sent = await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    // Nur Nachrichten im konfigurierten Bot-Logkanal dauerhaft sichern.
    try {
      const settings = await getGuildSettings(guildId);
      if (settings?.logs?.botChannelId === channelId) {
        const saved = Array.isArray(settings.logs.recentBotMessages) ? settings.logs.recentBotMessages : [];
        saved.push({ messageId: sent.id, channelId, embed: embed.toJSON(), savedAt: new Date().toISOString() });
        settings.logs.recentBotMessages = saved.slice(-100);
        await saveGuildSettings(guildId, settings, client.user?.id || null);
      }
    } catch (backupError) {
      console.warn('[BWW Audit] Log-Backup konnte nicht gespeichert werden:', backupError?.message || backupError);
    }
    return true;
  } catch (error) {
    console.warn('[BWW Audit] Log konnte nicht gesendet werden:', error?.message || error);
    return false;
  }
}

async function logBotEvent(client, guildId, title, description, level = 'info') {
  if (!guildId) return;
  const settings = await getGuildSettings(guildId).catch(() => null);
  if (!settings?.logs?.botChannelId) return;
  const embed = new EmbedBuilder()
    .setColor(COLORS[level] || COLORS.info)
    .setTitle(String(title || 'BWW Bot-Ereignis').slice(0, 250))
    .setDescription(String(description || '—').slice(0, 4000))
    .setTimestamp();
  await sendLog(client, guildId, settings.logs.botChannelId, embed);
}

function safeOptionLines(options, prefix = '') {
  const lines = [];
  for (const option of options || []) {
    const name = prefix ? prefix + '.' + option.name : option.name;
    if (Array.isArray(option.options) && option.options.length) {
      lines.push(...safeOptionLines(option.options, name));
      continue;
    }
    let value = option.value;
    if (option.type === 3 || option.type === 11) {
      value = option.type === 11 ? '[Datei/Anhang]' : '[Textwert aus Datenschutzgründen ausgeblendet]';
    } else if (option.type === 6 && value) value = '<@' + value + '>';
    else if (option.type === 7 && value) value = '<#' + value + '>';
    else if (option.type === 8 && value) value = '<@&' + value + '>';
    else if (value === undefined || value === null) value = '—';
    lines.push('• **' + name + ':** ' + String(value).slice(0, 120));
  }
  return lines;
}

async function logCommand(client, interaction, settings) {
  // Ausgeführte Slash-Commands gehören in den normalen Bot-Logkanal.
  const channelId = settings?.logs?.botChannelId;
  if (!channelId) return;
  const optionLines = safeOptionLines(interaction.options?.data || []);
  const description = [
    '**Command:** `/' + interaction.commandName + '`',
    '**Ausgeführt von:** ' + interaction.user.tag + ' (`' + interaction.user.id + '`)',
    '**Kanal:** ' + (interaction.channelId ? '<#' + interaction.channelId + '>' : 'Direktnachricht'),
    '**Parameter:**',
    optionLines.length ? optionLines.join('\n') : 'Keine'
  ].join('\n');
  const embed = new EmbedBuilder()
    .setColor(COLORS.info)
    .setTitle('Slash-Command ausgeführt')
    .setDescription(description.slice(0, 4000))
    .setFooter({ text: 'BWW Command-Audit · Textinhalte werden nicht protokolliert' })
    .setTimestamp();
  await sendLog(client, interaction.guildId, channelId, embed);
}

function commandSnapshot(commands) {
  return Object.fromEntries((commands || []).map((command) => [
    command.name,
    crypto.createHash('sha256').update(JSON.stringify(command)).digest('hex')
  ]));
}

function commandUpdateLines(command, status) {
  const lines = [
    (status === 'new' ? '🆕 **NEU: /' : '🛠️ **AKTUALISIERT: /') + command.name + '**',
    '  ' + (command.description || 'Keine Beschreibung')
  ];
  for (const option of command.options || []) {
    lines.push('  • `' + option.name + '` — ' + (option.description || 'Option'));
  }
  return lines;
}

async function publishCommandCatalog(client, guild, commands) {
  if (!guild) return false;
  const settings = await getGuildSettings(guild.id).catch(() => null);
  const channelId = settings?.logs?.commandChannelId;
  if (!channelId) return false;

  const channel = await fetchLogChannel(client, channelId);
  if (!channel) return false;

  const nextSnapshot = commandSnapshot(commands);
  const previousSnapshot = settings.logs.commandCatalogSnapshot;
  const hasBaseline = previousSnapshot && typeof previousSnapshot === 'object' && !Array.isArray(previousSnapshot);

  // Beim ersten Start bzw. beim erstmaligen Einrichten wird nur ein stiller
  // Ausgangsstand gespeichert. So wird nicht der komplette Command-Katalog gespammt.
  if (!hasBaseline) {
    settings.logs.commandCatalogSnapshot = nextSnapshot;
    settings.logs.commandCatalogHash = crypto.createHash('sha256').update(JSON.stringify(commands || [])).digest('hex');
    await saveGuildSettings(guild.id, settings, client.user?.id || null);
    return false;
  }

  const added = [];
  const updated = [];
  for (const command of commands || []) {
    const previousHash = previousSnapshot[command.name];
    const currentHash = nextSnapshot[command.name];
    if (!previousHash) added.push(command);
    else if (previousHash !== currentHash) updated.push(command);
  }

  if (!added.length && !updated.length) {
    settings.logs.commandCatalogSnapshot = nextSnapshot;
    settings.logs.commandCatalogHash = crypto.createHash('sha256').update(JSON.stringify(commands || [])).digest('hex');
    await saveGuildSettings(guild.id, settings, client.user?.id || null);
    return false;
  }

  const lines = [
    ...added.flatMap(command => commandUpdateLines(command, 'new')),
    ...updated.flatMap(command => commandUpdateLines(command, 'updated'))
  ];
  const chunks = [];
  let current = '';
  for (const line of lines) {
    if (current && current.length + line.length + 1 > 3800) {
      chunks.push(current);
      current = '';
    }
    current += (current ? '\n' : '') + line;
  }
  if (current) chunks.push(current);

  try {
    for (let i = 0; i < chunks.length; i++) {
      const embed = new EmbedBuilder()
        .setColor(COLORS.success)
        .setTitle('BWW Command-Updates' + (chunks.length > 1 ? ' · Teil ' + (i + 1) + '/' + chunks.length : ''))
        .setDescription(chunks[i])
        .setFooter({ text: added.length + ' neue · ' + updated.length + ' aktualisierte Commands' })
        .setTimestamp();
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    }
    settings.logs.commandCatalogSnapshot = nextSnapshot;
    settings.logs.commandCatalogHash = crypto.createHash('sha256').update(JSON.stringify(commands || [])).digest('hex');
    await saveGuildSettings(guild.id, settings, client.user?.id || null);
    return true;
  } catch (error) {
    console.warn('[BWW Audit] Command-Updates konnten nicht veröffentlicht werden:', error?.message || error);
    return false;
  }
}

async function publishCommandCatalogForAll(client, commands) {
  for (const guild of client.guilds.cache.values()) {
    await publishCommandCatalog(client, guild, commands);
  }
}


async function restoreDeletedBotLogMessage(client, message) {
  const guildId = message?.guildId || message?.guild?.id;
  if (!guildId || !message?.id) return false;
  const settings = await getGuildSettings(guildId).catch(() => null);
  const records = Array.isArray(settings?.logs?.recentBotMessages) ? settings.logs.recentBotMessages : [];
  const record = records.find((item) => item?.messageId === message.id);
  if (!record || record.channelId !== settings?.logs?.botChannelId) return false;

  const channel = await fetchLogChannel(client, record.channelId);
  if (!channel) return false;
  const permissions = channel.permissionsFor(client.user);
  if (permissions && !permissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return false;

  const restored = await channel.send({
    embeds: record.embed ? [record.embed] : [],
    allowedMentions: { parse: [] }
  });
  record.messageId = restored.id;
  record.restoredAt = new Date().toISOString();
  await saveGuildSettings(guildId, settings, client.user?.id || null);
  console.log('[BWW Audit] Gelöschte Bot-Log-Nachricht wiederhergestellt:', restored.id);
  return true;
}

async function restoreDeletedBotLogChannel(client, deletedChannel) {
  const guild = deletedChannel?.guild;
  if (!guild?.id || !deletedChannel?.id) return false;
  const settings = await getGuildSettings(guild.id).catch(() => null);
  if (settings?.logs?.botChannelId !== deletedChannel.id) return false;

  const me = guild.members.me || await guild.members.fetchMe().catch(() => null);
  if (!me?.permissions?.has(PermissionFlagsBits.ManageChannels)) {
    console.warn('[BWW Audit] Bot-Logs-Kanal gelöscht, aber ManageChannels fehlt.');
    return false;
  }

  const parent = deletedChannel.parentId && guild.channels.cache.has(deletedChannel.parentId)
    ? deletedChannel.parentId : undefined;
  const permissionOverwrites = deletedChannel.permissionOverwrites?.cache
    ? [...deletedChannel.permissionOverwrites.cache.values()].map((overwrite) => ({
        id: overwrite.id,
        type: overwrite.type,
        allow: overwrite.allow.bitfield.toString(),
        deny: overwrite.deny.bitfield.toString()
      }))
    : undefined;

  const recreated = await guild.channels.create({
    name: deletedChannel.name || 'Bot-Logs',
    type: deletedChannel.type,
    topic: deletedChannel.topic || undefined,
    nsfw: Boolean(deletedChannel.nsfw),
    rateLimitPerUser: deletedChannel.rateLimitPerUser || 0,
    parent,
    permissionOverwrites,
    reason: 'Automatische Wiederherstellung des konfigurierten BWW Bot-Logs-Kanals'
  });

  settings.logs.botChannelId = recreated.id;
  await saveGuildSettings(guild.id, settings, client.user?.id || null);
  console.warn('[BWW Audit] Bot-Logs-Kanal wurde wiederhergestellt:', recreated.id);
  await logBotEvent(client, guild.id, 'Bot-Logs-Kanal wiederhergestellt',
    'Der konfigurierte Bot-Logs-Kanal wurde gelöscht und automatisch neu erstellt. Neuer Kanal: <#' + recreated.id + '>.', 'warning');
  return true;
}

module.exports = { logBotEvent, logCommand, publishCommandCatalog, publishCommandCatalogForAll, restoreDeletedBotLogMessage, restoreDeletedBotLogChannel };
