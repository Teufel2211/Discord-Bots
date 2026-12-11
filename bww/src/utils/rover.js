const ROVER_API_BASE = 'https://registry.rover.link/api';

class RoverApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'RoverApiError';
    this.status = status;
  }
}

async function roverRequest(path, method = 'GET') {
  const apiKey = String(process.env.ROVER_API_KEY || '').trim();
  if (!apiKey) throw new RoverApiError('ROVER_API_KEY ist in bww/.env nicht gesetzt.');

  let response;
  try {
    response = await fetch(ROVER_API_BASE + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        Accept: 'application/json',
        'Content-Type': 'application/json'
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
    if (response.status === 402) {
      throw new RoverApiError('RoVer Update-API nicht freigeschaltet (HTTP 402). Die Synchronisierung kann erst funktionieren, wenn RoVer den Zugriff für diesen Server oder Bot freigibt: https://rover.link/contact. Der API-Key kann diesen fehlenden API-Zugriff nicht ersetzen.', 402);
    }
    if (response.status === 429) {
      throw new RoverApiError('RoVer hat das Rate-Limit erreicht. Bitte später erneut versuchen.', 429);
    }
    throw new RoverApiError('RoVer API antwortete mit ' + response.status + ': ' + String(details).slice(0, 250), response.status);
  }
  if (data !== null && typeof data !== 'object') throw new RoverApiError('RoVer lieferte eine ungültige Antwort.');
  return data;
}

async function lookupDiscordUser(guildId, discordUserId) {
  const data = await roverRequest('/guilds/' + encodeURIComponent(guildId) +
    '/discord-to-roblox/' + encodeURIComponent(discordUserId));
  return Array.isArray(data) ? (data[0] || null) : data;
}

async function lookupRobloxUser(guildId, robloxUserId) {
  const data = await roverRequest('/guilds/' + encodeURIComponent(guildId) +
    '/roblox-to-discord/' + encodeURIComponent(robloxUserId));
  return Array.isArray(data) ? (data[0] || null) : data;
}

async function syncDiscordUser(guildId, discordUserId) {
  return roverRequest('/guilds/' + encodeURIComponent(guildId) +
    '/update/' + encodeURIComponent(discordUserId), 'POST');
}

module.exports = { lookupDiscordUser, lookupRobloxUser, syncDiscordUser, RoverApiError };
