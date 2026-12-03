const { MessageFlags } = require('discord.js');
const { embedV2 } = require('./embeds');

function mentionPolicy(content) {
  const text = String(content || '');
  const users = [...new Set([...text.matchAll(/<@!?(\d{15,22})>/g)].map(match => match[1]))];
  const roles = [...new Set([...text.matchAll(/<@&(\d{15,22})>/g)].map(match => match[1]))];
  const parse = /@(everyone|here)\b/.test(text) ? ['everyone'] : [];
  return { parse, users, roles, repliedUser: false };
}

async function sendEmbedWithPing(channel, payload) {
  const embed = payload || {};
  const ping = String(embed.ping || '').trim().slice(0, 1900);
  if (ping) {
    await channel.send({
      content: ping,
      allowedMentions: mentionPolicy(ping)
    });
  }
  return channel.send({
    components: [embedV2(embed)],
    flags: MessageFlags.IsComponentsV2,
    allowedMentions: { parse: [] }
  });
}

module.exports = { sendEmbedWithPing, mentionPolicy };
