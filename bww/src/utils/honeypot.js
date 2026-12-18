const { PermissionFlagsBits, Routes } = require('discord.js');
const { getGuildSettings, patchGuildSettings, supabaseRequest } = require('./database');
const { embedV2 } = require('./embeds');
const { sendModerationDM } = require('./moderationDms');

const V2 = 32768;
const honeypotMessage = (total) => {
  const count = Math.max(0, Number(total) || 0);
  const formattedCount = count.toLocaleString('de-DE');

  return {
    flags: V2,
    components: [embedV2({
      color: '#D83C3E',
      components: [
        {
          type: 'text',
          content: '## 🛡️ HONEYPOT-SCHUTZ'
        },
        {
          type: 'text',
          content: '**DO NOT SEND MESSAGES IN THIS CHANNEL**\nThis channel is used to catch spam bots. Any messages sent here will result in **a softban**.'
        },
        {
          type: 'separator',
          spacing: 'large',
          divider: true
        },
        {
          type: 'text',
          content: '### 📊 Softban-Statistik'
        },
        {
          type: 'text',
          content: '# ' + formattedCount + '\n' + (count === 1 ? 'Account wurde' : 'Accounts wurden') + ' bereits erkannt und softgebant.'
        },
        {
          type: 'separator',
          spacing: 'small',
          divider: false
        },
        {
          type: 'text',
          content: '-# Bundeswehr Waldstädt • Automatischer Spam-Schutz'
        }
      ]
    }).toJSON()],
    allowed_mentions: { parse: [] }
  };
};

async function sendHoneypotMessage(channel, total) {
  // Avoid discord.js MessagePayload adding legacy content: null to V2 messages.
  const data = await channel.client.rest.post(Routes.channelMessages(channel.id), {
    body: honeypotMessage(total)
  });
  return channel.messages.fetch(data.id);
}

async function editHoneypotMessage(message, total) {
  await message.client.rest.patch(Routes.channelMessage(message.channelId, message.id), {
    body: honeypotMessage(total)
  });
  return message.fetch();
}

async function setupHoneypot(guild, channel, actorId) {
  if (!channel?.isTextBased?.() || !channel.messages?.fetch || !channel.send) {
    throw new Error('Bitte wähle einen normalen Textkanal aus.');
  }
  const settings = await getGuildSettings(guild.id);
  const current = settings.honeypot || {};
  let mainMessage = null;

  // Reuse the old counter message; if it is missing, fall back to the old warning.
  if (current.channelId === channel.id) {
    const existingId = current.counterMessageId || current.warningMessageId;
    if (existingId) mainMessage = await channel.messages.fetch(existingId).catch(() => null);
  }

  if (!mainMessage) mainMessage = await sendHoneypotMessage(channel, current.totalSoftbans || 0);
  else mainMessage = await editHoneypotMessage(mainMessage, current.totalSoftbans || 0);

  // Remove the second message from older two-message setups.
  if (current.channelId === channel.id && current.counterMessageId && current.warningMessageId &&
      current.counterMessageId !== current.warningMessageId) {
    const oldWarning = await channel.messages.fetch(current.warningMessageId).catch(() => null);
    if (oldWarning) await oldWarning.delete().catch(() => {});
  }

  await patchGuildSettings(guild.id, {
    honeypot: {
      enabled: true,
      channelId: channel.id,
      counterMessageId: mainMessage.id,
      warningMessageId: mainMessage.id,
      totalSoftbans: Math.max(0, Number(current.totalSoftbans) || 0)
    }
  }, actorId);
  return { counterMessage: mainMessage, warningMessage: mainMessage };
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
    await sendModerationDM(member.user, message.guild, 'honeypot', 'Nachricht im Spam-Fangkanal', message.client.user).catch(error => console.warn('[BWW Honeypot] DM konnte nicht gesendet werden:', error.message));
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

  const mainMessage = await message.channel.messages.fetch(latestConfig.counterMessageId).catch(() => null);
  if (mainMessage) {
    await editHoneypotMessage(mainMessage, totalSoftbans).catch(error => {
      console.warn('[BWW Honeypot] Nachricht konnte nicht aktualisiert werden:', error.message);
    });
  } else {
    const replacement = await sendHoneypotMessage(message.channel, totalSoftbans).catch(() => null);
    if (replacement) {
      await patchGuildSettings(message.guild.id, {
        honeypot: { ...latestConfig, counterMessageId: replacement.id, warningMessageId: replacement.id, totalSoftbans }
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

module.exports = { setupHoneypot, handleHoneypotMessage };
