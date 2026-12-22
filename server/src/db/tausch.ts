import fs from "node:fs";
import { ANHANG_BESTAENDE, DB_PATH } from "../paths.js";
import { EingabeFehler } from "../eingabe.js";
import { entferne, verschiebe } from "./dateien.js";
import type { SqliteTreiber } from "./sqlite.js";

/*
 * Datenbank und Anhaenge gegen einen vorbereiteten Stand austauschen.
 *
 * Vorher wurde die Sicherung ueber die laufende Datei kopiert. War sie
 * beschaedigt oder brach das Kopieren ab, stand der Server ohne brauchbare
 * Datenbank da und startete nicht einmal mehr.
 *
 * Jetzt liegt der neue Stand fertig geprueft daneben (`.tausch-neu`), der
 * bisherige wird nur umbenannt (`.tausch-alt`) und bleibt liegen, bis alles
 * laeuft. Der Merker dafuer ist die alte Datenbankdatei selbst: Solange sie da
 * ist, gilt der Tausch als nicht fertig und wird zurueckgenommen — auch beim
 * naechsten Start, falls mittendrin der Strom ausfiel.
 */

const ORDNER = ANHANG_BESTAENDE.map((b) => b.dir);
export const neu = (pfad: string) => `${pfad}.tausch-neu`;
const alt = (pfad: string) => `${pfad}.tausch-alt`;
const NEBENDATEIEN = ["-wal", "-shm", "-journal"];

/** Wirft weg, was fuer einen Tausch vorbereitet, aber nicht gebraucht wurde. */
export async function raeumeVorbereitetes(): Promise<void> {
  for (const p of [neu(DB_PATH), ...NEBENDATEIEN.map((s) => neu(DB_PATH) + s), ...ORDNER.map(neu)]) await entferne(p);
}

/** Nimmt einen unfertigen Tausch zurueck. `false`, wenn es keinen gab. */
async function nimmZurueck(): Promise<boolean> {
  if (!fs.existsSync(alt(DB_PATH))) return false;
  for (const dir of ORDNER) {
    if (!fs.existsSync(alt(dir))) continue;
    await entferne(dir);
    await verschiebe(alt(dir), dir);
  }
  for (const p of [DB_PATH, ...NEBENDATEIEN.map((s) => DB_PATH + s)]) await entferne(p);
  // Zuletzt: Bis hierher bleibt der Merker stehen, ein zweiter Anlauf geht also.
  await verschiebe(alt(DB_PATH), DB_PATH);
  return true;
}

/** Beim Start, bevor die Datenbank geoeffnet wird. */
export async function raeumeNachAbbruch(): Promise<void> {
  if (await nimmZurueck())
    console.warn("[db] Ein unterbrochenes Zurueckspielen wurde rueckgaengig gemacht.");
  await raeumeVorbereitetes();
  for (const dir of ORDNER) {
    await entferne(alt(dir));
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

const groesse = (datei: string) => { try { return fs.statSync(datei).size; } catch { return 0; } };

/**
 * Tauscht und ruft danach `pruefe` (Tabellen nachziehen). Geht irgendetwas
 * schief, steht hinterher wieder der bisherige Stand da.
 *
 * Der Aufrufer haelt mit `t.exklusiv()` alle anderen Zugriffe an.
 */
export async function tausche(t: SqliteTreiber, pruefe: () => Promise<void>): Promise<void> {
  t.zu();
  try {
    // Nach dem Schliessen bleibt nur dann ein WAL uebrig, wenn noch jemand die
    // Datei offen hat. Tauschte man jetzt, mischten sich alter und neuer Stand.
    if (groesse(`${DB_PATH}-wal`) > 0)
      throw new EingabeFehler("Die Datenbank ist noch in einem anderen Programm geöffnet. Bitte dort schließen und es noch einmal versuchen.", 409);
    for (const s of NEBENDATEIEN) await entferne(DB_PATH + s);

    await verschiebe(DB_PATH, alt(DB_PATH));
    for (const dir of ORDNER) if (fs.existsSync(dir)) await verschiebe(dir, alt(dir));
    for (const p of [DB_PATH, ...ORDNER]) await verschiebe(neu(p), p);
    t.auf();
    await pruefe();
    await entferne(alt(DB_PATH)); // Ab hier gilt der neue Stand.
  } catch (fehler) {
    t.zu();
    try {
      await nimmZurueck();
    } catch (e) {
      // Bewusst nicht wieder oeffnen: Hier laege jetzt eine leere oder halbe
      // Datenbank. Der naechste Start nimmt den Tausch vollends zurueck.
      console.error("[db]", fehler, e);
      throw new EingabeFehler("Das Zurückspielen ist gescheitert. Bitte CTRL·DECK neu starten, dann gilt wieder der bisherige Stand.", 500);
    }
    t.auf();
    throw fehler;
  }
  for (const dir of ORDNER) {
    try { await entferne(alt(dir)); } catch (e) { console.warn("[db] Rest vom Zurueckspielen bleibt bis zum naechsten Start liegen:", e); }
  }
}
