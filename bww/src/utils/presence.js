const fs = require('node:fs');
const path = require('node:path');
const { ActivityType } = require('discord.js');

const presencePath = path.resolve(__dirname, '../../config/presence.json');
const activityTypes = {
  playing: ActivityType.Playing,
  listening: ActivityType.Listening,
  watching: ActivityType.Watching,
  custom: ActivityType.Custom,
  competing: ActivityType.Competing,
};

function normalizePresence(input = {}) {
  const status = ['online', 'idle', 'dnd', 'invisible'].includes(input.status) ? input.status : 'online';
  const type = Object.hasOwn(activityTypes, input.type) ? input.type : 'playing';
  const text = String(input.text || '').trim().slice(0, 128);
  const emoji = type === 'custom' ? String(input.emoji || '').trim().slice(0, 64) : '';
  return { status, type, text, emoji };
}

function loadPresence() {
  try {
    const parsed = JSON.parse(fs.readFileSync(presencePath, 'utf8'));
    return normalizePresence(parsed);
  } catch {
    return normalizePresence({ status: 'online', type: 'playing', text: 'Bundeswehr Waldstädt' });
  }
}

function savePresence(presence) {
  fs.mkdirSync(path.dirname(presencePath), { recursive: true });
  fs.writeFileSync(presencePath, JSON.stringify(presence, null, 2) + '\n', 'utf8');
}

function applyPresence(client, input) {
  const presence = normalizePresence(input);
  const activity = presence.type === 'custom'
    ? { name: 'Custom Status', type: ActivityType.Custom, state: presence.text, ...(presence.emoji ? { emoji: presence.emoji } : {}) }
    : { name: presence.text, type: activityTypes[presence.type] };
  client.user.setPresence({ status: presence.status, activities: [activity] });
  return presence;
}

function applySavedPresence(client) {
  if (!client?.user) return null;
  const presence = loadPresence();
  applyPresence(client, presence);
  console.log('[BWW Presence] Gespeicherter Bot-Status aktiviert:', presence.status, presence.type, presence.text);
  return presence;
}

async function setBotPresence(client, input) {
  if (!client?.user) throw new Error('Discord-Client ist noch nicht bereit.');
  const presence = normalizePresence(input);
  if (!presence.text) throw new Error('Der Anzeigetext darf nicht leer sein.');
  savePresence(presence);
  applyPresence(client, presence);
  return presence;
}

module.exports = { applySavedPresence, setBotPresence, loadPresence };
