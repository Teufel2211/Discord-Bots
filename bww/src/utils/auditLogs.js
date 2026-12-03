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
    await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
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
  const channelId = settings?.logs?.commandChannelId;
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

async function publishCommandCatalog(client, guild, commands, force = false) {
  if (!guild) return false;
  const settings = await getGuildSettings(guild.id).catch(() => null);
  const channelId = settings?.logs?.commandChannelId;
  if (!channelId) return false;
  const hash = crypto.createHash('sha256').update(JSON.stringify(commands)).digest('hex');
  if (!force && settings.logs.commandCatalogHash === hash) return false;

  const channel = await fetchLogChannel(client, channelId);
  if (!channel) return false;
  const lines = (commands || []).flatMap(command => [
    '**/' + command.name + '** — ' + (command.description || 'Keine Beschreibung'),
    ...(command.options || []).map(option => '  • `' + option.name + '` — ' + (option.description || 'Option'))
  ]);
  const chunks = [];
  let current = '';
  for (const line of lines) {
    if (current && (current.length + line.length + 1 > 3800)) {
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
        .setTitle(i === 0 ? 'BWW Command-Katalog · Feature-Update' : 'BWW Command-Katalog · Fortsetzung')
        .setDescription(chunks[i])
        .setFooter({ text: 'Aktueller Slash-Command-Stand · Teil ' + (i + 1) + '/' + chunks.length })
        .setTimestamp();
      await channel.send({ embeds: [embed], allowedMentions: { parse: [] } });
    }
    settings.logs.commandCatalogHash = hash;
    await saveGuildSettings(guild.id, settings, client.user?.id || null);
    return true;
  } catch (error) {
    console.warn('[BWW Audit] Command-Katalog konnte nicht veröffentlicht werden:', error?.message || error);
    return false;
  }
}

async function publishCommandCatalogForAll(client, commands) {
  for (const guild of client.guilds.cache.values()) {
    await publishCommandCatalog(client, guild, commands);
  }
}

module.exports = { logBotEvent, logCommand, publishCommandCatalog, publishCommandCatalogForAll };
