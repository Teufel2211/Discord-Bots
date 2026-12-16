const { PermissionFlagsBits, Routes } = require('discord.js');
const { getGuildSettings, patchGuildSettings, supabaseRequest } = require('./database');
const { embedV2 } = require('./embeds');

const V2 = 32768;
const honeypotMessage = (description) => ({
  flags: V2,
  components: [embedV2({ description, color: '#ED4245' }).toJSON()],
  allowed_mentions: { parse: [] }
});

async function sendHoneypotMessage(channel, description) {
  // Avoid discord.js MessagePayload adding legacy content: null to V2 messages.
  const data = await channel.client.rest.post(Routes.channelMessages(channel.id), {
    body: honeypotMessage(description)
  });
  return channel.messages.fetch(data.id);
}

async function editHoneypotMessage(message, description) {
  await message.client.rest.patch(Routes.channelMessage(message.channelId, message.id), {
    body: honeypotMessage(description)
  });
  return message.fetch();
}

const WARNING = [
  '**DO NOT SEND MESSAGES IN THIS CHANNEL**',
  '',
  'This channel is used to catch spam bots. Any messages sent here will result in **a softban**.'
].join('\n');

function counterText(total) {
  return '**Honeypot – Softban-Counter**\nBereits erkannte und softgebannte Accounts: **' + Number(total || 0).toLocaleString('de-DE') + '**';
}

async function setupHoneypot(guild, channel, actorId) {
  if (!channel?.isTextBased?.() || !channel.messages?.fetch || !channel.send) {
    throw new Error('Bitte wähle einen normalen Textkanal aus.');
  }
  const settings = await getGuildSettings(guild.id);
  const current = settings.honeypot || {};
  let counterMessage = null;
  if (current.channelId === channel.id && current.counterMessageId) {
    counterMessage = await channel.messages.fetch(current.counterMessageId).catch(() => null);
  }
  if (!counterMessage) counterMessage = await sendHoneypotMessage(channel, counterText(current.totalSoftbans || 0));
  else counterMessage = await editHoneypotMessage(counterMessage, counterText(current.totalSoftbans || 0));
  const warningMessage = await sendHoneypotMessage(channel, WARNING);
  await patchGuildSettings(guild.id, {
    honeypot: {
      enabled: true,
      channelId: channel.id,
      counterMessageId: counterMessage.id,
      warningMessageId: warningMessage.id,
      totalSoftbans: Math.max(0, Number(current.totalSoftbans) || 0)
    }
  }, actorId);
  return { counterMessage, warningMessage };
}

async function handleHoneypotMessage(message) {
  if (!message.guild || !message.author || message.author.id === message.client.user?.id || !message.member) return false;
  const settings = await getGuildSettings(message.guild.id);
  const config = settings.honeypot || {};
  if (!config.enabled || !config.channelId || message.channelId !== config.channelId) return false;

  // Remove the bait-channel message first, then perform a Discord softban
  // (ban with message deletion, followed immediately by unban).
  await message.delete().catch(() => {});
  const member = await message.guild.members.fetch(message.author.id).catch(() => null);
  if (!member) return true;
  if (member.permissions.has(PermissionFlagsBits.Administrator) || member.id === message.guild.ownerId) {
    console.warn('[BWW Honeypot] Administrator im Honeypot erkannt; Softban aus Sicherheitsgründen übersprungen:', member.id);
    return true;
  }

  let softbanned = false;
  try {
    await message.guild.members.ban(member.id, {
      deleteMessageSeconds: 604800,
      reason: 'BWW Honeypot: Nachricht im Spam-Fangkanal'
    });
    softbanned = true;
    await message.guild.members.unban(member.id, 'BWW Honeypot: Softban abgeschlossen');
  } catch (error) {
    console.error('[BWW Honeypot] Softban fehlgeschlagen:', member.id, error.message);
    return true;
  }
  if (!softbanned) return true;

  const latest = await getGuildSettings(message.guild.id);
  const latestConfig = latest.honeypot || config;
  const totalSoftbans = Math.max(0, Number(latestConfig.totalSoftbans) || 0) + 1;
  await patchGuildSettings(message.guild.id, {
    honeypot: { ...latestConfig, enabled: true, totalSoftbans }
  }, message.client.user?.id);

  const counter = await message.channel.messages.fetch(latestConfig.counterMessageId).catch(() => null);
  if (counter) {
    await editHoneypotMessage(counter, counterText(totalSoftbans)).catch(error => {
      console.warn('[BWW Honeypot] Counter konnte nicht aktualisiert werden:', error.message);
    });
  } else {
    const replacement = await sendHoneypotMessage(message.channel, counterText(totalSoftbans)).catch(() => null);
    if (replacement) {
      await patchGuildSettings(message.guild.id, {
        honeypot: { ...latestConfig, counterMessageId: replacement.id, totalSoftbans }
      }, message.client.user?.id);
    }
  }
  await supabaseRequest('bww_raid_events', {
    method: 'POST',
    body: JSON.stringify({
      guild_id: message.guild.id,
      user_id: message.author.id,
      event_type: 'honeypot_softban',
      details: { channelId: message.channelId, totalSoftbans }
    })
  }).catch(error => console.warn('[BWW Honeypot] Ereignis konnte nicht protokolliert werden:', error.message));
  return true;
}

module.exports = { WARNING, setupHoneypot, handleHoneypotMessage };