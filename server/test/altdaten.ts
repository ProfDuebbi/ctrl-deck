import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Instanz } from "./instanz.js";

/**
 * Schreibt an der API vorbei in die Datenbank einer Testinstanz.
 *
 * Damit lassen sich Bestaende nachstellen, wie fruehere Fassungen sie
 * hinterlassen haben — ueber die Routen kommen sie heute nicht mehr hinein.
 */
export function altdaten(i: Instanz, sql: string): void {
  const db = new DatabaseSync(path.join(i.daten, "ctrl-deck.db"));
  try { db.exec("PRAGMA busy_timeout = 3000"); db.exec(sql); } finally { db.close(); }
}
