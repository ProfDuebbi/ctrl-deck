import fs from "node:fs";
import path from "node:path";
import { db } from "../db.js";
import { EingabeFehler } from "../eingabe.js";
import type { Treiber, Wert } from "./schnittstelle.js";

/*
 * Sichern und Wiederherstellen OHNE Dateikopie.
 *
 * Die eingebaute Sicherung kopiert `data/ctrl-deck.db`. Das ist schnell,
 * zuverlaessig und bleibt fuer die lokale Installation genau so — angefasst
 * wird hier nichts davon.
 *
 * Bei einer angeschlossenen Datenbank gibt es diese Datei aber nicht: Die
 * Daten liegen auf einem anderen Rechner. Deshalb liest dieser Weg den
 * INHALT — alle Tabellen, Zeile fuer Zeile — und schreibt ihn als JSON.
 *
 * Die Sicherung besteht dabei aus DENSELBEN ZWEI TEILEN wie bisher, nur mit
 * anderer Endung:
 *
 *   ctrl-deck_2026-08-17T12-00-00.json
 *   ctrl-deck_2026-08-17T12-00-00.dateien/
 *
 * Das ist kein Zufall, sondern der Grund fuer diese Wahl: Auflisten, Loeschen,
 * Aufraeumen und das Spiegeln aufs zweite Laufwerk arbeiten unveraendert
 * weiter, weil sie nur den Namensstamm und den Anhang-Ordner kennen.
 *
 * NEBENWIRKUNG, die keine ist, sondern der Zweck: So ein Export ist
 * treiberunabhaengig. Man kann ihn aus der lokalen Datei ziehen und in die
 * eigene Datenbank zurueckspielen — das ist der Umzugsweg.
 */

/** Aufbau der Exportdatei. `v` faengt spaetere Formatwechsel ab. */
export interface Export {
  v: 1;
  erstellt: string;
  /** Nur zur Information beim Hineinsehen. */
  herkunft: string;
  /** Tabellenname -> Zeilen. Reihenfolge ist die Einfuege-Reihenfolge. */
  tabellen: { name: string; zeilen: Record<string, unknown>[] }[];
}

/**
 * Ein Wert, wie er in JSON darf.
 *
 * Rohbytes (der Inhalt eines Tresor-Anhangs) kommen hier normalerweise nicht
 * vor — die wandern in den Anhang-Ordner. Sollte doch einmal eine BLOB-Spalte
 * dazukommen, landet sie als Base64 in einem erkennbaren Umschlag, statt still
 * zu einem leeren Objekt zu werden.
 */
function alsJson(wert: unknown): unknown {
  if (wert instanceof Uint8Array) return { $bin: Buffer.from(wert).toString("base64") };
  if (wert instanceof ArrayBuffer) return { $bin: Buffer.from(wert).toString("base64") };
  return wert;
}

function ausJson(wert: unknown): Wert {
  if (wert && typeof wert === "object" && "$bin" in (wert as Record<string, unknown>)) {
    return new Uint8Array(Buffer.from(String((wert as { $bin: string }).$bin), "base64"));
  }
  return wert as Wert;
}

/** Alle eigenen Tabellen. Die internen `sqlite_*` gehen niemanden etwas an. */
async function tabellen(t: Pick<Treiber, "alle">): Promise<string[]> {
  const rows = await t.alle<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name", []
  );
  return rows.map((r) => r.name);
}

/**
 * Tabellen so ordnen, dass eine Tabelle immer NACH denen steht, auf die sie
 * zeigt.
 *
 * Ohne das scheitert das Wiedereinspielen an den Fremdschluesseln: Ein Anhang
 * kann nicht vor dem Tresoreintrag angelegt werden, an dem er haengt. Beim
 * Leeren geht es genau andersherum, deshalb wird dieselbe Liste dort rueckwaerts
 * durchlaufen.
 */
async function nachAbhaengigkeit(t: Pick<Treiber, "alle">, namen: string[]): Promise<string[]> {
  const zeigtAuf = new Map<string, string[]>();
  for (const name of namen) {
    const fks = await t.alle<{ table: string }>(`PRAGMA foreign_key_list("${name}")`, []);
    zeigtAuf.set(name, fks.map((f) => f.table).filter((z) => namen.includes(z) && z !== name));
  }
  const fertig: string[] = [];
  const gesehen = new Set<string>();
  const gerade = new Set<string>();
  const besuche = (name: string) => {
    if (gesehen.has(name)) return;
    // Ein Ring waere ein Schema-Fehler; hier einfach nicht endlos kreisen.
    if (gerade.has(name)) return;
    gerade.add(name);
    for (const ziel of zeigtAuf.get(name) ?? []) besuche(ziel);
    gerade.delete(name);
    gesehen.add(name);
    fertig.push(name);
  };
  for (const name of namen) besuche(name);
  return fertig;
}

/**
 * Schreibt den gesamten Bestand nach `zielJson` und die Tresor-Anhaenge in den
 * zugehoerigen Ordner. Gibt den Pfad der JSON-Datei zurueck.
 */
export async function exportiere(zielJson: string, anhangZiel: string): Promise<string> {
  const { ANHANG_BESTAENDE } = await import("../paths.js");
  const anhangTabellen = new Set<string>(ANHANG_BESTAENDE.map((b) => b.tabelle));
  const quelle = { alle: <T>(sql: string) => db.alle<T>(sql) };
  const namen = await nachAbhaengigkeit(quelle, await tabellen(quelle));
  const vorhandeneTabellen = new Set(namen);

  const stand: Export = {
    v: 1,
    erstellt: new Date().toISOString(),
    herkunft: db.bezeichnung,
    tabellen: [],
  };

  for (const name of namen) {
    const spalten = (await db.alle<{ name: string }>(`PRAGMA table_info("${name}")`)).map((c) => c.name);
    // Der Anhang-Inhalt bleibt aussen vor: Er geht als Datei in den Ordner
    // daneben. Sonst blaehte eine einzige eingescannte Urkunde die JSON-Datei
    // um ein Drittel ihrer Groesse auf (Base64), und man koennte sie nicht mehr
    // aufmachen, um hineinzusehen.
    const gelesen = spalten.filter((s) => !(anhangTabellen.has(name) && s === "inhalt"));
    const roh = await db.alle(`SELECT ${gelesen.map((s) => `"${s}"`).join(", ")} FROM "${name}"`);
    stand.tabellen.push({
      name,
      zeilen: roh.map((zeile) => {
        const raus: Record<string, unknown> = {};
        for (const s of gelesen) raus[s] = alsJson((zeile as Record<string, unknown>)[s]);
        return raus;
      }),
    });
  }

  fs.mkdirSync(path.dirname(zielJson), { recursive: true });
  fs.writeFileSync(zielJson, JSON.stringify(stand), "utf8");

  // Anhaenge daneben — dieselbe Form wie bei der Dateikopie, damit Spiegeln
  // und Aufraeumen nichts Neues lernen muessen. Jeder Bestand in seinen
  // eigenen Unterordner: die laufenden Nummern zweier Tabellen fangen beide
  // bei 1 an, flach nebeneinander ueberschriebe eine die andere.
  for (const bestand of ANHANG_BESTAENDE) {
    if (!vorhandeneTabellen.has(bestand.tabelle)) continue;
    const anhaenge = await db.alle<{ id: number; inhalt: Uint8Array | null }>(
      `SELECT id, inhalt FROM "${bestand.tabelle}"`
    );
    const mitInhalt = anhaenge.filter((a) => a.inhalt);
    if (mitInhalt.length === 0) continue;
    const ziel = path.join(anhangZiel, bestand.name);
    fs.mkdirSync(ziel, { recursive: true });
    for (const a of mitInhalt) {
      fs.writeFileSync(path.join(ziel, `${a.id}.bin`), Buffer.from(a.inhalt!));
    }
  }

  return zielJson;
}

/**
 * Liest einen Export und prueft, ob er einer ist.
 *
 * Laeuft, bevor irgendetwas angefasst wird. Ein leerer, aber formal gueltiger
 * Export ging frueher durch und nahm die Anhaenge mit.
 */
export function leseExport(datei: string): Export {
  let stand: Export | null = null;
  try { stand = JSON.parse(fs.readFileSync(datei, "utf8")); } catch { /* gleich unten */ }
  const lesbar = stand?.v === 1 && Array.isArray(stand.tabellen) &&
    stand.tabellen.every((t) => typeof t?.name === "string" && Array.isArray(t.zeilen));
  if (!lesbar || !["settings", "konto"].every((n) => stand!.tabellen.some((t) => t.name === n)))
    throw new EingabeFehler("Diese Datei ist beschädigt oder keine Sicherung von CTRL·DECK. Es wurde nichts verändert.");
  return stand!;
}

/**
 * Was beim Zurueckspielen NICHT aus der Sicherung kommt: das Anmeldepasswort
 * und wer gerade angemeldet ist. Sonst gaelte ploetzlich wieder ein altes
 * Passwort, das man vielleicht gerade deshalb gewechselt hat.
 */
export const BLEIBT = ["konto", "sitzungen"];

/** Einstellungen, die zu diesem Rechner gehoeren: das zweite Laufwerk. */
export const RECHNER_EINSTELLUNGEN = "key LIKE 'backup!_extern!_%' ESCAPE '!'";

/**
 * Spielt einen Export in `t` ein. ERSETZT den gesamten Bestand bis auf das
 * Konto (siehe `BLEIBT`).
 *
 * Der Aufrufer sichert vorher — hier wird nicht mehr gefragt. Alles laeuft in
 * EINER Klammer: Ein Abbruch mittendrin liesse sonst eine halb geleerte
 * Datenbank zurueck, und das waere schlimmer als jeder Fehler davor.
 *
 * `anhaenge` ist der Ordner der Sicherung, wenn die Anhaenge in die Datenbank
 * gehoeren (angeschlossene Datenbank). Liegen sie als Dateien auf der Platte,
 * kuemmert sich der Aufrufer darum und uebergibt `null`.
 */
export async function spieleEin(t: Treiber, stand: Export, anhaenge: string | null): Promise<void> {
  // Auch Tabellen, die die Sicherung nicht kennt, werden geleert: Sie zeigten
  // sonst den Stand von heute neben lauter alten. Umgekehrt ist eine Tabelle,
  // die es hier nicht mehr gibt, kein Grund zu scheitern.
  const namen = (await nachAbhaengigkeit(t, await tabellen(t))).filter((n) => !BLEIBT.includes(n));
  const zeilen = new Map(stand.tabellen.map((x) => [x.name, x.zeilen]));

  await t.transaktion(async () => {
    const rechner = await t.alle<{ key: string; value: string }>(
      `SELECT key, value FROM settings WHERE ${RECHNER_EINSTELLUNGEN}`, []);
    // Rueckwaerts leeren: erst die Kinder, dann die Eltern.
    for (const name of [...namen].reverse()) await t.schreibe(`DELETE FROM "${name}"`, []);
    // Vorwaerts fuellen.
    for (const name of namen) {
      for (const zeile of zeilen.get(name) ?? []) {
        const spalten = Object.keys(zeile);
        if (spalten.length === 0) continue;
        await t.schreibe(
          `INSERT INTO "${name}" (${spalten.map((s) => `"${s}"`).join(", ")})
           VALUES (${spalten.map(() => "?").join(", ")})`,
          spalten.map((s) => ausJson(zeile[s]))
        );
      }
    }
    if (rechner.length) await t.schreibe(`DELETE FROM settings WHERE ${RECHNER_EINSTELLUNGEN}`, []);
    for (const r of rechner) await t.schreibe("INSERT INTO settings (key, value) VALUES (?, ?)", [r.key, r.value]);
    // In derselben Klammer: Scheitert ein Anhang, bleibt alles beim Alten.
    if (anhaenge) await spieleAnhaengeEin(t, anhaenge, namen);
  });
}

/** Die Anhaenge aus dem Ordner der Sicherung in die Spalte `inhalt` schreiben. */
async function spieleAnhaengeEin(t: Treiber, ordner: string, namen: string[]): Promise<void> {
  const { ANHANG_BESTAENDE } = await import("../paths.js");
  const { anhangQuelle } = await import("../db.js");
  for (const bestand of ANHANG_BESTAENDE) {
    const von = anhangQuelle(ordner, bestand.name);
    if (!von || !namen.includes(bestand.tabelle)) continue;
    for (const name of fs.readdirSync(von)) {
      const treffer = /^(\d+)\.bin$/.exec(name);
      if (!treffer) continue;
      await t.schreibe(
        `UPDATE "${bestand.tabelle}" SET inhalt = ? WHERE id = ?`,
        [new Uint8Array(fs.readFileSync(path.join(von, name))), Number(treffer[1])]
      );
    }
  }
}
