const crypto = require('node:crypto');
const { supabaseRequest } = require('./database');
const { embedV2 } = require('./embeds');
const { sendEmbedWithPing } = require('./embedDelivery');
const { persistEmbedImages } = require('./recurringImages');
const { lockdownGuild, restoreGuild } = require('./raidProtection');
const { openDmThread } = require('./dmRelay');
const { refreshUnitRoster } = require('./units');
const { startGiveaway, loadGiveaways, finalizeGiveaway, rerollGiveaway, deleteGiveaway } = require('./giveaway');
const { EmbedBuilder, StringSelectMenuBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const { getGuildSettings, saveGuildSettings } = require('./database');

function hashCode(value) { return crypto.createHash('sha256').update(String(value)).digest('hex'); }
async function issueDashboardCode(guildId, userId) {
  const code = crypto.randomBytes(6).toString('hex').toUpperCase();
  const codeHash = hashCode(code);
  await supabaseRequest('bww_dashboard_logins', { method: 'POST', body: JSON.stringify({ guild_id: guildId, code_hash: codeHash, expires_at: new Date(Date.now() + 5 * 60 * 1000).toISOString(), created_by: userId }) });
  return code;
}
async function processAction(client, action) {
  const p = action.payload || {};
  const guild = await client.guilds.fetch(action.guild_id);
  switch (action.action) {
    case 'send_message': {
      const channel = await guild.channels.fetch(p.channel_id);
      await channel.send({ content: String(p.content || '').slice(0, 1900), allowedMentions: { parse: [] } });
      return;
    }
    case 'embed_send': {
      const channel = await guild.channels.fetch(p.channel_id);
      const payload = await persistEmbedImages(p.embed || {}, guild.id);
      const message = await sendEmbedWithPing(channel, payload);
      await supabaseRequest('bww_embed_messages', { method: 'POST', body: JSON.stringify({ guild_id: guild.id, channel_id: channel.id, message_id: message.id, payload, created_by: action.created_by }) });
      return;
    }
    case 'embed_delete': {
      const response = await supabaseRequest('bww_embed_messages?select=*&guild_id=eq.' + guild.id + '&id=eq.' + encodeURIComponent(p.id) + '&limit=1', { headers: { Prefer: 'return=representation' } });
      const [record] = await response.json();
      if (!record) throw new Error('Embed nicht gefunden.');
      const channel = await guild.channels.fetch(record.channel_id);
      try {
        const message = await channel.messages.fetch(record.message_id);
        await message.delete();
      } catch (error) {
        // Wenn die Discord-Nachricht bereits manuell gelöscht wurde, trotzdem
        // den verwaisten Dashboard-Datensatz entfernen.
        if (Number(error.code) !== 10008 && Number(error.status) !== 404) throw error;
      }
      await supabaseRequest('bww_embed_messages?id=eq.' + encodeURIComponent(record.id) + '&guild_id=eq.' + guild.id, { method: 'DELETE' });
      return;
    }
    case 'embed_edit': {
      const response = await supabaseRequest('bww_embed_messages?select=*&guild_id=eq.' + guild.id + '&id=eq.' + p.id + '&limit=1', { headers: { Prefer: 'return=representation' } });
      const [record] = await response.json();
      if (!record) throw new Error('Embed nicht gefunden.');
      const channel = await guild.channels.fetch(record.channel_id);
      const message = await channel.messages.fetch(record.message_id);
      const payload = await persistEmbedImages({ ...record.payload, ...(p.embed || {}) }, guild.id);
      await message.edit({ components: [embedV2(payload)], flags: 32768, allowedMentions: { parse: [] } });
      await supabaseRequest('bww_embed_messages?id=eq.' + record.id, { method: 'PATCH', body: JSON.stringify({ payload, updated_by: action.created_by, updated_at: new Date().toISOString() }) });
      return;
    }
    case 'unit_roster_refresh':
      await refreshUnitRoster(guild);
      return;
    case 'role_request_panel_sync': {
      const current=await getGuildSettings(guild.id);current.roleRequests=current.roleRequests||{panels:{},pending:{}};current.roleRequests.panels=current.roleRequests.panels||{};
      const requestedId=String(p.panel_id||''),existing=requestedId?current.roleRequests.panels[requestedId]:null;
      if(p.operation==='delete'){
        if(!existing)throw new Error('Panel nicht gefunden.');
        const oldChannel=await guild.channels.fetch(existing.channelId).catch(()=>null);
        const oldMessage=oldChannel?.messages&&existing.messageId?await oldChannel.messages.fetch(existing.messageId).catch(()=>null):null;
        if(oldMessage)await oldMessage.delete();
        delete current.roleRequests.panels[requestedId];await saveGuildSettings(guild.id,current,action.created_by);return;
      }
      const roleIds=[...new Set((p.role_ids||[]).map(String))];if(!roleIds.length||roleIds.length>250)throw new Error('Ungültige Anzahl anfragbarer Rollen.');
      const botMember=await guild.members.fetchMe(),roleSettings={},guildRoles={};
      for(const rid of roleIds){
        const role=guild.roles.cache.get(rid)||await guild.roles.fetch(rid).catch(()=>null);
        if(!role||role.managed||role.id===guild.id||botMember.roles.highest.comparePositionTo(role)<=0)throw new Error('Eine anfragbare Rolle ist ungültig oder steht über der Bot-Rolle.');
        guildRoles[rid]={name:role.name};const cfg=p.role_settings?.[rid]||{},reviewerRoleIds=[...new Set((cfg.reviewerRoleIds||[]).map(String))];
        if(!reviewerRoleIds.length||reviewerRoleIds.some(x=>!guild.roles.cache.has(x)||x===guild.id))throw new Error('Bearbeiterrollen fehlen für '+role.name+'.');
        const logChannel=await guild.channels.fetch(String(cfg.logChannelId||p.log_channel_id)).catch(()=>null);
        if(!logChannel?.isTextBased()||!logChannel.send||!logChannel.permissionsFor(botMember)?.has(['ViewChannel','SendMessages','EmbedLinks']))throw new Error('Ein Zielkanal ist nicht verfügbar oder dem Bot fehlen Rechte.');
        roleSettings[rid]={reviewerRoleIds,logChannelId:logChannel.id};
      }
      const target=await guild.channels.fetch(String(p.channel_id||existing?.channelId||'')).catch(()=>null),fallback=await guild.channels.fetch(String(p.log_channel_id||'')).catch(()=>null);
      if(!target?.isTextBased()||!target.send||!fallback?.isTextBased()||!fallback.send||![target,fallback].every(ch=>ch.permissionsFor(botMember)?.has(['ViewChannel','SendMessages','EmbedLinks'])))throw new Error('Panel- oder Standard-Logkanal nicht verfügbar oder dem Bot fehlen Rechte.');
      let id=requestedId,message=null;
      if(p.operation==='update'){
        if(!existing)throw new Error('Panel nicht gefunden.');
        const oldChannel=await guild.channels.fetch(existing.channelId).catch(()=>null);
        message=oldChannel?.messages&&existing.messageId?await oldChannel.messages.fetch(existing.messageId).catch(()=>null):null;
        if(!message)throw new Error('Panel-Nachricht nicht gefunden.');
        if(oldChannel.id!==target.id){await message.delete();message=null;}
      }else if(p.operation!=='create')throw new Error('Unbekannte Panel-Aktion.');
      const panel={channelId:target.id,logChannelId:fallback.id,roleIds,roleSettings,title:String(p.title||'Rollen anfragen').slice(0,200),description:String(p.description||'').slice(0,3500),guildRoles,createdBy:existing?.createdBy||action.created_by,createdAt:existing?.createdAt||new Date().toISOString()};
      const embed=new EmbedBuilder().setColor(0x5865F2).setTitle(panel.title).setDescription(panel.description||'Wähle eine Rolle aus der Liste und begründe deine Anfrage.').addFields({name:'Verfügbare Rollen ('+roleIds.length+')',value:roleIds.slice(0,12).map(rid=>'• '+guildRoles[rid].name).join('\n')+(roleIds.length>12?'\n… weitere Rollen im Auswahlmenü.':'')});
      if(!message){message=await target.send({embeds:[embed],components:[],allowedMentions:{parse:[]}});id=message.id;}
      const makeRows=(page=0)=>{const count=Math.max(1,Math.ceil(roleIds.length/25)),safe=Math.max(0,Math.min(count-1,page)),menu=new StringSelectMenuBuilder().setCustomId('bww_rr_select_'+id).setPlaceholder('Gewünschte Rolle auswählen …').setMinValues(1).setMaxValues(1).addOptions(roleIds.slice(safe*25,(safe+1)*25).map(rid=>({label:guildRoles[rid].name.slice(0,100),value:rid})));const rows=[new ActionRowBuilder().addComponents(menu)];if(count>1)rows.push(new ActionRowBuilder().addComponents(new ButtonBuilder().setCustomId('bww_rr_page_'+id+'_'+(safe-1)).setLabel('Zurück').setStyle(ButtonStyle.Secondary).setDisabled(safe===0),new ButtonBuilder().setCustomId('bww_rr_page_'+id+'_'+(safe+1)).setLabel('Weiter').setStyle(ButtonStyle.Secondary).setDisabled(safe>=count-1)));return rows;};
      await message.edit({embeds:[embed],components:makeRows(),allowedMentions:{parse:[]}});
      panel.messageId=message.id;
      if(requestedId&&requestedId!==id)delete current.roleRequests.panels[requestedId];
      current.roleRequests.panels[id]=panel;await saveGuildSettings(guild.id,current,action.created_by);return;
    }
    case 'giveaway_create': {
      const channelId = String(p.channel_id || '');
      const channel = await guild.channels.fetch(channelId);
      if (!channel || !channel.isTextBased() || !channel.send) throw new Error('Der ausgewählte Kanal ist kein unterstützter Textkanal.');
      const requiredRoleId = String(p.required_role_id || '');
      const bonusRoleId = String(p.bonus_role_id || '');
      if (requiredRoleId && !guild.roles.cache.has(requiredRoleId)) throw new Error('Die Pflichtrolle existiert nicht mehr.');
      if (bonusRoleId && !guild.roles.cache.has(bonusRoleId)) throw new Error('Die Bonusrolle existiert nicht mehr.');
      await startGiveaway(channel, p.prize, p.duration_ms, p.winner_count, {
        guildId: guild.id,
        createdBy: action.created_by,
        conditions: p.conditions || '',
        requiredRoleId,
        bonusRoleId,
        bonusEntries: p.bonus_entries || 0
      });
      return;
    }
    case 'giveaway_end': {
      const giveaway = loadGiveaways().find(item => item.id === String(p.id || '') && String(item.guildId) === String(guild.id));
      if (!giveaway || !giveaway.active) throw new Error('Aktives Giveaway nicht gefunden.');
      await finalizeGiveaway(client, giveaway, action.created_by);
      return;
    }
    case 'giveaway_reroll': {
      const giveaway = loadGiveaways().find(item => item.id === String(p.id || '') && String(item.guildId) === String(guild.id));
      if (!giveaway || giveaway.active) throw new Error('Beendetes Giveaway nicht gefunden.');
      const result = await rerollGiveaway(client, giveaway.id, action.created_by);
      if (!result.ok) throw new Error(result.error || 'Reroll fehlgeschlagen.');
      return;
    }
    case 'giveaway_delete':
      await deleteGiveaway(client, String(p.id || ''), action.created_by, guild.id);
      return;
    case 'raid_lockdown':
      await lockdownGuild(guild, action.created_by, p.reason || 'Dashboard-Lockdown');
      return;
    case 'raid_restore':
      if (!await restoreGuild(guild, action.created_by)) throw new Error('Kein aktiver Lockdown gefunden.');
      return;
    case 'dm_thread': {
      const user = await client.users.fetch(p.user_id);
      await openDmThread(guild.id, action.created_by, user, p.content, p.max_replies ?? 5);
      return;
    }
    case 'dm_send': {
      const user = await client.users.fetch(p.user_id);
      await user.send({ content: String(p.content || '').slice(0, 1800), allowedMentions: { parse: [] } });
      return;
    }
    default:
      throw new Error('Unbekannte Dashboard-Aktion: ' + action.action);
  }
}
async function processDashboardActions(client) {
  const response = await supabaseRequest('bww_dashboard_actions?select=*&status=eq.pending&order=created_at.asc&limit=10', { headers: { Prefer: 'return=representation' } });
  if (!response) return;
  const actions = await response.json();
  for (const action of actions) {
    const claim = await supabaseRequest('bww_dashboard_actions?id=eq.' + action.id + '&status=eq.pending', { method: 'PATCH', headers: { Prefer: 'return=representation' }, body: JSON.stringify({ status: 'processing' }) });
    if (!(await claim.json()).length) continue;
    try {
      await processAction(client, action);
      await supabaseRequest('bww_dashboard_actions?id=eq.' + action.id, { method: 'PATCH', body: JSON.stringify({ status: 'completed', processed_at: new Date().toISOString(), error: null }) });
    } catch (error) {
      await supabaseRequest('bww_dashboard_actions?id=eq.' + action.id, { method: 'PATCH', body: JSON.stringify({ status: 'failed', processed_at: new Date().toISOString(), error: String(error.message).slice(0, 1000) }) }).catch(() => {});
    }
  }
}
module.exports = { issueDashboardCode, processDashboardActions, hashCode };
