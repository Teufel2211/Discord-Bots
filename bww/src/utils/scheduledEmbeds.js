const { MessageFlags } = require('discord.js');
const { supabaseRequest } = require('./database');
const { embedV2 } = require('./embeds');

const V2 = MessageFlags.IsComponentsV2;
let running = false;

async function processScheduledEmbeds(client) {
  if (running) return;
  running = true;
  try {
    const now = new Date();
    const dueResponse = await supabaseRequest(
      'bww_scheduled_embeds?select=*&status=eq.active&next_run_at=lte.' + encodeURIComponent(now.toISOString()) + '&order=next_run_at.asc&limit=25',
      { headers: { Prefer: 'return=representation' } }
    );
    const due = await dueResponse.json();
    for (const entry of due) {
      try {
        // Claim the row before sending. This prevents duplicate sends from overlapping poll cycles.
        const claim = await supabaseRequest(
          'bww_scheduled_embeds?id=eq.' + entry.id + '&status=eq.active&next_run_at=lte.' + encodeURIComponent(now.toISOString()),
          { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ status: 'processing', last_error: null }) }
        );
        const claimed = await claim.json();
        if (!claimed.length) continue;

        const guild = await client.guilds.fetch(entry.guild_id);
        const channel = await guild.channels.fetch(entry.channel_id);
        if (!channel || channel.guildId !== guild.id || !channel.isTextBased() || typeof channel.send !== 'function') {
          throw new Error('Zielkanal nicht verfügbar oder nicht textbasiert.');
        }

        await channel.send({
          components: [embedV2(entry.payload || {})],
          flags: V2,
          allowedMentions: { parse: [] }
        });

        const sentAt = new Date();
        if (entry.schedule_type === 'recurring') {
          const intervalMs = Math.max(60_000, Math.min(525_600 * 60_000, Number(entry.interval_minutes || 60) * 60_000));
          const nextRun = new Date(sentAt.getTime() + intervalMs);
          await supabaseRequest('bww_scheduled_embeds?id=eq.' + entry.id, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'active', last_sent_at: sentAt.toISOString(), next_run_at: nextRun.toISOString(), last_error: null })
          });
          console.log('[BWW Embeds] Wiederkehrendes Embed gesendet:', entry.id, 'Nächster Versand:', nextRun.toISOString());
        } else {
          await supabaseRequest('bww_scheduled_embeds?id=eq.' + entry.id, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'sent', last_sent_at: sentAt.toISOString(), next_run_at: null, last_error: null })
          });
          console.log('[BWW Embeds] Geplantes Embed gesendet:', entry.id);
        }
      } catch (error) {
        const message = String(error?.message || error).slice(0, 500);
        await supabaseRequest('bww_scheduled_embeds?id=eq.' + entry.id, {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'active',
            next_run_at: new Date(Date.now() + 60_000).toISOString(),
            last_error: message
          })
        }).catch(() => {});
        console.error('[BWW Embeds] Geplanter Versand fehlgeschlagen:', entry.id, message);
      }
    }
  } catch (error) {
    console.error('[BWW Embeds] Scheduler-Abfrage fehlgeschlagen:', error?.stack || error);
  } finally {
    running = false;
  }
}

function startScheduledEmbedLoop(client) {
  processScheduledEmbeds(client).catch(() => {});
  const timer = setInterval(() => processScheduledEmbeds(client).catch(() => {}), 15_000);
  timer.unref?.();
  return timer;
}

module.exports = { startScheduledEmbedLoop, processScheduledEmbeds };
