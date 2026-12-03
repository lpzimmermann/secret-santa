# Wichteln 🎁

Einfache Wichtel-Web-App: Namen eintragen, Paare ausschließen, auslosen. Jede Person bekommt einen eigenen Link und
sieht darüber, wen sie beschenkt.

- Niemand zieht sich selbst oder eine ausgeschlossene Person (z. B. den Partner).
- Die Auslosung ist gleichverteilt über alle gültigen Zuordnungen und passiert sofort beim Anlegen.
- Unmögliche Ausschlüsse werden schon im Formular erkannt.
- Die Organisationsansicht zeigt die Links und wer schon nachgeschaut hat, aber **nicht** die Zuordnung.

> Dies ist die einfache Variante ohne Privatsphäre-Garantien: Der Server (und wer Zugriff auf die Datenbank hat)
> kennt die Zuordnung. Die Zero-Knowledge-Variante nach „ZK Secret Santa“ (arXiv:2501.06515) liegt auf dem Branch
> `ccr-64e5df8d-mrbylk`.

## Schnellstart

```bash
npm ci
npm run build
npm start             # http://localhost:3000
```

Entwicklung mit Hot Reload: `npm run dev` (Vite auf :5173, leitet `/api` an :3000 weiter).

### Docker

```bash
docker build -t wichteln .
docker run -p 3000:3000 -v wichteln-data:/data wichteln
```

### Railway

`railway.json` ist im Repo (Build über das Dockerfile, Healthcheck auf `/api/health`). Einmalig im Dashboard:

1. **New Project → Deploy from GitHub repo**, dieses Repo und diesen Branch wählen.
2. Im Service ein **Volume** mit Mount-Pfad **`/data`** anlegen, sonst sind die Runden nach jedem Deploy weg.
3. Unter **Variables** `RAILWAY_RUN_UID=0` setzen (Volumes gehören root, der Container läuft als `node`).
4. Unter **Settings → Networking → Generate Domain** eine öffentliche Adresse erzeugen.

### Konfiguration

| Variable     | Standard             | Bedeutung              |
| ------------ | -------------------- | ---------------------- |
| `PORT`       | `3000`               | HTTP-Port              |
| `HOST`       | `0.0.0.0`            | Bind-Adresse           |
| `DB_PATH`    | `data/wichteln.db`   | SQLite-Datei (Docker: `/data/wichteln.db`) |
| `STATIC_DIR` | `dist/web`           | Gebautes Frontend      |

Voraussetzung: Node.js ≥ 22.13 (eingebautes `node:sqlite`).

## Projektstruktur

```
src/shared/draw.ts   Auslosung (Zufallspermutation mit Ausschlüssen, Machbarkeitsprüfung)
src/shared/api.ts    API-Typen + fetch-Helfer
src/server/          Fastify-API + SQLite
src/web/             React-Frontend (Start, Organisation, persönliche Seite)
test/                API-/Auslosungs-Tests + Browser-E2E-Skript
```

## Tests

```bash
npm test
npm run build && npm start &
node test/e2e-browser.cjs /tmp/shots   # Playwright + Chromium nötig
```
