const ROVER_API_BASE = 'https://registry.rover.link/api';
const REQUEST_WINDOW_MS = 10_000;
const REQUEST_WINDOW_LIMIT = 5;

class RoverApiError extends Error {
  constructor(message, status = 0, errorCode = null) {
    super(message);
    this.name = 'RoverApiError';
    this.status = status;
    this.errorCode = errorCode;
  }
}

// RoVer applies one shared limit to all keys belonging to this bot/server.
// Serialize slot allocation and maintain a rolling 10-second window.
let requestQueue = Promise.resolve();
let requestTimestamps = [];
let blockedUntil = 0;

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));

async function waitForRequestSlot() {
  const task = requestQueue.then(async () => {
    while (true) {
      if (Date.now() < blockedUntil) await sleep(blockedUntil - Date.now());
      const now = Date.now();
      requestTimestamps = requestTimestamps.filter(timestamp => now - timestamp < REQUEST_WINDOW_MS);
      if (requestTimestamps.length < REQUEST_WINDOW_LIMIT) {
        requestTimestamps.push(Date.now());
        return;
      }
      await sleep(Math.max(100, requestTimestamps[0] + REQUEST_WINDOW_MS - Date.now()));
    }
  });
  requestQueue = task.catch(() => {});
  await task;
}

function retryAfterMs(value) {
  if (!value) return REQUEST_WINDOW_MS;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : REQUEST_WINDOW_MS;
}

async function roverRequest(path, method = 'GET', body = null) {
  const apiKey = String(process.env.ROVER_API_KEY || '').trim();
  if (!apiKey) throw new RoverApiError('ROVER_API_KEY ist in bww/.env oder der Hoster-Umgebung nicht gesetzt.');

  await waitForRequestSlot();

  let response;
  try {
    response = await fetch(ROVER_API_BASE + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        Accept: 'application/json',
        ...(body === null ? {} : { 'Content-Type': 'application/json' })
      },
      ...(body === null ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(10_000)
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new RoverApiError('RoVer hat innerhalb von 10 Sekunden nicht geantwortet.');
    }
    throw new RoverApiError('RoVer API nicht erreichbar: ' + (error?.message || 'Netzwerkfehler'));
  }

  const contentType = String(response.headers.get('content-type') || '').toLowerCase();
  const raw = await response.text();
  let data = null;

  // Cloudflare edge/rate-limit pages may be HTML. Only decode application JSON.
  if (contentType.includes('application/json')) {
    try { data = raw ? JSON.parse(raw) : null; } catch {
      throw new RoverApiError('RoVer lieferte eine ungültige JSON-Fehlerantwort.', response.status);
    }
  } else if (raw) {
    data = { message: raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) };
  }

  if (response.status === 404) return null;
  if (!response.ok) {
    const details = data?.message || data?.error || ('HTTP ' + response.status);
    const code = data?.errorCode || data?.error_code || null;

    if (response.status === 429) {
      const delay = retryAfterMs(response.headers.get('retry-after'));
      blockedUntil = Math.max(blockedUntil, Date.now() + delay);
      throw new RoverApiError('RoVer hat das Rate-Limit erreicht. Weitere API-Anfragen werden bis zum Ablauf von Retry-After (' +
        Math.ceil(delay / 1000) + ' Sekunden) angehalten. Bitte später erneut versuchen.', 429, code);
    }
    if (response.status === 402) {
      throw new RoverApiError('RoVer Update-API nicht freigeschaltet (HTTP 402). Die Synchronisierung funktioniert erst, wenn RoVer den Zugriff für diesen Server oder Bot freigibt: https://rover.link/contact.', 402, code);
    }
    if (response.status === 401 || response.status === 403) {
      throw new RoverApiError('RoVer hat den API-Key oder den Zugriff abgelehnt (' + response.status + '): ' +
        String(details).slice(0, 220) + ' Prüfe API-Key, Serverzuordnung und Einwilligung.', response.status, code);
    }
    throw new RoverApiError('RoVer API antwortete mit ' + response.status + ': ' + String(details).slice(0, 250), response.status, code);
  }

  if (data !== null && typeof data !== 'object') {
    throw new RoverApiError('RoVer lieferte eine ungültige Antwort.');
  }
  return data;
}

// These calls are only made for the Discord user who invoked the command.
// API results are returned for an ephemeral reply and are never persisted.
async function lookupDiscordUser(guildId, discordUserId) {
  return roverRequest('/guilds/' + encodeURIComponent(guildId) +
    '/discord-to-roblox/' + encodeURIComponent(discordUserId));
}

async function requestDiscordAccess(guildId, discordUserId) {
  return roverRequest('/guilds/' + encodeURIComponent(guildId) +
    '/access-requests/' + encodeURIComponent(discordUserId), 'PUT');
}

async function syncDiscordUser(guildId, discordUserId) {
  return roverRequest('/guilds/' + encodeURIComponent(guildId) +
    '/update/' + encodeURIComponent(discordUserId), 'POST');
}

module.exports = { lookupDiscordUser, requestDiscordAccess, syncDiscordUser, RoverApiError };
