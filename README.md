# ZK Wichteln 🎁

Web-App für anonymes Wichteln (Secret Santa) mit Zero-Knowledge-Beweisen – eine Umsetzung von
[„ZK Secret Santa“ (Chystiakov & Riabov, arXiv:2501.06515)](https://arxiv.org/abs/2501.06515).

- Niemand kann sich selbst ziehen oder doppelt mitmachen – das erzwingen ZK-Beweise, nicht der Server.
- Weder der Server noch die anderen Teilnehmenden erfahren, wer wen beschenkt.
- Gezogen wird erst, wenn alle Lose im Hut sind. Optional schließen sich Paare gegenseitig aus.
- Beweise werden im Browser erzeugt (Noir + Barretenberg/UltraHonk, ~1–2 s) und auf dem Server verifiziert.

## Schnellstart

```bash
npm ci
npm run build
npm start             # http://localhost:3000
```

Entwicklung mit Hot Reload: `npm run dev` (Vite auf :5173, leitet `/api` und `/crs` an :3000 weiter).

### Docker

```bash
docker build -t zk-wichteln .
docker run -p 3000:3000 -v zk-wichteln-data:/data zk-wichteln
```

### Railway

`railway.json` ist bereits im Repo (Build über das Dockerfile, Healthcheck auf `/api/health`). Einmalig im
Railway-Dashboard:

1. **New Project → Deploy from GitHub repo** und dieses Repo/den Branch wählen.
2. Im Service **Volume hinzufügen** (Rechtsklick auf den Service oder `⌘K → Volume`), Mount-Pfad **`/data`**.
   Ohne Volume ist die Datenbank nach jedem Neustart/Deploy leer.
3. Unter **Variables** `RAILWAY_RUN_UID=0` setzen. Railway hängt Volumes als root ein, der Container läuft aber als
   Benutzer `node` und könnte sonst nicht in `/data` schreiben.
4. Unter **Settings → Networking → Generate Domain** eine öffentliche `*.up.railway.app`-Adresse erzeugen (HTTPS
   inklusive). `PORT` setzt Railway selbst, die App liest es.

Danach deployt jeder Push auf den gewählten Branch automatisch neu; die Runden bleiben im Volume erhalten.
Nur **eine** Instanz betreiben (SQLite-Datei, kein Multi-Replica).

Die App muss hinter **HTTPS** laufen (WebCrypto ist nur in sicheren Kontexten verfügbar; `localhost` geht auch ohne).

### Konfiguration

| Variable   | Standard                   | Bedeutung                                 |
| ---------- | -------------------------- | ----------------------------------------- |
| `PORT`     | `3000`                     | HTTP-Port                                 |
| `HOST`     | `0.0.0.0`                  | Bind-Adresse                              |
| `DB_PATH`  | `data/secret-santa.db`     | SQLite-Datei (Docker: `/data/...`)        |
| `CRS_DIR`  | `./crs`                    | Verzeichnis mit den Beweis-Parametern     |
| `STATIC_DIR` | `dist/web`               | Gebautes Frontend                         |

Voraussetzung: Node.js ≥ 22.13 (nutzt das eingebaute `node:sqlite`). Zur Laufzeit wird **kein** externer Dienst
benötigt – auch nicht Aztecs CRS-CDN (siehe unten).

## Ablauf

| Schritt | Paper | In der App |
| --- | --- | --- |
| 1 Setup | Lead registriert Adressen im Teilnehmer-Merkle-Tree | Organisator legt Runde an und verschickt persönliche Einladungslinks. Jedes Gerät erzeugt ein Geheimnis `sk` und registriert nur `id = H(1, H(5, sk))`. Beim Start wird der Merkle-Root eingefroren. |
| 2 Sender | Anonym Zufall `r` + Nullifier einreichen (über Relayer), Beweis π<sub>e</sub> | Browser wählt eine Zufallszahl `r` und beweist: „Ich bin im Tree, mein Nullifier ist `H(2, sk, eventId)`“ – ohne Identität. Der Endpunkt ist unauthentifiziert und protokolliert nichts (Relayer-Rolle). |
| 3 Empfänger | Empfänger wählt Sender-Slot und beweist `null_r ≠ null_s`, π<sub>c</sub> | Erst wenn alle Lose im Hut sind (vom Server erzwungen): Browser zieht zufällig ein erlaubtes Los und beweist privat, dass es weder das eigene noch das eines ausgeschlossenen Partners ist. Kollisionen → automatisch neu ziehen. |
| – | – | Sender findet sein Los über den eigenen Nullifier und sieht, wer es gezogen hat. |

### Abweichungen vom Paper (bewusst)

- **Kein Ethereum.** Der Server übernimmt die Rolle von Smart Contract und Relayer: er speichert den Zustand,
  verifiziert jeden Beweis selbst (mit selbst berechneten Public Inputs) und erzwingt Nullifier-/Einmaligkeitsregeln.
- **EdDSA-Variante aus Abschnitt 3.1:** Statt ECDSA-Signatur + Signatur-Commitment nutzt die App ein Geheimnis `sk`
  mit deterministischem Nullifier `H(2, sk, eventId)`. Das entspricht einer deterministischen Signatur über
  `(address ‖ eventId)`, daher entfällt Schritt „Signature commitment“.
  `ecrecover(sig, …) = address` wird zu „kenne `sk` mit `H(1, sk) = id`“.
- **Patt am Ende:** Ist für die letzte Person nur noch ihr eigenes Los übrig (das Paper behandelt den Fall nicht),
  beweist sie das per ZK (`mode = 1`, Gleichheit statt Ungleichheit) und die Runde startet neu mit neuer `eventId`.
  Nur der Besitzer dieses letzten Loses kann den Neustart auslösen; die neue Runde ist unverknüpfbar mit der alten
  (neue Nullifier, neue RSA-Schlüssel).
- **Ausschlüsse (z. B. Paare):** Beim Anlegen lassen sich Gruppen angeben, die sich nicht gegenseitig ziehen
  (eine Gruppe pro Zeile, z. B. `Anna & Ben`). Umsetzung:
  - Die Identität ist zweistufig: Partner-Schlüssel `k = H(5, sk)`, `id = H(1, k)`, Nullifier `H(2, k, eventId)`.
  - Partner tauschen `k` automatisch aus, verschlüsselt mit dem RSA-Austauschschlüssel des anderen. Der Server kann
    `k` nicht lesen; der Empfänger prüft `H(1, k) = id` des Partners. Mit `k` lässt sich nichts im Namen des
    Partners beweisen, dafür braucht man `sk`.
  - Der Empfänger-Beweis zeigt: Das gezogene Los gehört weder mir noch einer ausgeschlossenen Person. Die
    ausgeschlossenen Identitäten setzt der **Server** als Public Inputs ein, man kann sie also nicht weglassen.
  - Beim Anlegen wird geprüft, ob überhaupt eine gültige Verteilung existiert; die Neustart-Wahrscheinlichkeit wird
    angezeigt (z. B. 4 Personen mit 1 Paar: ~70 % ohne Neustart, 8 Personen mit 3 Paaren: ~82 %).
  - Patt-Fall erweitert: Sind alle übrigen Lose für jemanden verboten, beweist er das für jedes Los und die Runde
    startet neu.
  - **Bewusster Kompromiss:** Partner können den Nullifier des anderen berechnen und sehen daher, wen der Partner
    beschenkt. Für Außenstehende ändert sich nichts.
- **Keine Lieferadressen:** Das Paper schlägt RSA-Schlüssel als `r` vor, um Adressen zu verschlüsseln. Da die Geschenke
  persönlich übergeben werden, ist `r` hier eine reine Zufallszahl. Der Empfänger-Circuit hat weiterhin einen
  `payload_hash`-Eingang (fest auf 1), falls man das später wieder braucht.

### Vertrauensmodell & Grenzen

- Der Server kann keine Beweise im Namen anderer erzeugen und erfährt aus dem Protokoll nicht, wer welches Los
  eingeworfen hat. Clients bauen Merkle-Tree und `eventId` selbst nach und brechen bei Abweichung ab.
- Er ist aber kein vollständig vertrauensloser Smart Contract: Ein bösartiger Betreiber kennt die Einladungslinks
  (könnte also eine Einladung vor der eigentlichen Person einlösen – das fiele beim Beitreten auf), könnte
  verschiedenen Personen unterschiedliche Zustände zeigen oder das Spiel blockieren. Wer das ausschließen will,
  braucht die On-Chain-Variante aus dem Paper.
- Der Server sieht **IP-Adressen**. Wer Anonymität auch gegenüber dem Betreiber will, sendet Schritt 2 über
  Tor/VPN/anderes Netz (wie im Paper: die Anonymität gegenüber dem Relayer liegt außerhalb des Protokolls).
  Request-Logging ist deaktiviert.
- Geheimnisse liegen im `localStorage` des Browsers. Wer das Gerät wechselt, braucht den Wiederherstellungscode.
- Annahme 1 des Papers gilt weiter: Sender dürfen ihr Los nicht selbst verraten.

## Projektstruktur

```
circuits/
  zkss_lib/   Gemeinsame Noir-Primitive (Poseidon2-Sponge = bb.js poseidon2Hash, Merkle, Nullifier)
  sender/     Algorithmus 3 – Gift sender determination
  receiver/   Algorithmus 4 – Gift receiver disclosure (+ Patt-Modus)
crs/          BN254-CRS (2^15 Punkte aus der Aztec-Ignition-Zeremonie, öffentlich)
src/shared/   Protokoll-Code für Browser *und* Server (Hashes, Tree, Client-Schritte, API-Typen)
src/server/   Fastify-API + SQLite (Contract- & Relayer-Rolle), Proof-Verifikation
src/web/      React-Frontend
test/         Protokoll-E2E-Tests (echte Beweise) + Browser-E2E-Skript
```

## Circuits ändern

```bash
npm run build:circuits   # kompiliert mit noir_wasm, schreibt ACIR + Verification Key nach src/shared/circuits/
npm test
```

Versionen sind exakt gepinnt (`@noir-lang/*@1.0.0`, `@aztec/bb.js@5.3.0`) – Compiler, Prover und Verifier müssen
zusammenpassen. Die Circuit-Unit-Tests (`#[test]`) laufen mit `nargo test` in `circuits/sender` bzw. `circuits/receiver`.

Die CRS-Dateien in `crs/` lassen sich mit `node scripts/fetch-crs.mjs` neu erzeugen. Barretenberg lädt
standardmäßig 2^19 Punkte (~16 MB) von Aztecs CDN; die Circuits hier sind klein, deshalb liefert der Server
selbst 2 MB aus – schneller und ohne Fremdabhängigkeit.

## Tests

```bash
npm test                                   # Protokoll: komplettes Spiel, Patt-Neustart, Angriffe
npm run build && npm start &
node test/e2e-browser.cjs /tmp/shots       # 4 Browser spielen eine Runde (Playwright + Chromium nötig)
```
