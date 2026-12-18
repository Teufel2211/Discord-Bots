const MODERATION_ACTIONS = ['ban', 'kick', 'timeout', 'honeypot'];

const DEFAULT_TEMPLATES = Object.freeze({
  ban: {
    title: 'Du wurdest gebannt',
    message: 'Du wurdest vom Server **{server}** gebannt.\n\n**Grund:** {reason}\n**Moderator:** {moderator}\n\nWenn du mit der Entscheidung nicht einverstanden bist, kannst du hier einen Entbannungsantrag stellen:\n{appeal_url}'
  },
  kick: {
    title: 'Du wurdest vom Server entfernt',
    message: 'Du wurdest vom Server **{server}** gekickt.\n\n**Grund:** {reason}\n**Moderator:** {moderator}\n\nDu kannst dem Server erneut beitreten, sofern du eine Einladung hast. Bei Rückfragen: {appeal_url}'
  },
  timeout: {
    title: 'Du hast einen Timeout erhalten',
    message: 'Du hast auf **{server}** einen Timeout erhalten.\n\n**Grund:** {reason}\n**Moderator:** {moderator}\n\nBei Rückfragen oder einem Einspruch kannst du dich hier melden: {appeal_url}'
  },
  honeypot: {
    title: 'Automatische Honeypot-Maßnahme',
    message: 'Der automatische Spam-Schutz von **{server}** hat eine Nachricht von dir im Honeypot-Kanal erkannt. Dein Account wurde deshalb automatisch per Softban vom Server entfernt.\n\n**Grund:** {reason}\n\nWenn du glaubst, dass dies ein Fehler war, kannst du hier einen Antrag stellen:\n{appeal_url}'
  }
});

function renderTemplate(template, values) {
  return String(template || '').replace(/\\{(server|user|username|moderator|reason|action|appeal_url|date)\\}/g, (_, key) => {
    const value = values[key];
    return value == null ? '' : String(value);
  }).trim();
}

async function sendModerationDM(user, guild, action, reason = 'Kein Grund angegeben', moderator = null) {
  if (!user || !guild || !MODERATION_ACTIONS.includes(action)) return { sent: false, reason: 'invalid_target' };
  const { getGuildSettings } = require('./database');
  const settings = await getGuildSettings(guild.id);
  const configured = settings.moderationDms?.[action] || {};
  if (configured.enabled === false) return { sent: false, reason: 'disabled' };
  const defaults = DEFAULT_TEMPLATES[action];
  const appealUrl = String(configured.appealUrl || '').trim();
  const values = {
    server: guild.name || 'Server',
    user: user.toString?.() || user.username || 'Unbekannt',
    username: user.username || user.tag || 'Unbekannt',
    moderator: moderator?.tag || moderator?.username || (action === 'honeypot' ? 'Automatischer Honeypot' : 'Servermoderation'),
    reason: String(reason || 'Kein Grund angegeben').slice(0, 800),
    action: action,
    appeal_url: appealUrl || 'Derzeit ist kein Antragslink hinterlegt.',
    date: new Date().toLocaleString('de-DE', { timeZone: 'Europe/Berlin' })
  };
  const title = renderTemplate(configured.title || defaults.title, values);
  const body = renderTemplate(configured.message || defaults.message, values);
  const content = ('## ' + title + '\\n\\n' + body).slice(0, 1950);
  await user.send({ content, allowedMentions: { parse: [] } });
  return { sent: true };
}

module.exports = { MODERATION_ACTIONS, DEFAULT_TEMPLATES, sendModerationDM, renderTemplate };
