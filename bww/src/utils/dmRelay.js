const { supabaseRequest } = require('./database');

async function openDmThread(guildId, requesterId, recipient, firstMessage, maxReplies = 5) {
  const limit = Number.isInteger(Number(maxReplies)) && Number(maxReplies) >= 0 ? Math.min(1000, Number(maxReplies)) : 5;
  const active = await supabaseRequest('bww_dm_threads?select=*&guild_id=eq.' + guildId + '&recipient_id=eq.' + recipient.id + '&status=eq.open&order=created_at.desc&limit=1', { headers: { Prefer: 'return=representation' } });
  const [existing] = await active.json();
  if (existing) {
    if (existing.requester_id !== requesterId) throw new Error('Für diesen Nutzer läuft bereits ein DM-Dialog mit einem anderen Mitarbeiter. Bitte den bestehenden Dialog zuerst mit /dm-stoppen beenden.');
    const existingLimit = Number.isInteger(Number(existing.max_replies)) ? Number(existing.max_replies) : limit;
    const limitText = existingLimit === 0 ? 'Du kannst unbegrenzt oft antworten.' : 'Du kannst bis zu ' + existingLimit + ' Mal antworten.';
    await recipient.send({ content: '📨 **Weitere Nachricht vom BWW-Team**\n\n' + String(firstMessage).slice(0, 1800) + '\n\n' + limitText + ' Deine Antwort wird weiterhin an denselben Mitarbeiter weitergeleitet.', allowedMentions: { parse: [] } });
    return { id: existing.id, reused: true, maxReplies: existingLimit };
  }
  const response = await supabaseRequest('bww_dm_threads', {
    method: 'POST',
    headers: { Prefer: 'return=representation' },
    body: JSON.stringify({ guild_id: guildId, requester_id: requesterId, recipient_id: recipient.id, reply_count: 0, max_replies: limit })
  });
  const [thread] = await response.json();
  if (!thread?.id) throw new Error('DM-Dialog konnte nicht gespeichert werden.');
  try {
    const limitText = limit === 0 ? 'Du kannst unbegrenzt oft antworten.' : 'Du kannst bis zu ' + limit + ' Mal antworten.';
    await recipient.send({
      content: '📨 **Nachricht vom BWW-Team**\n\n' + String(firstMessage).slice(0, 1800) + '\n\n' + limitText + ' Deine Antwort wird an den zuständigen Mitarbeiter weitergeleitet.',
      allowedMentions: { parse: [] }
    });
  } catch (error) {
    await supabaseRequest('bww_dm_threads?id=eq.' + thread.id, { method: 'PATCH', body: JSON.stringify({ status: 'closed', closed_at: new Date().toISOString() }) });
    throw new Error('Die DM konnte nicht zugestellt werden. Der Nutzer hat möglicherweise Direktnachrichten deaktiviert.');
  }
  return { id: thread.id, reused: false, maxReplies: limit };
}

async function relayDmReply(message, client) {
  if (!message || message.author?.bot || message.guild) return false;
  const response = await supabaseRequest(
    'bww_dm_threads?select=*&status=eq.open&or=(requester_id.eq.' + message.author.id + ',recipient_id.eq.' + message.author.id + ')&order=created_at.desc&limit=1',
    { headers: { Prefer: 'return=representation' } }
  );
  const [thread] = await response.json();
  if (!thread) return false;

  const isRecipientReply = message.author.id === thread.recipient_id;
  const replyCount = Number(thread.reply_count) || 0;
  const maxReplies = Number.isInteger(Number(thread.max_replies)) ? Number(thread.max_replies) : 5;
  if (isRecipientReply && maxReplies > 0 && replyCount >= maxReplies) {
    await supabaseRequest('bww_dm_threads?id=eq.' + thread.id, { method: 'PATCH', body: JSON.stringify({ status: 'closed', closed_at: new Date().toISOString() }) });
    await message.author.send({ content: 'ℹ️ Das Antwortlimit dieses BWW-Dialogs wurde erreicht. Der Dialog ist geschlossen.', allowedMentions: { parse: [] } }).catch(() => {});
    return false;
  }

  const targetId = isRecipientReply ? thread.requester_id : thread.recipient_id;
  const target = await client.users.fetch(targetId).catch(() => null);
  if (!target) return false;
  const direction = isRecipientReply ? 'Antwort des Empfängers' : 'Nachricht des Mitarbeiters';
  await target.send({ content: '📩 **' + direction + '**\n\n' + String(message.content || '').slice(0, 1800), allowedMentions: { parse: [] } });

  const nextCount = isRecipientReply ? replyCount + 1 : replyCount;
  const reachedLimit = isRecipientReply && maxReplies > 0 && nextCount >= maxReplies;
  await supabaseRequest('bww_dm_threads?id=eq.' + thread.id, {
    method: 'PATCH',
    body: JSON.stringify({
      reply_count: nextCount,
      last_message_at: new Date().toISOString(),
      ...(reachedLimit ? { status: 'closed', closed_at: new Date().toISOString() } : {})
    })
  });

  if (reachedLimit) {
    const notice = 'ℹ️ Du hast das Antwortlimit von ' + maxReplies + ' Antworten erreicht. Dieser BWW-Dialog wurde automatisch geschlossen.';
    await message.author.send({ content: notice, allowedMentions: { parse: [] } }).catch(() => {});
    await target.send({ content: '🔒 Der DM-Dialog wurde geschlossen, da das festgelegte Antwortlimit erreicht wurde.', allowedMentions: { parse: [] } }).catch(() => {});
  }
  return true;
}

async function closeDmThread(guildId, threadId) {
  const response = await supabaseRequest(
    'bww_dm_threads?select=*&id=eq.' + encodeURIComponent(threadId) + '&guild_id=eq.' + encodeURIComponent(guildId) + '&status=eq.open&limit=1',
    { headers: { Prefer: 'return=representation' } }
  );
  const [thread] = await response.json();
  if (!thread) return null;
  await supabaseRequest(
    'bww_dm_threads?id=eq.' + encodeURIComponent(thread.id) + '&guild_id=eq.' + encodeURIComponent(guildId) + '&status=eq.open',
    { method: 'PATCH', body: JSON.stringify({ status: 'closed', closed_at: new Date().toISOString() }) }
  );
  return thread;
}
module.exports = { openDmThread, relayDmReply, closeDmThread };
