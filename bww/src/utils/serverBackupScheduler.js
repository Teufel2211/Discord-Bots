const { createServerBackup } = require('./serverBackup');
const { saveServerBackup } = require('./serverBackupStorage');
const { getGuildSettings, saveGuildSettings } = require('./database');

let timer = null;
let running = false;
function nextRun(interval) {
  return new Date(Date.now() + (interval === 'weekly' ? 7 : 1) * 24 * 60 * 60 * 1000).toISOString();
}
async function runDueBackups(client) {
  if (running) return;
  running = true;
  try {
    for (const guild of client.guilds.cache.values()) {
      try {
        const config = await getGuildSettings(guild.id);
        const schedule = config.backupSchedule;
        if (!schedule?.enabled || !schedule.nextRunAt || Date.parse(schedule.nextRunAt) > Date.now()) continue;
        schedule.nextRunAt = nextRun(schedule.interval);
        await saveGuildSettings(guild.id, { ...config, backupSchedule: schedule }, 'backup-scheduler');
        try {
          const result = await createServerBackup(guild, config, {
            includeMessages: schedule.includeMessages !== false,
            messageContentEnabled: client.options.intents.has(require('discord.js').GatewayIntentBits.MessageContent),
            messageLimitPerChannel: Math.min(2000, Math.max(1, Number(schedule.messageLimit) || 1000)),
            includeMembers: schedule.includeMembers !== false,
            includeExtended: schedule.includeExtended !== false
          });
          const filename = 'BWW-Server-Backup-' + guild.id + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json.gz';
          await saveServerBackup(guild.id, filename, result.buffer, result.summary);
          console.log('[BWW Backup] Geplantes Backup gespeichert:', guild.name, filename);
        } catch (error) {
          console.error('[BWW Backup] Geplantes Backup fehlgeschlagen:', guild.name, error.message);
        }
      } catch (error) {
        console.error('[BWW Backup] Zeitplan konnte nicht verarbeitet werden:', guild.id, error.message);
      }
    }
  } finally { running = false; }
}
function startServerBackupScheduler(client) {
  if (timer) clearInterval(timer);
  void runDueBackups(client);
  timer = setInterval(() => void runDueBackups(client), 60 * 1000);
  return () => { if (timer) clearInterval(timer); timer = null; };
}
module.exports = { startServerBackupScheduler, nextRun };
