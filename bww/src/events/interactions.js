const { ContainerBuilder, TextDisplayBuilder, SeparatorBuilder, SeparatorSpacingSize, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder, RoleSelectMenuBuilder, ChannelSelectMenuBuilder, AttachmentBuilder, EmbedBuilder, ModalBuilder, LabelBuilder, FileUploadBuilder, TextInputBuilder, TextInputStyle, GatewayIntentBits, PermissionFlagsBits, MessageFlags } = require('discord.js');
const { isAllowed, commands } = require('../commands');
const { logCommand, publishCommandCatalog } = require('../utils/auditLogs');
const { lookupDiscordUser, requestDiscordAccess, syncDiscordUser } = require('../utils/rover');
const { getGuildSettings, saveGuildSettings, supabaseRequest } = require('../utils/database');
const { embedV2, verifyComponents } = require('../utils/embeds');
const { loadGiveaways, saveGiveaways, giveawayContainer, startGiveaway, finalizeGiveaway, rerollGiveaway, updateGiveawayMessage, recordGiveawayEvent, recordGiveawayEntry, getGiveawayAudit } = require('../utils/giveaway');
const { getPanel, setPanel, deletePanel, loadPanels, panelContainer, buttonResponseContainer, addPanelMessage } = require('../utils/panels');
const { createStatusMessage } = require('../utils/status');
const { saveDiscordAttachment, persistEmbedImages } = require('../utils/recurringImages');
const { handleUnitCommand, listUnits } = require('../utils/units');
const { issueDashboardCode } = require('../utils/dashboardActions');
const { sendProtectedLockdownCode, verifyProtectedLockdownCode } = require('../utils/protectedMemberLockdown');
const { getRaidSettings, saveRaidSettings, lockdownGuild, restoreGuild } = require('../utils/raidProtection');
const { openDmThread, closeDmThread } = require('../utils/dmRelay');
const personnel = require('../utils/personnel');
const { createServerBackup, restoreServerBackup } = require('../utils/serverBackup');
const { saveServerBackup, listServerBackups, getServerBackup } = require('../utils/serverBackupStorage');
const backupRestoreSelections = new Map();
const { setupHoneypot } = require('../utils/honeypot');
const { sendModerationDM, MODERATION_ACTIONS } = require('../utils/moderationDms');

const EPHEMERAL = { flags: MessageFlags.Ephemeral };
const V2 = MessageFlags.IsComponentsV2;
const EPHEMERAL_V2 = MessageFlags.IsComponentsV2 | MessageFlags.Ephemeral;
const embedModalDrafts = new Map();
function embedDraftKey(guildId, userId) { return String(guildId) + ':' + String(userId); }
function buildEmbedModal() {
  const modal = new ModalBuilder().setCustomId('bww_embed_create_modal').setTitle('Components-V2-Embed erstellen');
  const title = new TextInputBuilder().setCustomId('title').setStyle(TextInputStyle.Short).setPlaceholder('Überschrift des Embeds (optional)').setRequired(false).setMaxLength(256);
  const text = new TextInputBuilder().setCustomId('text').setStyle(TextInputStyle.Paragraph).setPlaceholder('Schreibe hier den Inhalt deiner Nachricht …').setRequired(true).setMaxLength(4000);
  const imageUpload = new FileUploadBuilder().setCustomId('image_upload').setMinValues(0).setMaxValues(1).setRequired(false);
  const thumbnailUpload = new FileUploadBuilder().setCustomId('thumbnail_upload').setMinValues(0).setMaxValues(1).setRequired(false);

  modal.addLabelComponents(
    new LabelBuilder().setLabel('Titel').setDescription('Optionale Überschrift').setTextInputComponent(title),
    new LabelBuilder().setLabel('Text / Inhalt').setDescription('Der Text deiner Embed-Nachricht').setTextInputComponent(text),
    new LabelBuilder().setLabel('Großes Bild').setDescription('Bild direkt vom PC oder Handy auswählen (optional)').setFileUploadComponent(imageUpload),
    new LabelBuilder().setLabel('Thumbnail').setDescription('Kleines Vorschaubild direkt hochladen (optional)').setFileUploadComponent(thumbnailUpload)
  );
  return modal;
}
function buildEmbedColorMenu() {
  const colors = [
    { label: 'Standard (Dunkelgrau)', value: 'default', description: 'Die normale BWW-Standardfarbe' },
    { label: 'Blau', value: '#3498DB', description: 'Klassisches Blau' },
    { label: 'Rot', value: '#E74C3C', description: 'Kräftiges Rot' },
    { label: 'Grün', value: '#2ECC71', description: 'Grün' },
    { label: 'Gelb', value: '#F1C40F', description: 'Gelb' },
    { label: 'Orange', value: '#E67E22', description: 'Orange' },
    { label: 'Lila', value: '#9B59B6', description: 'Lila' },
    { label: 'Türkis', value: '#1ABC9C', description: 'Türkis' },
    { label: 'Rosa', value: '#E84393', description: 'Rosa' }
  ];
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId('bww_embed_color')
      .setPlaceholder('Farbe für dein Embed auswählen …')
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(colors)
  );
}
function buildEmbedDraftButtons() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('bww_embed_send').setLabel('Embed senden').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('bww_embed_footer').setLabel('Footer hinzufügen').setStyle(ButtonStyle.Secondary)
  );
}
function buildEmbedFooterModal() {
  const modal = new ModalBuilder().setCustomId('bww_embed_footer_modal').setTitle('Embed-Footer festlegen');
  const footer = new TextInputBuilder().setCustomId('footer').setLabel('Footer (optional)').setStyle(TextInputStyle.Short).setPlaceholder('Text am unteren Rand …').setRequired(false).setMaxLength(1000);
  modal.addComponents(new ActionRowBuilder().addComponents(footer));
  return modal;
}


async function sendEmbedDraft(interaction, draft, key) {
  try {
    const payload = await persistEmbedImages(draft, interaction.guildId);
    const container = embedV2(payload);
    const message = await interaction.channel.send({ components: [container], flags: V2, allowedMentions: { parse: [] } });
    await supabaseRequest('bww_embed_messages', { method: 'POST', body: JSON.stringify({ guild_id: interaction.guildId, channel_id: interaction.channelId, message_id: message.id, payload, created_by: interaction.user.id }) });
    embedModalDrafts.delete(key);
    return interaction.reply({ content: '✅ Components-V2-Embed gesendet und für spätere Bearbeitung gespeichert. Nachrichten-ID: ' + message.id, ...EPHEMERAL });
  } catch (err) {
    return interaction.reply({ content: '❌ Components-V2-Embed konnte nicht gesendet werden: ' + err.message, ...EPHEMERAL });
  }
}
function buildCommandHelpPage(page = 0) {
  const entries = [];
  for (const command of commands) {
    const subcommands = (command.options || []).filter(option => option.type === 1);
    if (subcommands.length) {
      for (const subcommand of subcommands) {
        entries.push({ name: '/' + command.name + ' ' + subcommand.name, description: subcommand.description || command.description || 'Keine Beschreibung vorhanden.' });
      }
    } else {
      entries.push({ name: '/' + command.name, description: command.description || 'Keine Beschreibung vorhanden.' });
    }
  }
  const pageSize = 8;
  const pageCount = Math.max(1, Math.ceil(entries.length / pageSize));
  const safePage = Math.max(0, Math.min(pageCount - 1, page));
  const lines = entries.slice(safePage * pageSize, (safePage + 1) * pageSize)
    .map(entry => '**' + entry.name + '**\n' + entry.description);
  const components = [];
  if (pageCount > 1) {
    components.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('bww_help_commands_' + (safePage - 1)).setLabel('Zurück').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
      new ButtonBuilder().setCustomId('bww_help_commands_' + (safePage + 1)).setLabel('Weiter').setStyle(ButtonStyle.Primary).setDisabled(safePage >= pageCount - 1)
    ));
  }
  return {
    content: '## BWW – Command-Übersicht\nAlle verfügbaren Befehle mit Kurzbeschreibung.\n\n' + lines.join('\n\n') + '\n\nSeite **' + (safePage + 1) + '/' + pageCount + '** · **' + entries.length + '** Befehle',
    components
  };
}

function selfRoleIsAssignable(role, botMember) {
  if (!role || role.managed || role.id === role.guild.id) return false;
  if (!botMember || botMember.roles.highest.comparePositionTo(role) <= 0) return false;
  const dangerous = PermissionFlagsBits.Administrator | PermissionFlagsBits.ManageGuild |
    PermissionFlagsBits.ManageRoles | PermissionFlagsBits.ManageChannels |
    PermissionFlagsBits.ManageMessages | PermissionFlagsBits.ManageWebhooks |
    PermissionFlagsBits.ManageEvents | PermissionFlagsBits.ManageNicknames |
    PermissionFlagsBits.ManageThreads | PermissionFlagsBits.ManageGuildExpressions |
    PermissionFlagsBits.KickMembers | PermissionFlagsBits.BanMembers |
    PermissionFlagsBits.ModerateMembers | PermissionFlagsBits.MentionEveryone;
  return !role.permissions.any(dangerous);
}
function buildRoleRequestComponents(panel, panelId, page = 0) {
  const roleIds = Array.isArray(panel.roleIds) ? panel.roleIds : [];
  const pageSize = 25;
  const pageCount = Math.max(1, Math.ceil(roleIds.length / pageSize));
  const safePage = Math.max(0, Math.min(pageCount - 1, page));
  const pageIds = roleIds.slice(safePage * pageSize, (safePage + 1) * pageSize);
  const menu = new StringSelectMenuBuilder()
    .setCustomId('bww_rr_select_' + panelId)
    .setPlaceholder('Gewünschte Rolle auswählen …')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(pageIds.map(roleId => {
      const role = panel.guildRoles?.[roleId];
      return { label: String(role?.name || 'Rolle nicht verfügbar').slice(0, 100), value: roleId };
    }));
  const rows = [new ActionRowBuilder().addComponents(menu)];
  if (pageCount > 1) {
    rows.push(new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('bww_rr_page_' + panelId + '_' + (safePage - 1)).setLabel('Zurück').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
      new ButtonBuilder().setCustomId('bww_rr_page_' + panelId + '_' + (safePage + 1)).setLabel('Weiter').setStyle(ButtonStyle.Secondary).setDisabled(safePage >= pageCount - 1)
    ));
  }
  return rows;
}
function hasGiveawayManagePermission(interaction, config) {
  if (interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return true;
  const roles = config.permissions['giveaway'] || [];
  return roles.some(id => interaction.member?.roles?.cache?.has(id));
}
module.exports = async (interaction, client) => {
  try {
  if (interaction.isAutocomplete()) {
    const focused = interaction.options.getFocused(true);
    if (focused.name === 'farbe') {
      const palette = [['Discord-Blau','#5865F2'],['Rot','#ED4245'],['Grün','#57F287'],['Gelb','#FEE75C'],['Lila','#9B59B6'],['Orange','#E67E22'],['Türkis','#1ABC9C'],['Pink','#EB459E'],['Weiß','#FFFFFF'],['Schwarz','#23272A'],['Dunkelgrau','#2F3136']];
      const raw = String(focused.value || '').trim();
      const query = raw.toLowerCase();
      const matches = palette.filter(([name,hex]) => name.toLowerCase().includes(query) || hex.toLowerCase().includes(query));
      const cleanHex = raw.replace(/^#/, '');
      if (/^[0-9a-fA-F]{6}$/.test(cleanHex)) matches.unshift(['Benutzerdefiniert', `#${cleanHex.toUpperCase()}`]);
      return interaction.respond(matches.slice(0,25).map(([name,value]) => ({ name: `${name} (${value})`, value })));
    }
    return interaction.respond([]);
  }
  const config = await getGuildSettings(interaction.guildId);
  if (interaction.isModalSubmit() && interaction.customId.startsWith('bww_moderation_dm_modal_')) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen Moderations-DMs bearbeiten.', ...EPHEMERAL });
    const action = interaction.customId.slice('bww_moderation_dm_modal_'.length);
    if (!MODERATION_ACTIONS.includes(action)) return interaction.reply({ content: '❌ Ungültige Moderationsaktion.', ...EPHEMERAL });
    const title = interaction.fields.getTextInputValue('title').trim();
    const message = interaction.fields.getTextInputValue('message').trim();
    const appealUrl = interaction.fields.getTextInputValue('appeal_url').trim();
    if (!title || !message) return interaction.reply({ content: '❌ Titel und Nachricht dürfen nicht leer sein.', ...EPHEMERAL });
    if (appealUrl) {
      try { const parsed = new URL(appealUrl); if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('invalid protocol'); }
      catch { return interaction.reply({ content: '❌ Der Antragslink muss eine gültige HTTP- oder HTTPS-URL sein.', ...EPHEMERAL }); }
    }
    config.moderationDms ||= {};
    config.moderationDms[action] = { ...(config.moderationDms[action] || {}), enabled: true, title, message, appealUrl };
    await saveGuildSettings(interaction.guildId, config, interaction.user.id);
    return interaction.reply({ content: '✅ Die DM-Vorlage für **' + action + '** wurde gespeichert und aktiviert.\n\nPlatzhalter: `{server}`, `{user}`, `{username}`, `{moderator}`, `{reason}`, `{action}`, `{appeal_url}`, `{date}`.', ...EPHEMERAL });
  }
  if (interaction.isModalSubmit() && interaction.customId === 'bww_embed_create_modal') {
    const key = embedDraftKey(interaction.guildId, interaction.user.id);
    const previous = embedModalDrafts.get(key) || {};
    const imageAttachment = interaction.fields.getUploadedFiles('image_upload')?.first();
    const thumbnailAttachment = interaction.fields.getUploadedFiles('thumbnail_upload')?.first();
    let image = previous.image || '';
    let thumbnail = '';
    try {
      if (imageAttachment) image = await saveDiscordAttachment(imageAttachment, interaction.guildId);
      if (thumbnailAttachment) thumbnail = await saveDiscordAttachment(thumbnailAttachment, interaction.guildId);
    } catch (error) {
      return interaction.reply({ content: '❌ Bild konnte nicht dauerhaft gespeichert werden: ' + error.message, ...EPHEMERAL });
    }
    const draft = {
      title: interaction.fields.getTextInputValue('title').trim(),
      description: interaction.fields.getTextInputValue('text').trim(),
      image,
      thumbnail,
      color: '',
      footer: ''
    };
    if (!draft.description) return interaction.reply({ content: '❌ Der Embed-Text darf nicht leer sein.', ...EPHEMERAL });
    embedModalDrafts.set(key, draft);
    return interaction.reply({
      content: '✅ Deine Embed-Daten wurden übernommen. Wähle jetzt eine Farbe aus der Liste aus. Du musst keinen HEX-Code kennen.',
      components: [buildEmbedColorMenu()],
      ...EPHEMERAL
    });
  }
  if (interaction.isStringSelectMenu() && interaction.customId === 'bww_backup_restore_select') {
    const key = String(interaction.guildId) + ':' + String(interaction.user.id);
    const selection = backupRestoreSelections.get(key);
    if (!selection) return interaction.reply({ content: '❌ Diese Backup-Auswahl ist abgelaufen. Starte /server-restore erneut.', ...EPHEMERAL });
    const index = Number(interaction.values?.[0]);
    const backup = selection.backups[index];
    if (!backup) return interaction.reply({ content: '❌ Das ausgewählte Backup wurde nicht gefunden.', ...EPHEMERAL });
    backupRestoreSelections.delete(key);
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const buffer = await getServerBackup(interaction.guildId, backup.filename, backup.storage);
      const result = await restoreServerBackup(interaction.guild, buffer, { mode: selection.mode, preserveChannelId: interaction.channelId });
      const warningText = result.warnings.length ? '\n\n**Hinweise (' + result.warnings.length + '):**\n' + result.warnings.slice(0, 8).map(item => '• ' + item).join('\n') : '';
      return interaction.editReply({ content: '✅ **Backup-Wiederherstellung abgeschlossen.**\nBackup: **' + backup.filename + '**\nSpeicher: **' + (backup.storage === 'supabase' ? 'Supabase' : 'KataBump') + '**\n• Rollen erstellt: **' + result.roles + '**\n• Kanäle/Kategorien erstellt: **' + result.channels + '**\n• Emojis wiederhergestellt: **' + result.emojis + '**\n• Sticker wiederhergestellt: **' + result.stickers + '**\n• Aktualisiert: **' + result.updated + '**\n• Übersprungen: **' + result.skipped + '**\n• Zusätzliche Kanäle gelöscht: **' + result.deletedChannels + '**\n• Zusätzliche Rollen gelöscht: **' + result.deletedRoles + '**' + warningText + '\n\n' + (selection.mode === 'exact' ? 'Exakt-Modus: Zusätzliche Rollen und Kanäle wurden gelöscht, soweit die Wiederherstellung vollständig war.' : 'Abgleich-Modus: Zusätzliche Rollen und Kanäle bleiben erhalten.') });
    } catch (error) {
      console.error('[BWW Backup] Wiederherstellung fehlgeschlagen:', error.stack || error.message);
      return interaction.editReply({ content: '❌ Wiederherstellung fehlgeschlagen: ' + String(error.message || error).slice(0, 500) });
    }
  }
  if (interaction.isStringSelectMenu() && interaction.customId === 'bww_embed_color') {
    const key = embedDraftKey(interaction.guildId, interaction.user.id);
    const draft = embedModalDrafts.get(key);
    if (!draft) return interaction.reply({ content: '❌ Dein Embed-Entwurf ist abgelaufen. Starte /embed erneut.', ...EPHEMERAL });
    const selected = interaction.values[0];
    draft.color = selected === 'default' ? '' : selected;
    const label = selected === 'default'
      ? 'Standard (Dunkelgrau)'
      : ({ '#3498DB': 'Blau', '#E74C3C': 'Rot', '#2ECC71': 'Grün', '#F1C40F': 'Gelb', '#E67E22': 'Orange', '#9B59B6': 'Lila', '#1ABC9C': 'Türkis', '#E84393': 'Rosa' }[selected] || 'Ausgewählt');
    return interaction.update({
      content: '🎨 Embed-Farbe: **' + label + '**. Du kannst das Embed jetzt senden oder noch einen Footer hinzufügen.',
      components: [buildEmbedDraftButtons()]
    });
  }
  if (interaction.isModalSubmit() && interaction.customId === 'bww_embed_footer_modal') {
    const key = embedDraftKey(interaction.guildId, interaction.user.id);
    const draft = embedModalDrafts.get(key);
    if (!draft) return interaction.reply({ content: '❌ Dein Embed-Entwurf ist abgelaufen. Starte /embed erneut.', ...EPHEMERAL });
    draft.footer = interaction.fields.getTextInputValue('footer').trim();
    return sendEmbedDraft(interaction, draft, key);
  }
  if (interaction.isButton() && ['bww_embed_send', 'bww_embed_footer'].includes(interaction.customId)) {
    const key = embedDraftKey(interaction.guildId, interaction.user.id);
    const draft = embedModalDrafts.get(key);
    if (!draft) return interaction.reply({ content: '❌ Dein Embed-Entwurf ist nicht mehr verfügbar. Starte /embed erneut.', ...EPHEMERAL });
    if (interaction.customId === 'bww_embed_footer') return interaction.showModal(buildEmbedFooterModal());
    return sendEmbedDraft(interaction, draft, key);
  }
  if (interaction.isModalSubmit() && interaction.customId === 'bww_giveaway_create_modal') {
    try {
      const prize = interaction.fields.getTextInputValue('prize').trim();
      const description = interaction.fields.getTextInputValue('description').trim();
      const durationText = interaction.fields.getTextInputValue('duration').trim().toLowerCase();
      const winners = Number(interaction.fields.getTextInputValue('winners'));
      const durationMatch = durationText.match(/^(\d+)\s*(s|m|min|h|d|w)?$/);
      if (!durationMatch) return interaction.reply({ content: '❌ Ungültige Laufzeit. Beispiele: 30m, 2h, 3d.', ...EPHEMERAL });
      const unitMs = { s:1000, m:60000, min:60000, h:3600000, d:86400000, w:604800000 };
      const durationMs = Number(durationMatch[1]) * unitMs[durationMatch[2] || 's'];
      if (durationMs < 60000 || durationMs > 2592000000) return interaction.reply({ content: '❌ Die Laufzeit muss zwischen 1 Minute und 30 Tagen liegen.', ...EPHEMERAL });
      if (!Number.isInteger(winners) || winners < 1 || winners > 100) return interaction.reply({ content: '❌ Die Gewinnerzahl muss zwischen 1 und 100 liegen.', ...EPHEMERAL });
      const created = await startGiveaway(interaction.channel, prize, durationMs, winners, { guildId: interaction.guildId, createdBy: interaction.user.id, description });
      return interaction.reply({ content: '✅ Giveaway gestartet! ID: `' + created.id + '`', ...EPHEMERAL });
    } catch (error) {
      return interaction.reply({ content: '❌ Giveaway konnte nicht erstellt werden: ' + error.message, ...EPHEMERAL });
    }
  }
  if (interaction.isButton() && interaction.customId.startsWith('bww_selfrole_')) {
    const parts = interaction.customId.slice('bww_selfrole_'.length).split('_');
    const panelKey = parts.shift();
    const roleId = parts.join('_');
    const panel = config.selfRoles?.panels?.[panelKey];
    if (!panel || !roleId || !(panel.buttons || []).some(button => button.roleId === roleId)) return interaction.reply({ content: '❌ Dieses Self-Role-Panel ist nicht mehr gültig.', ...EPHEMERAL });
    const role = interaction.guild.roles.cache.get(roleId) || await interaction.guild.roles.fetch(roleId).catch(() => null);
    const botMember = await interaction.guild.members.fetchMe();
    if (!selfRoleIsAssignable(role, botMember)) return interaction.reply({ content: '❌ Diese Rolle kann nicht mehr selbst vergeben werden. Bitte informiere die Administration.', ...EPHEMERAL });
    const member = await interaction.guild.members.fetch(interaction.user.id);
    try {
      if (member.roles.cache.has(role.id)) {
        await member.roles.remove(role, 'Self-Role-Button');
        return interaction.reply({ content: '➖ Rolle **' + role.name + '** wurde entfernt.', ...EPHEMERAL });
      }
      await member.roles.add(role, 'Self-Role-Button');
      return interaction.reply({ content: '✅ Rolle **' + role.name + '** wurde hinzugefügt.', ...EPHEMERAL });
    } catch (error) {
      console.error('[BWW Self-Roles] Button-Rollenänderung fehlgeschlagen:', error.message);
      return interaction.reply({ content: '❌ Die Rolle konnte nicht geändert werden. Prüfe meine Berechtigung „Rollen verwalten“ und die Rollenposition.', ...EPHEMERAL });
    }
  }
  if (interaction.isButton() && interaction.customId === 'bww_verify') {
    if (!config.verify.roleId) return interaction.reply({ content: '❌ Keine Verifizierungsrolle eingerichtet.', ...EPHEMERAL });
    const role = interaction.guild.roles.cache.get(config.verify.roleId) || await interaction.guild.roles.fetch(config.verify.roleId).catch(() => null);
    if (!role) return interaction.reply({ content: '❌ Die Verifizierungsrolle existiert nicht mehr.', ...EPHEMERAL });
    if (interaction.member.roles.cache.has(role.id)) return interaction.reply({ content: '✅ Du bist bereits verifiziert.', ...EPHEMERAL });
    try { await interaction.member.roles.add(role); } catch { return interaction.reply({ content: '❌ Ich konnte die Rolle nicht vergeben. Prüfe meine Rollenposition.', ...EPHEMERAL }); }
    return interaction.reply({ content: '✅ Du wurdest erfolgreich verifiziert.', ...EPHEMERAL });
  }
  if (interaction.isButton() && interaction.customId.startsWith('bww_panel_')) {
    const parts = interaction.customId.split('_');
    const idx = parseInt(parts.pop(), 10);
    const name = parts.slice(2).join('_');
    const panel = getPanel(name);
    if (!panel || !panel.buttons[idx]) return interaction.reply({ content: '❌ Panel oder Button nicht gefunden.', ...EPHEMERAL });
    const button = panel.buttons[idx];
    const container = buttonResponseContainer(name, button);
    return interaction.reply({ components: [container], flags: EPHEMERAL_V2, allowedMentions: { parse: [] } });
  }
  if (interaction.isButton() && interaction.customId.startsWith('bww_giveaway_')) {
    const parts = interaction.customId.split('_'); const action = parts[2]; const id = parts.slice(3).join('_');
    if (!['join', 'leave'].includes(action)) return;
    const list = loadGiveaways(); const g = list.find(x => x.id === id);
    if (action === 'join') {
      if (!g || !g.active) return interaction.reply({ content: '❌ Dieses Giveaway ist bereits beendet.', ...EPHEMERAL });
      if (g.entries.includes(interaction.user.id)) return interaction.reply({ content: '❌ Du nimmst bereits teil.', ...EPHEMERAL });
      g.entries.push(interaction.user.id); g.entryCounts ||= {}; g.entryCounts[interaction.user.id] = 1; saveGiveaways(list);
      await recordGiveawayEntry(g, interaction.user.id, 'join', 1);
      await recordGiveawayEvent(g, interaction.user.id, 'joined', { entryCount: 1 });
      await updateGiveawayMessage(client, g);
      return interaction.reply({ content: '🎉 Du nimmst jetzt am Giveaway teil!', ...EPHEMERAL });
    }
    if (action === 'leave') {
      if (!g || !g.active) return interaction.reply({ content: '❌ Dieses Giveaway ist bereits beendet.', ...EPHEMERAL });
      const idx = g.entries.indexOf(interaction.user.id); if (idx === -1) return interaction.reply({ content: '❌ Du nimmst nicht an diesem Giveaway teil.', ...EPHEMERAL });
      g.entries.splice(idx, 1); if (g.entryCounts) delete g.entryCounts[interaction.user.id]; saveGiveaways(list);
      await recordGiveawayEntry(g, interaction.user.id, 'leave');
      await recordGiveawayEvent(g, interaction.user.id, 'left');
      await updateGiveawayMessage(client, g);
      return interaction.reply({ content: '👋 Du hast das Giveaway verlassen.', ...EPHEMERAL });
    }

  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('bww_selfroles_')) {
    const messageId = interaction.customId.slice('bww_selfroles_'.length);
    const panel = config.selfRoles?.panels?.[messageId];
    if (!panel || interaction.message?.id !== messageId) return interaction.reply({ content: '❌ Dieses Self-Role-Panel ist nicht mehr konfiguriert.', ...EPHEMERAL });
    const botMember = await interaction.guild.members.fetchMe();
    const member = await interaction.guild.members.fetch(interaction.user.id);
    const configuredRoles = [];
    for (const roleId of panel.roleIds || []) {
      const role = interaction.guild.roles.cache.get(roleId) || await interaction.guild.roles.fetch(roleId).catch(() => null);
      if (role && selfRoleIsAssignable(role, botMember)) configuredRoles.push(role);
    }
    if (!configuredRoles.length) return interaction.reply({ content: '❌ Für dieses Panel sind keine gültigen, vom Bot verwaltbaren Rollen mehr vorhanden.', ...EPHEMERAL });
    const allowedIds = new Set(configuredRoles.map(role => role.id));
    const selectedIds = new Set(interaction.values.filter(id => allowedIds.has(id)));
    const removeIds = configuredRoles.filter(role => member.roles.cache.has(role.id) && !selectedIds.has(role.id)).map(role => role.id);
    const addIds = configuredRoles.filter(role => selectedIds.has(role.id) && !member.roles.cache.has(role.id)).map(role => role.id);
    try {
      if (removeIds.length) await member.roles.remove(removeIds, 'Self-Role-Auswahl');
      if (addIds.length) await member.roles.add(addIds, 'Self-Role-Auswahl');
      const selectedNames = configuredRoles.filter(role => selectedIds.has(role.id)).map(role => role.name);
      return interaction.reply({ content: selectedNames.length ? '✅ Deine Rollen wurden aktualisiert: ' + selectedNames.map(name => '**' + name + '**').join(', ') : '✅ Deine Self-Rollen wurden entfernt.', ...EPHEMERAL });
    } catch (error) {
      console.error('[BWW Self-Roles] Rollenänderung fehlgeschlagen:', error.message);
      return interaction.reply({ content: '❌ Rollen konnten nicht geändert werden. Prüfe die Rollenposition und die Berechtigung „Rollen verwalten“ des Bots.', ...EPHEMERAL });
    }
  }

  if (interaction.isButton() && interaction.customId.startsWith('bww_rr_page_')) {
    const suffix = interaction.customId.slice('bww_rr_page_'.length);
    const splitAt = suffix.lastIndexOf('_');
    const panelId = suffix.slice(0, splitAt);
    const page = Number(suffix.slice(splitAt + 1));
    const panel = config.roleRequests?.panels?.[panelId];
    if (!panel || interaction.message?.id !== panelId || !Number.isInteger(page)) {
      return interaction.reply({ content: '❌ Dieses Rollen-Anfrage-Panel ist nicht mehr gültig.', ...EPHEMERAL });
    }
    const roleIds = Array.isArray(panel.roleIds) ? panel.roleIds : [];
    const start = page * 25;
    const pageIds = roleIds.slice(start, start + 25);
    if (!pageIds.length) return interaction.reply({ content: '❌ Diese Seite enthält keine Rollen.', ...EPHEMERAL });
    const roles = await Promise.all(pageIds.map(id => interaction.guild.roles.fetch(id).catch(() => null)));
    const menu = new StringSelectMenuBuilder()
      .setCustomId('bww_rr_select_' + panelId)
      .setPlaceholder('Gewünschte Rolle auswählen …')
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(roles.filter(Boolean).map(role => ({ label: role.name.slice(0, 100), value: role.id })));
    const pageCount = Math.ceil(roleIds.length / 25);
    const rows = [new ActionRowBuilder().addComponents(menu)];
    if (pageCount > 1) {
      rows.push(new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('bww_rr_page_' + panelId + '_' + (page - 1)).setLabel('Zurück').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId('bww_rr_page_' + panelId + '_' + (page + 1)).setLabel('Weiter').setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount - 1)
      ));
    }
    return interaction.update({ components: rows });
  }
  if (interaction.isStringSelectMenu() && interaction.customId.startsWith('bww_rr_select_')) {
    const panelId = interaction.customId.slice('bww_rr_select_'.length);
    const panel = config.roleRequests?.panels?.[panelId];
    if (!panel || interaction.message?.id !== panelId) return interaction.reply({ content: '❌ Dieses Rollen-Anfrage-Panel ist nicht mehr gültig.', ...EPHEMERAL });
    const roleId = interaction.values?.[0];
    if (!panel.roleIds?.includes(roleId)) return interaction.reply({ content: '❌ Diese Rolle gehört nicht zu diesem Panel.', ...EPHEMERAL });
    const role = interaction.guild.roles.cache.get(roleId) || await interaction.guild.roles.fetch(roleId).catch(() => null);
    if (!role) return interaction.reply({ content: '❌ Diese Rolle existiert nicht mehr.', ...EPHEMERAL });
    const modal = new ModalBuilder()
      .setCustomId('bww_rr_submit_' + panelId + '_' + roleId)
      .setTitle('Rolle anfragen');
    const reason = new TextInputBuilder()
      .setCustomId('reason')
      .setLabel('Warum möchtest du diese Rolle?')
      .setStyle(TextInputStyle.Paragraph)
      .setMinLength(10)
      .setMaxLength(1000)
      .setRequired(true)
      .setPlaceholder('Beschreibe kurz, warum du die Rolle benötigst …');
    modal.addComponents(new ActionRowBuilder().addComponents(reason));
    return interaction.showModal(modal);
  }
  if (interaction.isButton() && interaction.customId.startsWith('bww_rr_review_')) {
    const [, , , decision, requestId] = interaction.customId.split('_');
    if (!['accept', 'deny'].includes(decision)) return;
    const request = config.roleRequests?.pending?.[requestId];
    if (!request) return interaction.reply({ content: '❌ Diese Anfrage wurde bereits bearbeitet oder existiert nicht mehr.', ...EPHEMERAL });
    const reviewer = await interaction.guild.members.fetch(interaction.user.id);
    const allowedReviewerRoleIds = Array.isArray(request.reviewerRoleIds) && request.reviewerRoleIds.length ? request.reviewerRoleIds : [request.reviewerRoleId].filter(Boolean);
    if (!allowedReviewerRoleIds.some(roleId => reviewer.roles.cache.has(roleId))) {
      return interaction.reply({ content: '❌ Du besitzt keine der für diese Rollen-Anfrage freigegebenen Bearbeiter-Rollen.', ...EPHEMERAL });
    }
    const modal = new ModalBuilder()
      .setCustomId('bww_rr_decision_' + decision + '_' + requestId)
      .setTitle(decision === 'accept' ? 'Anfrage annehmen' : 'Anfrage ablehnen');
    const reason = new TextInputBuilder()
      .setCustomId('reason')
      .setLabel('Begründung der Entscheidung')
      .setStyle(TextInputStyle.Paragraph)
      .setMinLength(3)
      .setMaxLength(1000)
      .setRequired(true)
      .setPlaceholder('Begründung für die Entscheidung …');
    modal.addComponents(new ActionRowBuilder().addComponents(reason));
    return interaction.showModal(modal);
  }
  if (interaction.isModalSubmit() && interaction.customId.startsWith('bww_rr_submit_')) {
    const [, , , panelId, roleId] = interaction.customId.split('_');
    const panel = config.roleRequests?.panels?.[panelId];
    if (!panel || !panel.roleIds?.includes(roleId)) return interaction.reply({ content: '❌ Dieses Rollen-Anfrage-Panel ist nicht mehr gültig.', ...EPHEMERAL });
    const role = interaction.guild.roles.cache.get(roleId) || await interaction.guild.roles.fetch(roleId).catch(() => null);
    if (!role) return interaction.reply({ content: '❌ Die angefragte Rolle existiert nicht mehr.', ...EPHEMERAL });
    const member = await interaction.guild.members.fetch(interaction.user.id);
    if (member.roles.cache.has(roleId)) return interaction.reply({ content: 'ℹ️ Du besitzt diese Rolle bereits.', ...EPHEMERAL });
    const existing = Object.values(config.roleRequests?.pending || {}).find(item => item.userId === interaction.user.id && item.roleId === roleId);
    if (existing) return interaction.reply({ content: '⏳ Für diese Rolle liegt bereits eine offene Anfrage von dir vor.', ...EPHEMERAL });
    const roleSettings = panel.roleSettings?.[roleId] || {};
    const logChannel = await interaction.guild.channels.fetch(roleSettings.logChannelId || panel.logChannelId).catch(() => null);
    if (!logChannel?.isTextBased() || !logChannel.send) return interaction.reply({ content: '❌ Der konfigurierte Log-Kanal ist nicht verfügbar.', ...EPHEMERAL });
    const reasonText = interaction.fields.getTextInputValue('reason').trim();
    if (reasonText.length < 10) return interaction.reply({ content: '❌ Bitte gib eine aussagekräftige Begründung mit mindestens 10 Zeichen an.', ...EPHEMERAL });
    const requestId = require('crypto').randomBytes(6).toString('hex');
    const requestEmbed = new EmbedBuilder()
      .setColor(0x5865F2)
      .setTitle('Neue Rollen-Anfrage')
      .setDescription('Eine neue Rollen-Anfrage wartet auf Bearbeitung.')
      .addFields(
        { name: 'Antragsteller', value: '<@' + interaction.user.id + '> (' + interaction.user.tag + ')', inline: true },
        { name: 'Angefragte Rolle', value: '<@&' + roleId + '> · ' + role.name, inline: true },
        { name: 'Begründung', value: reasonText.slice(0, 1024) }
      )
      .setFooter({ text: 'Anfrage-ID: ' + requestId })
      .setTimestamp();
    const actions = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('bww_rr_review_accept_' + requestId).setLabel('Annehmen').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('bww_rr_review_deny_' + requestId).setLabel('Ablehnen').setStyle(ButtonStyle.Danger)
    );
    const logMessage = await logChannel.send({ embeds: [requestEmbed], components: [actions], allowedMentions: { parse: [] } });
    config.roleRequests = config.roleRequests || { panels: {}, pending: {} };
    config.roleRequests.pending = config.roleRequests.pending || {};
    config.roleRequests.pending[requestId] = {
      guildId: interaction.guildId,
      panelId,
      logChannelId: logChannel.id,
      logMessageId: logMessage.id,
      userId: interaction.user.id,
      roleId,
      reviewerRoleId: panel.roleSettings?.[roleId]?.reviewerRoleIds?.[0] || panel.reviewerRoleId,
      reviewerRoleIds: panel.roleSettings?.[roleId]?.reviewerRoleIds || [panel.reviewerRoleId],
      reason: reasonText,
      createdAt: new Date().toISOString()
    };
    await saveGuildSettings(interaction.guildId, config, interaction.user.id);
    return interaction.reply({ content: '✅ Deine Anfrage für **' + role.name + '** wurde an das zuständige Team gesendet.', ...EPHEMERAL });
  }
  if (interaction.isModalSubmit() && interaction.customId.startsWith('bww_rr_decision_')) {
    const [, , , decision, requestId] = interaction.customId.split('_');
    if (!['accept', 'deny'].includes(decision)) return;
    const request = config.roleRequests?.pending?.[requestId];
    if (!request) return interaction.reply({ content: '❌ Diese Anfrage wurde bereits bearbeitet oder existiert nicht mehr.', ...EPHEMERAL });
    const reviewer = await interaction.guild.members.fetch(interaction.user.id);
    const allowedReviewerRoleIds = Array.isArray(request.reviewerRoleIds) && request.reviewerRoleIds.length ? request.reviewerRoleIds : [request.reviewerRoleId].filter(Boolean);
    if (!allowedReviewerRoleIds.some(roleId => reviewer.roles.cache.has(roleId))) {
      return interaction.reply({ content: '❌ Du besitzt keine der für diese Rollen-Anfrage freigegebenen Bearbeiter-Rollen.', ...EPHEMERAL });
    }
    const reasonText = interaction.fields.getTextInputValue('reason').trim();
    if (reasonText.length < 3) return interaction.reply({ content: '❌ Bitte gib eine Begründung mit mindestens 3 Zeichen an.', ...EPHEMERAL });
    const role = await interaction.guild.roles.fetch(request.roleId).catch(() => null);
    const target = await interaction.guild.members.fetch(request.userId).catch(() => null);
    if (!target) return interaction.reply({ content: '❌ Der Antragsteller ist nicht mehr auf dem Server. Die Anfrage bleibt offen.', ...EPHEMERAL });
    if (decision === 'accept') {
      if (!role) return interaction.reply({ content: '❌ Die angefragte Rolle existiert nicht mehr. Die Anfrage bleibt offen.', ...EPHEMERAL });
      const botMember = await interaction.guild.members.fetchMe();
      if (role.managed || role.id === interaction.guild.id || botMember.roles.highest.comparePositionTo(role) <= 0) {
        return interaction.reply({ content: '❌ Der Bot kann diese Rolle aufgrund der Rollen-Hierarchie nicht vergeben. Die Anfrage bleibt offen.', ...EPHEMERAL });
      }
      if (!target.roles.cache.has(role.id)) await target.roles.add(role, 'Rollen-Anfrage angenommen durch ' + interaction.user.tag);
    }
    const logChannel = await interaction.guild.channels.fetch(request.logChannelId).catch(() => null);
    const logMessage = logChannel?.messages ? await logChannel.messages.fetch(request.logMessageId).catch(() => null) : null;
    const resultTitle = decision === 'accept' ? 'Rollen-Anfrage angenommen' : 'Rollen-Anfrage abgelehnt';
    const resultEmbed = new EmbedBuilder()
      .setColor(decision === 'accept' ? 0x57F287 : 0xED4245)
      .setTitle(resultTitle)
      .setDescription('Die Anfrage wurde von <@' + interaction.user.id + '> bearbeitet.')
      .addFields(
        { name: 'Antragsteller', value: '<@' + request.userId + '>', inline: true },
        { name: 'Rolle', value: '<@&' + request.roleId + '>', inline: true },
        { name: 'Begründung des Antragstellers', value: String(request.reason || '—').slice(0, 1024) },
        { name: 'Entscheidungsgrund', value: reasonText.slice(0, 1024) }
      )
      .setFooter({ text: 'Anfrage-ID: ' + requestId })
      .setTimestamp();
    if (logMessage) await logMessage.edit({ embeds: [resultEmbed], components: [], allowedMentions: { parse: [] } });
    const dmText = decision === 'accept'
      ? '✅ Deine Anfrage für **' + (role?.name || 'die Rolle') + '** wurde angenommen.\n**Begründung:** ' + reasonText
      : '❌ Deine Anfrage für **' + (role?.name || 'die Rolle') + '** wurde abgelehnt.\n**Begründung:** ' + reasonText;
    await target.send({ content: dmText, allowedMentions: { parse: [] } }).catch(() => {});
    delete config.roleRequests.pending[requestId];
    await saveGuildSettings(interaction.guildId, config, interaction.user.id);
    return interaction.reply({ content: '✅ Anfrage wurde ' + (decision === 'accept' ? 'angenommen' : 'abgelehnt') + '. Die Entscheidung wurde protokolliert.', ...EPHEMERAL });
  }
  if (interaction.isButton() && interaction.customId.startsWith('bww_help_commands_')) {
    const page = Number(interaction.customId.slice('bww_help_commands_'.length));
    if (!Number.isInteger(page) || page < 0) return interaction.reply({ content: '❌ Ungültige Hilfeseite.', ...EPHEMERAL });
    return interaction.update(buildCommandHelpPage(page));
  }
  if (!interaction.isChatInputCommand()) return;
  const command = interaction.commandName;
  if (command === 'moderation-dm') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen Moderations-DMs konfigurieren.', ...EPHEMERAL });
    const action = interaction.options.getString('aktion', true);
    const enabled = interaction.options.getBoolean('aktiv');
    config.moderationDms ||= {};
    if (enabled !== null) {
      config.moderationDms[action] = { ...(config.moderationDms[action] || {}), enabled };
      await saveGuildSettings(interaction.guildId, config, interaction.user.id);
      return interaction.reply({ content: '✅ Moderations-DM für **' + action + '** wurde ' + (enabled ? 'aktiviert' : 'deaktiviert') + '.', ...EPHEMERAL });
    }
    const current = config.moderationDms[action] || {};
    const defaults = require('../utils/moderationDms').DEFAULT_TEMPLATES[action];
    const modal = new ModalBuilder().setCustomId('bww_moderation_dm_modal_' + action).setTitle('DM-Vorlage: ' + action);
    const title = new TextInputBuilder().setCustomId('title').setStyle(TextInputStyle.Short).setLabel('Titel').setRequired(true).setMaxLength(100).setValue(String(current.title || defaults.title).slice(0, 100));
    const message = new TextInputBuilder().setCustomId('message').setStyle(TextInputStyle.Paragraph).setLabel('Nachricht').setRequired(true).setMaxLength(1500).setValue(String(current.message || defaults.message).slice(0, 1500));
    const appealUrl = new TextInputBuilder().setCustomId('appeal_url').setStyle(TextInputStyle.Short).setLabel('Link zum Entbannungsantrag (optional)').setRequired(false).setMaxLength(500).setPlaceholder('https://…');
    if (current.appealUrl) appealUrl.setValue(String(current.appealUrl).slice(0, 500));
    modal.addComponents(new ActionRowBuilder().addComponents(title), new ActionRowBuilder().addComponents(message), new ActionRowBuilder().addComponents(appealUrl));
    return interaction.showModal(modal);
  }
  if (command === 'help') {
    if (interaction.options.getSubcommand() === 'commands') {
      return interaction.reply({ ...buildCommandHelpPage(0), ...EPHEMERAL });
    }
  }
  if (command === 'honeypot') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen den Honeypot einrichten.', ...EPHEMERAL });
    const channel = interaction.options.getChannel('kanal', true);
    const botMember = await interaction.guild.members.fetchMe();
    const permissions = channel.permissionsFor(botMember);
    if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.ReadMessageHistory, PermissionFlagsBits.ManageMessages, PermissionFlagsBits.BanMembers])) {
      return interaction.reply({ content: '❌ Mir fehlen im ausgewählten Kanal oder Server Berechtigungen: Kanal ansehen, Nachrichten senden, Nachrichtenverlauf lesen, Nachrichten verwalten und Mitglieder bannen.', ...EPHEMERAL });
    }
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const result = await setupHoneypot(interaction.guild, channel, interaction.user.id);
      return interaction.editReply({ content: '✅ Honeypot wurde in ' + channel.toString() + ' aktiviert. Die Warnmeldung und der dauerhafte Softban-Counter wurden angelegt. Gesamtzahl bisher: **' + Number((await getGuildSettings(interaction.guildId)).honeypot?.totalSoftbans || 0).toLocaleString('de-DE') + '**.' });
    } catch (error) {
      return interaction.editReply({ content: '❌ Honeypot konnte nicht eingerichtet werden: ' + error.message });
    }
  }
  if (command === 'server-backup') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen ein Server-Backup erstellen.', ...EPHEMERAL });
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      let lastProgressAt = 0;
      await interaction.editReply({ content: '⏳ **Server-Backup läuft …**\nDiscord-Serverdaten werden vorbereitet.' });
      const backup = await createServerBackup(interaction.guild, config, {
        includeMessages: interaction.options.getBoolean('nachrichten') !== false,
        messageContentEnabled: client.options.intents.has(GatewayIntentBits.MessageContent),
        messageLimitPerChannel: interaction.options.getInteger('nachrichten_limit') || 1000,
        includeMembers: interaction.options.getBoolean('mitglieder') !== false,
        includeExtended: interaction.options.getBoolean('weitere_daten') !== false,
        onProgress: async (status) => {
          const now = Date.now();
          if (now - lastProgressAt < 5000) return;
          lastProgressAt = now;
          await interaction.editReply({ content: '⏳ **Server-Backup läuft …**\n' + String(status).slice(0, 500) }).catch(() => {});
        }
      });
      const filename = 'BWW-Server-Backup-' + interaction.guild.id + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json.gz';
      const stored = await saveServerBackup(interaction.guildId, filename, backup.buffer, backup.summary);
      const attachment = new AttachmentBuilder(backup.buffer, { name: filename, description: 'BWW Discord-Server-Backup' });
      const captureWarnings = backup.summary.warnings.length
        ? '\n\n**Sicherungshinweise:**\n' + backup.summary.warnings.slice(0, 6).map(item => '• ' + item).join('\n')
        : '';
      return interaction.editReply({
        content: '✅ **Server-Backup erstellt.**\n' +
          '• Nachrichten archiviert: **' + backup.summary.messages + '**\n' +
          '• Mitglieder erfasst: **' + backup.summary.members + '**\n' +
          '• Einladungen: **' + backup.summary.invites + '** · Events: **' + backup.summary.events + '** · Bans: **' + backup.summary.bans + '**\n' +
          'Speicherort: **' + (stored.storage === 'supabase' ? 'Supabase Storage' : 'KataBump (lokal)') + '**\n' +
          'Enthalten sind zusätzlich Rollen, Kanalstruktur, Berechtigungen, Emojis, Sticker, Servergrafiken, unterstützte Servereinstellungen und BWW-Guild-Konfiguration.\n' +
          'Nachrichten werden beim Restore als geschütztes JSON-Archiv bereitgestellt; sie werden nicht mit ursprünglicher Discord-Autorschaft neu veröffentlicht. Einladungen erhalten beim Restore neue Codes. Bewahre die Datei sicher auf.' + captureWarnings,
        files: [attachment]
      });
    } catch (error) {
      console.error('[BWW Backup] Erstellung fehlgeschlagen:', error.stack || error.message);
      return interaction.editReply({ content: '❌ Backup fehlgeschlagen: ' + String(error.message || error).slice(0, 500) });
    }
  }
  if (command === 'server-restore') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen ein Server-Backup wiederherstellen.', ...EPHEMERAL });
    const mode = interaction.options.getString('modus', true);
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const backups = await listServerBackups(interaction.guildId);
      if (!backups.length) return interaction.editReply({ content: '📭 Für diesen Server wurden noch keine gespeicherten Backups gefunden. Erstelle zuerst mit /server-backup eine Sicherung.' });
      backupRestoreSelections.set(String(interaction.guildId) + ':' + String(interaction.user.id), { backups, mode });
      const menu = new StringSelectMenuBuilder().setCustomId('bww_backup_restore_select').setPlaceholder('Backup zur Wiederherstellung auswählen …').setMinValues(1).setMaxValues(1).addOptions(backups.slice(0, 25).map((item, index) => ({
        label: String(item.filename).slice(0, 100),
        description: (item.storage === 'supabase' ? 'Supabase' : 'KataBump') + ' · ' + (item.createdAt ? new Date(item.createdAt).toLocaleString('de-DE') : 'Datum unbekannt') + ' · ' + (Number(item.size || 0) / 1024 / 1024).toFixed(1) + ' MB',
        value: String(index)
      })));
      return interaction.editReply({ content: 'Wähle das Backup aus, das wiederhergestellt werden soll.\nModus: **' + (mode === 'exact' ? 'Exakt (kann zusätzliche Rollen und Kanäle löschen)' : 'Abgleichen (löscht nichts)') + '**', components: [new ActionRowBuilder().addComponents(menu)] });
    } catch (error) {
      return interaction.editReply({ content: '❌ Backup-Liste konnte nicht geladen werden: ' + String(error.message || error).slice(0, 500) });
    }
  }
  if (command === 'server-backup-plan') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen Backup-Zeitpläne verwalten.', ...EPHEMERAL });
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const config = await getGuildSettings(interaction.guildId);
      const active = interaction.options.getBoolean('aktiv', true);
      const interval = interaction.options.getString('intervall') || config.backupSchedule?.interval || 'daily';
      const schedule = {
        enabled: active,
        interval,
        nextRunAt: active ? new Date(Date.now() + (interval === 'weekly' ? 7 : 1) * 86400000).toISOString() : null,
        includeMessages: interaction.options.getBoolean('nachrichten') ?? config.backupSchedule?.includeMessages ?? true,
        includeMembers: interaction.options.getBoolean('mitglieder') ?? config.backupSchedule?.includeMembers ?? true,
        includeExtended: interaction.options.getBoolean('weitere_daten') ?? config.backupSchedule?.includeExtended ?? true,
        messageLimit: 1000
      };
      await saveGuildSettings(interaction.guildId, { ...config, backupSchedule: schedule }, interaction.user.id);
      if (!active) return interaction.editReply({ content: '⏸️ Automatische Server-Backups wurden deaktiviert.' });
      return interaction.editReply({ content: '✅ Automatische Server-Backups aktiviert.\nIntervall: **' + (interval === 'weekly' ? 'Wöchentlich' : 'Täglich') + '**\nNächstes Backup: <t:' + Math.floor(Date.parse(schedule.nextRunAt) / 1000) + ':F>\nSpeicherung: Supabase Storage, bei Ausfall lokal auf KataBump.' });
    } catch (error) {
      return interaction.editReply({ content: '❌ Backup-Zeitplan konnte nicht gespeichert werden: ' + String(error.message || error).slice(0, 500) });
    }
  }

  if (command === 'welcome-bild') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen das Willkommensbild ändern.', ...EPHEMERAL });
    const uploaded = interaction.options.getAttachment('bild', true);
    const uploadedTopRight = interaction.options.getAttachment('bild_oben_rechts');
    const storageChannel = interaction.options.getChannel('speicherkanal', true);
    for (const file of [uploaded, uploadedTopRight].filter(Boolean)) {
      if (!file.contentType?.startsWith('image/')) return interaction.reply({ content: '❌ Bitte nur Bilddateien (PNG, JPG, GIF oder WEBP) hochladen.', ...EPHEMERAL });
      if (file.size > 10 * 1024 * 1024) return interaction.reply({ content: '❌ Jedes Bild darf maximal 10 MB groß sein.', ...EPHEMERAL });
    }
    if (!storageChannel.isTextBased() || !storageChannel.messages) return interaction.reply({ content: '❌ Der Speicherkanal muss ein normaler Textkanal sein.', ...EPHEMERAL });
    const botMember = await interaction.guild.members.fetchMe();
    const permissions = storageChannel.permissionsFor(botMember);
    if (!permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles])) return interaction.reply({ content: '❌ Im Speicherkanal benötige ich „Kanal ansehen“, „Nachrichten senden“ und „Dateien anhängen“.', ...EPHEMERAL });
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      async function storeImage(file, label, filename) {
        const response = await fetch(file.url);
        if (!response.ok) throw new Error('Der Discord-Upload (' + label + ') konnte nicht heruntergeladen werden.');
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('Die Bilddatei (' + label + ') ist leer oder größer als 10 MB.');
        const extension = ({ 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' })[file.contentType] || 'img';
        const message = await storageChannel.send({
          content: '🖼️ **BWW – gespeichertes Willkommensbild: ' + label + '**',
          files: [{ attachment: bytes, name: filename + '.' + extension }]
        });
        return message.id;
      }
      const bottomMessageId = await storeImage(uploaded, 'unten', 'bww-welcome-bottom');
      const topMessageId = uploadedTopRight
        ? await storeImage(uploadedTopRight, 'oben rechts', 'bww-welcome-top-right')
        : config.welcome?.topImageMessageId || null;
      const oldChannelId = config.welcome?.imageChannelId;
      const oldBottomMessageId = config.welcome?.imageMessageId;
      const oldTopMessageId = config.welcome?.topImageMessageId;
      config.welcome = { ...(config.welcome || {}), imageChannelId: storageChannel.id, imageMessageId: bottomMessageId, topImageMessageId: topMessageId };
      await saveGuildSettings(interaction.guildId, config, interaction.user.id);
      if (oldChannelId) {
        const oldChannel = await client.channels.fetch(oldChannelId).catch(() => null);
        if (oldChannel?.messages) {
          for (const oldId of [oldBottomMessageId, uploadedTopRight ? oldTopMessageId : null]) {
            if (oldId && oldId !== bottomMessageId && oldId !== topMessageId) await oldChannel.messages.delete(oldId).catch(() => {});
          }
        }
      }
      return interaction.editReply({ content: '✅ Willkommensbilder gespeichert. Das große Bild erscheint ganz unten' + (uploadedTopRight ? ', das zweite Bild oben rechts anstelle des Mitglieder-Avatars' : '. Das bisherige Bild oben rechts bleibt unverändert') + '. Speicherort: ' + storageChannel + '.' });
    } catch (error) {
      console.error('[BWW Welcome] Bild-Upload fehlgeschlagen:', error.stack || error.message);
      return interaction.editReply({ content: '❌ Das Willkommensbild konnte nicht gespeichert werden: ' + String(error.message || error).slice(0, 300) });
    }
  }
  if (command !== 'setup-logs') void logCommand(client, interaction, config);
  if (command === 'setup-logs') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen die Logkanäle konfigurieren.', ...EPHEMERAL });
    const botChannel = interaction.options.getChannel('botkanal', true);
    const commandChannel = interaction.options.getChannel('commandkanal', true);
    if (botChannel.id === commandChannel.id) return interaction.reply({ content: '❌ Bitte zwei unterschiedliche Kanäle auswählen.', ...EPHEMERAL });
    const botMember = await interaction.guild.members.fetchMe();
    for (const channel of [botChannel, commandChannel]) {
      const permissions = channel.permissionsFor(botMember);
      if (!channel.isTextBased() || !channel.messages || !permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
        return interaction.reply({ content: '❌ In ' + channel + ' fehlen mir Kanal ansehen, Nachrichten senden oder Links einbetten.', ...EPHEMERAL });
      }
    }
    config.logs = { ...(config.logs || {}), botChannelId: botChannel.id, commandChannelId: commandChannel.id };
    await saveGuildSettings(interaction.guildId, config, interaction.user.id);
    await logCommand(client, interaction, config);
    await publishCommandCatalog(client, interaction.guild, commands);
    return interaction.reply({ content: '✅ BWW-Logs eingerichtet. Bot-Ereignisse gehen an ' + botChannel + ', alle Slash-Commands und Feature-Updates an ' + commandChannel + '. Ab jetzt werden dort nur neue oder geänderte Slash-Commands als Update gemeldet.', ...EPHEMERAL });
  }
  if (command === 'rover-freigabe') {
    if (!interaction.guildId) return interaction.reply({ content: '❌ Dieser Command funktioniert nur auf einem Server.', ...EPHEMERAL });
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const result = await requestDiscordAccess(interaction.guildId, interaction.user.id);
      if (result?.status === 'already_authorized') {
        return interaction.editReply({ content: '✅ Du hast BWW bereits Zugriff auf deine RoVer-Verknüpfung gewährt. Du kannst jetzt `/rover-lookup` verwenden.' });
      }
      return interaction.editReply({ content: '📨 RoVer hat dir eine Direktnachricht zur Einwilligung gesendet. Öffne sie und erlaube BWW den Zugriff. Falls die Anfrage bereits offen war, wird keine zweite DM versendet.' });
    } catch (error) {
      return interaction.editReply({ content: '❌ RoVer-Einwilligungsanfrage fehlgeschlagen: ' + String(error.message || error).slice(0, 350) + ' Falls du bereits bei RoVer verifiziert bist, verwalte die Bot-Einwilligung über RoVer /privacy → Datenschutz verwalten.' });
    }
  }
  if (command === 'rover-sync') {
    if (!interaction.guildId) return interaction.reply({ content: '❌ Dieser Command funktioniert nur auf einem Server.', ...EPHEMERAL });
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const result = await syncDiscordUser(interaction.guildId, interaction.user.id);
      if (!result) return interaction.editReply({ content: 'ℹ️ RoVer hat keine Synchronisierungsdaten zurückgegeben. Prüfe, ob du verifiziert bist und BWW den Zugriff erteilt hast.' });
      const actions = result.actions || {};
      const ids = (values) => Array.isArray(values) && values.length ? values.slice(0, 15).map(id => /^\d+$/.test(String(id)) ? '<@&' + id + '>' : String(id).slice(0, 80)).join(', ') : 'Keine';
      const lines = [
        '**Dein Discord-Konto:** ' + interaction.user.tag + ' (' + interaction.user.id + ')',
        '**Rollen verwalten möglich:** ' + (Boolean(actions.canManageRoles ?? actions.can_manage_roles) ? 'Ja' : 'Nein'),
        '**Nickname verwalten möglich:** ' + (Boolean(actions.canManageNicknames ?? actions.can_manage_nicknames) ? 'Ja' : 'Nein'),
        '**Hinzugefügte Rollen:** ' + ids(result.addedRoles || result.added_roles),
        '**Entfernte Rollen:** ' + ids(result.removedRoles || result.removed_roles),
        '**Nicht verwaltbare gebundene Rollen:** ' + ids(result.unmanageableBoundRoles || result.unmanageable_bound_roles),
        '**Fehlgeschlagene Rollen:** ' + ids(result.failedRoles || result.failed_roles)
      ];
      return interaction.editReply({ content: '## Deine RoVer-Synchronisierung\n' + lines.join('\n') });
    } catch (error) {
      return interaction.editReply({ content: '❌ RoVer-Synchronisierung fehlgeschlagen: ' + String(error.message || error).slice(0, 500) });
    }
  }
  if (command === 'rover-lookup') {
    if (!interaction.guildId) return interaction.reply({ content: '❌ Dieser Command funktioniert nur auf einem Server.', ...EPHEMERAL });
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const linked = await lookupDiscordUser(interaction.guildId, interaction.user.id);
      if (!linked) return interaction.editReply({ content: 'ℹ️ Für dein Konto wurde keine freigegebene RoVer-Verknüpfung gefunden. Nutze zuerst `/rover-freigabe` und erteile RoVer die Einwilligung.' });
      const robloxId = linked.robloxId || linked.roblox_id || linked.robloxUserId || linked.roblox_user_id || '';
      const username = linked.cachedUsername || linked.cached_username || linked.robloxUsername || linked.roblox_username || linked.username || linked.name || 'Unbekannt';
      if (!robloxId && username === 'Unbekannt') return interaction.editReply({ content: 'ℹ️ RoVer hat noch keine Roblox-Kontodaten zurückgegeben. Verknüpfe dein Konto bei RoVer und erteile BWW die Einwilligung.' });
      const details = ['**Discord:** ' + interaction.user.tag + ' (' + interaction.user.id + ')', '**Roblox:** ' + String(username).slice(0, 100), robloxId ? '**Roblox-ID:** ' + String(robloxId).slice(0, 40) : null].filter(Boolean).join('\n');
      return interaction.editReply({ content: '## Deine RoVer-Verknüpfung\n' + details + '\n\n-# Die Daten werden nur für diese private Antwort abgerufen und nicht von BWW gespeichert.' });
    } catch (error) {
      return interaction.editReply({ content: '❌ RoVer-Abfrage fehlgeschlagen: ' + String(error.message || error).slice(0, 500) });
    }
  }
  if (command === 'selfrollen-panel') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen Self-Role-Panels erstellen.', ...EPHEMERAL });
    const channel = interaction.options.getChannel('kanal', true);
    if (!channel.isTextBased() || !channel.messages) return interaction.reply({ content: '❌ Bitte wähle einen normalen Textkanal.', ...EPHEMERAL });
    const botMember = await interaction.guild.members.fetchMe();
    const channelPermissions = channel.permissionsFor(botMember);
    if (!channelPermissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) return interaction.reply({ content: '❌ Mir fehlen im Zielkanal die Rechte zum Ansehen, Schreiben oder Einbetten von Links.', ...EPHEMERAL });
    const buttons = [];
    for (let i = 1; i <= 5; i++) {
      const role = interaction.options.getRole('rolle' + i);
      if (!role) continue;
      if (!selfRoleIsAssignable(role, botMember)) return interaction.reply({ content: '❌ Die Rolle **' + role.name + '** ist nicht als Self-Role geeignet.', ...EPHEMERAL });
      if (buttons.some(button => button.roleId === role.id)) return interaction.reply({ content: '❌ Dieselbe Rolle darf nicht mehrfach im Panel vorkommen.', ...EPHEMERAL });
      const label = (interaction.options.getString('name' + i) || role.name).trim().slice(0, 80);
      const style = interaction.options.getString('farbe' + i) || 'secondary';
      const emoji = (interaction.options.getString('emoji' + i) || '').trim().slice(0, 100);
      buttons.push({ roleId: role.id, label: label || role.name.slice(0, 80), style, emoji });
    }
    if (!buttons.length) return interaction.reply({ content: '❌ Gib mindestens eine Rolle an.', ...EPHEMERAL });
    const title = (interaction.options.getString('titel') || 'Wähle deine Rollen').trim().slice(0, 200);
    const description = interaction.options.getString('beschreibung', true).trim().slice(0, 3500);
    const rawColor = interaction.options.getString('embed_farbe') || '#2F3136';
    const cleanColor = rawColor.replace(/^#/, '');
    if (!/^[0-9a-fA-F]{6}$/.test(cleanColor)) return interaction.reply({ content: '❌ Die Embed-Farbe muss ein HEX-Code sein, z. B. #5865F2.', ...EPHEMERAL });
    for (const button of buttons) {
      if (button.emoji) {
        try { new ButtonBuilder().setEmoji({ name: button.emoji }); }
        catch { return interaction.reply({ content: '❌ Das Emoji bei ' + button.label + ' ist ungültig. Nutze ein einzelnes Unicode-Emoji.', ...EPHEMERAL }); }
      }
    }
    const panelKey = require('crypto').randomBytes(6).toString('hex');
    const panelComponents = embedV2({
      color: '#' + cleanColor,
      components: [
        { type: 'text', content: ['## ' + title, description].filter(Boolean).join('\n') },
        { type: 'buttons', buttons: buttons.map(button => ({
          label: button.label, emoji: button.emoji || undefined, style: button.style,
          customId: 'bww_selfrole_' + panelKey + '_' + button.roleId
        })) }
      ]
    });
    config.selfRoles = config.selfRoles || { panels: {} };
    config.selfRoles.panels = config.selfRoles.panels || {};
    config.selfRoles.panels[panelKey] = {
      channelId: channel.id,
      buttons,
      title,
      description,
      color: '#' + cleanColor
    };
    await saveGuildSettings(interaction.guildId, config, interaction.user.id);
    try {
      const sentMessage = await channel.send({ components: [panelComponents], flags: MessageFlags.IsComponentsV2, allowedMentions: { parse: [] } });
      config.selfRoles.panels[panelKey].messageId = sentMessage.id;
      await saveGuildSettings(interaction.guildId, config, interaction.user.id);
    } catch (error) {
      delete config.selfRoles.panels[panelKey];
      await saveGuildSettings(interaction.guildId, config, interaction.user.id).catch(() => {});
      throw error;
    }
    return interaction.reply({ content: '✅ Self-Role-Panel wurde in ' + channel + ' erstellt. Embed-Text, Embed-Farbe, Button-Namen, Button-Farben und Emojis wurden gespeichert.', ...EPHEMERAL });
  }

  if (command === 'rollen-anfrage-panel') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen Rollen-Anfrage-Panels erstellen.', ...EPHEMERAL });
    const channel = interaction.options.getChannel('kanal', true);
    const logChannel = interaction.options.getChannel('logkanal', true);
    const reviewerRole = interaction.options.getRole('bearbeiterrolle', true);
    if (reviewerRole.id === interaction.guild.id) return interaction.reply({ content: '❌ @everyone kann nicht als Bearbeiter-Rolle verwendet werden. Wähle eine eigene Team-Rolle.', ...EPHEMERAL });
    for (const targetChannel of [channel, logChannel]) {
      const perms = targetChannel.permissionsFor(await interaction.guild.members.fetchMe());
      if (!targetChannel.isTextBased() || !targetChannel.send || !perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
        return interaction.reply({ content: '❌ Im Kanal ' + targetChannel + ' fehlen dem Bot Rechte zum Ansehen, Schreiben oder Einbetten.', ...EPHEMERAL });
      }
    }
    const botMember = await interaction.guild.members.fetchMe();
    const eligibleRoles = interaction.guild.roles.cache
      .filter(role => !role.managed && role.id !== interaction.guild.id && botMember.roles.highest.comparePositionTo(role) > 0)
      .sort((a, b) => b.position - a.position);
    if (!eligibleRoles.size) return interaction.reply({ content: '❌ Es gibt keine Rollen, die der Bot vergeben kann. Prüfe die Rollen-Hierarchie.', ...EPHEMERAL });
    const title = (interaction.options.getString('titel') || 'Rollen anfragen').trim().slice(0, 200);
    const description = (interaction.options.getString('beschreibung') || 'Wähle eine Rolle aus der Liste und begründe deine Anfrage. Das zuständige Team prüft sie.').trim().slice(0, 3500);
    const roleList = [...eligibleRoles.values()];
    const pageSize = 25;
    const pageCount = Math.ceil(roleList.length / pageSize);
    const selectedRoleIds = new Set();
    let page = 0;
    let setupStep = 'roles';
    let roleConfigIndex = 0;
    const roleSettings = {};
    const renderRolePicker = () => {
      const pageRoles = roleList.slice(page * pageSize, (page + 1) * pageSize);
      const menu = new StringSelectMenuBuilder().setCustomId('bww_rr_setup_roles').setPlaceholder('Rollen auf dieser Seite auswählen …')
        .setMinValues(0).setMaxValues(Math.max(1, pageRoles.length))
        .addOptions(pageRoles.map(role => ({ label: role.name.slice(0, 100), value: role.id, description: ('Rolle für das Anfrage-Panel' + (selectedRoleIds.has(role.id) ? ' · ausgewählt' : '')).slice(0, 100), default: selectedRoleIds.has(role.id) })));
      const navigation = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId('bww_rr_setup_prev').setLabel('Zurück').setStyle(ButtonStyle.Secondary).setDisabled(page === 0),
        new ButtonBuilder().setCustomId('bww_rr_setup_next').setLabel('Weiter').setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount - 1),
        new ButtonBuilder().setCustomId('bww_rr_setup_finish').setLabel('Weiter zu Einstellungen (' + selectedRoleIds.size + ')').setStyle(ButtonStyle.Success).setDisabled(selectedRoleIds.size === 0)
      );
      return { content: '**Anfragbare Rollen auswählen**\nSeite **' + (page + 1) + '/' + pageCount + '** · **' + roleList.length + '** geeignete Rollen insgesamt · **' + selectedRoleIds.size + '** ausgewählt.\nWähle auf jeder Seite beliebig viele Rollen aus und wechsle anschließend zur nächsten Seite.', components: [new ActionRowBuilder().addComponents(menu), navigation] };
    };
    const selectedRoles = () => roleList.filter(role => selectedRoleIds.has(role.id));
    const renderRoleSettings = () => {
      const roles = selectedRoles();
      const role = roles[roleConfigIndex];
      const reviewerMenu = new RoleSelectMenuBuilder().setCustomId('bww_rr_setup_reviewers').setPlaceholder('Bearbeiter-Rollen für diese Anfrage auswählen').setMinValues(1).setMaxValues(25);
      const channelMenu = new ChannelSelectMenuBuilder().setCustomId('bww_rr_setup_channel').setPlaceholder('Optional: eigenen Anfrage-Kanal auswählen').setMinValues(0).setMaxValues(1).setChannelTypes([0, 5]);
      const controls = [new ActionRowBuilder().addComponents(reviewerMenu), new ActionRowBuilder().addComponents(channelMenu),
        new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('bww_rr_setup_role_prev').setLabel('Vorherige Rolle').setStyle(ButtonStyle.Secondary).setDisabled(roleConfigIndex === 0),
          new ButtonBuilder().setCustomId('bww_rr_setup_role_next').setLabel(roleConfigIndex === roles.length - 1 ? 'Panel veröffentlichen' : 'Nächste Rolle').setStyle(ButtonStyle.Success)
        )];
      const configured = roles.filter(item => roleSettings[item.id]?.reviewerRoleIds?.length).length;
      return { content: '**Einstellungen pro Rolle**\nRolle **' + (roleConfigIndex + 1) + '/' + roles.length + ': ' + role.name + '**\nWähle mindestens eine Bearbeiter-Rolle. Der Zielkanal ist optional; ohne Auswahl wird ' + logChannel + ' verwendet.\nBereits eingerichtet: **' + configured + '/' + roles.length + '**', components: controls };
    };
    await interaction.reply({ ...renderRolePicker(), ...EPHEMERAL });
    const setupMessage = await interaction.fetchReply();
    const collector = setupMessage.createMessageComponentCollector({ time: 20 * 60 * 1000, filter: component => component.user.id === interaction.user.id });
    let finished = false;
    const publishPanel = async component => {
      const roles = selectedRoles();
      const missing = roles.filter(role => !roleSettings[role.id]?.reviewerRoleIds?.length);
      if (missing.length) {
        roleConfigIndex = roles.findIndex(role => role.id === missing[0].id);
        await component.update(renderRoleSettings());
        return;
      }
      const roleField = roles.slice(0, 12).map(role => '• ' + role.name).join('\n').slice(0, 1024);
      const panelEmbed = new EmbedBuilder().setColor(0x5865F2).setTitle(title).setDescription(description)
        .addFields({ name: 'Verfügbare Rollen (' + roles.length + ')', value: roleField + (roles.length > 12 ? '\n… und weitere Rollen im Auswahlmenü.' : '') });
      const panelData = { roleIds: roles.map(role => role.id) };
      const sent = await channel.send({ embeds: [panelEmbed], components: [], allowedMentions: { parse: [] } });
      panelData.guildRoles = Object.fromEntries(roles.map(role => [role.id, { name: role.name }]));
      await sent.edit({ components: buildRoleRequestComponents(panelData, sent.id, 0) });
      config.roleRequests = config.roleRequests || { panels: {}, pending: {} };
      config.roleRequests.panels = config.roleRequests.panels || {};
      const perRole = {};
      for (const role of roles) perRole[role.id] = { reviewerRoleIds: roleSettings[role.id].reviewerRoleIds, logChannelId: roleSettings[role.id].logChannelId || logChannel.id };
      config.roleRequests.panels[sent.id] = { channelId: channel.id, logChannelId: logChannel.id, reviewerRoleId: reviewerRole.id, roleIds: roles.map(role => role.id), roleSettings: perRole, title, description, createdBy: interaction.user.id, createdAt: new Date().toISOString() };
      await saveGuildSettings(interaction.guildId, config, interaction.user.id);
      finished = true;
      await component.update({ content: '✅ Rollen-Anfrage-Panel mit **' + roles.length + ' Rollen** wurde in ' + channel + ' veröffentlicht. Bearbeiter und optionale Zielkanäle wurden pro Rolle gespeichert.', components: [] });
      collector.stop('completed');
    };
    collector.on('collect', async component => {
      try {
        if (setupStep === 'roles') {
          if (component.customId === 'bww_rr_setup_roles') {
            const pageRoles = roleList.slice(page * pageSize, (page + 1) * pageSize);
            for (const role of pageRoles) selectedRoleIds.delete(role.id);
            for (const roleId of component.values) selectedRoleIds.add(roleId);
            await component.update(renderRolePicker()); return;
          }
          if (component.customId === 'bww_rr_setup_prev' || component.customId === 'bww_rr_setup_next') {
            page = Math.max(0, Math.min(pageCount - 1, page + (component.customId === 'bww_rr_setup_next' ? 1 : -1)));
            await component.update(renderRolePicker()); return;
          }
          if (component.customId === 'bww_rr_setup_finish') {
            if (!selectedRoleIds.size) return component.reply({ content: '❌ Wähle mindestens eine Rolle aus.', ...EPHEMERAL });
            setupStep = 'settings'; roleConfigIndex = 0;
            await component.update(renderRoleSettings()); return;
          }
        }
        if (setupStep === 'settings') {
          const role = selectedRoles()[roleConfigIndex];
          if (component.customId === 'bww_rr_setup_reviewers') {
            const reviewerRoleIds = component.values.filter(roleId => roleId !== interaction.guild.id);
            if (!reviewerRoleIds.length) return component.reply({ content: '❌ @everyone kann nicht als Bearbeiter-Rolle verwendet werden.', ...EPHEMERAL });
            roleSettings[role.id] = { ...(roleSettings[role.id] || {}), reviewerRoleIds };
            await component.deferUpdate(); return;
          }
          if (component.customId === 'bww_rr_setup_channel') {
            const selectedChannelId = component.values[0] || null;
            if (selectedChannelId) {
              const selectedChannel = await interaction.guild.channels.fetch(selectedChannelId).catch(() => null);
              const permissions = selectedChannel?.permissionsFor(botMember);
              if (!selectedChannel?.isTextBased() || !selectedChannel.send || !permissions?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks])) {
                return component.reply({ content: '❌ Im ausgewählten Kanal fehlen dem Bot Rechte zum Ansehen, Schreiben oder Einbetten.', ...EPHEMERAL });
              }
            }
            roleSettings[role.id] = { ...(roleSettings[role.id] || {}), logChannelId: selectedChannelId };
            await component.deferUpdate(); return;
          }
          if (component.customId === 'bww_rr_setup_role_prev' || component.customId === 'bww_rr_setup_role_next') {
            const roles = selectedRoles();
            if (!roleSettings[role.id]?.reviewerRoleIds?.length) return component.reply({ content: '❌ Wähle mindestens eine Bearbeiter-Rolle für **' + role.name + '** aus.', ...EPHEMERAL });
            if (component.customId === 'bww_rr_setup_role_prev') {
              roleConfigIndex = Math.max(0, roleConfigIndex - 1); await component.update(renderRoleSettings()); return;
            }
            if (roleConfigIndex < roles.length - 1) {
              roleConfigIndex++; await component.update(renderRoleSettings()); return;
            }
            await publishPanel(component); return;
          }
        }
      } catch (error) {
        console.error('[BWW Role Requests] Panel-Erstellung fehlgeschlagen:', error.stack || error.message);
        if (!component.replied && !component.deferred) await component.reply({ content: '❌ Das Rollen-Anfrage-Panel konnte nicht erstellt werden: ' + String(error.message || error).slice(0, 300), ...EPHEMERAL }).catch(() => {});
      }
    });
    collector.on('end', async () => {
      if (finished) return;
      await setupMessage.edit({ content: '⌛ Die Einrichtung des Rollen-Anfrage-Panels wurde beendet. Starte den Befehl erneut, um ein neues Panel zu erstellen.', components: [] }).catch(() => {});
    });
    return;
  }

  if (command.startsWith('einheit-')) return handleUnitCommand(interaction, config);
  if (command.startsWith('setup-')) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen das Setup ändern.', ...EPHEMERAL });
    if (command === 'setup-welcome') { config.welcome = { enabled: true, channelId: interaction.options.getChannel('channel').id, title: interaction.options.getString('title') || '', message: interaction.options.getString('text', true) }; await saveGuildSettings(interaction.guildId, config, interaction.user.id); return interaction.reply({ content: '✅ Welcome-System gespeichert.', ...EPHEMERAL }); }
    if (command === 'setup-verify') { config.verify = { enabled: true, channelId: interaction.options.getChannel('channel').id, roleId: interaction.options.getRole('role').id, message: interaction.options.getString('text', true) }; await saveGuildSettings(interaction.guildId, config, interaction.user.id); return interaction.reply({ content: '✅ Verify-System gespeichert.', ...EPHEMERAL }); }
    if (command === 'setup-status') {
      const channel = interaction.options.getChannel('channel');
      try {
        const sent = await createStatusMessage(channel, 'online', { reason: 'Initial' });
        config.status = { enabled: true, channelId: channel.id, messageId: sent.id, mode: 'online' };
        await saveGuildSettings(interaction.guildId, config, interaction.user.id);
        return interaction.reply({ content: `✅ Status-Embed in ${channel} erstellt (🟢 Online).`, ...EPHEMERAL });
      } catch (err) { return interaction.reply({ content: `❌ Status-Embed fehlgeschlagen: ${err.message}`, ...EPHEMERAL }); }
    }
    const name = interaction.options.getString('command', true); const role = interaction.options.getRole('role'); const allow = interaction.options.getBoolean('erlauben', true); config.permissions[name] ||= []; if (allow && !config.permissions[name].includes(role.id)) config.permissions[name].push(role.id); if (!allow) config.permissions[name] = config.permissions[name].filter(id => id !== role.id); await saveGuildSettings(interaction.guildId, config, interaction.user.id); return interaction.reply({ content: `✅ Rolle ${role} für /${name} ${allow ? 'erlaubt' : 'entfernt'}.`, ...EPHEMERAL });
  }
  if (command === 'lockdown-code') {
    if (interaction.user.id !== '1370372526001356972') return interaction.reply({ content: '❌ Dieser Command ist ausschließlich für das geschützte Mitglied vorgesehen.', ...EPHEMERAL });
    if (!interaction.guild || !interaction.guildId) return interaction.reply({ content: '❌ Bitte verwende diesen Command auf dem BWW-Server.', ...EPHEMERAL });
    const code = interaction.options.getString('code');
    if (!code) {
      try {
        const sent = await sendProtectedLockdownCode(interaction.guild, { rotate: true });
        if (!sent) return interaction.reply({ content: '❌ Der neue Sicherheitscode konnte nicht per DM zugestellt werden. Prüfe deine DM-Einstellungen und versuche es erneut.', ...EPHEMERAL });
        return interaction.reply({ content: '✅ Ein neuer Sicherheitscode wurde dir per DM gesendet. Der Lockdown bleibt aktiv, bis du diesen Code eingibst.', ...EPHEMERAL });
      } catch (error) {
        return interaction.reply({ content: '❌ ' + error.message, ...EPHEMERAL });
      }
    }
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      await verifyProtectedLockdownCode(interaction.guild, interaction.user.id, code);
      return interaction.editReply('🔓 Sicherheitscode bestätigt. Der Server-Rollback wurde ausgeführt und der Lockdown ist aufgehoben.');
    } catch (error) {
      return interaction.editReply('❌ ' + error.message);
    }
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'panel-create') {
    if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
    const rawName = interaction.options.getString('name', true);
    const name = rawName.toLowerCase().replace(/[^a-z0-9-_]/g, '').slice(0, 32);
    if (!name) return interaction.reply({ content: '❌ Ungültiger Panel-Name (nur a-z0-9-_).', ...EPHEMERAL });
    const intro = interaction.options.getString('intro') || '';
    const buttons = [];
    for (let i = 1; i <= 10; i++) {
      const label = interaction.options.getString(`button${i}_label`);
      const text = interaction.options.getString(`button${i}_text`);
      if (label && text) buttons.push({ label: label.slice(0, 80), text });
      else if (label || text) return interaction.reply({ content: `❌ Button ${i} braucht Label UND Text.`, ...EPHEMERAL });
    }
    if (!buttons.length) return interaction.reply({ content: '❌ Mindestens ein Button (Label+Text) nötig.', ...EPHEMERAL });
    const panel = { intro: intro || `Panel ${name}`, buttons, messages: [], createdAt: Date.now(), createdBy: interaction.user.id };
    setPanel(name, panel);
    try { const sent = await interaction.channel.send({ components: [panelContainer(panel, name)], flags: V2, allowedMentions: { parse: [] } }); addPanelMessage(name, sent.channelId || interaction.channelId, sent.id); return interaction.reply({ content: `✅ Panel \`${name}\` gespeichert und gesendet (${buttons.length} Buttons).`, ...EPHEMERAL }); } catch (err) { return interaction.reply({ content: `❌ Panel gespeichert, Senden fehlgeschlagen: ${err.message}`, ...EPHEMERAL }); }
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'panel-add-button') {
    if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
    const name = interaction.options.getString('name', true).toLowerCase();
    const panel = getPanel(name);
    if (!panel) return interaction.reply({ content: `❌ Panel \`${name}\` nicht gefunden.`, ...EPHEMERAL });
    if (panel.buttons.length >= 50) return interaction.reply({ content: '❌ Max 50 Buttons erreicht.', ...EPHEMERAL });
    const label = interaction.options.getString('label', true).slice(0, 80);
    const text = interaction.options.getString('text', true);
    panel.buttons.push({ label, text });
    setPanel(name, panel);
    return interaction.reply({ content: `✅ Button \`${label}\` zu Panel \`${name}\` hinzugefügt (${panel.buttons.length} total). Nutze \`/panel-send name:${name}\` zum Aktualisieren.`, ...EPHEMERAL });
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'panel-send') {
    if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
    const name = interaction.options.getString('name', true).toLowerCase();
    const panel = getPanel(name);
    if (!panel) return interaction.reply({ content: `❌ Panel \`${name}\` nicht gefunden.`, ...EPHEMERAL });
    try { const sent = await interaction.channel.send({ components: [panelContainer(panel, name)], flags: V2 }); addPanelMessage(name, sent.channelId || interaction.channelId, sent.id); return interaction.reply({ content: `✅ Panel \`${name}\` gesendet.`, ...EPHEMERAL }); } catch (err) { return interaction.reply({ content: `❌ Senden fehlgeschlagen: ${err.message}`, ...EPHEMERAL }); }
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'panel-delete') {
    if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
    const name = interaction.options.getString('name', true).toLowerCase();
    const panel = getPanel(name);
    if (!panel) return interaction.reply({ content: `❌ Panel \`${name}\` nicht gefunden.`, ...EPHEMERAL });
    let deletedCount = 0;
    const msgs = panel.messages || [];
    for (const m of msgs) {
      try {
        const ch = await client.channels.fetch(m.channelId).catch(() => null);
        if (!ch || !ch.isTextBased()) continue;
        const msg = await ch.messages.fetch(m.messageId).catch(() => null);
        if (msg) { await msg.delete().catch(() => {}); deletedCount++; }
      } catch {}
    }
    deletePanel(name);
    return interaction.reply({ content: `✅ Panel \`${name}\` gelöscht (${deletedCount} Nachricht(en) entfernt).`, ...EPHEMERAL });
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'panel-list') {
    if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
    const panels = loadPanels();
    const names = Object.keys(panels);
    if (!names.length) return interaction.reply({ content: '📭 Keine Panels gespeichert.', ...EPHEMERAL });
    const container = new ContainerBuilder().setAccentColor(0x2F3136);
    const lines = names.map(n => `• \`${n}\` – ${panels[n].buttons.length} Buttons – ${(panels[n].intro || '').slice(0, 80)}`).join('\n');
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent(`## Gespeicherte Panels (${names.length})\n${lines}`));
    return interaction.reply({ components: [container], flags: EPHEMERAL_V2 });
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'kick') {
    const member = interaction.options.getMember('user'); const reason = interaction.options.getString('grund') || 'Kein Grund angegeben';
    if (!member) return interaction.reply({ content: '❌ Mitglied nicht gefunden.', ...EPHEMERAL });
    if (!member.kickable) return interaction.reply({ content: '❌ Ich kann dieses Mitglied nicht kicken.', ...EPHEMERAL });
    try { await member.kick(reason); } catch { return interaction.reply({ content: '❌ Kick fehlgeschlagen.', ...EPHEMERAL }); }
    await sendModerationDM(member.user, interaction.guild, 'kick', reason, interaction.user).catch(error => console.warn('[BWW Moderation] Kick-DM fehlgeschlagen:', error.message));
    return interaction.reply({ content: `👢 ${member.user.tag} wurde gekickt.\n**Grund:** ${reason}`, ...EPHEMERAL });
  }
  if (command === 'ban') {
    const user = interaction.options.getUser('user'); const reason = interaction.options.getString('grund') || 'Kein Grund angegeben';
    if (!user) return interaction.reply({ content: '❌ Benutzer nicht gefunden.', ...EPHEMERAL });
    try { await interaction.guild.bans.create(user.id, { reason }); } catch { return interaction.reply({ content: '❌ Ban fehlgeschlagen. Prüfe Rechte/Rollenposition.', ...EPHEMERAL }); }
    await sendModerationDM(user, interaction.guild, 'ban', reason, interaction.user).catch(error => console.warn('[BWW Moderation] Ban-DM fehlgeschlagen:', error.message));
    return interaction.reply({ content: `🔨 ${user.tag} wurde gebannt.\n**Grund:** ${reason}`, ...EPHEMERAL });
  }
  if (command === 'unban') {
    const user = interaction.options.getUser('user'); if (!user) return interaction.reply({ content: '❌ Benutzer nicht gefunden.', ...EPHEMERAL });
    try { await interaction.guild.bans.remove(user.id); } catch { return interaction.reply({ content: '❌ Unban fehlgeschlagen (war der User gebannt?).', ...EPHEMERAL }); }
    return interaction.reply({ content: `✅ ${user.tag} wurde entbannt.`, ...EPHEMERAL });
  }
  if (command === 'timeout') {
    const member = interaction.options.getMember('user'); const minutes = interaction.options.getInteger('dauer'); const reason = interaction.options.getString('grund') || 'Kein Grund angegeben';
    if (!member) return interaction.reply({ content: '❌ Mitglied nicht gefunden.', ...EPHEMERAL });
    if (!member.moderatable) return interaction.reply({ content: '❌ Ich kann dieses Mitglied nicht pausieren.', ...EPHEMERAL });
    const ms = minutes * 60 * 1000; try { await member.timeout(ms, reason); } catch { return interaction.reply({ content: '❌ Timeout fehlgeschlagen.', ...EPHEMERAL }); }
    await sendModerationDM(member.user, interaction.guild, 'timeout', reason, interaction.user).catch(error => console.warn('[BWW Moderation] Timeout-DM fehlgeschlagen:', error.message));
    return interaction.reply({ content: `⏰ ${member.user.tag} wurde für ${minutes} Minute(n) pausiert.\n**Grund:** ${reason}`, ...EPHEMERAL });
  }
  if (command === 'giverole') {
    const member = interaction.options.getMember('user');
    const role = interaction.options.getRole('rolle', true);
    const allMembers = interaction.options.getBoolean('alle') === true;

    if (role.id === interaction.guild.id || role.managed) {
      return interaction.reply({ content: '❌ Diese Rolle kann nicht vergeben werden.', ...EPHEMERAL });
    }
    if (allMembers) {
      if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
        return interaction.reply({ content: '❌ Du benötigst „Rollen verwalten“, um eine Rolle an alle Mitglieder zu vergeben.', ...EPHEMERAL });
      }
      const botMember = await interaction.guild.members.fetchMe();
      if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles) || botMember.roles.highest.comparePositionTo(role) <= 0) {
        return interaction.reply({ content: '❌ Der Bot benötigt „Rollen verwalten“ und eine höhere Rollenposition als die ausgewählte Rolle.', ...EPHEMERAL });
      }
      await interaction.deferReply({ ...EPHEMERAL });
      try {
        const members = await interaction.guild.members.fetch();
        const humans = [...members.values()].filter(m => !m.user.bot);
        const alreadyHadRole = humans.filter(m => m.roles.cache.has(role.id)).length;
        const targets = humans.filter(m => !m.roles.cache.has(role.id));
        let assigned = 0, failed = 0;
        for (let i = 0; i < targets.length; i += 5) {
          const batch = targets.slice(i, i + 5);
          const results = await Promise.all(batch.map(m => m.roles.add(role, `Massen-Rollenvergabe durch ${interaction.user.tag}`).then(() => true).catch(error => {
            console.error(`[BWW] Rolle ${role.id} konnte Mitglied ${m.id} nicht zugewiesen werden:`, error.message);
            return false;
          })));
          assigned += results.filter(Boolean).length;
          failed += results.filter(result => !result).length;
        }
        return interaction.editReply({ content: `✅ Rollenvergabe an alle Mitglieder abgeschlossen für ${role}.\n• Erfolgreich zugewiesen: **${assigned}**\n• Bereits vorhanden: **${alreadyHadRole}**\n• Fehlgeschlagen: **${failed}**` });
      } catch (error) {
        console.error('[BWW] Massen-Rollenvergabe über /giverole fehlgeschlagen:', error);
        return interaction.editReply({ content: '❌ Die Mitglieder konnten nicht vollständig geladen oder die Rolle konnte nicht vergeben werden. Details stehen im Bot-Log.' });
      }
    }

    if (!member) return interaction.reply({ content: '❌ Bitte ein Mitglied auswählen oder die Option „alle“ aktivieren.', ...EPHEMERAL });
    if (member.roles.cache.has(role.id)) return interaction.reply({ content: '❌ Der User hat die Rolle bereits.', ...EPHEMERAL });
    try { await member.roles.add(role); } catch { return interaction.reply({ content: '❌ Rolle konnte nicht vergeben werden. Prüfe Rechte und Rollen-Hierarchie.', ...EPHEMERAL }); }
    return interaction.reply({ content: `✅ ${member.user.tag} hat die Rolle ${role} erhalten.`, ...EPHEMERAL });
  }
  if (command === 'giverole-alle') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageRoles) && !interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) {
      return interaction.reply({ content: '❌ Du benötigst die Berechtigung „Rollen verwalten“, um diese Aktion auszuführen.', ...EPHEMERAL });
    }
    const role = interaction.options.getRole('rolle', true);
    if (role.id === interaction.guild.id || role.managed) {
      return interaction.reply({ content: '❌ Diese Rolle kann nicht vergeben werden.', ...EPHEMERAL });
    }
    const botMember = await interaction.guild.members.fetchMe();
    if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles) || botMember.roles.highest.comparePositionTo(role) <= 0) {
      return interaction.reply({ content: '❌ Der Bot benötigt „Rollen verwalten“ und eine höhere Rollenposition als die ausgewählte Rolle.', ...EPHEMERAL });
    }
    await interaction.deferReply({ ...EPHEMERAL });
    try {
      const members = await interaction.guild.members.fetch();
      const alreadyHadRole = [...members.values()].filter(member => !member.user.bot && member.roles.cache.has(role.id)).length;
      const targets = [...members.values()].filter(member => !member.user.bot && !member.roles.cache.has(role.id));
      let assigned = 0;
      let failed = 0;
      for (let i = 0; i < targets.length; i += 5) {
        const batch = targets.slice(i, i + 5);
        const results = await Promise.all(batch.map(member => member.roles.add(role, `Massen-Rollenvergabe durch ${interaction.user.tag}`).then(() => true).catch(error => {
          console.error(`[BWW] Rolle ${role.id} konnte Mitglied ${member.id} nicht zugewiesen werden:`, error.message);
          return false;
        })));
        assigned += results.filter(Boolean).length;
        failed += results.filter(result => !result).length;
      }
      return interaction.editReply({ content: `✅ Massen-Rollenvergabe abgeschlossen für ${role}.\n• Erfolgreich zugewiesen: **${assigned}**\n• Bereits vorhanden: **${alreadyHadRole}**\n• Fehlgeschlagen: **${failed}**` });
    } catch (error) {
      console.error('[BWW] Massen-Rollenvergabe fehlgeschlagen:', error);
      return interaction.editReply({ content: '❌ Die Mitglieder konnten nicht vollständig geladen oder die Rolle konnte nicht vergeben werden. Details stehen im Bot-Log.' });
    }
  }
  if (command === 'removerole') {
    const member = interaction.options.getMember('user'); const role = interaction.options.getRole('rolle');
    if (!member) return interaction.reply({ content: '❌ Mitglied nicht gefunden.', ...EPHEMERAL });
    if (!role) return interaction.reply({ content: '❌ Rolle nicht gefunden.', ...EPHEMERAL });
    if (!member.roles.cache.has(role.id)) return interaction.reply({ content: '❌ Der User hat diese Rolle nicht.', ...EPHEMERAL });
    try { await member.roles.remove(role); } catch { return interaction.reply({ content: '❌ Rolle konnte nicht entfernt werden.', ...EPHEMERAL }); }
    return interaction.reply({ content: `✅ ${member.user.tag} wurde die Rolle ${role} entfernt.`, ...EPHEMERAL });
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'nachricht-wiederholen') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen wiederkehrende Nachrichten einrichten.', ...EPHEMERAL });
    const text = interaction.options.getString('text', true).slice(0, 4000);
    const amount = interaction.options.getInteger('intervall', true);
    const unit = interaction.options.getString('einheit', true);
    const multipliers = { minuten: 60_000, stunden: 3_600_000, tage: 86_400_000 };
    const intervalMs = amount * multipliers[unit];
    if (!multipliers[unit] || intervalMs < 60_000 || intervalMs > 365 * 86_400_000) return interaction.reply({ content: '❌ Ungültiges Intervall.', ...EPHEMERAL });
    const channel = interaction.options.getChannel('kanal') || interaction.channel;
    if (!channel?.isTextBased()) return interaction.reply({ content: '❌ Bitte einen Textkanal auswählen.', ...EPHEMERAL });
    const attachment = interaction.options.getAttachment('bild');
    const color = interaction.options.getString('farbe') || '#5865F2';
    const id = Math.random().toString(36).slice(2, 8).toUpperCase();
    let image = '';
    try { image = attachment ? await saveDiscordAttachment(attachment, interaction.guildId) : ''; }
    catch (err) { return interaction.reply({ content: '❌ Bild konnte nicht dauerhaft gespeichert werden: ' + err.message, ...EPHEMERAL }); }
    const schedule = { id, active: true, channelId: channel.id, text, image, color, intervalMs, intervalLabel: `${amount} ${unit}`, nextRunAt: new Date(Date.now() + intervalMs).toISOString(), createdAt: new Date().toISOString(), createdBy: interaction.user.id };
    config.recurringMessages = [...(config.recurringMessages || []), schedule];
    try {
      await saveGuildSettings(interaction.guildId, config, interaction.user.id);
      const container = embedV2({ description: text, image: schedule.image, color });
      await channel.send({ components: [container], flags: V2, allowedMentions: { parse: [] } });
      return interaction.reply({ content: `✅ Wiederholung eingerichtet (ID: \`${id}\`). Erste Nachricht wurde gesendet. Nächste Sendung in ${amount} ${unit}. Stoppen mit \`/wiederholung-stoppen id:${id}\`.`, ...EPHEMERAL });
    } catch (err) { return interaction.reply({ content: `❌ Wiederholung konnte nicht eingerichtet werden: ${err.message}`, ...EPHEMERAL }); }
  }
  if (command === 'wiederholung-stoppen') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen Wiederholungen stoppen.', ...EPHEMERAL });
    const id = interaction.options.getString('id', true).trim().toUpperCase();
    const item = (config.recurringMessages || []).find(entry => entry.id === id && entry.active);
    if (!item) return interaction.reply({ content: '❌ Keine aktive Wiederholung mit dieser ID gefunden.', ...EPHEMERAL });
    item.active = false; item.stoppedAt = new Date().toISOString();
    await saveGuildSettings(interaction.guildId, config, interaction.user.id);
    return interaction.reply({ content: `🛑 Wiederholung \`${id}\` wurde deaktiviert.`, ...EPHEMERAL });
  }
  if (command === 'wiederholung-liste') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Administratoren dürfen Wiederholungen anzeigen.', ...EPHEMERAL });
    const active = (config.recurringMessages || []).filter(entry => entry.active);
    if (!active.length) return interaction.reply({ content: '📭 Es gibt keine aktiven Wiederholungen.', ...EPHEMERAL });
    const lines = active.map(entry => `• ID \`${entry.id}\` – <#${entry.channelId}> – alle ${entry.intervalLabel}`).join('\n');
    return interaction.reply({ content: `**Aktive Wiederholungen**\n${lines}`, ...EPHEMERAL });
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'embed') {
    const attachment = interaction.options.getAttachment('bild');
    let attachmentUrl = '';
    if (attachment) {
      try { attachmentUrl = await saveDiscordAttachment(attachment, interaction.guildId); }
      catch (err) { return interaction.reply({ content: '❌ Bild konnte nicht dauerhaft gespeichert werden: ' + err.message, ...EPHEMERAL }); }
    }
    const key = embedDraftKey(interaction.guildId, interaction.user.id);
    embedModalDrafts.set(key, { image: attachmentUrl });
    return interaction.showModal(buildEmbedModal());
  }
  if (command === 'nachricht') {
    const text = interaction.options.getString('text', true);
    const title = interaction.options.getString('titel') || '';
    const image = interaction.options.getString('bild') || '';
    try {
      const payload = await persistEmbedImages({ title, description: text, image }, interaction.guildId);
      const container = embedV2(payload);
      await interaction.channel.send({ components: [container], flags: V2, allowedMentions: { parse: [] } });
      return interaction.reply({ content: '✅ Components-V2-Embed gesendet.', ...EPHEMERAL });
    } catch (err) {
      return interaction.reply({ content: `❌ Components-V2-Embed konnte nicht gesendet werden: ${err.message}`, ...EPHEMERAL });
    }
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'dashboard-code') {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.Administrator)) return interaction.reply({ content: '❌ Nur Server-Administratoren dürfen Dashboard-Codes erstellen.', ...EPHEMERAL });
    const code = await issueDashboardCode(interaction.guildId, interaction.user.id);
    return interaction.reply({ content: '**Dashboard-Login-Code**\n\n`' + code + '`\n\nDer Code ist einmalig und 5 Minuten gültig. Öffne das BWW-Dashboard und gib ihn dort ein. Teile ihn mit niemandem.', ...EPHEMERAL });
  }
  if (command === 'raid-schutz') {
    const current = await getRaidSettings(interaction.guildId);
    const next = { ...current, enabled: interaction.options.getBoolean('aktiv', true), joinThreshold: interaction.options.getInteger('beitritte') ?? current.joinThreshold, windowSeconds: interaction.options.getInteger('zeitfenster') ?? current.windowSeconds, minAccountAgeDays: interaction.options.getInteger('kontoalter') ?? current.minAccountAgeDays, autoLockdown: true };
    await saveRaidSettings(interaction.guildId, next, interaction.user.id);
    return interaction.reply({ content: '✅ Raid-Schutz ' + (next.enabled ? 'aktiviert' : 'deaktiviert') + '. Schwelle: ' + next.joinThreshold + ' Beitritte in ' + next.windowSeconds + ' Sekunden; Mindest-Kontoalter: ' + next.minAccountAgeDays + ' Tage.', ...EPHEMERAL });
  }
  if (command === 'raid-lockdown') {
    const id = await lockdownGuild(interaction.guild, interaction.user.id, 'Manueller Lockdown durch ' + interaction.user.tag);
    return interaction.reply({ content: '🔒 Raid-Lockdown aktiviert. ID: `' + id + '`', ...EPHEMERAL });
  }
  if (command === 'raid-entsperren') {
    const restored = await restoreGuild(interaction.guild, interaction.user.id);
    return interaction.reply({ content: restored ? '🔓 Lockdown aufgehoben; vorherige Kanalrechte wurden wiederhergestellt.' : 'ℹ️ Es ist kein aktiver Lockdown vorhanden.', ...EPHEMERAL });
  }
  if (command === 'dm-senden') {
    const recipient = interaction.options.getUser('user', true);
    const message = interaction.options.getString('nachricht', true);
    const replyLimit = interaction.options.getInteger('antwortlimit') ?? 5;
    if (recipient.bot || recipient.id === interaction.user.id) return interaction.reply({ content: '❌ Bitte wähle einen anderen Nutzer (keinen Bot).', ...EPHEMERAL });
    try {
      const dialog = await openDmThread(interaction.guildId, interaction.user.id, recipient, message, replyLimit);
      const effectiveLimit = dialog.maxReplies;
      const limitText = effectiveLimit === 0 ? 'unbegrenzt' : String(effectiveLimit);
      const statusText = dialog.reused ? 'Die bestehende Unterhaltung wurde fortgesetzt.' : 'Ein neuer DM-Dialog wurde geöffnet.';
      return interaction.reply({ content: '✅ DM an <@' + recipient.id + '> gesendet. ' + statusText + ' Antwortlimit: **' + limitText + '**. Antworten werden dir per DM weitergeleitet. Dialog-ID: `' + dialog.id + '`', ...EPHEMERAL });
    } catch (error) {
      return interaction.reply({ content: '❌ DM konnte nicht gestartet werden: ' + String(error.message || error).slice(0, 500), ...EPHEMERAL });
    }
  }
  if (command === 'dm-stoppen') {
    const id = interaction.options.getString('id', true).trim();
    const thread = await closeDmThread(interaction.guildId, id);
    if (!thread) return interaction.reply({ content: 'ℹ️ Kein offener DM-Dialog mit dieser ID gefunden.', ...EPHEMERAL });
    const recipient = await interaction.client.users.fetch(thread.recipient_id).catch(() => null);
    const requester = await interaction.client.users.fetch(thread.requester_id).catch(() => null);
    const notice = '🔒 Dieser DM-Dialog wurde von einem Mitarbeiter beendet. Weitere Nachrichten werden nicht mehr weitergeleitet.';
    await recipient?.send({ content: notice, allowedMentions: { parse: [] } }).catch(() => {});
    await requester?.send({ content: '🔒 Der DM-Dialog mit <@' + thread.recipient_id + '> wurde beendet.', allowedMentions: { parse: [] } }).catch(() => {});
    return interaction.reply({ content: '🛑 DM-Dialog `' + id + '` wurde sofort beendet. Weitere Antworten werden nicht mehr weitergeleitet.', ...EPHEMERAL });
  }
  if (command === 'personalakte' || command === 'personalakte-setzen' || command === 'personalakte-befordern' || command === 'personalakte-verwarnen' || command === 'personalakte-aktivitaet') {
    const target = interaction.options.getUser('user', true);
    if (target.bot) return interaction.reply({ content: '❌ Bots erhalten keine Personalakte.', ...EPHEMERAL });
    if (command === 'personalakte') {
      const record = await personnel.ensureRecord(interaction.guildId, target.id, interaction.user.id);
      const [events, unitName] = await Promise.all([personnel.getEvents(interaction.guildId, target.id), personnel.getUnitName(record.unit_id, interaction.guildId)]);
      const promotions = events.filter((event) => event.event_type === 'promotion');
      const warnings = events.filter((event) => event.event_type === 'warning');
      const activity = events.filter((event) => event.event_type === 'activity');
      const history = events.slice(0, 8).map((event) => '• ' + event.event_type + ': ' + (event.new_value || event.details?.reason || event.details?.description || '—') + ' (<t:' + Math.floor(new Date(event.created_at).getTime() / 1000) + ':R>)').join('\n') || 'Noch keine Einträge.';
      const text = '## Digitale Personalakte\n**Soldat:** <@' + target.id + '>\n**Rang:** ' + record.rank + '\n**Einheit:** ' + unitName + '\n**Eintritt:** ' + (record.joined_at || 'Nicht hinterlegt') + '\n**Beförderungen:** ' + promotions.length + '\n**Verwarnungen:** ' + warnings.length + '\n**Aktivitätseinträge:** ' + activity.length + '\n\n**Verlauf**\n' + history;
      return interaction.reply({ content: text.slice(0, 1950), ...EPHEMERAL });
    }
    if (command === 'personalakte-setzen') {
      const rank = interaction.options.getString('rang', true).slice(0, 100);
      const joined = interaction.options.getString('eintritt');
      const unitName = interaction.options.getString('einheit');
      if (joined && !/^\d{4}-\d{2}-\d{2}$/.test(joined)) return interaction.reply({ content: '❌ Eintrittsdatum muss YYYY-MM-DD sein.', ...EPHEMERAL });
      let unitId = null;
      if (unitName) {
        const unit = (await listUnits(interaction.guildId)).find((item) => item.name.toLowerCase() === unitName.toLowerCase());
        if (!unit) return interaction.reply({ content: '❌ Einheit nicht gefunden.', ...EPHEMERAL });
        unitId = unit.id;
      }
      const before = await personnel.ensureRecord(interaction.guildId, target.id, interaction.user.id);
      const patch = { rank, ...(joined ? { joined_at: joined } : {}), ...(unitName ? { unit_id: unitId } : {}) };
      await personnel.updateRecord(interaction.guildId, target.id, interaction.user.id, patch);
      await personnel.addEvent(interaction.guildId, target.id, interaction.user.id, 'rank_change', before.rank, rank, { unitName: unitName || null, joinedAt: joined || null });
      return interaction.reply({ content: '✅ Personalakte von <@' + target.id + '> aktualisiert.', ...EPHEMERAL });
    }
    if (command === 'personalakte-befordern') {
      const nextRank = interaction.options.getString('neuer_rang', true).slice(0, 100);
      const reason = interaction.options.getString('grund') || '';
      const before = await personnel.ensureRecord(interaction.guildId, target.id, interaction.user.id);
      await personnel.updateRecord(interaction.guildId, target.id, interaction.user.id, { rank: nextRank });
      await personnel.addEvent(interaction.guildId, target.id, interaction.user.id, 'promotion', before.rank, nextRank, { reason: reason.slice(0, 500) });
      return interaction.reply({ content: '🎖️ <@' + target.id + '> wurde in der Personalakte von **' + before.rank + '** zu **' + nextRank + '** befördert.', ...EPHEMERAL });
    }
    if (command === 'personalakte-verwarnen') {
      const reason = interaction.options.getString('grund', true).slice(0, 1000);
      await personnel.ensureRecord(interaction.guildId, target.id, interaction.user.id);
      await personnel.addEvent(interaction.guildId, target.id, interaction.user.id, 'warning', null, reason, {});
      return interaction.reply({ content: '⚠️ Verwarnung in der Personalakte von <@' + target.id + '> eingetragen.', ...EPHEMERAL });
    }
    const description = interaction.options.getString('beschreibung', true).slice(0, 1000);
    await personnel.ensureRecord(interaction.guildId, target.id, interaction.user.id);
    await personnel.updateRecord(interaction.guildId, target.id, interaction.user.id, { last_activity_at: new Date().toISOString() });
    await personnel.addEvent(interaction.guildId, target.id, interaction.user.id, 'activity', null, description, {});
    return interaction.reply({ content: '✅ Aktivität in der Personalakte von <@' + target.id + '> dokumentiert.', ...EPHEMERAL });
  }
  if (command === 'embed-bearbeiten') {
    const messageId = interaction.options.getString('nachricht_id', true);
    const titleOption = interaction.options.getString('titel');
    const descriptionOption = interaction.options.getString('text');
    const image = interaction.options.getString('bild_url');
    const thumbnail = interaction.options.getString('thumbnail_url');
    const colorOption = interaction.options.getString('farbe');
    const footer = interaction.options.getString('footer');

    const response = await supabaseRequest('bww_embed_messages?select=*&guild_id=eq.' + interaction.guildId + '&message_id=eq.' + messageId + '&limit=1', { headers: { Prefer: 'return=representation' } });
    const [record] = await response.json();

    if (!record) {
      const panelEntries = Object.entries(config.selfRoles?.panels || {});
      let matchedPanel = null;
      let matchedPanelKey = null;
      let matchedChannel = null;
      let matchedMessage = null;

      for (const [panelKey, panel] of panelEntries) {
        if (!panel?.channelId || !Array.isArray(panel.buttons) || !panel.buttons.length) continue;
        if (panel.messageId && panel.messageId !== messageId) continue;
        const channel = await interaction.guild.channels.fetch(panel.channelId).catch(() => null);
        if (!channel?.messages) continue;
        const message = await channel.messages.fetch(messageId).catch(() => null);
        if (!message) continue;

        const rawComponents = (message.components || []).map(component =>
          typeof component.toJSON === 'function' ? component.toJSON() : component
        );
        const containsPanelButton = (items) => (items || []).some(component =>
          (typeof component.custom_id === 'string' && component.custom_id.startsWith('bww_selfrole_' + panelKey + '_')) ||
          (typeof component.customId === 'string' && component.customId.startsWith('bww_selfrole_' + panelKey + '_')) ||
          containsPanelButton(component.components)
        );
        if (!containsPanelButton(rawComponents)) continue;

        matchedPanel = panel;
        matchedPanelKey = panelKey;
        matchedChannel = channel;
        matchedMessage = message;
        break;
      }

      if (!matchedPanel) {
        return interaction.reply({ content: '❌ Diese Nachricht ist weder als /embed gespeichert noch ein bekanntes /selfrollen-panel. Prüfe die Nachrichten-ID.', ...EPHEMERAL });
      }

      const rawComponents = (matchedMessage.components || []).map(component =>
        typeof component.toJSON === 'function' ? component.toJSON() : component
      );
      const textParts = [];
      const collectText = (items) => {
        for (const component of items || []) {
          if ((component.type === 10 || component.type === 'text_display') && component.content) textParts.push(component.content);
          if (Array.isArray(component.components)) collectText(component.components);
        }
      };
      collectText(rawComponents);

      const existingText = textParts.join('\n').trim();
      const textLines = existingText.split('\n');
      const parsedTitle = textLines[0]?.startsWith('## ') ? textLines.shift().slice(3) : '';
      let panelTitle = matchedPanel.title ?? parsedTitle;
      let panelDescription = matchedPanel.description ?? textLines.join('\n');
      const accentColor = matchedMessage.components?.[0]?.accentColor;
      let panelColor = matchedPanel.color || (Number.isInteger(accentColor) ? '#' + accentColor.toString(16).padStart(6, '0') : '#2F3136');
      let panelImage = matchedPanel.image || '';
      let panelThumbnail = matchedPanel.thumbnail || '';
      let panelFooter = matchedPanel.footer || '';

      if (titleOption !== null) panelTitle = titleOption;
      if (descriptionOption !== null) panelDescription = descriptionOption;
      if (colorOption !== null) {
        const cleanColor = colorOption.replace(/^#/, '');
        if (!/^[0-9a-fA-F]{6}$/.test(cleanColor)) return interaction.reply({ content: '❌ Die Farbe muss ein HEX-Code sein, z. B. #5865F2.', ...EPHEMERAL });
        panelColor = '#' + cleanColor;
      }
      if (image !== null) panelImage = image;
      if (thumbnail !== null) panelThumbnail = thumbnail;
      if (footer !== null) panelFooter = footer;
      if ([titleOption, descriptionOption, image, thumbnail, colorOption, footer].every(value => value === null)) {
        return interaction.reply({ content: '❌ Gib mindestens eine Eigenschaft zum Ändern an.', ...EPHEMERAL });
      }
      const persistedPanelImages = await persistEmbedImages({ image: panelImage, thumbnail: panelThumbnail }, interaction.guildId);
      panelImage = persistedPanelImages.image;
      panelThumbnail = persistedPanelImages.thumbnail;

      const panelText = [panelTitle && '## ' + panelTitle, panelDescription].filter(Boolean).join('\n');
      const panelComponents = [];
      if (panelThumbnail && panelText) {
        panelComponents.push({ type: 'section', texts: [panelText], accessory: { type: 'thumbnail', url: panelThumbnail } });
      } else if (panelText) {
        panelComponents.push({ type: 'text', content: panelText });
      }
      if (panelImage) panelComponents.push({ type: 'media_gallery', items: [{ url: panelImage, description: panelTitle || 'Self-Role-Panel' }] });
      if (panelFooter) {
        panelComponents.push({ type: 'separator', divider: false });
        panelComponents.push({ type: 'text', content: '-# ' + panelFooter });
      }
      panelComponents.push({ type: 'buttons', buttons: matchedPanel.buttons.map(button => ({
        label: button.label,
        emoji: button.emoji || undefined,
        style: button.style || 'secondary',
        customId: 'bww_selfrole_' + matchedPanelKey + '_' + button.roleId
      })) });
      const updatedComponents = embedV2({ color: panelColor, components: panelComponents });
      await matchedMessage.edit({ components: [updatedComponents], flags: V2, allowedMentions: { parse: [] } });

      matchedPanel.title = panelTitle;
      matchedPanel.description = panelDescription;
      matchedPanel.color = panelColor;
      matchedPanel.image = panelImage;
      matchedPanel.thumbnail = panelThumbnail;
      matchedPanel.footer = panelFooter;
      matchedPanel.messageId = matchedMessage.id;
      await saveGuildSettings(interaction.guildId, config, interaction.user.id);
      return interaction.reply({ content: '✅ Self-Role-Panel wurde bearbeitet. Alle Rollen-Buttons, Rollen-Zuordnungen und ihre Funktionen wurden beibehalten.', ...EPHEMERAL });
    }

    let payload = { ...record.payload };
    if (titleOption !== null) payload.title = titleOption;
    if (descriptionOption !== null) payload.description = descriptionOption;
    if (image !== null) payload.image = image;
    if (thumbnail !== null) payload.thumbnail = thumbnail;
    if (colorOption !== null) {
      const cleanColor = colorOption.replace(/^#/, '');
      if (!/^[0-9a-fA-F]{6}$/.test(cleanColor)) return interaction.reply({ content: '❌ Die Farbe muss ein HEX-Code sein, z. B. #5865F2.', ...EPHEMERAL });
      payload.color = '#' + cleanColor;
    }
    if (footer !== null) payload.footer = footer;
    if ([titleOption, descriptionOption, image, thumbnail, colorOption, footer].every(value => value === null)) return interaction.reply({ content: '❌ Gib mindestens eine Eigenschaft zum Ändern an.', ...EPHEMERAL });
    payload = await persistEmbedImages(payload, interaction.guildId);
    const channel = await interaction.guild.channels.fetch(record.channel_id);
    const message = await channel.messages.fetch(record.message_id);
    await message.edit({ components: [embedV2(payload)], flags: V2, allowedMentions: { parse: [] } });
    await supabaseRequest('bww_embed_messages?id=eq.' + record.id, { method: 'PATCH', body: JSON.stringify({ payload, updated_by: interaction.user.id, updated_at: new Date().toISOString() }) });
    return interaction.reply({ content: '✅ Components-V2-Embed wurde bearbeitet.', ...EPHEMERAL });
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'giveaway') {
    const subcommand = interaction.options.getSubcommand();
    if (subcommand === 'create') {
      const modal = new ModalBuilder().setCustomId('bww_giveaway_create_modal').setTitle('Giveaway erstellen');
      const fields = [
        ['prize', 'Titel des Giveaways', TextInputStyle.Short, 'z. B. 1000 Robux oder Gaming-PC', true, 100],
        ['description', 'Text unter dem Titel (optional)', TextInputStyle.Paragraph, 'Weitere Infos, Teilnahmehinweise oder Details …', false, 1000],
        ['duration', 'Laufzeit', TextInputStyle.Short, 'z. B. 30m, 2h, 3d', true, 30],
        ['winners', 'Anzahl der Gewinner', TextInputStyle.Short, 'Zahl zwischen 1 und 100', true, 3]
      ];
      modal.addComponents(...fields.map(([id, label, style, placeholder, required, max]) =>
        new ActionRowBuilder().addComponents(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(style).setPlaceholder(placeholder).setRequired(required).setMaxLength(max))
      ));
      return interaction.showModal(modal);
    }
    if (subcommand === 'cancel' || subcommand === 'reroll') {
      if (!hasGiveawayManagePermission(interaction, config)) {
        return interaction.reply({ content: '❌ Du darfst Giveaways nicht verwalten.', ...EPHEMERAL });
      }
      const id = interaction.options.getString('id', true).trim();
      const giveaway = loadGiveaways().find(item => item.id === id && String(item.guildId) === String(interaction.guildId));
      if (!giveaway) return interaction.reply({ content: '❌ Giveaway nicht gefunden oder gehört zu einem anderen Server.', ...EPHEMERAL });

      if (subcommand === 'cancel') {
        if (!giveaway.active) return interaction.reply({ content: '❌ Dieses Giveaway ist bereits beendet.', ...EPHEMERAL });
        const winners = await finalizeGiveaway(client, giveaway, interaction.user.id);
        const winnerText = winners.length ? winners.map(userId => `<@${userId}>`).join(', ') : 'Keine Teilnehmer.';
        return interaction.reply({ content: `✅ Giveaway wurde sofort beendet. Gewinner: ${winnerText}`, ...EPHEMERAL });
      }

      const result = await rerollGiveaway(client, id, interaction.user.id);
      if (!result.ok) return interaction.reply({ content: '❌ ' + result.error, ...EPHEMERAL });
      const winnerText = result.winners.length ? result.winners.map(userId => `<@${userId}>`).join(', ') : 'Keine weiteren Teilnehmer.';
      return interaction.reply({ content: `🔁 Neue Gewinner gezogen: ${winnerText}`, ...EPHEMERAL });
    }
    if (subcommand === 'protokoll') {
      if (!hasGiveawayManagePermission(interaction, config)) return interaction.reply({ content: '❌ Du darfst das Giveaway-Protokoll nicht einsehen.', ...EPHEMERAL });
      const id = interaction.options.getString('id', true).trim();
      const events = await getGiveawayAudit(interaction.guildId, id);
      if (!events.length) return interaction.reply({ content: '📭 Für diese Giveaway-ID wurde kein Protokoll gefunden.', ...EPHEMERAL });
      const labels = { created: 'Erstellt', joined: 'Teilnahme', left: 'Teilnahme zurückgezogen', ended: 'Beendet', reroll: 'Neuziehung' };
      const lines = events.map(event => {
        const when = Math.floor(new Date(event.created_at).getTime() / 1000);
        const actor = event.actor_id ? '<@' + event.actor_id + '>' : 'System';
        const detail = event.event_type === 'joined' ? ' · Lose: ' + (event.details?.entryCount || 1) :
          event.event_type === 'ended' || event.event_type === 'reroll' ? ' · Gewinner: ' + ((event.details?.winners || []).map(id => '<@' + id + '>').join(', ') || 'Keine') : '';
        return '• <t:' + when + ':f> — **' + (labels[event.event_type] || event.event_type) + '** — ' + actor + detail;
      });
      return interaction.reply({ content: ('## Giveaway-Protokoll · ' + id + '\n' + lines.join('\n')).slice(0, 1900), ...EPHEMERAL });
    }
  }
  if (!isAllowed(interaction, config)) return interaction.reply({ content: '❌ Du darfst diesen Command nicht benutzen.', ...EPHEMERAL });
  if (command === 'giveaway-protokoll') {
    if (!hasGiveawayManagePermission(interaction, config)) return interaction.reply({ content: '❌ Du darfst das Giveaway-Protokoll nicht einsehen.', ...EPHEMERAL });
    const id = interaction.options.getString('id', true).trim();
    const events = await getGiveawayAudit(interaction.guildId, id);
    if (!events.length) return interaction.reply({ content: '📭 Für diese Giveaway-ID wurde kein Protokoll gefunden.', ...EPHEMERAL });
    const labels = { created: 'Erstellt', joined: 'Teilnahme', left: 'Teilnahme zurückgezogen', ended: 'Beendet', reroll: 'Neuziehung' };
    const lines = events.map(event => {
      const when = Math.floor(new Date(event.created_at).getTime() / 1000);
      const actor = event.actor_id ? '<@' + event.actor_id + '>' : 'System';
      const detail = event.event_type === 'joined' ? ' · Lose: ' + (event.details?.entryCount || 1) :
        event.event_type === 'ended' || event.event_type === 'reroll' ? ' · Gewinner: ' + ((event.details?.winners || []).map(id => '<@' + id + '>').join(', ') || 'Keine') : '';
      return '• <t:' + when + ':f> — **' + (labels[event.event_type] || event.event_type) + '** — ' + actor + detail;
    });
    return interaction.reply({ content: ('## Giveaway-Protokoll · ' + id + '\n' + lines.join('\n')).slice(0, 1900), ...EPHEMERAL });
  }
  if (command === 'verify') {
    try { config.verify.channelId = interaction.channelId; config.verify.enabled = true; await saveGuildSettings(interaction.guildId, config, interaction.user.id); await interaction.channel.send({ components: [verifyComponents(config)], flags: V2, allowedMentions: { parse: [] } }); return interaction.reply({ content: '✅ Verify-Panel gesendet.', ...EPHEMERAL }); } catch (err) { return interaction.reply({ content: `❌ Verify-Panel fehlgeschlagen: ${err.message}`, ...EPHEMERAL }); }
  }
  if (command === 'setup') {
    const container = new ContainerBuilder().setAccentColor(0x2F3136);
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('## BWW Setup\n`/setup-welcome` [channel] [text] [title?] → Welcome\n`/setup-verify` → Verify\n`/setup-status` [channel] → Status-Embed\n`/setup-permission` → Command-Berechtigungen\n`/setup-logs` → getrennte Bot- und Command-Logs\n`/rover-freigabe` → eigene RoVer-Einwilligung anfordern\n`/rover-lookup` → eigene RoVer-Verknüpfung prüfen\n`/rover-sync` → eigene Rollen/Nickname synchronisieren\n`/panel-create` → Custom Panel (10 Buttons) speichern+senden\n`/panel-add-button` → Button hinzufügen\n`/panel-send`/`/panel-delete`/`/panel-list` → Panels verwalten\n`/nachricht-wiederholen` → Nachricht regelmäßig senden\n`/wiederholung-stoppen`/`/wiederholung-liste` → Wiederholungen verwalten\n`/embed` → Embed mit HEX-Farbe und Bild-Upload\n`/kick`, `/ban`, `/unban`, `/timeout` → Moderation\n`/moderation-dm` → DM-Vorlagen und Entbannungslinks bearbeiten\n`/giverole`, `/removerole` → Rollen verwalten\n`/selfrollen-panel` → Self-Role-Panel mit Embed und Rollen-Buttons erstellen verwalten\n`/selfrollen-panel` → Self-Role-Menü erstellen\n`/einheit-erstellen` → Kompanien, Züge und Gruppen\n`/einheit-liste`, `/einheit-info` → Einheiten anzeigen\n`/einheit-mitglied`, `/einheit-entfernen` → Personalverwaltung'));
    container.addSeparatorComponents(new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true));
    container.addTextDisplayComponents(new TextDisplayBuilder().setContent('**Welcome-Platzhalter:**\n`{user}` → Ping\n`{username}` → Name\n`{displayname}` → Server-Nickname\n`{server}` → Servername\n`{id}` → User-ID\n`{count}` → Mitgliederzahl\n\nDer Avatar des Users erscheint automatisch oben rechts.'));
    return interaction.reply({ components: [container], flags: EPHEMERAL_V2 });
  }
  } catch (err) {
    console.error('Interaction Handler Fehler:', err.stack || err.message);
    if (interaction.isRepliable() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: '❌ Unerwarteter Fehler.', ...EPHEMERAL }).catch(() => {});
    }
  }
};
