import { machRouter } from "../route.js";
import { db } from "../db.js";
import { datumOderNull, datumPflicht, heuteLokal } from "../eingabe.js";
import { einesVon, mussTreffen, textOderNull, textPflicht, zahlOderNull } from "./angaben.js";
import {
  fruehestes, jeMonat, tageZaehlen,
  type Diagramm, type ProfilBeitrag, type ProfilZahl,
  type ServerModule, type Termin, type Treffer,
} from "./index.js";

/**
 * FAHRZEUG — Fristen, Kosten, Kilometer.
 *
 * Der Kern des Moduls sind vier Termine, die Geld kosten, wenn man sie
 * verpasst: Hauptuntersuchung, Versicherung, Steuer, Inspektion. Alles andere
 * (Tanken, Wartung, Reparaturen) ist Buchfuehrung und darf leer bleiben.
 *
 * Bewusst allgemein gehalten: „Fahrzeug" ist nicht zwingend ein Auto. Wer ein
 * Motorrad, einen Roller oder ein E-Bike eintraegt, braucht dieselben Felder —
 * nur die HU entfaellt, und ein leeres Datum meldet eben keinen Termin.
 */

// --- Schema ---------------------------------------------------------------

async function einrichten(): Promise<void> {
  await db.exec(`
  CREATE TABLE IF NOT EXISTS fahrzeuge (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    name              TEXT NOT NULL,
    kennzeichen       TEXT,
    art               TEXT NOT NULL DEFAULT 'auto',   -- auto|motorrad|roller|fahrrad|anderes
    hu_bis            TEXT,                            -- YYYY-MM-DD, Hauptuntersuchung
    versicherung_bis  TEXT,
    steuer_bis        TEXT,
    inspektion_bis    TEXT,
    notiz             TEXT,
    aktiv             INTEGER NOT NULL DEFAULT 1,
    created_at        TEXT NOT NULL
  );

  -- Tanken, Wartung, Reparatur. Die Spalte km ist der ZAEHLERSTAND, nicht die
  -- gefahrene Strecke — Strecken rechnet die Oberflaeche aus der Differenz.
  CREATE TABLE IF NOT EXISTS fahrzeug_eintraege (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    fahrzeug_id INTEGER NOT NULL REFERENCES fahrzeuge(id) ON DELETE CASCADE,
    datum       TEXT NOT NULL,
    art         TEXT NOT NULL DEFAULT 'tanken',  -- tanken|wartung|reparatur|sonstiges
    km          INTEGER,
    liter       REAL,
    betrag      REAL,
    notiz       TEXT,
    created_at  TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_fz_eintraege ON fahrzeug_eintraege (fahrzeug_id, datum);
  `);
}

const now = () => new Date().toISOString();

/** Tage zwischen zwei Daten, unabhaengig von Sommer- und Winterzeit. */
function tageZwischen(von: string, bis: string): number {
  const [j1, m1, t1] = von.split("-").map(Number);
  const [j2, m2, t2] = bis.split("-").map(Number);
  return Math.round((Date.UTC(j2, m2 - 1, t2) - Date.UTC(j1, m1 - 1, t1)) / 86_400_000);
}

const tageBis = (datum: string) => tageZwischen(heuteLokal(), datum);

/**
 * Bewusst `type` und nicht `interface`: node:sqlite liefert
 * `Record<string, SQLOutputValue>`, und darauf laesst sich nur ein Typalias
 * casten — Interfaces bekommen in TypeScript keine implizite Index-Signatur.
 * Dieselbe Bauart benutzen die anderen Module (z. B. `EinnahmeRow`).
 */
type FahrzeugRow = {
  id: number; name: string; kennzeichen: string | null; art: string;
  hu_bis: string | null; versicherung_bis: string | null;
  steuer_bis: string | null; inspektion_bis: string | null;
  notiz: string | null; aktiv: number; created_at: string;
};

/** Die vier Pflichttermine eines Fahrzeugs, in der Reihenfolge ihrer Haerte. */
const FRISTEN = [
  { feld: "hu_bis", label: "Hauptuntersuchung" },
  { feld: "versicherung_bis", label: "Versicherung" },
  { feld: "steuer_bis", label: "Kfz-Steuer" },
  { feld: "inspektion_bis", label: "Inspektion" },
] as const;

/** Fristen eines Fahrzeugs mit Restlaufzeit, faellig zuerst. */
function fristenVon(f: FahrzeugRow) {
  return FRISTEN.map(({ feld, label }) => {
    const datum = f[feld] as string | null;
    if (!datum) return null;
    const tage = tageBis(datum);
    return {
      feld,
      label,
      datum,
      tage,
      status: tage < 0 ? "abgelaufen" : tage <= 30 ? "dringend" : tage <= 90 ? "bald" : "offen",
    };
  })
    .filter((x): x is NonNullable<typeof x> => !!x)
    .sort((a, b) => a.tage - b.tage);
}

const FAHRZEUG_ARTEN = ["auto", "motorrad", "roller", "fahrrad", "anderes"] as const;
const EINTRAG_ARTEN = ["tanken", "wartung", "reparatur", "sonstiges"] as const;

/** Die Felder eines Fahrzeugs, geprueft. */
const liesFahrzeug = (b: any) => [
  textPflicht(b?.name, "Name"),
  textOderNull(b?.kennzeichen, "Kennzeichen"),
  einesVon(b?.art, FAHRZEUG_ARTEN, "auto", "Art"),
  ...FRISTEN.map(({ feld, label }) => datumOderNull(b?.[feld], label)),
  textOderNull(b?.notiz, "Notiz"),
  b?.aktiv === 0 || b?.aktiv === false ? 0 : 1,
];

/** Die Felder eines Tank- oder Werkstatteintrags, geprueft. */
const liesEintrag = (b: any) => [
  datumPflicht(b?.datum),
  einesVon(b?.art, EINTRAG_ARTEN, "tanken", "Art"),
  zahlOderNull(b?.km, "Kilometerstand", { von: 0, bis: 9_999_999, ganz: true }),
  zahlOderNull(b?.liter, "Liter", { von: 0.01, bis: 100_000 }),
  zahlOderNull(b?.betrag, "Betrag", { von: 0 }),
  textOderNull(b?.notiz, "Notiz"),
];

// --- Kilometer und Verbrauch ------------------------------------------------
//
// Dieselbe Rechnung steht in `web/src/modules/fahrzeug/api.ts`. Ein Test
// vergleicht beide — Profil und Fahrtenbuch duerfen sich nicht widersprechen.

type KmEintrag = {
  id: number; datum: string; art: string; km: number | null; liter: number | null;
};

/** Mehr faehrt niemand an einem Tag; was darueber liegt, ist vertippt. */
const MAX_KM_JE_TAG = 2000;

const nachDatum = (a: KmEintrag, b: KmEintrag) => a.datum.localeCompare(b.datum) || a.id - b.id;

/**
 * Die laengste Folge von Kilometerstaenden, die zueinander passen.
 *
 * Ein einziger Stand mit einer Null zu viel (510000 statt 51000) machte aus
 * tausend gefahrenen Kilometern eine halbe Million. Ein Tacho laeuft nur
 * vorwaerts und nur so schnell, wie man fahren kann — wer aus der Reihe tanzt,
 * bleibt aussen vor.
 */
function schluessigeStaende(eintraege: KmEintrag[]): KmEintrag[] {
  const alle = eintraege.filter((e) => e.km !== null).sort(nachDatum);
  const laenge = alle.map(() => 1);
  const vorgaenger = alle.map(() => -1);
  let ende = -1;
  for (let i = 0; i < alle.length; i++) {
    for (let j = 0; j < i; j++) {
      const strecke = alle[i].km! - alle[j].km!;
      const tage = Math.max(1, tageZwischen(alle[j].datum, alle[i].datum));
      if (strecke < 0 || strecke > MAX_KM_JE_TAG * tage) continue;
      if (laenge[j] + 1 >= laenge[i]) { laenge[i] = laenge[j] + 1; vorgaenger[i] = j; }
    }
    if (ende < 0 || laenge[i] >= laenge[ende]) ende = i;
  }
  const folge: KmEintrag[] = [];
  for (let i = ende; i >= 0; i = vorgaenger[i]) folge.unshift(alle[i]);
  return folge;
}

/**
 * Getankte Liter und die Strecke, die sie getragen haben.
 *
 * Voll-zu-Voll: Die Liter einer Tankung gehoeren zur Strecke DAVOR. Fehlt bei
 * einer Tankung der Kilometerstand, zaehlen ihre Liter zur naechsten mit Stand;
 * frueher fielen sie weg, und das Auto schien halb so viel zu brauchen. Sind
 * die Liter unbekannt, zaehlt der ganze Abschnitt nicht.
 */
function verbrauch(eintraege: KmEintrag[]): { liter: number; strecke: number } {
  const verlaesslich = new Set(schluessigeStaende(eintraege).map((e) => e.id));
  let [liter, strecke, offen] = [0, 0, 0];
  let letzterStand: number | null = null;
  let luecke = false;
  for (const e of eintraege.filter((x) => x.art === "tanken").sort(nachDatum)) {
    if (e.liter) offen += e.liter;
    else luecke = true;
    if (!verlaesslich.has(e.id)) continue;
    if (letzterStand !== null && !luecke) {
      liter += offen;
      strecke += e.km! - letzterStand;
    }
    letzterStand = e.km!;
    offen = 0;
    luecke = false;
  }
  return { liter, strecke };
}

// --- Router ---------------------------------------------------------------

const router = machRouter();

router.get("/", async (_req, res) => {
  const rows = await db.alle<FahrzeugRow>("SELECT * FROM fahrzeuge ORDER BY aktiv DESC, name");
  res.json(rows.map((f) => ({ ...f, fristen: fristenVon(f) })));
});

router.post("/", async (req, res) => {
  const info = await db.schreibe(
    `INSERT INTO fahrzeuge (name, kennzeichen, art, hu_bis, versicherung_bis, steuer_bis, inspektion_bis, notiz, aktiv, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ...liesFahrzeug(req.body), now()
  );
  res.json({ id: info.id });
});

router.put("/:id", async (req, res) => {
  const { zeilen } = await db.schreibe(
    `UPDATE fahrzeuge SET name=?, kennzeichen=?, art=?, hu_bis=?, versicherung_bis=?, steuer_bis=?, inspektion_bis=?, notiz=?, aktiv=?
      WHERE id=?`,
    ...liesFahrzeug(req.body), req.params.id
  );
  mussTreffen(zeilen, "Dieses Fahrzeug gibt es nicht mehr.");
  res.json({ ok: true });
});

router.delete("/:id", async (req, res) => {
  // Die Eintraege haengen per FOREIGN KEY dran und gehen mit (PRAGMA
  // foreign_keys steht im SQLite-Treiber auf ON).
  const { zeilen } = await db.schreibe("DELETE FROM fahrzeuge WHERE id=?", req.params.id);
  mussTreffen(zeilen, "Dieses Fahrzeug gibt es nicht mehr.");
  res.json({ ok: true });
});

router.get("/:id/eintraege", async (req, res) => {
  res.json(
    await db.alle(
      "SELECT * FROM fahrzeug_eintraege WHERE fahrzeug_id=? ORDER BY datum DESC, id DESC", req.params.id
    )
  );
});

router.post("/:id/eintraege", async (req, res) => {
  const felder = liesEintrag(req.body);
  const da = await db.eine("SELECT id FROM fahrzeuge WHERE id=?", req.params.id);
  mussTreffen(da ? 1 : 0, "Dieses Fahrzeug gibt es nicht mehr.");
  const info = await db.schreibe(
    `INSERT INTO fahrzeug_eintraege (datum, art, km, liter, betrag, notiz, fahrzeug_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ...felder, req.params.id, now()
  );
  res.json({ id: info.id });
});

router.put("/eintraege/:id", async (req, res) => {
  const { zeilen } = await db.schreibe(
    "UPDATE fahrzeug_eintraege SET datum=?, art=?, km=?, liter=?, betrag=?, notiz=? WHERE id=?",
    ...liesEintrag(req.body), req.params.id
  );
  mussTreffen(zeilen);
  res.json({ ok: true });
});

router.delete("/eintraege/:id", async (req, res) => {
  mussTreffen((await db.schreibe("DELETE FROM fahrzeug_eintraege WHERE id=?", req.params.id)).zeilen);
  res.json({ ok: true });
});

/** Zahlen fuer die Kachel. */
router.get("/uebersicht", async (_req, res) => {
  const rows = await db.alle<FahrzeugRow>("SELECT * FROM fahrzeuge WHERE aktiv=1");
  const alle = rows.flatMap((f) => fristenVon(f).map((fr) => ({ ...fr, fahrzeug: f.name })));
  alle.sort((a, b) => a.tage - b.tage);
  // Heute vor einem Jahr aus der Ortszeit; `date('now')` in SQLite ist UTC.
  const heute = heuteLokal();
  const vorEinemJahr = `${Number(heute.slice(0, 4)) - 1}${heute.slice(4)}`;
  const kosten = (await db.eine<{ summe: number }>(
    `SELECT COALESCE(SUM(betrag), 0) AS summe FROM fahrzeug_eintraege
      WHERE betrag IS NOT NULL AND datum >= ?`,
    vorEinemJahr
  ))!;
  res.json({
    anzahl: rows.length,
    naechste: alle[0] ?? null,
    dringend: alle.filter((f) => f.status === "dringend" || f.status === "abgelaufen").length,
    kostenJahr: kosten.summe,
  });
});

/**
 * Meldung an den gemeinsamen Terminfaden: die vier Fristen.
 *
 * Abgelaufene kommen IMMER mit. Frueher verschwand die Hauptuntersuchung am
 * Tag nach dem Ablauf aus dem Faden, genau dann, wenn sie teuer wird.
 */
async function termine(_von: string, bis: string): Promise<Termin[]> {
  const rows = await db.alle<FahrzeugRow>("SELECT * FROM fahrzeuge WHERE aktiv=1");
  const out: Termin[] = [];
  for (const f of rows) {
    for (const fr of fristenVon(f)) {
      if (fr.datum > bis) continue;
      out.push({
        id: `fahrzeug:${fr.feld}:${f.id}`,
        datum: fr.datum,
        titel: `${fr.label} — ${f.name}`,
        notiz: f.kennzeichen,
        art: "frist",
        modul: "fahrzeug",
        dringend: fr.status === "dringend" || fr.status === "abgelaufen",
      });
    }
  }
  return out;
}

/** Meldung an die globale Suche: Name, Kennzeichen, Notizen. */
async function suche(begriff: string, grenze: number): Promise<Treffer[]> {
  const m = `%${begriff}%`;
  const rows = await db.alle<FahrzeugRow>(
    "SELECT * FROM fahrzeuge WHERE name LIKE ? OR kennzeichen LIKE ? OR notiz LIKE ? LIMIT ?",
    m, m, m, grenze
  );
  return rows.map((f) => ({
    id: `fahrzeug:fahrzeug:${f.id}`,
    titel: f.name,
    untertitel: f.kennzeichen,
    modul: "fahrzeug",
    art: "Fahrzeug",
  }));
}

/**
 * Meldung ans Profil: Strecke, Verbrauch, Kosten — und die naechste Frist.
 *
 * Kilometer und Verbrauch werden je Fahrzeug gerechnet und dann summiert.
 * Ueber alle Fahrzeuge hinweg zu rechnen waere falsch: zwei Tachos ergeben
 * addiert keine Strecke, und ein Motorrad verzerrt den Schnitt eines Autos.
 */
async function profil(von: string, bis: string): Promise<ProfilBeitrag> {
  const fahrzeuge = await db.alle<{ id: number; name: string }>(
    "SELECT id, name FROM fahrzeuge WHERE aktiv = 1"
  );
  if (fahrzeuge.length === 0) return {};

  let km = 0;
  let liter = 0;
  let literStrecke = 0; // nur die Strecke, deren Sprit bekannt ist
  for (const f of fahrzeuge) {
    const rows = await db.alle<KmEintrag>(
      `SELECT id, datum, art, km, liter FROM fahrzeug_eintraege
        WHERE fahrzeug_id = ? AND datum BETWEEN ? AND ?`,
      f.id, von, bis
    );
    const staende = schluessigeStaende(rows);
    if (staende.length >= 2) km += staende[staende.length - 1].km! - staende[0].km!;
    const getankt = verbrauch(rows);
    liter += getankt.liter;
    literStrecke += getankt.strecke;
  }

  const kosten = (await db.eine<{ summe: number; n: number }>(
    `SELECT COALESCE(SUM(betrag), 0) AS summe, COUNT(*) AS n FROM fahrzeug_eintraege
      WHERE betrag IS NOT NULL AND datum BETWEEN ? AND ?`,
    von, bis
  ))!;

  const alle = (await db.alle<FahrzeugRow>("SELECT * FROM fahrzeuge WHERE aktiv=1"))
    .flatMap((f) => fristenVon(f).map((fr) => ({ ...fr, fahrzeug: f.name })))
    .sort((a, b) => a.tage - b.tage);
  const naechste = alle[0] ?? null;

  const letzte = await db.alle<{
    id: number; datum: string; art: string; km: number | null;
    liter: number | null; betrag: number | null; notiz: string | null; fahrzeug: string;
  }>(
    `SELECT e.id, e.datum, e.art, e.km, e.liter, e.betrag, e.notiz, f.name AS fahrzeug
       FROM fahrzeug_eintraege e JOIN fahrzeuge f ON f.id = e.fahrzeug_id
      ORDER BY e.datum DESC, e.id DESC LIMIT 5`
  );

  const zahl = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 0 });
  // Mit Tausenderpunkt — dieselbe Schreibweise wie im Haushalt.
  const euro = (n: number) =>
    `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
  const zahlen: ProfilZahl[] = [];
  if (km > 0) zahlen.push({ id: "fahrzeug:km", wert: `${zahl(km)} km`, label: "gefahren", hinweis: "im Rückblick" });
  if (liter > 0 && literStrecke > 0) {
    zahlen.push({
      id: "fahrzeug:verbrauch",
      wert: `${((liter / literStrecke) * 100).toFixed(1).replace(".", ",")} l`,
      label: "auf 100 km",
      hinweis: `aus ${zahl(literStrecke)} km`,
    });
  }
  if (kosten.n > 0) {
    zahlen.push({
      id: "fahrzeug:kosten",
      wert: euro(kosten.summe),
      label: "Kosten",
      hinweis: km > 0 ? `${euro((kosten.summe / km) * 100)} je 100 km` : `${kosten.n} Belege`,
    });
  }
  if (naechste) {
    zahlen.push({
      id: "fahrzeug:frist",
      wert: naechste.tage < 0 ? "abgelaufen" : `${naechste.tage} ${naechste.tage === 1 ? "Tag" : "Tage"}`,
      label: naechste.label,
      hinweis: fahrzeuge.length > 1 ? naechste.fahrzeug : null,
      ton: naechste.status === "abgelaufen" ? "schlecht" : naechste.status === "dringend" ? "achtung" : "neutral",
    });
  }

  return {
    zahlen,
    tage: await tageZaehlen("fahrzeug_eintraege", "datum", von, bis),
    ereignisse: letzte.map((e) => ({
      id: `fahrzeug:eintrag:${e.id}`,
      datum: e.datum,
      titel: e.notiz || `${e.art[0].toUpperCase()}${e.art.slice(1)} — ${e.fahrzeug}`,
      detail: [
        e.liter ? `${e.liter.toFixed(2).replace(".", ",")} l` : null,
        e.betrag ? euro(e.betrag) : null,
        e.km ? `${zahl(e.km)} km` : null,
      ].filter(Boolean).join(" · ") || null,
      art: e.art === "tanken" ? "Getankt" : e.art === "wartung" ? "Wartung" : e.art === "reparatur" ? "Reparatur" : "Fahrzeug",
      modul: "fahrzeug",
    })),
    seit: await fruehestes("fahrzeug_eintraege", "datum"),
  };
}

/**
 * Bild aus dem Fahrzeug: was es je Monat gekostet hat.
 *
 * Kosten und nicht Kilometer: Die Strecke steht als Zahl im Profil, aber die
 * Frage, bei der ein Verlauf hilft, ist „wird das teurer?".
 */
async function diagramme(von: string, bis: string): Promise<Diagramm[]> {
  const punkte = await jeMonat(
    "fahrzeug_eintraege", "datum", "COALESCE(SUM(betrag),0)", von, bis, "betrag IS NOT NULL"
  );
  const summe = punkte.reduce((s, p) => s + p.y, 0);
  if (summe === 0) return [];
  return [{
    id: "fahrzeug:kosten",
    titel: "Fahrzeugkosten",
    hinweis: "je Monat, Tanken und Werkstatt",
    form: "verlauf",
    einheit: "euro",
    breite: "halb",
    kennzahl: {
      wert: `${summe.toLocaleString("de-DE", { maximumFractionDigits: 0 })} €`,
      label: "im Zeitraum",
    },
    reihen: [{ id: "fahrzeug:kosten", name: "Kosten", farbe: "violet", punkte: punkte.map((p) => ({ ...p, y: Math.round(p.y * 100) / 100 })) }],
  }];
}

export const fahrzeugModule: ServerModule = {
  id: "fahrzeug",
  title: "Fahrzeug",
  router,
  einrichten,
  termine,
  suche,
  profil,
  diagramme,
};
