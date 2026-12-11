# BWW Webdashboard

Das Dashboard läuft als Vercel-Serverless-App unter `bww/website` und kann zusätzlich direkt als Node.js-Prozess betrieben werden. Es verwendet ausschließlich die bestehende BWW-Supabase-Datenbank.

## KataBump / eigener Node.js-Host

Beim gemeinsamen Start über `node start-all.js` wird das Dashboard automatisch als eigener Prozess gestartet und lauscht auf Port `20360`. Der Aufruf erfolgt über `http://51.75.118.18:20360/`, sofern KataBump diesen Port dem Server zugewiesen und extern freigegeben hat.

Für einen eigenständigen Start:

```bash
cd bww/website
npm install --omit=dev
PORT=20360 node app.js
```

Zusätzlich müssen `SUPABASE_URL` und `SUPABASE_SECRET_KEY` im Prozessumfeld gesetzt sein. Der Prozess muss dauerhaft laufen; ein bloßer Vercel-Export startet keinen Listener.

## Login
1. Im BWW-Discord-Server als Administrator `/dashboard-code` ausführen.
2. Den einmaligen 12-stelligen Code auf der Dashboard-Loginseite eingeben.
3. Der Code verfällt nach fünf Minuten und kann nur einmal verwendet werden. Die Sitzung läuft nach sieben Tagen ab.

## Benötigte serverseitige Umgebungsvariablen
- `SUPABASE_URL`
- `SUPABASE_SECRET_KEY`

Es werden keine Supabase-Schlüssel an den Browser ausgeliefert. Sitzungen werden als SHA-256-Hash gespeichert; das Cookie ist HttpOnly und SameSite=Lax.

## Twitch-Giveaway-API

Die Twitch-Giveaway- und Watchtime-API wird über dieselbe Vercel-App bereitgestellt:
- `GET/POST /api/giveaway`
- `GET/POST /api/watchtime`

Zusätzliche serverseitige Umgebungsvariablen:
- `GIVEAWAY_BOT_SECRET` – Bearer-Secret für den Twitch-Bot
- `GIVEAWAY_ADMIN_SECRET` – Admin-Passwort für die Giveaway-Verwaltung

Die API verwendet standardmäßig die vorhandenen `SUPABASE_URL`- und `SUPABASE_SECRET_KEY`-Variablen. Separate `GIVEAWAY_SUPABASE_*`-Variablen können diese überschreiben. Die Bot-Routen prüfen das Bearer-Secret serverseitig.

## Bereiche
- Übersicht und Bot-Status
- Digitale Personalakten
- Kompanien, Züge und Gruppen
- Raid Protection und Lockdown-Protokoll
- Components-V2-Embeds senden und bearbeiten
- DM-Versand über die Bot-Aktionswarteschlange
- Aktions- und Personalprotokoll

Dashboard-Aktionen werden in `bww_dashboard_actions` geschrieben und vom laufenden Bot abgearbeitet. Der Bot muss online sein, damit Aktionen ausgeführt werden.
