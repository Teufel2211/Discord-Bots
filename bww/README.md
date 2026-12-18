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
- `/rover-freigabe` – eigene Einwilligung zur RoVer-Datenabfrage anfordern.
- `/rover-lookup` – eigene freigegebene Roblox-Verknüpfung anzeigen.
- `/rover-sync` – eigene RoVer-Rollen und den eigenen Nickname synchronisieren.
- `/setup-permission` – Rollen für unterstützte Commands freischalten.

## Protokollierung und RoVer-API

Mit `/setup-logs botkanal:#bww-bot-logs commandkanal:#bww-command-logs` werden zwei getrennte Protokollkanäle eingerichtet:

- **Bot-Log:** Bot-Start, Serverbeitritte/-entfernungen, Discord-Verbindungsereignisse, Warnungen und Fehler.
- **Command-/Feature-Log:** jeder ausgeführte Slash-Command mit Benutzer, Kanal und Command-Name. Freitextwerte und Anhänge werden aus Datenschutzgründen nicht protokolliert; IDs von Benutzern, Rollen und Kanälen sowie numerische Optionen bleiben sichtbar.
- Bei Änderungen am Slash-Command-Katalog veröffentlicht der Bot nur neu hinzugefügte oder geänderte Commands im Command-/Feature-Kanal. Unveränderte Commands werden nicht erneut gesendet.

Der Bot benötigt in beiden Kanälen **Kanal ansehen**, **Nachrichten senden** und **Links einbetten**.

### RoVer

`ROVER_API_KEY` wird ausschließlich in `bww/.env` oder als geheime Hoster-Umgebungsvariable gespeichert. Der Key wird als Bearer-Token serverseitig an `https://registry.rover.link/api` gesendet.

Alle RoVer-Abfragen werden durch eine Interaktion des jeweils abgefragten Benutzers ausgelöst. Deshalb beziehen sich die Befehle ausschließlich auf das eigene Discord-Konto des Aufrufenden:

- `/rover-freigabe` – sendet über RoVer eine Einwilligungsanfrage per Direktnachricht. Der Nutzer erlaubt oder verweigert dort den Zugriff. Bereits bei RoVer verifizierte Nutzer verwalten die separate Bot-Einwilligung über RoVer `/privacy` → „Datenschutz verwalten“.
- `/rover-lookup` – zeigt die eigene Roblox-ID und den gecachten Roblox-Benutzernamen, sofern die Einwilligung vorliegt.
- `/rover-sync` – lässt RoVer die eigenen Rollen und den eigenen Nickname erneut synchronisieren. Dafür ist der separate Zugriff auf die RoVer-Update-API erforderlich.

Die Suche nach beliebigen Roblox-IDs beziehungsweise fremden Discord-Mitgliedern wurde entfernt, damit keine Daten von Personen ohne deren eigene Interaktion abgefragt werden. API-Antworten werden ausschließlich in der ephemeren Antwort des Aufrufenden verwendet und nicht in Supabase, Dateien oder Logs gespeichert. Dadurch werden neu abgerufene RoVer-Benutzerdaten nicht länger als 30 Tage aufbewahrt.

Der Client begrenzt Anfragen zusätzlich auf höchstens fünf innerhalb eines rollierenden 10-Sekunden-Fensters. Bei HTTP 429 wird `Retry-After` ausgewertet und jede weitere Anfrage bis zum Ablauf der Sperre angehalten. Fehlerantworten werden nur dann als JSON dekodiert, wenn der Content-Type `application/json` enthält; Cloudflare-HTML-Antworten werden als Text behandelt.

Die RoVer-Update-API kann unabhängig vom normalen API-Key eine Freischaltung erfordern. Bei HTTP 402 muss RoVer den Zugriff für den Server oder Bot freigeben: https://rover.link/contact.

## Server-Backup und Wiederherstellung

Administratoren können die unterstützte Serverstruktur und zusätzliche Serverdaten als gzip-komprimierte JSON-Datei exportieren:

- `/server-backup` erstellt eine private `.json.gz`-Datei. Die optionalen Einstellungen `nachrichten`, `mitglieder` und `weitere_daten` sind standardmäßig aktiviert.
- `nachrichten_limit` begrenzt den Export auf bis zu 2.000 Nachrichten je Kanal. Zusätzlich gilt ein globales Limit von 15.000 Nachrichten pro Backup. Aktive und bis zu 100 öffentliche archivierte Threads je Forum-/Textkanal werden versucht.
- Nachrichten werden mit Autor-ID/Anzeigename, Inhalt, Zeitstempeln, Embeds, Reaktionen, Referenzen und Anhang-Metadaten gespeichert. Anhänge bis 2 MB pro Datei und insgesamt maximal 12 MB werden zusätzlich eingebettet. Dafür muss `BWW_MESSAGE_CONTENT_INTENT=true` in der Bot-Umgebung gesetzt und der privilegierte **Message Content Intent** im Discord Developer Portal aktiviert sein; andernfalls wird der Nachrichtenexport mit einem Hinweis übersprungen.
- `/server-restore datei:<Backup.json.gz> modus:merge` gleicht die gespeicherte Struktur ab, ohne zusätzliche Elemente zu löschen.
- `/server-restore datei:<Backup.json.gz> modus:exact` stellt die Backup-Struktur wieder her und löscht anschließend zusätzliche Rollen und Kanäle. Der Kanal des Restore-Aufrufs bleibt bestehen. Die Bereinigung wird übersprungen, wenn Rollen/Kanäle nicht vollständig wiederhergestellt werden konnten.
- Mitglieder-Nicknames, vorhandene Rollenmitgliedschaften und noch aktive Timeouts werden anhand der Discord-Benutzer-ID übernommen, sofern das Mitglied auch auf dem Zielserver vorhanden ist.
- Geplante Events, AutoMod-Regeln und Webhooks werden – soweit Discord API, Zielserver und Bot-Berechtigungen es zulassen – neu erstellt. Einladungen erhalten neue Codes. Gesicherte Bans werden auf dem Zielserver erneut angewendet.
- Nachrichten werden nicht als echte Originalnachrichten mit ursprünglicher Discord-Autorschaft veröffentlicht. Stattdessen werden sie in einer für normale Mitglieder verborgenen Kategorie `Archivierte Verläufe` als herunterladbare TXT- und JSON-Transkripte abgelegt. Das Archiv enthält die ursprünglichen IDs, Autoren, Zeitstempel und die gesicherten Anhangdaten.
- Enthalten sind außerdem Rollen samt Berechtigungen und Positionen, Kanäle/Kategorien samt Reihenfolge und unterstützten Optionen, Berechtigungsüberschreibungen, Emojis, Sticker, Servergrafiken, unterstützte Servereinstellungen und BWW-Guild-Konfiguration.
- Backups werden nicht in Supabase abgelegt. Die BWW-Guild-Konfiguration wird bei Restore weiterhin mit einem einzelnen Upsert in der bestehenden `bww_guild_settings`-Zeile aktualisiert. Es entstehen keine Backup-Tabellen, Backup-Historien oder Storage-Dateien.

Nicht vollständig übertragbar sind Discord-interne IDs, alte Einladungs-Codes, Mitgliedskonten, ursprüngliche Nachrichten als echte Discord-Nachrichten, DMs, private Threads ohne Zugriff, Boosts, Integrationen und nicht von Discord freigegebene Serverfunktionen. Mitglieder, die nicht auf dem Zielserver vorhanden sind, können nicht hinzugefügt werden. Berechtigungen, Features, Limits und Rollen-Hierarchie des Zielservers können einzelne Wiederherstellungen verhindern. Das Backup ist auf 24 MB komprimierte und 100 MB entpackte Daten begrenzt.

Der Bot benötigt für den Export je nach gewähltem Umfang Lesezugriff auf Nachrichtenverläufe, Mitglieder, Einladungen, geplante Events, Bans, Webhooks und AutoMod. Für die Wiederherstellung werden die entsprechenden Verwaltungsrechte benötigt. Nachrichtenarchive sind absichtlich nur für Administratoren sichtbar.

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


## Geschütztes Mitglied: Sicherheitscode und OAuth2-Rejoin

Wenn das geschützte Mitglied `1370372526001356972` den Server verlässt oder entfernt wird, aktiviert BWW den persistenten Server-Lockdown und sendet per DM einen einmaligen 12-stelligen Sicherheitscode. Der Code muss innerhalb von 30 Minuten als Direktnachricht an den Bot gesendet werden; nach fünf Fehlversuchen wird er gesperrt. Die bloße Rückkehr des Mitglieds hebt den Lockdown ausdrücklich nicht auf.

Für einen automatischen Rejoin muss das geschützte Mitglied einmalig den OAuth2-Link aus der DM öffnen und die Freigabe mit den Scopes `identify guilds.join` erteilen. Erst nach gültiger Code-Eingabe fügt BWW das Mitglied über die Discord-API wieder hinzu, stellt den gesicherten Serverzustand wieder her und hebt danach den Lockdown auf. OAuth2-Tokens werden mit AES-256-GCM verschlüsselt in den Servereinstellungen gespeichert.

### Zusätzliche Umgebungsvariablen

Diese Werte müssen sowohl im BWW-Bot-Prozess als auch im Dashboard-Prozess verfügbar sein (bei KataBump üblicherweise in derselben `bww/.env`):

- `DISCORD_CLIENT_ID` – Application ID derselben Discord-Anwendung wie der Bot.
- `DISCORD_CLIENT_SECRET` – OAuth2 Client Secret aus dem Discord Developer Portal.
- Der Bot benötigt außerdem `View Audit Log`, damit eine bevorstehende Entfernung über Audit-Log-Ereignisse best-effort erkannt werden kann.
- `BWW_PROTECTED_OAUTH_REDIRECT_URI` – exakt registrierte HTTPS-Callback-URL, z. B. `https://<deine-dashboard-domain>/protected-member/oauth/callback`.
- `BWW_PROTECTED_OAUTH_STATE_SECRET` – zufälliges Geheimnis mit mindestens 32 Zeichen zum Signieren des OAuth2-Status.
- `BWW_PROTECTED_OAUTH_ENCRYPTION_KEY` – separates zufälliges Geheimnis mit mindestens 32 Zeichen zur Verschlüsselung der Tokens.
- `BWW_DASHBOARD_BASE_URL` – öffentlich erreichbare Basis-URL des Dashboards, ohne abschließenden Slash.

Im Discord Developer Portal muss dieselbe Callback-URL unter **OAuth2 → Redirects** eingetragen werden. Die OAuth2-URL muss über HTTPS erreichbar sein. Das Dashboard muss die beiden neuen öffentlichen Routen `/protected-member/oauth/start` und `/protected-member/oauth/callback` ausliefern.

### Grenzen

Discord erlaubt dem Bot nicht, sich selbst nach einem Kick oder Bann automatisch wieder hinzuzufügen. BWW sendet deshalb eine DM mit einem erneuten Bot-Autorisierungslink an das geschützte Mitglied. Ein Serveradministrator muss den Bot darüber erneut autorisieren. Eine Warnung vor der Entfernung wird best-effort über das Audit-Log gesendet; eine Vorhersage jeder bevorstehenden Entfernung ist durch Discord nicht garantiert.
