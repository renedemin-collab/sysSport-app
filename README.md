# sysSport Trainer-App

Interne App (PWA) für das Trainer-Team von sysSport. Läuft auf iPhone und Android im Browser und lässt sich auf den Homescreen legen.

## Aufbau

| Teil | Wo | Aufgabe |
|---|---|---|
| `web/` | GitHub Pages | Die App selbst (HTML/CSS/JS, kein Build-Schritt) |
| Supabase (EU, Irland) | Projekt `iictpaiwrrnpbyxvbiyl` | Login, Datenbank, Bücherei-Dateien, Rechte (Row Level Security) |
| `supabase/migrations/` | | Datenbank-Schema |
| `supabase/functions/register` | Edge Function | Erstes Anmelden mit Einladungscode |
| `supabase/functions/admin` | Edge Function | Trainer sperren / entsperren / Zugang zurücksetzen |
| Make-Szenario „Trainer-App – Daten abgleichen“ | Make | Alle 30 Min. (6–22 Uhr): Kursplan (Virtuagym), Probeschüler (HubSpot), Schul-Termine (Google Kalender) → `rpc/ingest` |
| Make-Szenario „Trainer-App – Schul-Aufträge & Ansprechpartner“ | Make | Stündlich (6–22 Uhr): Schul-Aufträge inkl. Klasse, Anzahl, Workshop-Notiz und verknüpfte Ansprechpartner (HubSpot) |

## Zugang

- Neue Trainer lädt der Admin in der App ein (Bücherei → Admin). Die App erzeugt einen Einladungscode.
- Der Trainer öffnet die App, tippt „Erstes Mal hier“, gibt E-Mail, Code und ein eigenes Passwort ein.
- Ohne offene Einladung ist keine Registrierung möglich (Datenbank-Trigger auf `auth.users`).
- Gesperrte Trainer verlieren sofort den Zugriff auf alle Daten.

## Datenschutz

- Daten liegen in der EU (Supabase eu-west-1). Schriften sind selbst gehostet (kein Google Fonts).
- Die App lädt nur die Felder, die Trainer brauchen (z. B. keine E-Mail-Adressen von Probeschülern).
- Der Publishable Key in `web/config.js` ist öffentlich vorgesehen; alle Tabellen sind per RLS geschützt.

## me (persönliche Wohlbefinden-App)

Ist in ein eigenes Repo umgezogen: `renedemin-collab/Me`, erreichbar unter https://renedemin-collab.github.io/Me/.
`web/me/` enthält nur noch eine Weiterleitung für alte Verknüpfungen (eigene Adresse, damit me nicht im sysSport-App-Fenster aufgeht).
Rücken-Erinnerungen für me laufen über dieses Supabase-Projekt: Tabelle `me_devices`, Edge Function `me-push`, pg_cron `me-ruecken-reminders` (jede Minute, sendet um 9:30/11:15/13:30/16:00 Berliner Zeit).

Klienten für me (Coaching): Tabellen `me_clients`, `me_client_days` und RPCs `me_client_load`/`me_client_day`/`me_client_prefs` (Migration `20261129120000_me_clients.sql`). Oberfläche im Me-Repo (`coach.html`, `client.html`).
