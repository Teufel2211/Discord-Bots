# BWW – Bundeswehr Waldstädt Discord-Bot

Der BWW-Bot ist der Discord-Bot für **Bundeswehr Waldstädt**. Er bündelt Nachrichten, Moderation, Verifizierung, Giveaways, Umfragen, benutzerdefinierte Panels und Serverstatus in einem Bot.

> **Wichtig:** Nachrichten, Panels, Statusmeldungen und weitere gestaltete Bot-Ausgaben verwenden Discord **Components V2**. Der Bot setzt dafür keine klassischen Discord-Embeds ein.

## Inhaltsverzeichnis

- [Voraussetzungen](#voraussetzungen)
- [Installation und Start](#installation-und-start)
- [Umgebungsvariablen](#umgebungsvariablen)
- [Supabase einrichten](#supabase-einrichten)
- [Ersteinrichtung auf Discord](#ersteinrichtung-auf-discord)
- [Slash-Commands](#slash-commands)
- [Berechtigungen](#berechtigungen)
- [Funktionen im Detail](#funktionen-im-detail)
- [Lokale Bot-Daten](#lokale-bot-daten)
- [Fehlerbehebung](#fehlerbehebung)

## Voraussetzungen

- Node.js **24.17.0 oder neuer**
- Ein Discord-Bot mit aktiviertem **Server Members Intent**
- Bot-Einladung mit den benötigten Server- und Kanalberechtigungen
- Supabase-Projekt für die serverbezogenen Einstellungen
- Zugriff auf das Repository und die BWW-Quelldateien

Die Abhängigkeiten werden im Hauptverzeichnis des Multi-Bot-Repositories verwaltet. Das Verzeichnis `bww/` besitzt deshalb keine eigene vollständige Dependency-Liste.

## Installation und Start

### Betrieb über den Multi-Bot-Loader (empfohlen)

Der BWW-Bot ist in das gemeinsame Repository integriert. Der Start erfolgt im Repository-Hauptverzeichnis:

```bash
npm install
npm start
```

Der zentrale Loader synchronisiert die vorgesehenen Bot-Dateien und startet die konfigurierten Prozesse. Für den normalen KataBump-Betrieb sollte der im Repository eingerichtete Startprozess verwendet werden.

### BWW direkt starten

Wenn die Abhängigkeiten bereits im Repository-Hauptverzeichnis installiert sind, kann der BWW-Einstiegspunkt direkt gestartet werden:

```bash
node bww/src/index.js
```

Der Bot lädt seine eigene Konfigurationsdatei aus `bww/.env`.

## Umgebungsvariablen

Lege die benötigten Variablen in der für BWW vorgesehenen Datei `bww/.env` beziehungsweise in der Prozessumgebung des Hosters an:

| Variable | Erforderlich | Beschreibung |
|---|---:|---|
| `DISCORD_TOKEN` | Ja | Bot-Token des BWW-Discord-Bots |
| `SUPABASE_URL` | Für Speicherung | URL des Supabase-Projekts |
| `SUPABASE_SECRET_KEY` | Für Speicherung | Serverseitiger Supabase-Schlüssel mit Zugriff auf die benötigte Tabelle |
| `ROVER_API_KEY` | Für RoVer | API-Key aus dem RoVer-Serverdashboard; wird nur serverseitig für authentifizierte RoVer-Abfragen verwendet |

**Sicherheit:**
- Tokens und Schlüssel niemals committen oder in Discord veröffentlichen.
- `ROVER_API_KEY` ausschließlich in `bww/.env` oder als geheime Hoster-Umgebungsvariable hinterlegen.
- Keine Supabase-Schlüssel mit privilegierten Rechten an Clients oder öffentliche Webseiten ausliefern.
- Bei Verdacht auf Offenlegung betroffene Zugangsdaten im jeweiligen Anbieter erneuern.
- Die Datei `.env` gehört nicht in Git.

Ohne vollständige Supabase-Konfiguration kann der Bot zwar Standardwerte laden, Einstellungen, die gespeichert werden müssen, können dann aber nicht dauerhaft eingerichtet werden.

## Supabase einrichten

Der Bot speichert die serverbezogenen Einstellungen in der Tabelle:

```text
bww_guild_settings
```

Der Code erwartet folgende Spalten:

| Spalte | Verwendung |
|---|---|
| `guild_id` | Discord-Server-ID; eindeutiger Schlüssel |
| `settings` | JSONB mit den Einstellungen des Servers |
| `updated_by` | Discord-ID des auslösenden Benutzers beziehungsweise des Systems |
| `updated_at` | Zeitpunkt der letzten Änderung |

Die Tabelle muss für den vom Bot verwendeten serverseitigen Supabase-Schlüssel les- und beschreibbar sein. Der Bot greift über die Supabase-REST-Schnittstelle darauf zu.

In `settings` werden unter anderem Welcome-, Verify- und Status-Einstellungen, Command-Berechtigungen sowie wiederkehrende Nachrichten gespeichert. Das Einheiten-System verwendet zusätzlich `bww_units`, `bww_unit_members` und `bww_unit_audit_logs`.

## Ersteinrichtung auf Discord

1. Lade den Bot auf deinen Discord-Server ein.
2. Stelle sicher, dass seine Rolle oberhalb der Rollen liegt, die er verwalten soll.
3. Gib ihm mindestens die für die aktivierten Funktionen benötigten Berechtigungen, beispielsweise Nachrichten senden, Nachrichtenverlauf lesen, Kanäle verwalten und Rollen verwalten.
4. Trage die Umgebungsvariablen ein und starte den Bot.
5. Beim Start registriert der Bot seine Slash-Commands global bei Discord.
6. Führe die Setup-Commands als Serveradministrator aus.

Die wichtigsten Setup-Schritte:

- `/setup-welcome` – Begrüßungskanal und Begrüßungstext konfigurieren.
- `/setup-verify` – Verifizierungskanal und Verifizierungsrolle konfigurieren.
- `/setup-status` – Statusnachricht in einem Textkanal erstellen.
- `/setup-logs` – getrennte Kanäle für Bot-Ereignisse und Command-/Feature-Protokolle konfigurieren.
- `/rover-lookup` – RoVer-Verknüpfung eines Mitglieds abfragen (Administrator).
- `/setup-permission` – Rollen für unterstützte Commands freischalten.

## Protokollierung und RoVer-API

Mit `/setup-logs botkanal:#bww-bot-logs commandkanal:#bww-command-logs` werden zwei getrennte Protokollkanäle eingerichtet:

- **Bot-Log:** Bot-Start, Serverbeitritte/-entfernungen, Discord-Verbindungsereignisse, Warnungen und Fehler.
- **Command-/Feature-Log:** jeder ausgeführte Slash-Command mit Benutzer, Kanal und Command-Name. Freitextwerte und Anhänge werden aus Datenschutzgründen nicht protokolliert; IDs von Benutzern, Rollen und Kanälen sowie numerische Optionen bleiben sichtbar.
- Bei Änderungen am Slash-Command-Katalog veröffentlicht der Bot nur neu hinzugefügte oder geänderte Commands im Command-/Feature-Kanal. Unveränderte Commands werden nicht erneut gesendet.

Der Bot benötigt in beiden Kanälen **Kanal ansehen**, **Nachrichten senden** und **Links einbetten**.

### RoVer

`ROVER_API_KEY` wird in `bww/.env` gesetzt und niemals in Supabase oder Git gespeichert. Der Key wird als Bearer-Token an `https://registry.rover.link/api` gesendet. Alle RoVer-Befehle sind Administratoren vorbehalten und verwenden ausschließlich den aktuellen Discord-Server als Geltungsbereich.\n\n- `/rover-lookup user:@Mitglied` – Discord-Mitglied zu Roblox-Konto auflösen (Roblox-ID und gecachten Benutzernamen).\n- `/rover-roblox-lookup roblox_id:123456` – zu einer Roblox-ID alle im Server freigegebenen Discord-Verknüpfungen anzeigen.\n- `/rover-sync user:@Mitglied` – RoVer-Rollen und Nickname für ein Mitglied erneut synchronisieren; zeigt hinzugefügte, entfernte, nicht verwaltbare und fehlgeschlagene Rollen.\n\nDie RoVer-API kann nur Daten bereitstellen, wenn die betreffende Person die Freigabe für den Server beziehungsweise andere Bots im Server erteilt hat. Die Synchronisierung führt RoVer selbst aus und richtet sich nach den dort eingerichteten Role-Bindings und Nickname-Regeln. Ein fehlender Key, ein ungültiger Key, fehlende Freigaben und Rate-Limits werden als verständliche Fehler angezeigt.

## Server-Backup und Wiederherstellung

Administratoren können die unterstützte Serverstruktur als gzip-komprimierte JSON-Datei exportieren und auf einem anderen Server wiederherstellen:

- `/server-backup nachrichten:Ja` – erstellt eine private `.json.gz`-Datei und archiviert zusätzlich bis zu 5.000 Nachrichten (maximal 500 je Text-/Ankündigungskanal) inklusive Nachrichteninhalt, Autoren-ID/Anzeigename, Originalzeit, Embeds, Pins, Reaktions-Emojis und herunterladbaren Anhängen bis 2 MB je Datei bzw. 12 MB insgesamt. Ohne Option wird nur die Serverstruktur gesichert. Das Backup wird nicht in Supabase abgelegt.
- `/server-restore datei:<Backup.json.gz> modus:merge` – gleicht die gespeicherte Serverstruktur ab, ohne zusätzliche Elemente zu löschen.
- `/server-restore datei:<Backup.json.gz> modus:exact nachrichten:Ja` – stellt die Backup-Struktur wieder her, löscht anschließend zusätzliche Rollen und Kanäle und spielt vorhandene Nachrichtenarchive als Bot-Nachrichten wieder ein. Die Nachrichtenoption ist standardmäßig aktiviert, wenn ein Archiv im Backup liegt. Der Kanal, in dem der Restore gestartet wurde, bleibt für die Rückmeldung bestehen. Die Bereinigung wird vollständig übersprungen, wenn nicht alle Backup-Rollen und -Kanäle erfolgreich wiederhergestellt werden konnten.
- Enthalten sind Rollen samt Berechtigungen und Positionen, Kanäle/Kategorien samt Reihenfolge und unterstützten Optionen, Rollen- und vorhandene Mitglieder-Berechtigungsüberschreibungen, Emojis, Sticker, Servername/-grafiken und unterstützte Servereinstellungen.
- Vorhandene passende Elemente werden aktualisiert; fehlende Elemente werden angelegt. Rollen- und Kanalpositionen werden nach dem Anlegen erneut angewendet. Der Modus `exact` entfernt nicht im Backup enthaltene, nicht verwaltete Rollen und zusätzliche Kanäle; dies kann auch Rollenmitgliedschaften und Kanalinhalte auf dem Zielserver betreffen.
- Die BWW-Guild-Konfiguration wird mit einem einzigen Upsert in der bestehenden `bww_guild_settings`-Zeile wiederhergestellt. Es werden keine Backup-Tabellen, Backup-Historien oder Storage-Dateien in Supabase angelegt.
- Nachrichtenarchive werden nur aus normalen Text- und Ankündigungskanälen exportiert. Es gelten Limits von 5.000 Nachrichten gesamt, 500 je Kanal, 2 MB je Anhang und 12 MB für alle Anhänge zusammen. Fehlende Leserechte, nicht abrufbare Anhänge und Größenlimits werden als Hinweise behandelt.
- Discord erlaubt nicht, Nachrichten mit dem ursprünglichen Konto oder Zeitstempel erneut zu erstellen. Beim Restore werden Nachrichten daher als Bot-Nachrichten mit sichtbarer ursprünglicher Autor-/Zeitangabe angelegt und an vorhandene Nachrichten angehängt; bestehende Nachrichten in bereits vorhandenen Zielkanälen werden nicht gelöscht. Reaktionen werden höchstens als einzelne Bot-Reaktion pro Emoji nachgebildet; ursprüngliche Reaktions-Teilnehmer und -Zähler, Thread-Verläufe, Mitgliederkonten und Rollenmitgliedschaften, Einladungen, Server-Boosts und Discord-interne Daten sind nicht vollständig übertragbar. Mitgliederbezogene Overwrites können nur wiederhergestellt werden, wenn das betreffende Mitglied auch auf dem Zielserver vorhanden ist.

Für den Nachrichteninhalt muss zusätzlich der privilegierte Discord-Gateway-Intent **Message Content** im Discord Developer Portal unter *Bot → Privileged Gateway Intents* aktiviert sein; der Code fordert ihn ebenfalls an. Ohne diese Freigabe kann Discord Inhalte leer zurückgeben oder die Gateway-Verbindung ablehnen. Für den Export benötigt der Bot Lesezugriff auf Rollen, Kanäle, Emojis, Sticker und den Nachrichtenverlauf. Für die Wiederherstellung werden die entsprechenden Verwaltungsrechte benötigt. Der Bot muss hoch genug in der Rollenliste stehen, um die zu ändernden Rollen zu verwalten.

## Slash-Commands

Die folgende Übersicht beschreibt die im aktuellen Command-Register definierten Befehle.

### Nachrichten und Gestaltung

| Command | Beschreibung |
|---|---|
| `/nachricht` | Sendet eine Components-V2-Nachricht mit Text sowie optionalem Titel und Bild-URL. |
| `/embed` | Erstellt eine gestaltete Components-V2-Nachricht mit Titel, Text, Bild, Thumbnail, Farbe und Footer. Ein Bild kann als URL oder Upload angegeben werden. |
| `/nachricht-wiederholen` | Richtet eine wiederkehrende Nachricht mit Intervall, Einheit und optionalem Kanal, Farbe und Bild ein. |
| `/wiederholung-stoppen` | Stoppt eine gespeicherte wiederkehrende Nachricht anhand ihrer ID. |
| `/wiederholung-liste` | Zeigt die gespeicherten wiederkehrenden Nachrichten. |

**Beispiele:**

```text
/nachricht text: Willkommen bei Bundeswehr Waldstädt titel: BWW | Bundeswehr Waldstädt
/embed text: Wichtige Ankündigung titel: Information farbe: #5865F2
/nachricht-wiederholen text: Bitte lest die Regeln intervall: 2 einheit: stunden
```

Bei `/nachricht-wiederholen` sind als Einheiten Minuten, Stunden und Tage verfügbar. Das Intervall muss mindestens 1 betragen. Die wiederkehrenden Nachrichten werden serverbezogen in Supabase gespeichert und vom Scheduler regelmäßig geprüft.

### Panels

| Command | Beschreibung |
|---|---|
| `/panel-create` | Erstellt und sendet ein benutzerdefiniertes Panel mit Intro und bis zu 10 direkt konfigurierbaren Buttons. |
| `/panel-send` | Sendet ein bereits gespeichertes Panel erneut. |
| `/panel-add-button` | Fügt einem gespeicherten Panel einen weiteren Button hinzu. |
| `/panel-list` | Zeigt alle gespeicherten Panels. |
| `/panel-delete` | Löscht ein Panel und entfernt die vom Bot gespeicherten Panel-Nachrichten, soweit sie erreichbar sind. |

Bei `/panel-create` müssen für jeden Button sowohl ein Label als auch ein Antworttext angegeben werden. Weitere Buttons können mit `/panel-add-button` hinzugefügt werden. Die gespeicherten Panels liegen lokal in `bww/config/panels.json`.

### Verifizierung und Community

| Command | Beschreibung |
|---|---|
| `/setup-welcome` | Konfiguriert den Begrüßungskanal, den Text und optional einen Titel. |
| `/setup-verify` | Konfiguriert den Verifizierungskanal, die Rolle und den Nachrichtentext. |
| `/verify` | Sendet das konfigurierte Verifizierungs-Panel. |
| `/selfrollen-panel` | Erstellt ein gestaltetes Self-Role-Embed mit bis zu fünf individuell konfigurierbaren Rollen-Buttons. |
| `/umfrage` | Erstellt eine Umfrage mit zwei bis fünf Antwortoptionen und Live-Zähler. |

**Self-Role-System:**
- Administratoren erstellen mit `/selfrollen-panel` ein dauerhaftes Components-V2-Panel in einem ausgewählten Textkanal.
- Der Embed-Titel, der Beschreibungstext und die Embed-Akzentfarbe (HEX, z. B. `#5865F2`) können frei festgelegt werden.
- Bis zu fünf Rollen-Buttons pro Panel. Jeder Button hat einen frei wählbaren Namen, eine eigene Farbe (Blau, Grau, Grün oder Rot) und optional ein Emoji.
- Ein Klick fügt die zugehörige Rolle hinzu; ein weiterer Klick auf denselben Button entfernt sie wieder.
- Panel-Konfigurationen und erlaubte Rollen-IDs werden in den vorhandenen Guild-Settings gespeichert; es ist keine zusätzliche SQL-Migration erforderlich.
- Rollen mit administrativen oder moderierenden Berechtigungen, verwaltete Rollen sowie Rollen auf oder über der Bot-Rollenposition werden abgelehnt.
- Der Bot benötigt die Berechtigung **Rollen verwalten** und muss in der Rollen-Hierarchie über den angebotenen Rollen stehen.

**Beispiel:**
`/selfrollen-panel kanal:#rollen beschreibung:Wähle deine Benachrichtigungen titel:Benachrichtigungen embed_farbe:#5865F2 rolle1:@News name1:News farbe1:primary emoji1:📢 rolle2:@Events name2:Events farbe2:success emoji2:🎉`


### Einheiten- und Kompaniesystem

Das Einheiten-System bildet die Organisationsstruktur **Kompanie → Zug → Gruppe** ab. Jede Einheit kann eine Zuständigkeit, einen Leiter, einen Stellvertreter und beliebig viele Mitglieder besitzen. Die Hierarchie wird in Supabase gespeichert und serverbezogen getrennt.

| Command | Beschreibung |
|---|---|
| `/einheit-erstellen` | Erstellt eine Kompanie, einen Zug unter einer Kompanie oder eine Gruppe unter einem Zug. |
| `/einheit-kanal` | Veröffentlicht eine permanente Einheitenübersicht in einem öffentlichen Textkanal und aktualisiert sie automatisch. |
| `/einheit-liste` | Zeigt alle Einheiten mit Kommandeuren, Stellvertretungen und Mitgliedern öffentlich im Kanal des Aufrufs. |
| `/einheit-info` | Zeigt die vollständigen Daten einer Einheit einschließlich Mitglieder und Zuständigkeiten. |
| `/einheit-bearbeiten` | Ändert den Namen oder die Zuständigkeiten. |
| `/einheit-mitglied` | Fügt ein Mitglied hinzu oder weist ihm die Position Mitglied, Kommandeur oder stellvertretender Kommandeur zu. |
| `/einheit-entfernen` | Entfernt ein Mitglied aus einer Einheit. |
| `/einheit-loeschen` | Löscht eine Einheit, sofern sie keine untergeordneten Einheiten mehr enthält. |

**Permanente öffentliche Liste:**
- `/einheit-kanal kanal:#einheiten` veröffentlicht die aktuelle Einheitenstruktur als Bot-Nachricht im gewählten Textkanal.
- Die Nachricht zeigt pro Kompanie, Zug und Gruppe den Kommandeur, die Stellvertretung, alle Mitglieder sowie Zuständigkeiten.
- Die Bot-Nachricht wird bei Erstellung, Bearbeitung, Löschung und Personaländerungen automatisch aktualisiert. Es wird dieselbe Nachricht bearbeitet statt bei jeder Änderung eine neue zu posten.
- Der Bot benötigt im Zielkanal die Rechte **Kanal ansehen**, **Nachrichten senden**, **Links einbetten**, **Nachrichtenverlauf lesen** und **Nachrichten verwalten** (damit die Liste angepinnt werden kann).

**Berechtigungen:**
- Administratoren und mit `/setup-permission command:einheiten` freigeschaltete Rollen dürfen Kompanien erstellen und Einheiten verwalten.
- Leiter und Stellvertreter dürfen ihre eigene Einheit sowie untergeordnete Einheiten verwalten.
- Leiter und Stellvertreter dürfen untergeordnete Züge bzw. Gruppen in ihrem Zuständigkeitsbereich erstellen.
- Pro Einheit gibt es jeweils höchstens einen Leiter und einen Stellvertreter.
- Änderungen werden im Audit-Protokoll `bww_unit_audit_logs` erfasst.

### Giveaways

| Command | Beschreibung |
|---|---|
| `/giveaway` | Startet ein Giveaway mit Preis, Laufzeit, Gewinneranzahl und optionalen Teilnahmebedingungen. |
| `/giveaway-protokoll` | Zeigt die letzten 50 protokollierten Ereignisse eines Giveaways anhand seiner ID. |

Unterstützte Teilnahmebedingungen:
- Freitext mit zusätzlichen Bedingungen, der im Giveaway-Panel angezeigt wird.
- Erforderliche Discord-Rolle.
- Mindestalter des Discord-Kontos in Tagen.
- Mindestzeit auf dem Discord-Server in Tagen.
- Bonusrolle mit zusätzlichen Losen (bis zu 20 Bonuslose).

Teilnehmer können über die Schaltflächen teilnehmen oder ihre Teilnahme zurückziehen. Die Teilnahmebedingungen werden beim Beitritt geprüft. Bonuslose werden bei der Gewinnerziehung gewichtet; ein Teilnehmer kann pro Ziehung höchstens einmal gewinnen. Giveaways enden automatisch nach Ablauf oder können von berechtigten Mitarbeitern vorzeitig beendet werden. Nach dem Ende ist eine Neuziehung möglich, bei der bereits gezogene Gewinner ausgeschlossen werden.

Giveaways werden weiterhin lokal in `bww/config/giveaways.json` geführt, zusätzlich aber in den vorhandenen Supabase-Tabellen gespiegelt. Teilnahmen, Gewinner und Ziehungen werden dort gespeichert. Das Ereignisprotokoll liegt in `bww_giveaway_audit_events`. Bei einem Neustart prüft der Scheduler aktive Giveaways und beendet abgelaufene Verlosungen.

### Festes Bot-Profil

Die offizielle Profilbeschreibung des Bots ist fest vorgegeben und wird nicht über Slash-Commands verändert:

Offizieller Bot der Bundeswehr Waldstädt  
Dieser Bot wird von **KataBump** gehostet.  
Verantwortlich für den Bot: **steven2211**  
Discord: https://discord.gg/ykH3db2Z2H

Discord stellt die Profilbeschreibung („Über mich“) in den Einstellungen der Discord Developer Portal-Anwendung bereit. Sie kann nicht über die normale Bot-API gesetzt werden und muss dort einmalig manuell eingetragen werden. Der frühere Command `/bot-status` wurde entfernt.
## Status und Wartung

| Command | Beschreibung |
|---|---|
| `/setup-status` | Erstellt die Statusnachricht in einem ausgewählten Textkanal. |
| `/wartung` | Aktiviert oder deaktiviert den Wartungsmodus und aktualisiert die Statusnachricht. |

Unterstützte Status:
- 🟢 Online
- 🟡 Wartungsarbeiten
- 🔴 Offline

Die Statusnachricht wird regelmäßig aktualisiert. Beim regulären Herunterfahren versucht der Bot, den Status auf Offline zu setzen.

### Moderation und Rollenverwaltung

| Command | Beschreibung |
|---|---|
| `/kick` | Entfernt ein Mitglied vom Server. |
| `/ban` | Bannt einen Benutzer. |
| `/unban` | Hebt einen Ban anhand des Benutzers auf. |
| `/timeout` | Versetzt ein Mitglied für eine angegebene Anzahl Minuten in den Timeout. |
| `/giverole` | Gibt einem Mitglied eine Rolle. |
| `/removerole` | Entfernt eine Rolle von einem Mitglied. |

### Verwaltung und Hilfe

| Command | Beschreibung |
|---|---|
| `/setup` | Zeigt die Setup-Hilfe. |
| `/setup-permission` | Erlaubt oder entfernt eine Rolle für einen unterstützten Command. |
| `/restart` | Beendet den Bot-Prozess kontrolliert über den Host-Prozessmanager, damit dieser ihn neu starten kann. |

## Webdashboard

Das Webdashboard liegt unter `bww/website` und wird separat über Vercel bereitgestellt. Es verwendet dieselbe Supabase-Datenbank wie der Bot. Die Verbindung zum laufenden Bot erfolgt über die serverseitige Tabelle `bww_dashboard_actions`. Neue Dashboard-Aktionen werden ereignisgesteuert über Supabase Realtime empfangen.

### Dashboard-Login

1. Als Discord-Administrator `/dashboard-code` ausführen.
2. Den einmaligen 12-stelligen Code im Dashboard eingeben.
3. Der Code ist fünf Minuten gültig und kann nur einmal eingelöst werden. Die Sitzung läuft nach sieben Tagen ab.

Serverseitig benötigt das Vercel-Projekt `SUPABASE_URL` und `SUPABASE_SECRET_KEY`. Der Secret Key wird nicht an den Browser ausgeliefert. Es werden keine zusätzlichen Discord-OAuth-Secrets benötigt.

### Dashboard-Bereiche

- Übersicht und Bot-Status
- Digitale Personalakten mit Rang, Eintrittsdatum, Einheit, Beförderungen, Verwarnungen und Aktivitätsverlauf
- Einheitenstruktur und Mitgliedszuweisung
- Raid Protection, Join-Schwellen und Lockdown-Protokoll
- Components-V2-Embeds senden und gespeicherte Nachrichten bearbeiten
- DM-Versand mit Antwortweiterleitung an den anfragenden Mitarbeiter
- Giveaways, Einstellungen und Aktionsprotokoll

Der Bot muss online sein, damit Nachrichten, Embeds, DM-Dialoge und Lockdown-Aktionen aus dem Dashboard ausgeführt werden.

Falls die Realtime-Verbindung ausfällt, fragt der Bot die Aktionswarteschlange nur noch alle 60 Sekunden ab. Der Bot-Status und die Server-Synchronisierung werden ebenfalls alle 60 Sekunden aktualisiert.

## Neue Verwaltungsbefehle

| Command | Beschreibung |
|---|---|
| `/dashboard-code` | Erstellt einen einmaligen Dashboard-Login-Code (nur Administratoren). |
| `/raid-schutz` | Aktiviert/deaktiviert Join-Raid-Erkennung und setzt Schwellenwerte. |
| `/raid-lockdown` | Sperrt Textkanäle für @everyone und sichert vorherige Berechtigungen. |
| `/raid-entsperren` | Stellt die gespeicherten Kanalberechtigungen wieder her. |
| `/dm-senden` | Sendet eine DM; Antworten des Empfängers werden an den Command-Ausführenden weitergeleitet. |
| `/personalakte` | Zeigt Rang, Einheit, Eintritt, Beförderungen, Verwarnungen und Aktivitätsverlauf. |
| `/personalakte-setzen` | Setzt Rang, Eintrittsdatum und optional Einheit. |
| `/personalakte-befordern` | Dokumentiert eine Beförderung mit optionaler Begründung. |
| `/personalakte-verwarnen` | Trägt eine Verwarnung mit Grund ein. |
| `/personalakte-aktivitaet` | Dokumentiert ein Dienst- oder Aktivitätsereignis. |
| `/embed-bearbeiten` | Bearbeitet ein zuvor mit `/embed` gespeichertes Components-V2-Embed anhand der Nachrichten-ID. |

Raid Protection ist standardmäßig deaktiviert. Die automatische Erkennung reagiert auf ungewöhnlich viele Beitritte innerhalb des Zeitfensters und optional auf Konten unterhalb des eingestellten Mindestalters. Der automatische Lockdown ist auf das Sperren von @everyone-Nachrichtenrechten begrenzt; es werden keine Mitglieder automatisch gekickt oder gebannt.

Personalakten und Ereignisverläufe sind serverbezogen gespeichert. Für bereits angelegte Personalakten aktualisiert der Bot die letzte Aktivität anhand von Discord-Nachrichten höchstens einmal je 30 Minuten; Nachrichteninhalte werden dabei nicht gespeichert. Dashboard-Zugriff erfolgt über den einmaligen Administrator-Code; Bot-Befehle unterliegen der konfigurierten Command-Berechtigung.

## Berechtigungen

Es gibt zwei Ebenen:

1. **Discord-Administrator:** Administratoren dürfen die Setup-Commands ausführen. Auch `/restart` ist Administratoren vorbehalten.
2. **Command-Rollen:** Für Commands, die die zentrale Berechtigungsprüfung verwenden, können zusätzliche Rollen mit `/setup-permission` freigeschaltet werden. Administratoren sind davon ausgenommen.

Wichtige Sonderfälle:
- `/nachricht-wiederholen` ist zusätzlich ausdrücklich auf Administratoren beschränkt.
- Giveaway-Verwaltungsaktionen (vorzeitiges Beenden und erneute Ziehung) benötigen Administratorrechte oder eine für `giveaway` freigeschaltete Rolle.
- Setup-Commands können nur Administratoren verwenden.

Die Bot-Rolle muss in der Discord-Rollenhierarchie oberhalb der Rollen liegen, die der Bot vergeben oder entfernen soll.

## Funktionen im Detail

### Components V2

Die zentrale Implementierung befindet sich in `bww/src/utils/embeds.js`. Unterstützte Bausteine sind unter anderem:
- Textbereiche und Titel
- Trenner
- Mediengalerien
- Bereiche mit Thumbnail oder Button
- Button-Reihen
- Auswahlmenüs
- Akzentfarben

Die Commands `/nachricht` und `/embed` verwenden denselben Components-V2-Builder.

### Platzhalter im Welcome-Text

Für `/setup-welcome` sind diese Platzhalter verfügbar:

| Platzhalter | Bedeutung |
|---|---|
| `{user}` | Erwähnung des neuen Mitglieds |
| `{username}` | Discord-Benutzername |
| `{displayname}` | Anzeigename |
| `{server}` | Servername |
| `{id}` | Discord-Benutzer-ID |
| `{count}` | Aktuelle Mitgliederanzahl |

Beispiel:

```text
Willkommen {user} auf {server}! Du bist Mitglied Nummer {count}.
```

### Status-Aktualisierung

Der Bot synchronisiert den konfigurierten Statuskanal beim Start und danach regelmäßig. Falls die Statusnachricht gelöscht wurde, versucht der Bot, sie neu zu erstellen.

## Lokale Bot-Daten

Folgende Dateien werden vom Bot zur Laufzeit verwendet beziehungsweise angelegt:

| Datei | Inhalt |
|---|---|
| `bww/config/panels.json` | Gespeicherte Custom-Panels und zugehörige Nachrichten-IDs |
| `bww/config/giveaways.json` | Lokaler Giveaways-Zustand; wichtige Einträge werden zusätzlich in Supabase gespiegelt |

Diese Dateien enthalten Laufzeitdaten. Bei Backups müssen sie zusammen mit der Supabase-Konfiguration berücksichtigt werden. Sie sollten nicht versehentlich durch Deployments oder Synchronisationen überschrieben werden.

## Fehlerbehebung

### Bot startet nicht

- Prüfe, ob `DISCORD_TOKEN` gesetzt ist.
- Prüfe die Node.js-Version (mindestens 24.17.0).
- Prüfe die Start- und Prozesslogs des Hosters.

### Slash-Commands fehlen oder sind veraltet

- Prüfe die Logs auf Fehler bei der Slash-Command-Registrierung.
- Der Bot registriert Commands beim Start global bei Discord.
- Nach Änderungen an `bww/src/commands/index.js` den BWW-Prozess neu starten und die Aktualisierung der globalen Commands abwarten.

### Einstellungen werden nicht gespeichert

- Prüfe `SUPABASE_URL` und `SUPABASE_SECRET_KEY`.
- Prüfe, ob die Tabelle `bww_guild_settings` mit den erwarteten Spalten existiert.
- Prüfe die Berechtigungen des serverseitigen Supabase-Schlüssels und die Supabase-Logs.

### Rollen können nicht vergeben werden

- Prüfe, ob der Bot die Berechtigung **Rollen verwalten** besitzt.
- Verschiebe die Bot-Rolle in der Rollenliste über die Zielrolle.


### Components V2-Nachrichten schlagen fehl

- Prüfe, ob der Bot aktuelle Discord.js-Abhängigkeiten aus dem Repository verwendet.
- Prüfe Bild-URLs und die Inhalte der Nachricht.
- Prüfe die Fehlermeldung in den Bot-Logs.

---

**Projekt:** Bundeswehr Waldstädt (BWW)  
**Repository:** [Teufel2211/Discord-Bots](https://github.com/Teufel2211/Discord-Bots)  
**Bot-Verzeichnis:** `bww/`
