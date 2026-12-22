# CTRL·DECK

Ein modulares Control-Dashboard für den eigenen Haushalt — Fixkosten, Arbeitszeit,
Zählerstände, Termine, Dokumente, Notizen. **Läuft komplett auf deinem Rechner.**
Kein Konto bei irgendwem, kein API-Schlüssel, keine Telemetrie. Die Daten liegen
in einer SQLite-Datei neben dem Programm und gehen nirgendwo hin.

![Die Startseite von CTRL·DECK](docs/screenshots/uebersicht.png)

<sub>Alle Bilder zeigen eine Demo-Installation mit erfundenen Daten.</sub>

## Warum

Für jede dieser Aufgaben gibt es eine App, und jede will ein Konto, ein Abo und
die Daten auf ihrem Server. CTRL·DECK ist der Gegenentwurf: eine Oberfläche,
elf Module, eine Datei. Wer es nicht mehr will, löscht den Ordner.

## Module

| Modul | Was es tut |
|---|---|
| **Haushalt** | Fixkosten, Buchungen, Jahresbericht und offene Außenstände. Verträge mit Kündigungsfrist warnen rechtzeitig. |
| **Termine** | Geburtstage, Fristen, Zahltage und Abläufe — alles an einem Faden. |
| **Aufgaben & Erinnerungen** | To-dos mit Fälligkeit, Wiederholung und Desktop-Benachrichtigung. |
| **Stechuhr** | Arbeitszeit erfassen — ein-/ausstempeln, Wochenstunden im Blick. |
| **Zählerstände** | Strom, Gas & Wasser ablesen — Verbrauch und Hochrechnung. |
| **Fahrzeug** | HU, Versicherung und Steuer im Blick — dazu Tanken, Wartung und Verbrauch. |
| **Lärmprotokoll** | Störungen dokumentieren, filtern, auswerten — als Bericht zum Drucken oder als PDF sichern. |
| **Geburtstage** | Wer wann Geburtstag hat, mit Vorwarnung. |
| **Tresor** | Steuer-ID, Versicherungsnummern & Ausweise — im Browser verschlüsselt hinter einem Master-Passwort. |
| **Dokumente** | Ein Aktenschrank mit Fächern. Die Datei ist optional: Ein Eintrag darf auch nur festhalten, wo das Papier liegt. PDF und Bilder lassen sich direkt ansehen, Ablaufdaten wandern in den Terminfaden. |
| **Notizen** | Freier Text mit Werkzeugleiste, Schlagworten, Wiedervorlage und Papierkorb — gespeichert wird schlichtes Markdown. |

Einzelne Notizen und Dokumente lassen sich mit demselben Schlüssel wie der
Tresor verschlüsseln — pro Eintrag umschaltbar, ohne zweites Passwort.

Dazu im Gerüst: Wetter, globale Suche (`Strg`+`K`), Backups, ein- und
ausblendbare Module, freie Reihenfolge per Ziehen und eine Seite „Was ist neu",
die nach einem Update zeigt, was dazugekommen ist.

## Blick hinein

Dieselbe Übersicht, zweite Ansicht: statt der Kacheln die Verläufe aller
Module — alle Bilder auf denselben Zeitraum.

![Die Übersicht als Verläufe](docs/screenshots/verlaeufe.png)

| | |
|---|---|
| ![Lärmprotokoll](docs/screenshots/laermprotokoll.png) | ![Stechuhr](docs/screenshots/stechuhr.png) |
| **Lärmprotokoll** — Statistik rechnet über den gefilterten Zeitraum, Ausgabe als TXT oder druckfertiger Bericht. | **Stechuhr** — stempeln oder nachtragen, Zeit je Projekt, Verlauf pro Monat. |
| ![Zählerstände](docs/screenshots/zaehlerstaende.png) | ![Haushalt](docs/screenshots/haushalt.png) |
| **Zählerstände** — Verbrauch, Hochrechnung und, wenn Tarif und Abschlag hinterlegt sind, Guthaben oder Nachzahlung. | **Haushalt** — Fixkosten mit Kündigungsfristen; was zuerst wegläuft, steht oben. |
| ![Tresor](docs/screenshots/tresor.png) | ![Geburtstage](docs/screenshots/geburtstage.png) |
| **Tresor** — im Browser verschlüsselt; Werte bleiben verdeckt, bis man sie aufdeckt. | **Geburtstage** — mit Vorwarnung, Gedenktage getrennt. |

Und die Profilseite: ein Jahr Dashboard auf einen Blick — Aktivitätsraster,
Serien, Kennzahlen je Modul.

![Die Profilseite als Jahresrückblick](docs/screenshots/profil.png)

## Loslegen

Voraussetzung: **Node.js 22.5 oder neuer** (davor gibt es `node:sqlite` nicht).

Unter Windows: Doppelklick auf **`start.cmd`** — installiert beim ersten Mal
alles und öffnet den Browser.

Sonst:

```bash
npm run install:all   # einmalig
npm run dev           # Server + Oberfläche starten
```

- Oberfläche: http://localhost:5180
- Backend-API: http://localhost:8787

Beim ersten Aufruf im Browser läuft die **Ersteinrichtung**: Benutzername,
Passwort und der Ort für die Wetteranzeige. Danach ist alles hinter der
Anmeldung. Ein Passwort vergessen? `npm run passwort-neu`.

## Deine Daten

- Alles liegt in `data/ctrl-deck.db` — eine einzige SQLite-Datei. Wer auf einem
  Server betreibt, kann stattdessen [seine eigene Datenbank
  anschließen](#variante-d--eigene-datenbank-anschließen); lokal bleibt es bei
  der Datei.
- Der Server ruft von sich aus **genau einen** fremden Dienst auf:
  [Open-Meteo](https://open-meteo.com) für das Wetter, ohne Schlüssel und ohne
  Anmeldung. Wer keinen Ort einstellt, spricht mit gar niemandem.
- Der **Tresor** verschlüsselt im Browser (AES-256-GCM, Schlüssel aus dem
  Master-Passwort). Der Server bekommt nur Kauderwelsch zu sehen und kann die
  Inhalte selbst dann nicht lesen, wenn jemand die Datenbank stiehlt. Dasselbe
  gilt für Notizen und Dokumente, die als verschlüsselt markiert sind — samt
  ihrer angehängten Dateien. Im Klartext bleibt dort nur, was eine Ansicht bei
  verschlossenem Tresor überhaupt anzeigen können muss: Schlagworte, Fach und
  Datumsangaben.
- Automatische Sicherungen landen in `data/backups/`, auf Wunsch zusätzlich auf
  einer externen Platte.

Der gesamte `data/`-Ordner ist von der Versionsverwaltung ausgenommen.

## Im Netzwerk oder auf einem Server betreiben

Voreingestellt lauscht der Server **nur auf dem eigenen Rechner** (`127.0.0.1`)
und spricht `http`. Das ist für den Alltag richtig: Die Daten verlassen die
Maschine nie, und `http://localhost` gilt im Browser ohnehin als sicherer
Kontext. HTTPS bringt in dieser Betriebsart **nichts**.

Sobald CTRL·DECK von einem anderen Gerät erreichbar sein soll, gilt:

> **Zuerst das Passwort setzen, dann freigeben.** Beim ersten Start im Browser
> die Ersteinrichtung durchlaufen. Ohne Konto ist zwar alles verschlossen —
> aber wer als Erster die Adresse aufruft, richtet sich das Konto ein.

### Variante A — eigenes Gerät im WLAN (empfohlen: Tailscale)

Für „ich will vom Handy draufschauen" ist ein eigenes Zertifikat der
umständlichste Weg. Ein WireGuard-Netz wie Tailscale verschlüsselt die
Verbindung eine Ebene tiefer: keine Browser-Warnung, kein offener Port im
Router, funktioniert auch von unterwegs.

```bash
npm run build                             # Oberfläche bauen, nach jedem Update erneut
HOST=0.0.0.0 npm --prefix server start
```

In der PowerShell heißt die zweite Zeile
`$env:HOST = "0.0.0.0"; npm --prefix server start`.

Danach auf dem anderen Gerät `http://<Adresse des Rechners>:8787` öffnen.
`npm run dev` reicht dafür nicht: Dort kommt die Oberfläche von Port 5180, und
der bleibt immer auf dem eigenen Rechner.

Über `http` und eine Adresse im Netz gibt der Browser seine Verschlüsselung
nicht frei. Der Tresor und alles, was als verschlüsselt markiert ist, bleiben
dort zu — wer sie unterwegs braucht, bindet ein Zertifikat ein (Variante C).

Tailscale stellt auf Wunsch sogar ein echtes Zertifikat für den Gerätenamen
aus (`tailscale cert`) — das lässt sich dann wie in Variante C einbinden.

### Variante B — Reverse Proxy mit echtem Zertifikat

Der übliche Weg für einen dauerhaft laufenden Server. Der Proxy kümmert sich um
das Zertifikat, CTRL·DECK spricht intern weiter `http`:

```bash
npm run build                                  # Oberfläche bauen (einmalig)
HOST=127.0.0.1 TRUST_PROXY=1 npm --prefix server start
```

`Caddyfile` — mehr ist es nicht, das Zertifikat holt Caddy selbst:

```
deck.example.org {
    reverse_proxy 127.0.0.1:8787
}
```

**`TRUST_PROXY` nicht vergessen.** Ohne die Angabe hält der Server jede Anfrage
für unverschlüsselt (das Sitzungs-Cookie bekommt dann kein `Secure`) und sieht
als Absender immer den Proxy — womit die Bremse gegen das Durchprobieren von
Passwörtern alle Aufrufer in einen Topf wirft. Außerdem weist er dann den Namen
`deck.example.org` ab: Solange er nur auf dem eigenen Rechner lauscht, nimmt er
nur `localhost` an, damit keine fremde Webseite ihren Namen auf diesen Rechner
umbiegen und so mitlesen kann.

### Variante C — Zertifikat direkt im Server

Ohne Proxy, wenn schon ein Zertifikat vorliegt (Tailscale, Let's Encrypt,
firmeneigene Stelle). Entweder `data/tls/cert.pem` + `data/tls/key.pem`
hinlegen oder:

```bash
TLS_CERT=/pfad/cert.pem TLS_KEY=/pfad/key.pem HOST=0.0.0.0 npm --prefix server start
```

Ist nur eines von beiden da, **bricht der Start ab** statt still auf `http`
zurückzufallen — zu glauben, verschlüsselt zu senden, ist schlimmer als es
nicht zu tun. Ein erneuertes Zertifikat übernimmt der laufende Server innerhalb
einer Minute von selbst.

### Selbstsignierte Zertifikate

Bewusst nicht eingebaut. Sie verschlüsseln zwar, aber jedes Gerät zeigt eine
Warnung, und die wegzuklicken wird zur Gewohnheit — die dann auch dort greift,
wo die Warnung berechtigt ist.

### Variante D — eigene Datenbank anschließen

Bis hierher gilt überall: Die Daten liegen in `data/ctrl-deck.db`. Für den
Alltag ist das die richtige Antwort, und daran ändert sich nichts.

Auf manchen Servern ist es die falsche. Eine Plattform ohne dauerhaftes
Dateisystem (Vercel, Heroku, viele Container-Hoster) wirft die Datei bei jedem
Neustart weg. Auch wenn mehrere Prozesse denselben Bestand bedienen sollen oder
`data/` auf einem Netzlaufwerk liegt, wird es unangenehm: SQLite verlässt sich
dort auf Dateisperren, die über NFS oder SMB nicht zuverlässig funktionieren.

Für diese Fälle kann CTRL·DECK eine **mitgebrachte Datenbank** benutzen —
[libSQL](https://turso.tech/libsql), selbst betrieben (`sqld`) oder als Dienst.

```bash
npm --prefix server install @libsql/client     # einmalig, nur hierfür

DB_URL=libsql://mein-deck-name.turso.io \
DB_TOKEN=… \
npm --prefix server start
```

Mehr ist nicht zu tun: Die Tabellen legt CTRL·DECK beim ersten Start selbst an.

**Warum libSQL und nicht PostgreSQL.** libSQL spricht denselben SQL-Dialekt wie
SQLite. Die rund 120 Abfragen dieses Projekts bleiben dadurch Wort für Wort
stehen. Ein PostgreSQL-Treiber müsste jede einzelne übersetzen — und jede
Übersetzung ist eine Stelle, an der sich ein Rechenfehler einschleicht, den
niemand bemerkt. Die Schnittstelle in `server/src/db/schnittstelle.ts` ist offen
genug für weitere Treiber; der Aufwand liegt im Dialekt, nicht im Anschluss.

Was sich mit `DB_URL` sonst noch ändert:

- **Anhänge** wandern in die Datenbank statt in `data/tresor/` und
  `data/dokumente/` — die des Tresors wie die der Dokumentenablage. Erst damit
  ist die Installation wirklich dateilos.
- **Sicherungen** werden exportiert statt kopiert: `ctrl-deck_<stand>.json`
  statt `.db`. Knopf, Liste, Wiederherstellen und die Spiegelung auf ein
  zweites Laufwerk funktionieren unverändert weiter.
- Ohne `DB_URL` passiert nichts davon. Eine lokale Installation braucht das
  Paket nicht einmal installiert zu haben.

> **Umziehen** geht über dieselbe Sicherung: Ein `.json`-Export lässt sich in
> eine andere angeschlossene Datenbank und in eine lokale Installation
> einspielen. Die Anhänge landen dabei automatisch dort, wo sie in der
> Zielinstallation hingehören. Den umgekehrten Weg gibt es noch nicht: Eine
> lokale Installation sichert als `.db`, und die passt nur wieder lokal.

### Umgebungsvariablen

| Variable | Standard | Wofür |
|---|---|---|
| `PORT` | `8787` | Port des Servers |
| `HOST` | `127.0.0.1` | `0.0.0.0` macht ihn im Netz erreichbar |
| `TRUST_PROXY` | *(aus)* | Anzahl der Proxys (meist `1`; `true` heißt dasselbe) oder `loopback` |
| `TLS_CERT` / `TLS_KEY` | `data/tls/…` | Zertifikat für direktes HTTPS |
| `ORIGIN` | — | Adresse der Oberfläche, falls sie nicht vom selben Server kommt, z. B. `https://deck.example.org` (mehrere durch Komma getrennt) |
| `DATA_DIR` | `data/` | wohin Sicherungen, Exporte und die lokale Datenbank gehören (Container-Volume) |
| `DB_URL` | *(aus)* | eigene Datenbank statt der lokalen Datei (siehe Variante D) |
| `DB_TOKEN` | — | Zugangstoken dazu, falls verlangt |

Liegt eine gebaute Oberfläche unter `web/dist`, liefert der Server sie gleich
mit aus — dann läuft alles unter einer Adresse und CORS entfällt.

## Aufbau

```
ctrl-deck/
├─ server/   Express + SQLite (node:sqlite, kein nativer Build)
│   ├─ src/db/        Datenbank-Schnittstelle + die zwei Treiber
│   └─ src/modules/   je Feature ein Backend-Modul
├─ web/      React + Vite (TypeScript)
│   ├─ src/core/      Dashboard-Gerüst, Modul-Registry, Startseite
│   ├─ src/haut/      das zweite Aussehen („Nexus"), abschaltbar
│   └─ src/modules/   je Feature ein Frontend-Modul
└─ data/     ctrl-deck.db  +  backups/  +  exports/
             +  tresor/ und dokumente/  (verschlüsselte Anhänge)
```

### Ein neues Modul hinzufügen

1. Backend: Router unter `server/src/modules/<name>.ts` anlegen und in
   `server/src/modules/index.ts` in `serverModules` eintragen.
2. Frontend: Ordner `web/src/modules/<name>/` anlegen und das Modul in
   `web/src/core/modules.tsx` in `dashboardModules` eintragen.

Der Kern muss dafür nicht angefasst werden.

Zwei Regeln gelten dabei, seit die Datenbank auch eine angeschlossene sein kann:

- Den Router mit **`machRouter()`** aus `server/src/route.ts` bauen, nicht mit
  `Router()`. Er fasst jeden Handler so ein, dass ein Fehler als sauberes JSON
  ankommt statt als hängende Anfrage.
- Tabellen im **`einrichten()`** des Moduls anlegen, nicht im Dateirumpf.
  `index.ts` ruft das der Reihe nach auf, bevor der Server lauscht. Die Funktion
  muss mehrfaches Aufrufen aushalten (`CREATE TABLE IF NOT EXISTS`, Seeds hinter
  einem Merker in `settings`).

### Tests

```bash
npm test
```

Jeder Test startet eine eigene, leere Instanz in einem temporären Ordner auf
einem freien Port. Die eigenen Daten und ein laufendes CTRL·DECK bleiben
unberührt.

### Gestaltung

Die Oberfläche hat ein eigenes, bewusst enges Design-System — flache
undurchsichtige Flächen, Haarlinien statt Schatten, kleine Radien, Farbe nur
dort, wo sie etwas bedeutet, Bewegung nur, wo sie eine Frage beantwortet. Die
verbindlichen Regeln stehen als Kommentarblock oben in
`web/src/core/theme.css`. Wer beiträgt: bitte dort zuerst lesen.

Daneben liegt ein **zweites Aussehen**: „Nexus", unter
**Einstellungen → Aussehen** umschaltbar. Gestapelte Flächen, runde Ecken,
eine frei wählbare Akzentfarbe und eine Icon-Schiene statt der Seitenleiste.
Es ist eine reine Zutat — alles hängt unter `html[data-haut="nexus"]` in
`web/src/haut/`, `theme.css` bleibt unberührt, und zurückgeschaltet steht die
alte Oberfläche unverändert da. Die Vorgabe bleibt die Instrumententafel.

## Technik

| Schicht | Technik |
|---|---|
| Oberfläche | React 18 + Vite + TypeScript |
| Backend | Node 22 + Express |
| Speicher | SQLite (`node:sqlite`, eingebaut — kein nativer Build), wahlweise eigene libSQL-Datenbank |
| Verschlüsselung | Web Crypto (AES-256-GCM, PBKDF2) |
| Export | TXT + druckfertiger Bericht (PDF über den Browser) |

Keine Datenbank-Bibliothek, kein ORM, kein CSS-Framework, keine
Komponentenbibliothek, kein Zustands-Framework.

## Lizenz

Copyright (C) 2026 ProfDuebbi

Dieses Programm ist freie Software: Du kannst es weitergeben und/oder ändern,
unter den Bedingungen der [GNU Affero General Public License](LICENSE), Version 3
oder (nach deiner Wahl) jeder späteren Version, veröffentlicht von der Free
Software Foundation. Es wird in der Hoffnung weitergegeben, dass es nützlich
ist, aber **ohne jede Gewährleistung** — sogar ohne die implizite Garantie der
Marktreife oder der Eignung für einen bestimmten Zweck.

Kurz gesagt: Du darfst das Programm benutzen, ändern und weitergeben. Wenn du
eine geänderte Fassung als Dienst über ein Netzwerk anbietest, musst du deinen
Quelltext den Nutzern dieses Dienstes zugänglich machen. Wer es einfach nur zu
Hause laufen lässt, muss gar nichts tun.

### Eine Zusatzbedingung — nur für `web/src/haut/nexus/`

Die Design-Ebene der Haut „Nexus" (`nexus.css`) stammt aus einem eigenen Werk
desselben Urhebers. Sie steht hier ebenfalls unter der AGPL, ergänzt um eine
Zusatzbedingung nach **§7(b) und §7(c)**: Der Urhebervermerk muss bei jeder
Weitergabe erhalten bleiben, und geänderte Fassungen sind als geändert zu
kennzeichnen. Mehr nicht — Weitergabe, Änderung und kommerzielle Nutzung
bleiben frei. Der Wortlaut steht in
[`web/src/haut/nexus/LIZENZ-nexus-ui-kit.txt`](web/src/haut/nexus/LIZENZ-nexus-ui-kit.txt).

Das eigenständige Nexus UI Kit außerhalb dieses Projekts ist davon nicht
berührt und steht nicht unter der AGPL.
