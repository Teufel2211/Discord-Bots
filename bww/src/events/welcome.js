const { welcomeComponents } = require('../utils/embeds');
const { PermissionFlagsBits, MessageFlags } = require('discord.js');
const { getGuildSettings } = require('../utils/database');

// Feste, nicht über Dashboard oder Commands änderbare Willkommensnachricht.
const WELCOME_TITLE = 'Herzlich willkommen';
const WELCOME_MESSAGE = `WILLKOMMEN  %MENTION% IN BUNDESWEHR WALDSTÄDT

🪖 Ein neuer Abschnitt beginnt!

Wir freuen uns, dich als neues Mitglied bei der Bundeswehr Waldstädt begrüßen zu dürfen. Mit deinem Beitritt wirst du Teil einer Gemeinschaft, die auf Zusammenhalt, Disziplin, Respekt und gegenseitige Unterstützung setzt.

Bei uns stehen nicht nur Dienstgrade und Positionen im Vordergrund, sondern vor allem die Menschen, die unsere Gemeinschaft ausmachen. Jeder Einzelne trägt seinen Teil dazu bei, unsere Organisation weiterzuentwickeln und gemeinsam neue Ziele zu erreichen.

🏛️ DEIN WEG BEI UNS

Dich erwarten unterschiedliche Truppengattungen, spannende Aufgabenbereiche, geregelte Ausbildungsabläufe und zahlreiche Möglichkeiten, dich persönlich sowie innerhalb unserer Organisation weiterzuentwickeln.

Ob als einfacher Soldat, in einer spezialisierten Einheit oder später in einer Führungsposition – jeder Weg beginnt mit dem ersten Schritt.

📜 WAS WIR VON DIR ERWARTEN

Wir erwarten von unseren Mitgliedern ein angemessenes Verhalten, Zuverlässigkeit, gegenseitigen Respekt und die Bereitschaft, sich aktiv in unsere Gemeinschaft einzubringen.

Ein respektvoller Umgang miteinander und die Einhaltung unserer internen Regelungen sind dabei selbstverständlich.

⚜️ EIN WORT DER LEITUNG

Wir hoffen, dass du dich bei uns schnell einlebst, neue Kontakte knüpfst und langfristig ein wichtiger Bestandteil unserer Gemeinschaft wirst.

Nutze deine Möglichkeiten, bring eigene Ideen ein und zeige, was in dir steckt. Wir freuen uns darauf, deinen weiteren Weg bei uns begleiten zu dürfen.

Noch einmal: Herzlich willkommen bei der Bundeswehr Waldstädt!

🇩🇪 Gemeinsam. Stark. Im Einsatz.`;

module.exports = async (member) => {
  try {
    if (member.user.bot) return;
    const config = await getGuildSettings(member.guild.id);

    // Automatische Join-Rollen werden unabhängig vom Willkommenskanal vergeben.
    const configuredRoleIds = [...new Set((Array.isArray(config.joinRoles?.roleIds) ? config.joinRoles.roleIds : []).map(String).filter(id => /^\\d{15,22}$/.test(id)))];
    if (configuredRoleIds.length) {
      try {
        const botMember = member.guild.members.me || await member.guild.members.fetchMe();
        if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles)) {
          console.warn('[BWW Join-Rollen] Dem Bot fehlt die Berechtigung Rollen verwalten.');
        } else {
          const assignable = configuredRoleIds.filter(id => {
            const role = member.guild.roles.cache.get(id);
            if (!role) { console.warn('[BWW Join-Rollen] Rolle nicht gefunden:', id); return false; }
            if (role.managed || role.id === member.guild.id || role.position >= botMember.roles.highest.position) {
              console.warn('[BWW Join-Rollen] Rolle ist nicht zuweisbar (Rollenhierarchie/verwaltete Rolle):', role.name);
              return false;
            }
            return !member.roles.cache.has(id);
          });
          if (assignable.length) await member.roles.add(assignable, 'Automatische Join-Rollen aus dem BWW-Dashboard');
        }
      } catch (error) {
        console.warn('[BWW Join-Rollen] Rollen konnten nicht vollständig vergeben werden:', error.message);
      }
    }

    // Kanal und Aktivierung bleiben serverseitig konfigurierbar; Inhalt und Titel sind fest.
    if (!config.welcome.enabled || !config.welcome.channelId) return;
    const guild = member.guild;
    let channel = guild.channels.cache.get(config.welcome.channelId);
    if (!channel) { try { channel = await guild.channels.fetch(config.welcome.channelId); } catch { return; } }
    if (!channel?.isTextBased()) return;
    const me = guild.members.me;
    if (me && !channel.permissionsFor(me).has(PermissionFlagsBits.SendMessages)) { console.warn(`Welcome: keine Send-Rechte in #${channel.name}`); return; }
    const message = WELCOME_MESSAGE.replaceAll('%MENTION%', `<@${member.id}>`);
    let imageUrl = null;
    let topImageUrl = null;
    if (config.welcome.imageChannelId) {
      try {
        const imageChannel = await guild.channels.fetch(config.welcome.imageChannelId);
        if (imageChannel?.messages && config.welcome.imageMessageId) {
          const imageMessage = await imageChannel.messages.fetch(config.welcome.imageMessageId);
          imageUrl = imageMessage?.attachments?.first()?.url || null;
        }
        if (imageChannel?.messages && config.welcome.topImageMessageId) {
          const topImageMessage = await imageChannel.messages.fetch(config.welcome.topImageMessageId);
          topImageUrl = topImageMessage?.attachments?.first()?.url || null;
        }
      } catch (error) {
        console.warn('[BWW Welcome] Gespeicherte Willkommensbilder konnten nicht vollständig geladen werden:', error.message);
      }
    }
    await channel.send({
      components: [welcomeComponents(message, member, { title: WELCOME_TITLE, imageUrl, topImageUrl })],
      flags: MessageFlags.IsComponentsV2
    });
  } catch (err) { console.warn('Welcome Fehler:', err.message); }
};
