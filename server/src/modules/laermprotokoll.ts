import { machRouter } from "../route.js";
import fs from "node:fs";
import path from "node:path";
import { db, getSetting, setSetting } from "../db.js";
import { EXPORT_DIR } from "../paths.js";
import { datumPflicht, heuteLokal } from "../eingabe.js";
import { mussTreffen, textOderNull, uhrzeitOderNull, zahlOderNull } from "./angaben.js";
import {
  fruehestes, jeMonat, tageZaehlen,
  type Diagramm, type ProfilBeitrag, type ServerModule, type Treffer,
} from "./index.js";

// --- Schema ---------------------------------------------------------------

async function einrichten(): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS noise_own (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      datum       TEXT NOT NULL,
      start       TEXT,
      ende        TEXT,
      dauer_min   INTEGER,
      aktivitaet  TEXT NOT NULL DEFAULT 'Musik',
      lautstaerke TEXT,
      bemerkung   TEXT,
      created_at  TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS noise_foreign (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      datum       TEXT NOT NULL,
      uhrzeit     TEXT,
      verursacher TEXT NOT NULL,
      art         TEXT NOT NULL,
      bemerkung   TEXT,
      created_at  TEXT NOT NULL
    );
  `);
}

// --- Helfer ---------------------------------------------------------------

/**
 * Angaben fuer den Kopf des Berichts. Frueher standen hier der Klarname des
 * Mieters und der des Vermieters fest im Code — in einem Beweispapier ist das
 * genau die Stelle, an der ein fremder Nutzer seine eigenen Daten braucht.
 */
export async function berichtsKopf(): Promise<{ mieter: string; vermieter: string }> {
  return {
    mieter: (await getSetting("bericht_mieter")) ?? "",
    vermieter: (await getSetting("bericht_vermieter")) ?? "",
  };
}

/**
 * Kopfzeile fuer den TXT-Export. Ohne hinterlegte Namen bleibt die Zeile weg,
 * statt „Mieter:  · Vermieter: " zu drucken — ein halb ausgefuellter Briefkopf
 * ist schlechter als gar keiner.
 */
async function kopfZeile(): Promise<string> {
  const { mieter, vermieter } = await berichtsKopf();
  const teile: string[] = [];
  if (mieter) teile.push(`Mieter: ${mieter}`);
  if (vermieter) teile.push(`Vermieter: ${vermieter}`);
  return teile.join(" · ");
}

const now = () => new Date().toISOString();

// Hier stand ein Einleseweg fuer zwei TXT-Dateien aus einem festen Ordner auf
// dem Rechner des Entwicklers (`../Webseiten`). Er hat seinen Zweck erfuellt —
// die Daten sind laengst in der Datenbank — und ist entfernt: ein absoluter
// Pfad in fremde Ordner ist in ausgelieferter Software wertlos, und der Knopf
// „aus Original-TXT" haette bei jedem anderen den Bestand geloescht.

// --- Dauer ----------------------------------------------------------------

/**
 * Minuten zwischen zwei Uhrzeiten, auch ueber Mitternacht (22:00–01:30 = 210).
 *
 * `null`, wenn eine Angabe fehlt oder beide gleich sind: Aus „20:00 bis 20:00"
 * laesst sich nicht lesen, ob nichts war oder ein ganzer Tag.
 */
function minutenZwischen(start: string | null, ende: string | null): number | null {
  const lies = (zeit: string | null) => {
    const t = /^(\d{1,2}):(\d{2})$/.exec(zeit ?? "");
    return t && Number(t[1]) <= 24 && Number(t[2]) <= 59 ? Number(t[1]) * 60 + Number(t[2]) : null;
  };
  const [von, bis] = [lies(start), lies(ende)];
  if (von === null || bis === null || von === bis) return null;
  return bis > von ? bis - von : bis - von + 24 * 60;
}

type EigeneZeile = {
  id: number; datum: string; start: string | null; ende: string | null;
  dauer_min: number | null; aktivitaet: string; lautstaerke: string | null; bemerkung: string | null;
};

/**
 * Das eigene Protokoll, so wie es ueberall gezeigt und gezaehlt wird.
 *
 * Bis 0.4.1 ging jede Zeit ueber Mitternacht ohne Dauer in die Datenbank und
 * galt dann als Ruhephase — im Beweispapier das Gegenteil dessen, was war.
 * Diese Eintraege werden beim LESEN ergaenzt; die Tabelle bleibt, wie sie ist.
 * Eine gespeicherte Dauer hat immer Vorrang vor der gerechneten.
 */
async function leseEigene(reihenfolge: string): Promise<EigeneZeile[]> {
  const rows = await db.alle<EigeneZeile>(`SELECT * FROM noise_own ORDER BY ${reihenfolge}`);
  return rows.map((r) => ({
    ...r,
    dauer_min: typeof r.dauer_min === "number" ? r.dauer_min : minutenZwischen(r.start, r.ende),
  }));
}

// --- Statistik ------------------------------------------------------------

async function ownStats() {
  const rows = await leseEigene("id");
  const sessions = rows.filter((r) => r.dauer_min != null);
  const totalMin = sessions.reduce((s, r) => s + (r.dauer_min ?? 0), 0);
  const longest = sessions.reduce((m, r) => Math.max(m, r.dauer_min ?? 0), 0);
  return {
    entries: rows.length,
    sessions: sessions.length,
    totalMin,
    avgMin: sessions.length ? Math.round(totalMin / sessions.length) : 0,
    longestMin: longest,
  };
}

function fmtDur(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h ${m} min` : `${m} min`;
}

// --- Export in TXT (gleiches Format wie das Original) ---------------------

function pad(v: string | null, width: number): string {
  return (v ?? "--").padEnd(width);
}

async function exportOwnTxt(): Promise<string> {
  const rows = await leseEigene("datum, start");
  const s = await ownStats();
  const kopf = await kopfZeile();
  // Ohne hinterlegte Namen faellt die Zeile ganz weg, statt eine Leerzeile
  // mitten in den Briefkopf zu setzen.
  const head = [
    "LÄRMPROTOKOLL — TABELLE 1: EIGENES PROTOKOLL",
    ...(kopf ? [kopf] : []),
    `Exportiert am: ${new Date().toLocaleDateString("de-DE")} (aus dem CTRL·DECK-Dashboard)`,
    "",
    "Spalten: Datum | Start | Ende | Dauer | Aktivität | Einstellung/Lautstärke | Bemerkung",
    "=".repeat(92),
    "",
  ];
  const body = rows.map((r) =>
    [
      r.datum,
      pad(r.start, 5),
      pad(r.ende, 5),
      pad(r.dauer_min != null ? `${r.dauer_min} min` : null, 6),
      pad(r.aktivitaet, 13),
      pad(r.lautstaerke, 14),
      r.bemerkung ?? "",
    ].join(" | ")
  );
  const foot = [
    "",
    "=".repeat(92),
    `Zusammenfassung: ${s.entries} Einträge (${s.sessions} Sessions + ${s.entries - s.sessions} Ruhephasen).`,
    `Gesamtdauer: ${fmtDur(s.totalMin)} · Ø pro Session: ${s.avgMin} min · längste: ${s.longestMin} min.`,
    "",
  ];
  return [...head, ...body, ...foot].join("\n");
}

async function exportForeignTxt(): Promise<string> {
  const rows = await db.alle<any>("SELECT * FROM noise_foreign ORDER BY datum, uhrzeit");
  const kopf = await kopfZeile();
  const head = [
    "LÄRMPROTOKOLL — TABELLE 2: FREMDGERÄUSCHE / LÄRM DURCH DRITTE",
    ...(kopf ? [kopf] : []),
    `Exportiert am: ${new Date().toLocaleDateString("de-DE")} (aus dem CTRL·DECK-Dashboard)`,
    "",
    "Spalten: Datum | Uhrzeit | Verursacher | Art des Lärms | Bemerkung",
    "=".repeat(92),
    "",
  ];
  const body = rows.map((r) =>
    [r.datum, pad(r.uhrzeit, 5), pad(r.verursacher, 28), pad(r.art, 33), r.bemerkung ?? ""].join(" | ")
  );
  const foot = ["", "=".repeat(92), `Zusammenfassung: ${rows.length} Vorfälle.`, ""];
  return [...head, ...body, ...foot].join("\n");
}

// --- Router ---------------------------------------------------------------

const router = machRouter();

// Eigenes Protokoll -------------------------------------------------------
router.get("/own", async (_req, res) => {
  res.json(await leseEigene("datum DESC, start DESC"));
});

/** Die Felder eines eigenen Eintrags, geprueft. */
const liesEigen = (b: any, alt?: EigeneZeile) => ({
  datum: datumPflicht(b?.datum),
  start: uhrzeitOderNull(b?.start, "Start", alt?.start),
  ende: uhrzeitOderNull(b?.ende, "Ende", alt?.ende),
  dauer: zahlOderNull(b?.dauer_min, "Dauer", { von: 0, ganz: true }),
  aktivitaet: textOderNull(b?.aktivitaet, "Aktivität") ?? "Musik",
  lautstaerke: textOderNull(b?.lautstaerke, "Lautstärke"),
  bemerkung: textOderNull(b?.bemerkung, "Bemerkung"),
});

router.post("/own", async (req, res) => {
  const e = liesEigen(req.body);
  const info = await db.schreibe(
    `INSERT INTO noise_own (datum, start, ende, dauer_min, aktivitaet, lautstaerke, bemerkung, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    e.datum, e.start, e.ende, e.dauer ?? minutenZwischen(e.start, e.ende),
    e.aktivitaet, e.lautstaerke, e.bemerkung, now()
  );
  res.json({ id: info.id });
});

router.put("/own/:id", async (req, res) => {
  await db.transaktion(async () => {
    const alt = await db.eine<EigeneZeile>("SELECT * FROM noise_own WHERE id=?", req.params.id);
    mussTreffen(alt ? 1 : 0);
    const e = liesEigen(req.body, alt);
    // Wer nur die Bemerkung aendert, aendert nicht die Dauer. Uebernommene
    // Eintraege haben teils eine Dauer, die nicht aus den Uhrzeiten folgt.
    const zeitenGleich = alt!.start === e.start && alt!.ende === e.ende;
    const hatteBeide = !!alt!.start && !!alt!.ende;
    const alteDauer = typeof alt!.dauer_min === "number" ? alt!.dauer_min : null;
    const dauer = e.dauer ?? (zeitenGleich && alteDauer !== null
      ? alteDauer
      : minutenZwischen(e.start, e.ende) ?? (hatteBeide ? null : alteDauer));
    await db.schreibe(
      `UPDATE noise_own SET datum=?, start=?, ende=?, dauer_min=?, aktivitaet=?, lautstaerke=?, bemerkung=? WHERE id=?`,
      e.datum, e.start, e.ende, dauer, e.aktivitaet, e.lautstaerke, e.bemerkung, req.params.id
    );
  });
  res.json({ ok: true });
});

router.delete("/own/:id", async (req, res) => {
  mussTreffen((await db.schreibe("DELETE FROM noise_own WHERE id=?", req.params.id)).zeilen);
  res.json({ ok: true });
});

// Fremdgeräusche ----------------------------------------------------------
router.get("/foreign", async (_req, res) => {
  res.json(await db.alle("SELECT * FROM noise_foreign ORDER BY datum DESC, uhrzeit DESC"));
});

/** Die Felder eines fremden Vorfalls, geprueft. */
const liesFremd = (b: any, bisher: string | null = null) => [
  datumPflicht(b?.datum),
  uhrzeitOderNull(b?.uhrzeit, "Uhrzeit", bisher),
  textOderNull(b?.verursacher, "Verursacher") ?? "?",
  textOderNull(b?.art, "Art des Lärms") ?? "?",
  textOderNull(b?.bemerkung, "Bemerkung"),
];

router.post("/foreign", async (req, res) => {
  const info = await db.schreibe(
    `INSERT INTO noise_foreign (datum, uhrzeit, verursacher, art, bemerkung, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ...liesFremd(req.body), now()
  );
  res.json({ id: info.id });
});

router.put("/foreign/:id", async (req, res) => {
  await db.transaktion(async () => {
    const alt = await db.eine<{ uhrzeit: string | null }>("SELECT uhrzeit FROM noise_foreign WHERE id=?", req.params.id);
    mussTreffen(alt ? 1 : 0);
    await db.schreibe(
      `UPDATE noise_foreign SET datum=?, uhrzeit=?, verursacher=?, art=?, bemerkung=? WHERE id=?`,
      ...liesFremd(req.body, alt!.uhrzeit), req.params.id
    );
  });
  res.json({ ok: true });
});

router.delete("/foreign/:id", async (req, res) => {
  mussTreffen((await db.schreibe("DELETE FROM noise_foreign WHERE id=?", req.params.id)).zeilen);
  res.json({ ok: true });
});

// Statistik fuer die Kachel ----------------------------------------------
router.get("/summary", async (_req, res) => {
  const own = await ownStats();
  const foreignRows = await db.alle<{ datum: string; uhrzeit: string | null; verursacher: string }>(
    "SELECT datum, uhrzeit, verursacher FROM noise_foreign ORDER BY datum DESC, uhrzeit DESC LIMIT 1"
  );
  const foreignCount = (await db.eine<{ c: number }>("SELECT COUNT(*) c FROM noise_foreign"))!.c;
  res.json({
    own,
    ownTotalLabel: fmtDur(own.totalMin),
    foreignCount,
    lastForeign: foreignRows[0] ?? null,
  });
});

// Export --------------------------------------------------------------------
/** Angaben fuer den Kopf des Beweispapiers (Mieter, Vermieter). */
router.get("/bericht", async (_req, res) => {
  res.json(await berichtsKopf());
});

router.put("/bericht", async (req, res) => {
  const mieter = String(req.body?.mieter ?? "").trim().slice(0, 200);
  const vermieter = String(req.body?.vermieter ?? "").trim().slice(0, 200);
  await setSetting("bericht_mieter", mieter);
  await setSetting("bericht_vermieter", vermieter);
  res.json({ mieter, vermieter });
});

router.post("/export", async (_req, res) => {
  const stamp = heuteLokal();
  const ownPath = path.join(EXPORT_DIR, `Laermprotokoll_Eigenes_${stamp}.txt`);
  const forPath = path.join(EXPORT_DIR, `Laermprotokoll_Fremdgeraeusche_${stamp}.txt`);
  const ownTxt = await exportOwnTxt();
  const forTxt = await exportForeignTxt();
  fs.writeFileSync(ownPath, ownTxt, "utf8");
  fs.writeFileSync(forPath, forTxt, "utf8");
  res.json({ ownPath, forPath, ownTxt, forTxt });
});

/** Meldung an die globale Suche: Bemerkungen, Verursacher, Aktivitaeten. */
async function suche(begriff: string, grenze: number): Promise<Treffer[]> {
  const m = `%${begriff}%`;
  const je = Math.max(2, Math.floor(grenze / 2));
  const treffer: Treffer[] = [];

  for (const r of await db.alle<{
    id: number; datum: string; start: string | null; aktivitaet: string; bemerkung: string | null;
  }>(
    `SELECT id, datum, start, aktivitaet, bemerkung FROM noise_own
      WHERE bemerkung LIKE ? OR aktivitaet LIKE ? OR lautstaerke LIKE ?
      ORDER BY datum DESC LIMIT ?`,
    m, m, m, je
  )) {
    treffer.push({
      id: `laermprotokoll:eigen:${r.id}`,
      titel: r.bemerkung || r.aktivitaet,
      untertitel: `${r.aktivitaet}${r.start ? " · " + r.start : ""}`,
      modul: "laermprotokoll",
      art: "Eigenes Protokoll",
      datum: r.datum,
    });
  }

  for (const r of await db.alle<{
    id: number; datum: string; uhrzeit: string | null; verursacher: string; art: string; bemerkung: string | null;
  }>(
    `SELECT id, datum, uhrzeit, verursacher, art, bemerkung FROM noise_foreign
      WHERE bemerkung LIKE ? OR verursacher LIKE ? OR art LIKE ?
      ORDER BY datum DESC LIMIT ?`,
    m, m, m, je
  )) {
    treffer.push({
      id: `laermprotokoll:fremd:${r.id}`,
      titel: r.bemerkung || r.art,
      untertitel: `${r.verursacher}${r.uhrzeit ? " · " + r.uhrzeit : ""}`,
      modul: "laermprotokoll",
      art: "Fremdgeräusch",
      datum: r.datum,
    });
  }

  return treffer;
}

/**
 * Meldung ans Profil: der Stand des Beweispapiers.
 *
 * Beide Seiten des Protokolls kommen vor — die eigenen Zeiten (was man
 * belegen kann) und die fremden Vorfaelle (worum es ueberhaupt geht). Das
 * Raster zaehlt beides, denn beides ist ein Tag, an dem man etwas eingetragen
 * hat.
 */
async function profil(von: string, bis: string): Promise<ProfilBeitrag> {
  const own = await ownStats();
  const fremd = (await db.eine<{ n: number }>("SELECT COUNT(*) AS n FROM noise_foreign"))!;
  const fremdFenster = (await db.eine<{ n: number }>(
    "SELECT COUNT(*) AS n FROM noise_foreign WHERE datum BETWEEN ? AND ?", von, bis
  ))!;

  const letzte = await db.alle<{
    id: number; datum: string; uhrzeit: string | null;
    verursacher: string; art: string; bemerkung: string | null;
  }>(
    `SELECT id, datum, uhrzeit, verursacher, art, bemerkung FROM noise_foreign
      ORDER BY datum DESC, COALESCE(uhrzeit,'99:99') DESC, id DESC LIMIT 5`
  );

  // Zwei Tabellen, ein Raster: die Tageszaehlungen werden addiert.
  const tage = await tageZaehlen("noise_own", "datum", von, bis);
  for (const [tag, n] of Object.entries(await tageZaehlen("noise_foreign", "datum", von, bis))) {
    tage[tag] = (tage[tag] ?? 0) + n;
  }

  const erstesEigen = await fruehestes("noise_own", "datum");
  const erstesFremd = await fruehestes("noise_foreign", "datum");

  return {
    zahlen: [
      { id: "laermprotokoll:fremd", wert: String(fremd.n), label: "fremde Vorfälle", hinweis: `${fremdFenster.n} im Rückblick`, ton: fremd.n > 0 ? "achtung" : "neutral" },
      { id: "laermprotokoll:eigen", wert: String(own.entries), label: "eigene Einträge" },
      { id: "laermprotokoll:dauer", wert: fmtDur(own.totalMin), label: "eigene Zeit belegt", hinweis: own.sessions ? `Ø ${fmtDur(own.avgMin)} je Eintrag` : null },
    ],
    tage,
    ereignisse: letzte.map((r) => ({
      id: `laermprotokoll:fremd:${r.id}`,
      datum: r.datum,
      titel: `${r.art} — ${r.verursacher}`,
      detail: r.uhrzeit ? `${r.uhrzeit} Uhr` : r.bemerkung,
      art: "Vorfall notiert",
      modul: "laermprotokoll",
    })),
    seit: [erstesEigen, erstesFremd].filter(Boolean).sort()[0] ?? null,
  };
}

/**
 * Bilder aus dem Protokoll: der Verlauf der Vorfaelle und ihre Herkunft.
 *
 * Beides zaehlt FREMDE Vorfaelle. Die eigenen Zeiten sind Gegenbeweis, kein
 * Beschwerdegegenstand — sie in dieselbe Kurve zu legen, wuerde die Aussage
 * des Bildes verwaessern.
 */
async function diagramme(von: string, bis: string): Promise<Diagramm[]> {
  const punkte = await jeMonat("noise_foreign", "datum", "COUNT(*)", von, bis);
  const summe = punkte.reduce((s, p) => s + p.y, 0);
  if (summe === 0) return [];

  const out: Diagramm[] = [{
    id: "laermprotokoll:verlauf",
    titel: "Fremde Vorfälle",
    hinweis: "je Monat",
    form: "verlauf",
    einheit: "anzahl",
    breite: "halb",
    kennzahl: { wert: String(summe), label: "im Zeitraum" },
    reihen: [{ id: "laermprotokoll:vorfaelle", name: "Vorfälle", farbe: "pink", punkte }],
  }];

  const jeVerursacher = await db.alle<{ x: string; y: number }>(
    `SELECT verursacher AS x, COUNT(*) AS y FROM noise_foreign
      WHERE datum BETWEEN ? AND ?
      GROUP BY verursacher ORDER BY y DESC`,
    von, bis
  );
  if (jeVerursacher.length >= 2) {
    out.push({
      id: "laermprotokoll:verursacher",
      titel: "Vorfälle je Verursacher",
      hinweis: null,
      form: "balken",
      einheit: "anzahl",
      breite: "halb",
      reihen: [{ id: "laermprotokoll:verursacher", name: "Vorfälle", farbe: "pink", punkte: jeVerursacher }],
    });
  }
  return out;
}

export const laermprotokollModule: ServerModule = {
  id: "laermprotokoll",
  title: "Lärmprotokoll",
  router,
  einrichten,
  suche,
  profil,
  diagramme,
};
