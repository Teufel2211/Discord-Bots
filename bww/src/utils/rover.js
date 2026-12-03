const ROVER_API_BASE = 'https://registry.rover.link/api';

class RoverApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'RoverApiError';
    this.status = status;
  }
}

async function lookupDiscordUser(guildId, discordUserId) {
  const apiKey = String(process.env.ROVER_API_KEY || '').trim();
  if (!apiKey) throw new RoverApiError('ROVER_API_KEY ist in bww/.env nicht gesetzt.');

  const url = ROVER_API_BASE + '/guilds/' + encodeURIComponent(guildId) +
    '/discord-to-roblox/' + encodeURIComponent(discordUserId);
  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: {
        Authorization: 'Bearer ' + apiKey,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(10_000)
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new RoverApiError('RoVer hat innerhalb von 10 Sekunden nicht geantwortet.');
    }
    throw new RoverApiError('RoVer API nicht erreichbar: ' + (error?.message || 'Netzwerkfehler'));
  }

  const raw = await response.text();
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { data = { message: raw.slice(0, 300) }; }

  if (response.status === 404) return null;
  if (!response.ok) {
    const details = data?.message || data?.error || ('HTTP ' + response.status);
    if (response.status === 401 || response.status === 403) {
      throw new RoverApiError('RoVer hat den API-Key oder den Zugriff abgelehnt (' + response.status + '). Prüfe API-Key, Serverzuordnung und Datenschutzfreigabe.');
    }
    throw new RoverApiError('RoVer API antwortete mit ' + response.status + ': ' + String(details).slice(0, 250), response.status);
  }
  if (!data || typeof data !== 'object') throw new RoverApiError('RoVer lieferte eine ungültige Antwort.');
  return Array.isArray(data) ? (data[0] || null) : data;
}

module.exports = { lookupDiscordUser, RoverApiError };
