import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DB_PATH, DATA_DIR, ANHANG_BESTAENDE } from "./paths.js";
import { EingabeFehler, heuteLokal } from "./eingabe.js";
import type { Ergebnis, Treiber, Wert, Zeile } from "./db/schnittstelle.js";
import { aufDiePlatte, entferne, grund, verschiebe } from "./db/dateien.js";
import { istEigenerRest, stempel, ueberzaehlige, zeitAusName } from "./db/namen.js";
import { neu, raeumeNachAbbruch, raeumeVorbereitetes, tausche } from "./db/tausch.js";
import { SqliteTreiber } from "./db/sqlite.js";
import { verbindeLibsql } from "./db/libsql.js";

export type { Ergebnis, Wert, Zeile } from "./db/schnittstelle.js";

export const BACKUP_DIR = path.join(DATA_DIR, "backups");
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });

/**
 * Der gerade angeschlossene Treiber. Wechselt beim Wiederherstellen die
 * Verbindung, bleibt aber immer derselbe fuer die Dauer eines Laufs.
 */
let treiber: Treiber | null = null;

function verbunden(): Treiber {
  if (!treiber)
    throw new Error(
      "Die Datenbank ist noch nicht verbunden. `starteDatenbank()` gehoert vor alles andere."
    );
  return treiber;
}

/**
 * Verbindet die Datenbank und legt das Grundschema an.
 *
 * Muss VOR den Modulen laufen — die legen in ihrem `einrichten()` ihre eigenen
 * Tabellen an. Frueher passierte beides beim Importieren der Dateien; das ging
 * nur, solange die Datenbank synchron war.
 *
 * **Ohne `DB_URL` passiert genau das, was immer passiert ist**: die Datei
 * `data/ctrl-deck.db` wird geoeffnet. Eine lokale Installation braucht nichts
 * einzustellen und merkt von der Wahlmoeglichkeit nichts.
 *
 * Mit `DB_URL` haengt sich CTRL·DECK an eine mitgebrachte Datenbank. Das ist
 * die Antwort auf den Serverbetrieb: Hosting ohne dauerhaftes Dateisystem
 * (Container, die bei jedem Neustart ihre Platte vergessen), mehrere Prozesse
 * auf demselben Bestand, oder ein `data/` auf einem Netzlaufwerk, wo die
 * Dateisperren von SQLite unzuverlaessig sind.
 */
export async function starteDatenbank(): Promise<Treiber> {
  const url = (process.env.DB_URL ?? "").trim();
  if (url) {
    treiber = await verbindeLibsql(url, process.env.DB_TOKEN);
  } else {
    await raeumeNachAbbruch();
    treiber = new SqliteTreiber(DB_PATH);
  }

  // Basis-Schema: eine einfache Key/Value-Tabelle fuer Einstellungen.
  // Modul-spezifische Tabellen legt jedes Modul selbst an.
  await treiber.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Standard-Einstellungen einmalig setzen (ueberschreibt nichts Bestehendes).
  // Der Name des Nutzers steht hier bewusst NICHT — den fragt die
  // Ersteinrichtung ab (siehe auth.ts). Ein Vorname im ausgelieferten Code
  // waere die Sorte Altlast, die man spaeter muehsam wieder herausoperiert.
  await treiber.schreibe(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING",
    ["app_name", "CTRL·DECK"]
  );

  return treiber;
}

/**
 * Die Datenbank, wie die Module sie sehen.
 *
 * Bewusst ein festes Objekt statt eines austauschbaren `let`: Frueher stand
 * hier `export let db`, und dass ein Wiederherstellen ueberhaupt funktionierte,
 * haing daran, dass ES-Module ihre Bindungen live weiterreichen und jedes Modul
 * `db.prepare()` erst zur Laufzeit aufruft. Diese Fassade hier bleibt immer
 * dieselbe; getauscht wird nur der Treiber dahinter.
 *
 * Die Werte kommen als einzelne Argumente (`db.eine(sql, id)`), weil das genau
 * so aussieht wie das frühere `db.prepare(sql).get(id)`.
 */
export const db = {
  /** Alle passenden Zeilen. */
  alle<T = Zeile>(sql: string, ...werte: Wert[]): Promise<T[]> {
    return verbunden().alle<T>(sql, werte);
  },
  /** Die erste passende Zeile, oder `undefined`. */
  eine<T = Zeile>(sql: string, ...werte: Wert[]): Promise<T | undefined> {
    return verbunden().eine<T>(sql, werte);
  },
  /** Einfuegen, aendern, loeschen. Liefert `{ id, zeilen }`. */
  schreibe(sql: string, ...werte: Wert[]): Promise<Ergebnis> {
    return verbunden().schreibe(sql, werte);
  },
  /** Mehrere Anweisungen ohne Platzhalter — fuer Schema und Migrationen. */
  exec(sql: string): Promise<void> {
    return verbunden().exec(sql);
  },
  /** Alles oder nichts. */
  transaktion<T>(arbeit: () => Promise<T>): Promise<T> {
    return verbunden().transaktion(arbeit);
  },
  /** Womit wir gerade sprechen — fuer Protokoll und Statusanzeige. */
  get art(): Treiber["art"] {
    return verbunden().art;
  },
  get bezeichnung(): string {
    return verbunden().bezeichnung;
  },
};

export async function getSetting(key: string): Promise<string | null> {
  const row = await db.eine<{ value: string }>(
    "SELECT value FROM settings WHERE key = ?",
    key
  );
  return row?.value ?? null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  await db.schreibe(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
    key,
    value
  );
}

/**
 * Kann diese Installation durch Kopieren sichern?
 *
 * Nur bei der lokalen Datei. Eine angeschlossene Datenbank liegt nicht auf
 * dieser Platte — dort ist Sichern Sache dessen, der sie betreibt (bei einem
 * Anbieter meist ein Knopf im Kundenbereich, bei einem eigenen Server ein
 * Auftrag auf dem Server selbst).
 */
export function sicherungMoeglich(): boolean {
  return verbunden().datei !== null;
}

/**
 * Eine Sicherung besteht aus ZWEI Dingen: der Datenbankdatei und dem Ordner mit
 * den verschluesselten Anhaengen. Die Anhaenge liegen bewusst nicht in der DB
 * (Dateien gehoeren nicht in eine SQLite-Spalte), muessen aber zum selben Stand
 * gehoeren — sonst zeigt ein wiederhergestellter Eintrag auf eine Datei, die es
 * nicht mehr gibt. Beide tragen denselben Namensstamm:
 *
 *   ctrl-deck_2026-07-26T18-57-26.db
 *   ctrl-deck_2026-07-26T18-57-26.dateien/
 *       tresor/     1.bin  2.bin
 *       dokumente/  1.bin
 */
export const anhangOrdner = (pfad: string) => pfad.replace(/\.(db|json)$/, ".dateien");

/** Liegen in diesem Ordner unmittelbar Anhang-Dateien? */
function hatAnhaenge(dir: string): boolean {
  try {
    return fs.readdirSync(dir).some((n) => /^\d+\.bin$/.test(n));
  } catch {
    return false;
  }
}

/**
 * Wo in einer Sicherung die Anhaenge EINES Bestandes liegen — oder `null`,
 * wenn diese Sicherung dazu nichts enthaelt.
 *
 * Bis August 2026 gab es nur den Tresor, und seine Anhaenge lagen flach im
 * Anhang-Ordner. Solche Sicherungen muessen einspielbar bleiben: liegt kein
 * Unterordner da, aber flache `.bin`-Dateien, dann gehoeren die dem Tresor —
 * einen zweiten Bestand gab es damals nicht.
 */
export function anhangQuelle(ordner: string, name: string): string | null {
  const unter = path.join(ordner, name);
  if (fs.existsSync(unter)) return unter;
  if (name === "tresor" && hatAnhaenge(ordner)) return ordner;
  return null;
}

/**
 * Was als Sicherung zaehlt.
 *
 * `.db` ist die Dateikopie der lokalen Installation, `.json` der Export einer
 * angeschlossenen Datenbank. Beide tragen denselben Namensstamm wie ihr
 * Anhang-Ordner, deshalb kommen Auflisten, Loeschen, Aufraeumen und das
 * Spiegeln aufs zweite Laufwerk mit beiden zurecht, ohne es zu wissen.
 */
export const istSicherung = (name: string) => name.endsWith(".db") || name.endsWith(".json");

/**
 * Groesse und Anzahl der Dateien in einem Ordner (fehlt er: 0).
 *
 * Steigt in Unterordner hinab, weil eine Sicherung ihre Anhaenge nach Bestand
 * getrennt ablegt — zaehlte nur die oberste Ebene, meldete jede neue Sicherung
 * „0 Dateien" und die Groessenangabe waere die der Datenbank allein.
 */
function ordnerInhalt(dir: string): { anzahl: number; groesse: number } {
  if (!fs.existsSync(dir)) return { anzahl: 0, groesse: 0 };
  let anzahl = 0;
  let groesse = 0;
  for (const eintrag of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, eintrag.name);
    if (eintrag.isDirectory()) {
      const tiefer = ordnerInhalt(p);
      anzahl += tiefer.anzahl;
      groesse += tiefer.groesse;
      continue;
    }
    anzahl++;
    try { groesse += fs.statSync(p).size; } catch { /* weg ist weg */ }
  }
  return { anzahl, groesse };
}

/**
 * Sichern, Aufraeumen und Zurueckspielen laufen nacheinander.
 *
 * Zwei Klicks auf „Jetzt sichern" kaemen sich sonst bei den vorlaeufigen Namen
 * in die Quere, und ein Zurueckspielen liefe in eine halbe Sicherung.
 */
let schlange: Promise<unknown> = Promise.resolve();
function nacheinander<T>(arbeit: () => Promise<T>): Promise<T> {
  const lauf = schlange.then(arbeit, arbeit);
  schlange = lauf.catch(() => {});
  return lauf;
}

/**
 * Ein Name mit einem Zeitstempel, den noch keine Sicherung traegt, egal welcher
 * Art. Sonst waere bei zweien in derselben Sekunde offen, welche die neuere ist.
 */
function freierName(prefix: string, endung: string): string {
  const vergeben = new Set(fs.readdirSync(BACKUP_DIR).map((n) => /_([\dT-]{19})\./.exec(n)?.[1]));
  const zeit = new Date();
  while (vergeben.has(stempel(zeit))) zeit.setSeconds(zeit.getSeconds() + 1);
  return path.join(BACKUP_DIR, `${prefix}_${stempel(zeit)}.${endung}`);
}

/** Liegengebliebene Bruchstuecke eines abgebrochenen Laufs. */
async function raeumeReste(): Promise<void> {
  for (const name of fs.readdirSync(BACKUP_DIR).filter(istEigenerRest)) {
    try { await entferne(path.join(BACKUP_DIR, name)); } catch { /* beim naechsten Mal */ }
  }
}

/**
 * Erzeugt eine Sicherung und gibt ihren Pfad zurueck.
 *
 * Zwei Wege, eine Form: Bei der lokalen Datei schreibt SQLite selbst eine
 * Kopie, bei einer angeschlossenen Datenbank wird der Inhalt ausgelesen und als
 * JSON geschrieben.
 *
 * Beides entsteht unter vorlaeufigem Namen (`.teil`) und bekommt den richtigen
 * erst, wenn alles da ist. Vorher blieb nach einem Abbruch — Platte voll — eine
 * Sicherung ohne ihre Anhaenge in der Liste stehen und sah aus wie jede andere.
 */
export function createBackup(prefix = "ctrl-deck"): Promise<string> {
  return nacheinander(() => sichere(prefix));
}

async function sichere(prefix: string): Promise<string> {
  await raeumeReste();
  const t = verbunden();
  const ziel = freierName(prefix, t instanceof SqliteTreiber ? "db" : "json");
  const teil = `${ziel}.teil`;
  const anhaenge = anhangOrdner(ziel);
  try {
    if (t instanceof SqliteTreiber) {
      // Datenbank und Anhaenge muessen derselbe Stand sein, deshalb wartet so
      // lange alles andere.
      await t.exklusiv(async () => {
        await t.kopiereNach(teil);
        // Jeder Bestand in seinen eigenen Unterordner — sonst kollidierten die
        // laufenden Nummern zweier Tabellen (beide fangen bei 1.bin an).
        for (const bestand of ANHANG_BESTAENDE) {
          if (ordnerInhalt(bestand.dir).anzahl === 0) continue;
          await fs.promises.cp(bestand.dir, path.join(`${anhaenge}.teil`, bestand.name), { recursive: true });
        }
      });
      await t.checkpoint();
    } else {
      const { exportiere } = await import("./db/export.js");
      await exportiere(teil, `${anhaenge}.teil`);
    }
    aufDiePlatte(teil);
    // Die Anhaenge zuerst: Eine Sicherung ist erst da, wenn ihre Hauptdatei es ist.
    if (fs.existsSync(`${anhaenge}.teil`)) await verschiebe(`${anhaenge}.teil`, anhaenge);
    await verschiebe(teil, ziel);
    return ziel;
  } catch (fehler) {
    console.error("[backup]", fehler);
    for (const p of [teil, `${anhaenge}.teil`, anhaenge]) try { await entferne(p); } catch { /* beim naechsten Mal */ }
    throw new EingabeFehler(`Das Sichern ist gescheitert. ${grund(fehler)}`, 500);
  }
}

/**
 * Loescht eine Sicherung samt ihrem Anhang-Ordner.
 *
 * Die Hauptdatei zuerst und ohne Fehler zu verschlucken: Ist sie gerade
 * geoeffnet, bleibt sie liegen — dann muessen auch ihre Anhaenge bleiben.
 */
export async function deleteBackup(name: string): Promise<void> {
  const p = path.join(BACKUP_DIR, name);
  if (!fs.existsSync(p)) throw new EingabeFehler("Diese Sicherung gibt es nicht mehr.", 404);
  try {
    await entferne(p);
  } catch (fehler) {
    console.warn("[backup]", fehler);
    throw new EingabeFehler(`Die Sicherung wurde nicht gelöscht. ${grund(fehler)}`, 409);
  }
  try { await entferne(anhangOrdner(p)); } catch (fehler) { console.warn("[backup] Anhaenge blieben liegen:", fehler); }
}

export interface BackupInfo {
  name: string;
  /** DB + Anhaenge zusammen — das ist es, was die Sicherung belegt. */
  size: number;
  at: string;
  auto: boolean;
  safety: boolean;
  /** Anzahl mitgesicherter Tresor-Anhaenge. */
  dateien: number;
}

/** Alle Sicherungen, neueste zuerst. Das Datum kommt aus dem Namen (siehe `db/namen.ts`). */
export function listBackups(): BackupInfo[] {
  const liste: BackupInfo[] = [];
  for (const name of fs.readdirSync(BACKUP_DIR).filter(istSicherung)) {
    const p = path.join(BACKUP_DIR, name);
    let st: fs.Stats;
    try { st = fs.statSync(p); } catch { continue; } // gerade geloescht
    const anhaenge = ordnerInhalt(anhangOrdner(p));
    liste.push({
      name,
      size: st.size + anhaenge.groesse,
      at: zeitAusName(name) ?? st.mtime.toISOString(),
      auto: name.startsWith("auto_"),
      safety: name.startsWith("pre-restore_"),
      dateien: anhaenge.anzahl,
    });
  }
  return liste.sort((a, b) => b.at.localeCompare(a.at) || b.name.localeCompare(a.name));
}

/** So viele Sicherungen bleiben auf diesem Rechner. */
export const LOKALE_KOPIEN = 14;

/**
 * Alte Sicherungen wegraeumen. `eben` ist die gerade erstellte, sie bleibt in
 * jedem Fall. Fremde Dateien im Ordner zaehlen nicht mit und bleiben liegen.
 */
export async function pruneBackups(eben: string): Promise<void> {
  for (const name of ueberzaehlige(fs.readdirSync(BACKUP_DIR), LOKALE_KOPIEN, path.basename(eben))) {
    try { await deleteBackup(name); } catch { /* gerade geoeffnet: beim naechsten Mal */ }
  }
}

// --- Tagessicherung und einmaliges Aufraeumen -----------------------------

/**
 * Hochzaehlen, wenn eine Fassung vorhandene Daten umbaut (Spalten nachzieht,
 * die Datei neu schreibt). Der erste Start damit sichert auch dann, wenn es
 * heute schon eine Tagessicherung gab: Die kennt nicht, was seither dazukam.
 */
const UMBAU = "1";
const KEY_UMBAU = "gesichert_vor_umbau";

let tagesFehler: string | null = null;
/** Warum die Tagessicherung bei diesem Start gescheitert ist, sonst `null`. */
export const tagessicherungFehler = () => tagesFehler;

/** Eine Datenbank, in der ausser den Grundeinstellungen noch nichts steht. */
async function nochLeer(): Promise<boolean> {
  return !(await db.eine(
    "SELECT 1 FROM sqlite_master WHERE type='table' AND name <> 'settings' AND name NOT LIKE 'sqlite_%'"
  ));
}

/**
 * Hoechstens einmal pro Kalendertag, beim Start — und zwar VOR den Migrationen:
 * Geht nach einem Update eine davon schief, ist der Stand davor gesichert.
 *
 * Wirft nie. Eine volle Platte darf den Start nicht verhindern; der Dialog
 * „Backups verwalten" zeigt den Grund an.
 */
export async function tagessicherung(): Promise<void> {
  try {
    const heute = heuteLokal();
    const leer = await nochLeer();
    const umgebaut = (await getSetting(KEY_UMBAU)) === UMBAU;
    if (leer || (umgebaut && (await getSetting("last_auto_backup")) === heute)) {
      if (leer) await setSetting(KEY_UMBAU, UMBAU); // nichts da, was umzubauen waere
      return;
    }
    const ziel = await createBackup("auto");
    await setSetting("last_auto_backup", heute);
    await setSetting(KEY_UMBAU, UMBAU);
    await pruneBackups(ziel);
    console.log(`[backup] automatisches Tages-Backup erstellt (${heute})`);
  } catch (fehler) {
    tagesFehler = fehler instanceof EingabeFehler ? fehler.message : `Das Sichern ist gescheitert. ${grund(fehler)}`;
    console.warn("[backup] automatisches Backup fehlgeschlagen:", fehler);
  }
}

/**
 * Einmalig: Reste frueher geloeschter Eintraege aus der Datei schaffen.
 *
 * Seit `secure_delete` an ist, entstehen keine neuen. Was davor geloescht oder
 * nachtraeglich verschluesselt wurde, steht aber noch in freien Bereichen der
 * Datei. Laeuft erst, wenn es eine Tagessicherung gibt, und wirft nie.
 */
export async function bereinigeEinmalig(): Promise<void> {
  try {
    const t = verbunden();
    if (!(t instanceof SqliteTreiber) || tagesFehler || (await getSetting("datei_bereinigt"))) return;
    await t.raeumeAuf();
    await setSetting("datei_bereinigt", "1");
    console.log("[db] Reste geloeschter Eintraege aus der Datei entfernt");
  } catch (fehler) {
    console.warn("[db] Aufraeumen der Datei verschoben:", fehler);
  }
}

// --- Zurueckspielen -------------------------------------------------------

export interface Wiederhergestellt {
  /** Name der Sicherung, die den Stand unmittelbar davor enthaelt. */
  sicherheitskopie: string;
  /** Anhaenge, die der Bestand kennt, die in der Sicherung aber fehlen. */
  fehlendeAnhaenge: number;
}

/**
 * Stellt Daten und Anhaenge aus einer Sicherung wieder her.
 *
 * Reihenfolge: pruefen und vorbereiten (der laufende Bestand bleibt unberuehrt),
 * den jetzigen Stand sichern, austauschen, Tabellen nachziehen. Scheitert etwas,
 * gilt weiter der bisherige Stand.
 *
 * `richteEin` legt die Tabellen aller Module an: Eine aeltere Sicherung kennt
 * die neueren noch nicht, und ohne das antworteten sie bis zum naechsten
 * Neustart nur mit Fehlern.
 *
 * Eine `.json`-Sicherung laesst sich in BEIDE Richtungen einspielen — in die
 * lokale Datei ebenso wie in eine angeschlossene Datenbank. Das ist der Weg,
 * auf dem ein Bestand umzieht.
 */
export function restoreDatabase(quelle: string, richteEin: () => Promise<void>): Promise<Wiederhergestellt> {
  return nacheinander(async () => {
    try {
      const t = verbunden();
      return t instanceof SqliteTreiber
        ? await stelleDateiWiederHer(t, quelle, richteEin)
        : await stelleFernWiederHer(t, quelle, richteEin);
    } catch (fehler) {
      if (fehler instanceof EingabeFehler) throw fehler;
      console.error("[backup]", fehler);
      throw new EingabeFehler(`Das Zurückspielen ist gescheitert, es gilt weiter der bisherige Stand. ${grund(fehler)}`, 500);
    }
  });
}

async function stelleDateiWiederHer(
  t: SqliteTreiber, quelle: string, richteEin: () => Promise<void>
): Promise<Wiederhergestellt> {
  const { leseExport, spieleEin } = await import("./db/export.js");
  await raeumeVorbereitetes();
  try {
    const stand = quelle.endsWith(".json") ? leseExport(quelle) : null;
    if (!stand) {
      // Geprueft wird die Kopie. Die Sicherung selbst wird nur gelesen.
      await fs.promises.copyFile(quelle, neu(DB_PATH));
      pruefeDatei(neu(DB_PATH));
    }
    for (const bestand of ANHANG_BESTAENDE) {
      fs.mkdirSync(neu(bestand.dir), { recursive: true });
      const von = anhangQuelle(anhangOrdner(quelle), bestand.name);
      for (const name of von ? fs.readdirSync(von) : [])
        if (/^\d+\.bin$/.test(name)) await fs.promises.copyFile(path.join(von!, name), path.join(neu(bestand.dir), name));
    }

    // Ab hier wartet alles andere: Was jetzt noch gespeichert wuerde, stuende
    // weder in der Sicherheitskopie noch im neuen Stand.
    return await t.exklusiv(async () => {
      const sicherheitskopie = await sichere("pre-restore");
      if (stand) {
        // Der Export braucht ein Schema, in das er passt: eine Kopie von jetzt.
        await fs.promises.copyFile(sicherheitskopie, neu(DB_PATH));
        const ziel = new SqliteTreiber(neu(DB_PATH));
        try { await spieleEin(ziel, stand, null); } finally { await ziel.schliesse(); }
      } else {
        await uebernimmKonto(neu(DB_PATH));
      }
      const fehlendeAnhaenge = zaehleFehlende(neu(DB_PATH));
      aufDiePlatte(neu(DB_PATH));
      await t.checkpoint();
      await tausche(t, richteEin);
      return { sicherheitskopie: path.basename(sicherheitskopie), fehlendeAnhaenge };
    });
  } finally {
    try { await raeumeVorbereitetes(); } catch { /* beim naechsten Start */ }
  }
}

async function stelleFernWiederHer(
  t: Treiber, quelle: string, richteEin: () => Promise<void>
): Promise<Wiederhergestellt> {
  if (!quelle.endsWith(".json"))
    throw new EingabeFehler("Diese Sicherung stammt aus einer lokalen Datei und passt nicht in die angeschlossene Datenbank.");
  const { leseExport, spieleEin } = await import("./db/export.js");
  const stand = leseExport(quelle);
  const sicherheitskopie = await sichere("pre-restore");
  await spieleEin(t, stand, anhangOrdner(quelle));
  const name = path.basename(sicherheitskopie);
  try {
    await richteEin();
    let fehlendeAnhaenge = 0;
    for (const b of ANHANG_BESTAENDE)
      fehlendeAnhaenge += (await db.eine<{ n: number }>(`SELECT COUNT(*) AS n FROM "${b.tabelle}" WHERE inhalt IS NULL`))!.n;
    return { sicherheitskopie: name, fehlendeAnhaenge };
  } catch (fehler) {
    // Hier gibt es keine Datei zum Zuruecktauschen, aber die Kopie von eben.
    try {
      await spieleEin(t, leseExport(sicherheitskopie), anhangOrdner(sicherheitskopie));
    } catch (rueckweg) {
      console.error("[backup]", fehler, rueckweg);
      throw new EingabeFehler(
        `Das Zurückspielen ist gescheitert, und der bisherige Stand ließ sich nicht zurückholen. Er liegt als „${name}“ in der Liste der Sicherungen.`, 500);
    }
    throw fehler;
  }
}

/** Oeffnet eine Datenbankdatei neben der laufenden, nur fuer die Dauer von `tu`. */
function mitDatei<T>(datei: string, tu: (d: DatabaseSync) => T): T {
  const d = new DatabaseSync(datei);
  try { return tu(d); } finally { d.close(); }
}

/** Unversehrt und wirklich eine Sicherung von CTRL·DECK? */
function pruefeDatei(datei: string): void {
  let gut = false;
  try {
    gut = mitDatei(datei, (d) =>
      Object.values(d.prepare("PRAGMA quick_check").get() ?? {})[0] === "ok" &&
      d.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name IN ('settings', 'konto')").all().length === 2);
  } catch (fehler) {
    console.warn("[backup] Sicherung ist unlesbar:", fehler);
  }
  if (!gut) throw new EingabeFehler("Diese Datei ist beschädigt oder keine Sicherung von CTRL·DECK. Es wurde nichts verändert.");
}

/**
 * Anmeldepasswort, gueltige Sitzungen und das zweite Laufwerk von JETZT in den
 * vorbereiteten Stand schreiben (Begruendung bei `BLEIBT` in `db/export.ts`).
 * Mit den Tabellen von jetzt, denn die der Sicherung koennen aelter sein.
 */
async function uebernimmKonto(datei: string): Promise<void> {
  const { RECHNER_EINSTELLUNGEN } = await import("./db/export.js");
  const konto = await db.alle("SELECT * FROM konto");
  const sitzungen = await db.alle("SELECT * FROM sitzungen WHERE laeuft_ab >= ?", new Date().toISOString());
  const rechner = await db.alle(`SELECT key, value FROM settings WHERE ${RECHNER_EINSTELLUNGEN}`);
  const bauplan = async (name: string) =>
    (await db.eine<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name = ?", name))!.sql;
  const plaene = { konto: await bauplan("konto"), sitzungen: await bauplan("sitzungen") };

  mitDatei(datei, (d) => {
    const fuelle = (tabelle: string, zeilen: Zeile[]) => {
      for (const z of zeilen) {
        const spalten = Object.keys(z);
        d.prepare(`INSERT INTO "${tabelle}" (${spalten.map((s) => `"${s}"`).join(", ")}) VALUES (${spalten.map(() => "?").join(", ")})`)
          .run(...(Object.values(z) as never[]));
      }
    };
    // Aeltere Sicherungen sind im WAL-Betrieb geschrieben; hier soll am Ende
    // alles in der einen Datei stehen.
    d.exec("PRAGMA journal_mode = DELETE; PRAGMA secure_delete = ON; BEGIN;");
    d.exec("DROP TABLE IF EXISTS sitzungen;");
    d.exec(plaene.sitzungen);
    fuelle("sitzungen", sitzungen);
    if (konto.length) {
      d.exec("DROP TABLE konto;");
      d.exec(plaene.konto);
      fuelle("konto", konto);
    }
    if (rechner.length) {
      d.exec(`DELETE FROM settings WHERE ${RECHNER_EINSTELLUNGEN};`);
      fuelle("settings", rechner);
    }
    d.exec("COMMIT;");
  });
}

/** Wie viele Anhaenge der vorbereitete Stand kennt, ohne dass die Datei dazu da ist. */
function zaehleFehlende(datei: string): number {
  return mitDatei(datei, (d) => {
    let fehlt = 0;
    for (const b of ANHANG_BESTAENDE) {
      const spalten = d.prepare(`PRAGMA table_info("${b.tabelle}")`).all().map((c) => c.name);
      if (!spalten.length) continue; // Modul gab es damals noch nicht
      const ids = d.prepare(`SELECT id FROM "${b.tabelle}" ${spalten.includes("inhalt") ? "WHERE inhalt IS NULL" : ""}`).all();
      fehlt += ids.filter((z) => !fs.existsSync(path.join(neu(b.dir), `${z.id}.bin`))).length;
    }
    return fehlt;
  });
}
