import { machRouter } from "../route.js";
import { db, getSetting, setSetting, type Wert } from "../db.js";
import { leseAuszug } from "./kontoauszug.js";
import {
  fruehestes, jeMonat, tageZaehlen,
  type Diagramm, type ProfilBeitrag, type ProfilZahl,
  type ServerModule, type Termin, type Treffer,
} from "./index.js";

// --- Schema ---------------------------------------------------------------

async function einrichten(): Promise<void> {
  await db.exec(`
  CREATE TABLE IF NOT EXISTS fixkosten (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    betrag     REAL NOT NULL DEFAULT 0,   -- in Euro, pro Intervall
    intervall  TEXT NOT NULL DEFAULT 'monatlich', -- monatlich | quartal | halbjahr | jaehrlich
    faellig    TEXT,                      -- Tag im Monat (1-31) oder Monatsname bei jaehrlich
    konto      TEXT,
    kategorie  TEXT,
    aktiv      INTEGER NOT NULL DEFAULT 1,
    notiz      TEXT,
    created_at TEXT NOT NULL
  );

  -- Einzelbuchungen. Der Jahresbericht rechnet sich daraus zusammen.
  CREATE TABLE IF NOT EXISTS buchungen (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    datum      TEXT NOT NULL,             -- YYYY-MM-DD
    art        TEXT NOT NULL,             -- 'eingang' | 'ausgang'
    betrag     REAL NOT NULL,
    kategorie  TEXT,
    empfaenger TEXT,
    konto      TEXT,
    notiz      TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_buchungen_datum ON buchungen (datum);

  -- Jahre aus dem alten Sheet, fuer die es keine Einzelbuchungen mehr gibt.
  CREATE TABLE IF NOT EXISTS jahres_uebertrag (
    jahr    INTEGER PRIMARY KEY,
    eingang REAL NOT NULL DEFAULT 0,
    ausgang REAL NOT NULL DEFAULT 0,
    notiz   TEXT
  );

  -- Wiederkehrende monatliche Einnahmen. Werden automatisch als Buchung
  -- angelegt, sobald der Zahltag des Monats erreicht ist.
  CREATE TABLE IF NOT EXISTS einnahmen (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT NOT NULL,
    betrag     REAL NOT NULL DEFAULT 0,
    tag        INTEGER NOT NULL DEFAULT 1,  -- Tag im Monat, auf Monatsende gekappt
    kategorie  TEXT,
    konto      TEXT,
    notiz      TEXT,
    start      TEXT NOT NULL,               -- YYYY-MM, ab diesem Monat wird gebucht
    ende       TEXT,                        -- YYYY-MM, letzter Monat (optional)
    aktiv      INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  -- Ein Eintrag je bereits gebuchtem Monat. Verhindert Doppelbuchungen und
  -- markiert im Buchungsblatt, welche Zeile automatisch entstanden ist.
  CREATE TABLE IF NOT EXISTS einnahmen_laeufe (
    einnahme_id INTEGER NOT NULL,
    periode     TEXT NOT NULL,              -- YYYY-MM
    buchung_id  INTEGER,
    datum       TEXT NOT NULL,
    PRIMARY KEY (einnahme_id, periode)
  );

  -- AUSSENSTAENDE: was ANDERE dem Nutzer schulden (nicht umgekehrt!).
  -- Stand = gesamt - Summe der Rueckzahlungen. Der Tabellenname blieb
  -- historisch „schulden"; die Beschriftung in der Oberflaeche ist die Wahrheit.
  CREATE TABLE IF NOT EXISTS schulden (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    person     TEXT NOT NULL,
    gesamt     REAL NOT NULL DEFAULT 0,
    notiz      TEXT,
    erledigt   INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS schulden_zahlungen (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    schuld_id INTEGER NOT NULL,
    datum    TEXT NOT NULL,
    betrag   REAL NOT NULL,
    notiz    TEXT
  );
  -- Die einzelnen Leihen eines Aussenstands. Die Spalte schulden.gesamt ist ab
  -- hier kein selbst gepflegter Wert mehr, sondern immer die Summe dieser
  -- Posten — nachgezogen von summeNachziehen(). Die Spalte bleibt trotzdem
  -- stehen: alle anderen Abfragen (Kachel, Suche, Terminfaden) lesen aus ihr.
  CREATE TABLE IF NOT EXISTS schulden_posten (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    schuld_id INTEGER NOT NULL,
    datum     TEXT NOT NULL,
    betrag    REAL NOT NULL,
    notiz     TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_schulden_posten ON schulden_posten (schuld_id);

  -- Welche Buchung per „jetzt buchen" aus welcher Fixkost entstand. Fixkosten
  -- buchen sich NICHT selbst (Wunsch des Nutzers) — diese Tabelle haelt nur
  -- fest, was er von Hand ausgeloest hat, damit die Liste „gebucht" zeigen kann.
  CREATE TABLE IF NOT EXISTS fixkosten_buchungen (
    fixkost_id INTEGER NOT NULL,
    buchung_id INTEGER NOT NULL,
    periode    TEXT NOT NULL,              -- YYYY-MM
    PRIMARY KEY (fixkost_id, buchung_id)
  );
  `);

  // Fingerabdruck einer aus dem Kontoauszug uebernommenen Zeile — damit ein
  // zweiter Import desselben Zeitraums nichts doppelt anlegt.
  const buchSpalten = new Set(
    (await db.alle<{ name: string }>("PRAGMA table_info(buchungen)")).map((c) => c.name)
  );
  if (!buchSpalten.has("import_ref")) await db.exec("ALTER TABLE buchungen ADD COLUMN import_ref TEXT");
  await db.exec("CREATE INDEX IF NOT EXISTS idx_buchungen_import ON buchungen (import_ref)");
  // Der Tag, an dem die Bank gebucht hat. Weicht vom Haushaltsdatum ab, wenn
  // eine Zahlung fuer den 1. schon am 28.-31. des Vormonats abgeht. Daran
  // erkennt ein spaeterer Import die Zeile wieder, auch aus einer anders
  // aufgebauten Datei desselben Kontos.
  if (!buchSpalten.has("bank_datum")) await db.exec("ALTER TABLE buchungen ADD COLUMN bank_datum TEXT");

  // Vertragsfelder kamen nachtraeglich dazu — bestehende DBs nachziehen.
  const spalten = new Set(
    (await db.alle<{ name: string }>("PRAGMA table_info(fixkosten)")).map((c) => c.name)
  );
  for (const [name, def] of [
    ["vertrag_ende", "TEXT"],      // YYYY-MM-DD, Ende der aktuellen Laufzeit
    ["frist_wert", "INTEGER"],     // Kuendigungsfrist, Zahl
    ["frist_einheit", "TEXT"],     // tage | wochen | monate
    ["verlaengerung", "INTEGER"],  // Monate automatischer Verlaengerung, 0 = keine
  ] as const) {
    if (!spalten.has(name)) await db.exec(`ALTER TABLE fixkosten ADD COLUMN ${name} ${def}`);
  }

  // Aussenstaende, die es schon vor der Posten-Tabelle gab, bekommen ihre
  // bisherige Summe als einen Anfangs-Posten. Ohne das staende ihr Verlauf leer
  // da und die erste Aufstockung wuerde die alte Summe verschlucken.
  await db.schreibe(
    `INSERT INTO schulden_posten (schuld_id, datum, betrag, notiz)
     SELECT s.id, date(s.created_at), s.gesamt, 'Anfangsbetrag'
       FROM schulden s
      WHERE s.gesamt > 0
        AND NOT EXISTS (SELECT 1 FROM schulden_posten p WHERE p.schuld_id = s.id)`
  );
}

const now = () => new Date().toISOString();

/** Heutiges Datum in LOKALER Zeit. toISOString() waere UTC und liefert nachts den Vortag. */
function heuteLokal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Date -> YYYY-MM-DD, lokal. */
function isoLokal(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const alsDate = (iso: string) => {
  const [j, m, t] = iso.split("-").map(Number);
  return new Date(j, m - 1, t);
};

/** Monatsanteil einer Position — Vergleichbarkeit ueber alle Intervalle. */
const PRO_MONAT: Record<string, number> = {
  monatlich: 1,
  quartal: 1 / 3,
  halbjahr: 1 / 6,
  jaehrlich: 1 / 12,
};
const monatsAnteil = (betrag: number, intervall: string) =>
  betrag * (PRO_MONAT[intervall] ?? 1);

// --- Wiederkehrende Einnahmen ---------------------------------------------

const p2 = (n: number) => String(n).padStart(2, "0");

/** Aktueller Monat als YYYY-MM in lokaler Zeit. */
const periodeHeute = () => heuteLokal().slice(0, 7);

/** Letzter Tag des Monats — der 31. wird im Februar zum 28./29. */
function letzterTag(jahr: number, monat: number): number {
  return new Date(jahr, monat, 0).getDate();
}

/**
 * Konkretes Buchungsdatum einer Periode. Ein Zahltag jenseits des Monatsendes
 * rutscht auf den letzten Tag — sonst faellt der 31. in halben Jahren aus.
 */
function buchungsDatum(periode: string, tag: number): string {
  const [j, m] = periode.split("-").map(Number);
  const t = Math.min(Math.max(1, tag), letzterTag(j, m));
  return `${periode}-${p2(t)}`;
}

/** Alle Monate von `start` bis einschliesslich `bis`, begrenzt durch `ende`. */
function perioden(start: string, bis: string, ende: string | null): string[] {
  const out: string[] = [];
  let [j, m] = start.split("-").map(Number);
  if (!Number.isFinite(j) || !Number.isFinite(m)) return out;
  // Harte Obergrenze, damit ein kaputtes Startdatum keine Endlosschleife baut.
  for (let i = 0; i < 600; i++) {
    const p = `${j}-${p2(m)}`;
    if (p > bis) break;
    if (ende && p > ende) break;
    out.push(p);
    if (++m > 12) { m = 1; j++; }
  }
  return out;
}

type EinnahmeRow = {
  id: number; name: string; betrag: number; tag: number;
  kategorie: string | null; konto: string | null; notiz: string | null;
  start: string; ende: string | null; aktiv: number;
};

/**
 * Legt fuer jede faellige, noch nicht gebuchte Periode eine Buchung an.
 * Laeuft bei jedem Zugriff auf das Modul — dadurch holt die App auch
 * Monate nach, in denen der Server aus war.
 *
 * `vorziehen` bucht zusaetzlich den laufenden Monat, dessen Zahltag noch
 * bevorsteht ("jetzt buchen"), dann mit dem heutigen Datum.
 */
async function einnahmenAusfuehren(opts: { nurId?: number; vorziehen?: boolean } = {}): Promise<number> {
  const { nurId, vorziehen } = opts;
  const heute = heuteLokal();
  const bis = periodeHeute();
  const rows =
    nurId != null
      ? await db.alle<EinnahmeRow>("SELECT * FROM einnahmen WHERE id = ? AND aktiv = 1", nurId)
      : await db.alle<EinnahmeRow>("SELECT * FROM einnahmen WHERE aktiv = 1");

  let n = 0;
  for (const e of rows) {
    if (e.betrag <= 0) continue; // ohne Betrag gibt es nichts zu buchen
    for (const periode of perioden(e.start, bis, e.ende)) {
      const faellig = buchungsDatum(periode, e.tag);
      // Zukunft nicht vorwegnehmen — ausser bei "jetzt buchen".
      if (faellig > heute && !vorziehen) continue;
      const datum = faellig > heute ? heute : faellig;

      /*
       * Die Sperre pruefen, buchen und die Sperre setzen sind EIN Vorgang.
       *
       * Solange die Datenbank synchron war, konnte zwischen diesen drei
       * Schritten nichts dazwischenkommen. Jetzt schon: `einnahmen_laeufe` hat
       * zwar einen zusammengesetzten Primaerschluessel, der die zweite Sperre
       * ablehnt — aber die zugehoerige BUCHUNG waere dann bereits geschrieben
       * und bliebe als Geisterbetrag im Jahresbericht stehen.
       */
      const gebucht = await db.transaktion(async () => {
        const schon = await db.eine(
          "SELECT 1 FROM einnahmen_laeufe WHERE einnahme_id = ? AND periode = ?", e.id, periode
        );
        if (schon) return false;

        // Schon von Hand gebucht? Dann diese Buchung als die des Monats
        // nehmen, statt eine zweite anzulegen. Erkannt am Namen als Empfaenger
        // im selben Monat und einem Betrag hoechstens 10 % daneben — der Name
        // allein reicht nicht, ein haeufiger Name steht auch an ganz anderen Eingaengen.
        const vonHand = await db.eine<{ id: number; datum: string }>(
          `SELECT b.id, b.datum FROM buchungen b
            WHERE b.art = 'eingang' AND substr(b.datum, 1, 7) = ?
              AND LOWER(TRIM(b.empfaenger)) = LOWER(TRIM(?))
              AND ABS(b.betrag - ?) <= ? * 0.1
              AND NOT EXISTS (SELECT 1 FROM einnahmen_laeufe l WHERE l.buchung_id = b.id)
            ORDER BY ABS(b.betrag - ?), b.id LIMIT 1`,
          periode, e.name, e.betrag, e.betrag, e.betrag
        );
        if (vonHand) {
          await db.schreibe(
            "INSERT INTO einnahmen_laeufe (einnahme_id, periode, buchung_id, datum) VALUES (?, ?, ?, ?)",
            e.id, periode, vonHand.id, vonHand.datum
          );
          return false;
        }

        const info = await db.schreibe(
          `INSERT INTO buchungen (datum, art, betrag, kategorie, empfaenger, konto, notiz, created_at)
           VALUES (?, 'eingang', ?, ?, ?, ?, ?, ?)`,
          datum, e.betrag, e.kategorie || null, e.name, e.konto || null, e.notiz || null, now()
        );
        await db.schreibe(
          "INSERT INTO einnahmen_laeufe (einnahme_id, periode, buchung_id, datum) VALUES (?, ?, ?, ?)",
          e.id, periode, info.id, datum
        );
        return true;
      });
      if (gebucht) n++;
    }
  }
  return n;
}

/**
 * Derselbe Lauf, aber nie zwei davon gleichzeitig.
 *
 * Er haengt als Middleware vor JEDER Anfrage an dieses Modul; die Startseite
 * loest beim Laden mehrere davon nebeneinander aus. Die Transaktion oben
 * verhindert zwar Doppelbuchungen, aber zehn Laeufe, die gleichzeitig dieselbe
 * Arbeit anfangen und neun davon wegwerfen, sind Verschwendung. Wer schon
 * laeuft, nimmt die anderen mit.
 */
let laufendeAusfuehrung: Promise<number> | null = null;
function einnahmenLauf(): Promise<number> {
  if (!laufendeAusfuehrung) {
    laufendeAusfuehrung = einnahmenAusfuehren().finally(() => {
      laufendeAusfuehrung = null;
    });
  }
  return laufendeAusfuehrung;
}

/** Summe der aktiven wiederkehrenden Einnahmen pro Monat. */
async function einnahmenProMonat(): Promise<number> {
  const r = await db.eine<{ s: number }>(
    "SELECT COALESCE(SUM(betrag), 0) s FROM einnahmen WHERE aktiv = 1"
  );
  return r!.s;
}

// --- Vertragslaufzeiten & Kuendigungsfristen ------------------------------

export type VertragStatus = "dringend" | "bald" | "offen" | "verpasst" | "ausgelaufen";

export interface VertragsInfo {
  /** Ende der aktuellen Laufzeit — bei Verlaengerung fortgeschrieben. */
  laufzeitBis: string;
  /** Letzter Tag, an dem die Kuendigung raus sein muss. */
  kuendbarBis: string;
  /** Tage von heute bis kuendbarBis. Negativ = Frist ist durch. */
  tage: number;
  status: VertragStatus;
  /** true, wenn die Laufzeit schon mindestens einmal weitergerollt wurde. */
  verlaengert: boolean;
}

/**
 * Sortierrang: was Handeln erfordert, steht oben. Rein nach Restlaufzeit zu
 * sortieren waere falsch — ein laengst ausgelaufener Vertrag haette die
 * kleinste Zahl und wuerde die echten Fristen verdraengen.
 */
const RANG: Record<VertragStatus, number> = {
  dringend: 0, verpasst: 1, bald: 2, offen: 3, ausgelaufen: 4,
};
const nachDringlichkeit = (a: VertragsInfo, b: VertragsInfo) =>
  RANG[a.status] - RANG[b.status] || a.tage - b.tage;

/** Datum minus Kuendigungsfrist. Monate mit Monatsende-Clamping (31.03 − 1 Monat = 28.02). */
function minusFrist(datum: string, wert: number, einheit: string): string {
  const [j, m, t] = datum.split("-").map(Number);
  if (einheit === "monate") {
    const ziel = new Date(j, m - 1 - wert, 1);
    const letzter = new Date(ziel.getFullYear(), ziel.getMonth() + 1, 0).getDate();
    return isoLokal(new Date(ziel.getFullYear(), ziel.getMonth(), Math.min(t, letzter)));
  }
  const d = new Date(j, m - 1, t);
  d.setDate(d.getDate() - wert * (einheit === "wochen" ? 7 : 1));
  return isoLokal(d);
}

/** Laufzeitende um `monate` weiterschieben, ebenfalls mit Monatsende-Clamping. */
function plusMonate(datum: string, monate: number): string {
  const [j, m, t] = datum.split("-").map(Number);
  const ziel = new Date(j, m - 1 + monate, 1);
  const letzter = new Date(ziel.getFullYear(), ziel.getMonth() + 1, 0).getDate();
  return isoLokal(new Date(ziel.getFullYear(), ziel.getMonth(), Math.min(t, letzter)));
}

type VertragFelder = {
  vertrag_ende: string | null;
  frist_wert: number | null;
  frist_einheit: string | null;
  verlaengerung: number | null;
};

/**
 * Rechnet aus, bis wann gekuendigt werden muss. Verlaengert sich der Vertrag
 * automatisch, wird die Laufzeit so lange weitergerollt, bis der
 * Kuendigungstermin wieder in der Zukunft liegt — der Nutzer traegt das
 * Enddatum also genau einmal ein und nie wieder.
 */
function vertragsInfo(f: VertragFelder): VertragsInfo | null {
  if (!f.vertrag_ende) return null;
  const heute = heuteLokal();
  const wert = f.frist_wert ?? 0;
  const einheit = f.frist_einheit ?? "monate";
  const verlaengerung = f.verlaengerung ?? 0;

  let laufzeitBis = f.vertrag_ende;
  let kuendbarBis = wert > 0 ? minusFrist(laufzeitBis, wert, einheit) : laufzeitBis;
  let verlaengert = false;

  if (verlaengerung > 0) {
    // Obergrenze, damit ein uraltes Datum keine Endlosschleife baut.
    for (let i = 0; i < 200 && kuendbarBis < heute; i++) {
      laufzeitBis = plusMonate(laufzeitBis, verlaengerung);
      kuendbarBis = wert > 0 ? minusFrist(laufzeitBis, wert, einheit) : laufzeitBis;
      verlaengert = true;
    }
  }

  const tage = Math.round(
    (alsDate(kuendbarBis).getTime() - alsDate(heute).getTime()) / 86_400_000
  );

  let status: VertragStatus;
  if (tage < 0) status = laufzeitBis >= heute ? "verpasst" : "ausgelaufen";
  else if (tage <= 30) status = "dringend";
  else if (tage <= 90) status = "bald";
  else status = "offen";

  return { laufzeitBis, kuendbarBis, tage, status, verlaengert };
}

const FRIST_EINHEITEN = new Set(["tage", "wochen", "monate"]);

/** Vertragsfelder aus dem Request lesen. Alles optional — ohne Enddatum kein Vertrag. */
function vertragAusBody(b: Record<string, unknown>) {
  const ende = /^\d{4}-\d{2}-\d{2}$/.test(String(b.vertrag_ende ?? ""))
    ? String(b.vertrag_ende)
    : null;
  if (!ende) return { ende: null, wert: null, einheit: null, verlaengerung: null };
  const wertRoh = Math.round(Number(b.frist_wert));
  const wert = Number.isFinite(wertRoh) && wertRoh > 0 ? Math.min(wertRoh, 999) : null;
  const einheitRoh = String(b.frist_einheit ?? "monate");
  const verlRoh = Math.round(Number(b.verlaengerung));
  return {
    ende,
    wert,
    einheit: FRIST_EINHEITEN.has(einheitRoh) ? einheitRoh : "monate",
    verlaengerung: Number.isFinite(verlRoh) && verlRoh > 0 ? Math.min(verlRoh, 120) : 0,
  };
}

// Hier standen zwei einmalige Uebernahmen aus dem alten Haushaltsbuch des
// Entwicklers: 13 Fixkosten mit echten Betraegen und Konten, die Jahresbilanzen
// 2021-2024 und drei namentlich genannte Schuldner. Alles entfernt — das sind
// Daten, keine Vorgaben, und sie gehoeren niemandem ausser ihm. Bestehende
// Eintraege bleiben unberuehrt, sie liegen laengst in der Datenbank.

// --- Router ---------------------------------------------------------------

const router = machRouter();

// Vor jeder Anfrage faellige Einnahmen nachbuchen. Kostet nur ein paar
// Selects und macht jede Antwort automatisch aktuell.
//
// Wird abgewartet, nicht nebenher gestartet: Sonst antwortete die Abfrage der
// Buchungen mit dem Stand VOR dem Lauf, und die frisch gebuchte Einnahme
// erschiene erst beim naechsten Neuladen.
router.use(async (_req, _res, next) => {
  try { await einnahmenLauf(); } catch (e) { console.error("[haushalt] Einnahmen-Lauf:", e); }
  next();
});

router.get("/fixkosten", async (_req, res) => {
  const rows = await db.alle<Record<string, unknown> & VertragFelder & { id: number }>(
    "SELECT * FROM fixkosten ORDER BY aktiv DESC, kategorie, name"
  );
  // Von Hand ausgeloeste Buchungen des laufenden Monats. Ueber die Buchung
  // selbst verbunden: wer sie im Buchungsblatt loescht, sieht hier wieder „offen".
  const gebucht = await db.alle<{ fixkost_id: number; datum: string; betrag: number }>(
    `SELECT f.fixkost_id, b.datum, b.betrag
       FROM fixkosten_buchungen f JOIN buchungen b ON b.id = f.buchung_id
      WHERE f.periode = ? ORDER BY b.datum DESC`,
    periodeHeute()
  );
  const jeId = new Map<number, { datum: string; betrag: number }>();
  for (const g of gebucht) if (!jeId.has(g.fixkost_id)) jeId.set(g.fixkost_id, { datum: g.datum, betrag: g.betrag });
  res.json(rows.map((r) => ({ ...r, vertrag: vertragsInfo(r), gebucht: jeId.get(r.id) ?? null })));
});

/**
 * Eine Fixkost jetzt als Ausgabe buchen. Betrag und Datum duerfen abweichen —
 * die tatsaechliche Abbuchung ist nicht immer der Listenpreis.
 */
router.post("/fixkosten/:id/buchen", async (req, res) => {
  const f = await db.eine<{ id: number; name: string; betrag: number; kategorie: string | null; konto: string | null }>(
    "SELECT id, name, betrag, kategorie, konto FROM fixkosten WHERE id = ?", req.params.id
  );
  if (!f) return res.status(404).json({ error: "Fixkost nicht gefunden" });
  const b = req.body ?? {};
  const betrag = b.betrag != null ? Number(b.betrag) : f.betrag;
  if (!Number.isFinite(betrag) || betrag <= 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const datum = /^\d{4}-\d{2}-\d{2}$/.test(String(b.datum ?? "")) ? String(b.datum) : heuteLokal();
  const id = await db.transaktion(async () => {
    const info = await db.schreibe(
      `INSERT INTO buchungen (datum, art, betrag, kategorie, empfaenger, konto, notiz, created_at)
       VALUES (?, 'ausgang', ?, ?, ?, ?, ?, ?)`,
      datum, betrag, f.kategorie || null, f.name, f.konto || null, b.notiz || null, now()
    );
    await db.schreibe(
      "INSERT INTO fixkosten_buchungen (fixkost_id, buchung_id, periode) VALUES (?, ?, ?)",
      f.id, info.id, datum.slice(0, 7)
    );
    return info.id;
  });
  res.json({ id });
});

/** Nur die Positionen mit Vertragsdaten, dringendste zuerst. */
router.get("/vertraege", async (_req, res) => {
  const rows = await db.alle<Record<string, unknown> & VertragFelder>(
    "SELECT * FROM fixkosten WHERE aktiv = 1 AND vertrag_ende IS NOT NULL"
  );
  const out = rows
    .map((r) => ({ ...r, vertrag: vertragsInfo(r)! }))
    .sort((a, b) => nachDringlichkeit(a.vertrag, b.vertrag));
  res.json(out);
});

router.post("/fixkosten", async (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag < 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const v = vertragAusBody(b);
  const info = await db.schreibe(
    `INSERT INTO fixkosten (name, betrag, intervall, faellig, konto, kategorie, aktiv, notiz,
                            vertrag_ende, frist_wert, frist_einheit, verlaengerung, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    name, betrag, String(b.intervall ?? "monatlich"), b.faellig || null,
    b.konto || null, b.kategorie || null, b.aktiv === false ? 0 : 1, b.notiz || null,
    v.ende, v.wert, v.einheit, v.verlaengerung, now()
  );
  res.json({ id: info.id });
});

router.put("/fixkosten/:id", async (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? "").trim();
  if (!name) return res.status(400).json({ error: "Name fehlt" });
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag < 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const v = vertragAusBody(b);
  await db.schreibe(
    `UPDATE fixkosten SET name=?, betrag=?, intervall=?, faellig=?, konto=?, kategorie=?, aktiv=?, notiz=?,
                          vertrag_ende=?, frist_wert=?, frist_einheit=?, verlaengerung=?
      WHERE id=?`,
    name, betrag, String(b.intervall ?? "monatlich"), b.faellig || null,
    b.konto || null, b.kategorie || null, b.aktiv === false ? 0 : 1, b.notiz || null,
    v.ende, v.wert, v.einheit, v.verlaengerung, req.params.id
  );
  res.json({ ok: true });
});

router.delete("/fixkosten/:id", async (req, res) => {
  // Gebuchte Betraege bleiben stehen, nur die Verbindung geht.
  await db.schreibe("DELETE FROM fixkosten_buchungen WHERE fixkost_id=?", req.params.id);
  await db.schreibe("DELETE FROM fixkosten WHERE id=?", req.params.id);
  res.json({ ok: true });
});

/** Summen: monatliche Last insgesamt, je Konto und je Kategorie. */
router.get("/summary", async (_req, res) => {
  const rows = await db.alle<{ betrag: number; intervall: string; konto: string | null; kategorie: string | null }>(
    "SELECT betrag, intervall, konto, kategorie, aktiv FROM fixkosten WHERE aktiv = 1"
  );

  let proMonat = 0;
  const jeKonto: Record<string, number> = {};
  const jeKategorie: Record<string, number> = {};
  for (const r of rows) {
    const m = monatsAnteil(r.betrag, r.intervall);
    proMonat += m;
    const k = r.konto || "ohne Konto";
    const c = r.kategorie || "ohne Kategorie";
    jeKonto[k] = (jeKonto[k] ?? 0) + m;
    jeKategorie[c] = (jeKategorie[c] ?? 0) + m;
  }

  const ohneBetrag = (await db.eine<{ n: number }>(
    "SELECT COUNT(*) n FROM fixkosten WHERE aktiv = 1 AND betrag = 0"
  ))!;

  const sortiert = (o: Record<string, number>) =>
    Object.entries(o).map(([name, betrag]) => ({ name, betrag })).sort((a, b) => b.betrag - a.betrag);

  const einnahmen = await einnahmenProMonat();

  res.json({
    proMonat,
    proJahr: proMonat * 12,
    anzahl: rows.length,
    ohneBetrag: ohneBetrag.n,
    jeKonto: sortiert(jeKonto),
    jeKategorie: sortiert(jeKategorie),
    einnahmenProMonat: einnahmen,
    uebrigProMonat: einnahmen - proMonat,
  });
});

// --- Kachel auf der Uebersichtsseite --------------------------------------

/** Tage von heute bis `datum` — negativ waere Vergangenheit, kommt hier nicht vor. */
function tageBis(datum: string): number {
  const [j, m, t] = datum.split("-").map(Number);
  const ziel = new Date(j, m - 1, t);
  const heute = new Date();
  heute.setHours(0, 0, 0, 0);
  return Math.round((ziel.getTime() - heute.getTime()) / 86_400_000);
}

/**
 * Alles, was die Uebersichtskachel braucht, in einer Antwort — statt vier
 * Einzelabfragen beim Rendern der Startseite.
 */
router.get("/tile", async (_req, res) => {
  const fix = await db.alle<{ betrag: number; intervall: string }>(
    "SELECT betrag, intervall FROM fixkosten WHERE aktiv = 1"
  );
  const fixProMonat = fix.reduce((s, r) => s + monatsAnteil(r.betrag, r.intervall), 0);
  const einnahmen = await einnahmenProMonat();

  // Laufender Monat aus echten Buchungen.
  const monat = periodeHeute();
  const saldo = (await db.eine<{ ein: number; aus: number }>(
    `SELECT COALESCE(SUM(CASE WHEN art = 'eingang' THEN betrag END), 0) AS ein,
            COALESCE(SUM(CASE WHEN art = 'ausgang' THEN betrag END), 0) AS aus
       FROM buchungen WHERE substr(datum, 1, 7) = ?`,
    monat
  ))!;

  const schulden = (await db.eine<{ offen: number; anzahl: number }>(
    `SELECT COALESCE(SUM(MAX(0, s.gesamt - COALESCE(
              (SELECT SUM(betrag) FROM schulden_zahlungen z WHERE z.schuld_id = s.id), 0))), 0) AS offen,
            COUNT(*) AS anzahl
       FROM schulden s WHERE s.erledigt = 0`
  ))!;

  // Naechster Zahltag ueber alle aktiven Einnahmen — der frueheste gewinnt.
  const aktive = await db.alle<EinnahmeRow>("SELECT * FROM einnahmen WHERE aktiv = 1");
  let naechste: { name: string; datum: string; betrag: number; tage: number } | null = null;
  for (const e of aktive) {
    const datum = await naechsterTermin(e);
    if (!datum) continue;
    if (!naechste || datum < naechste.datum)
      naechste = { name: e.name, datum, betrag: e.betrag, tage: tageBis(datum) };
  }

  const ohneBetrag = (await db.eine<{ n: number }>(
    "SELECT COUNT(*) n FROM fixkosten WHERE aktiv = 1 AND betrag = 0"
  ))!;

  // Dringendste Kuendigungsfrist — nur was wirklich druckt (<= 90 Tage) oder
  // gerade verpasst wurde.
  const vertraege = await db.alle<{ name: string } & VertragFelder>(
    "SELECT name, vertrag_ende, frist_wert, frist_einheit, verlaengerung FROM fixkosten WHERE aktiv = 1 AND vertrag_ende IS NOT NULL"
  );
  let frist: { name: string; kuendbarBis: string; tage: number; status: VertragStatus } | null = null;
  let bester: VertragsInfo | null = null;
  for (const v of vertraege) {
    const info = vertragsInfo(v);
    if (!info || info.status === "offen" || info.status === "ausgelaufen") continue;
    if (!bester || nachDringlichkeit(info, bester) < 0) {
      bester = info;
      frist = { name: v.name, kuendbarBis: info.kuendbarBis, tage: info.tage, status: info.status };
    }
  }

  const uebertrag = await uebertragVor(monat);

  res.json({
    fixProMonat,
    einnahmenProMonat: einnahmen,
    uebrigProMonat: einnahmen - fixProMonat,
    monat: { ...saldo, uebertrag, saldo: uebertrag + saldo.ein - saldo.aus },
    schuldenOffen: schulden.offen,
    schuldenAnzahl: schulden.anzahl,
    naechsteEinnahme: naechste,
    naechsteFrist: frist,
    ohneBetrag: ohneBetrag.n,
    anzahl: fix.length,
  });
});

// --- Wiederkehrende Einnahmen --------------------------------------------

/**
 * Naechster Zahltag: die erste Periode ab heute, die noch nicht gebucht ist.
 * null, wenn die Reihe ausgelaufen ist.
 */
async function naechsterTermin(e: EinnahmeRow): Promise<string | null> {
  const heute = periodeHeute();
  let periode = e.start > heute ? e.start : heute;
  for (let i = 0; i < 24; i++) {
    if (e.ende && periode > e.ende) return null;
    const gelaufen = await db.eine(
      "SELECT 1 FROM einnahmen_laeufe WHERE einnahme_id = ? AND periode = ?", e.id, periode
    );
    if (!gelaufen) return buchungsDatum(periode, e.tag);
    const [j, m] = periode.split("-").map(Number);
    periode = m === 12 ? `${j + 1}-01` : `${j}-${p2(m + 1)}`;
  }
  return null;
}

router.get("/einnahmen", async (_req, res) => {
  const rows = await db.alle<EinnahmeRow>("SELECT * FROM einnahmen ORDER BY aktiv DESC, tag, name");
  const out = [];
  for (const e of rows) {
    out.push({
      ...e,
      naechster: e.aktiv ? await naechsterTermin(e) : null,
      zuletzt:
        (await db.eine<{ periode: string; datum: string }>(
          "SELECT periode, datum FROM einnahmen_laeufe WHERE einnahme_id = ? ORDER BY periode DESC LIMIT 1",
          e.id
        )) ?? null,
    });
  }
  res.json(out);
});

/** Gemeinsame Pruefung fuer POST und PUT. */
function einnahmeAusBody(b: Record<string, unknown>) {
  const name = String(b.name ?? "").trim();
  if (!name) return { error: "Name fehlt" as const };
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag < 0) return { error: "ungültiger Betrag" as const };
  const tag = Math.min(31, Math.max(1, Math.round(Number(b.tag)) || 1));
  const start = /^\d{4}-\d{2}$/.test(String(b.start ?? "")) ? String(b.start) : periodeHeute();
  const ende = /^\d{4}-\d{2}$/.test(String(b.ende ?? "")) ? String(b.ende) : null;
  return {
    name, betrag, tag, start, ende,
    kategorie: (b.kategorie as string) || null,
    konto: (b.konto as string) || null,
    notiz: (b.notiz as string) || null,
    aktiv: b.aktiv === false || b.aktiv === 0 ? 0 : 1,
  };
}

router.post("/einnahmen", async (req, res) => {
  const v = einnahmeAusBody(req.body ?? {});
  if ("error" in v) return res.status(400).json({ error: v.error });
  const info = await db.schreibe(
    `INSERT INTO einnahmen (name, betrag, tag, kategorie, konto, notiz, start, ende, aktiv, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    v.name, v.betrag, v.tag, v.kategorie, v.konto, v.notiz, v.start, v.ende, v.aktiv, now()
  );
  // Rueckwirkend faellige Monate direkt mitnehmen.
  const gebucht = await einnahmenAusfuehren({ nurId: info.id });
  res.json({ id: info.id, gebucht });
});

router.put("/einnahmen/:id", async (req, res) => {
  const v = einnahmeAusBody(req.body ?? {});
  if ("error" in v) return res.status(400).json({ error: v.error });
  await db.schreibe(
    `UPDATE einnahmen SET name=?, betrag=?, tag=?, kategorie=?, konto=?, notiz=?, start=?, ende=?, aktiv=?
      WHERE id=?`,
    v.name, v.betrag, v.tag, v.kategorie, v.konto, v.notiz, v.start, v.ende, v.aktiv, req.params.id
  );
  const gebucht = await einnahmenAusfuehren({ nurId: Number(req.params.id) });
  res.json({ ok: true, gebucht });
});

/**
 * Loeschen entfernt nur die Regel. Bereits gebuchte Einnahmen bleiben stehen —
 * sie sind ja tatsaechlich geflossen und gehoeren in den Jahresbericht.
 */
router.delete("/einnahmen/:id", async (req, res) => {
  await db.transaktion(async () => {
    await db.schreibe("DELETE FROM einnahmen_laeufe WHERE einnahme_id=?", req.params.id);
    await db.schreibe("DELETE FROM einnahmen WHERE id=?", req.params.id);
  });
  res.json({ ok: true });
});

/** Zahltag vorziehen: den laufenden Monat sofort buchen. */
router.post("/einnahmen/:id/jetzt", async (req, res) => {
  const gebucht = await einnahmenAusfuehren({ nurId: Number(req.params.id), vorziehen: true });
  res.json({ gebucht });
});

router.get("/einnahmen/:id/laeufe", async (req, res) => {
  res.json(
    await db.alle(
      `SELECT l.periode, l.datum, l.buchung_id, b.betrag
         FROM einnahmen_laeufe l LEFT JOIN buchungen b ON b.id = l.buchung_id
        WHERE l.einnahme_id = ? ORDER BY l.periode DESC`,
      req.params.id
    )
  );
});

// --- Buchungen ------------------------------------------------------------

/**
 * Vorschlagslisten fuer das Buchungsformular — abgeleitet aus dem, was der
 * Nutzer selbst schon gebucht hat.
 *
 * Vorher stand hier eine feste Liste mit 29 Empfaengern aus dem alten
 * Haushaltsbuch des Entwicklers — Supermaerkte und Baumaerkte samt Ortsnamen.
 * Das war nicht nur fremder Ballast, sondern verriet nebenbei den Wohnort:
 * persoenliche Daten, die wie Code aussehen.
 *
 * Die abgeleitete Liste ist ab der zweiten Buchung nuetzlicher als jede
 * mitgelieferte und pflegt sich von selbst. Haeufigstes zuerst, damit die
 * Vorschlaege oben stehen, die man wirklich braucht.
 */
router.get("/vorschlaege", async (_req, res) => {
  const spalte = async (name: "empfaenger" | "kategorie" | "konto") =>
    (
      await db.alle<{ wert: string }>(
        `SELECT ${name} AS wert, COUNT(*) AS n FROM buchungen
          WHERE ${name} IS NOT NULL AND TRIM(${name}) <> ''
          GROUP BY ${name} ORDER BY n DESC, wert COLLATE NOCASE LIMIT 60`
      )
    ).map((r) => r.wert);

  // Konten und Kategorien stehen auch an Fixkosten und Einnahmen. Ein neues
  // Konto, das bisher nur an einer Fixkost haengt, soll trotzdem waehlbar sein.
  const auchAus = async (name: "kategorie" | "konto") =>
    (
      await db.alle<{ wert: string }>(
        `SELECT ${name} AS wert FROM fixkosten WHERE ${name} IS NOT NULL AND TRIM(${name}) <> ''
         UNION SELECT ${name} FROM einnahmen WHERE ${name} IS NOT NULL AND TRIM(${name}) <> ''`
      )
    ).map((r) => r.wert);
  const vereint = async (name: "kategorie" | "konto") =>
    [...new Set([...(await spalte(name)), ...(await auchAus(name))])];

  res.json({
    empfaenger: await spalte("empfaenger"),
    kategorien: await vereint("kategorie"),
    konten: await vereint("konto"),
  });
});

router.get("/buchungen", async (req, res) => {
  const from = String(req.query.from ?? "0000-00-00");
  const to = String(req.query.to ?? "9999-99-99");
  const rows = await db.alle(
    `SELECT b.*, (SELECT l.einnahme_id FROM einnahmen_laeufe l WHERE l.buchung_id = b.id) AS einnahme_id
       FROM buchungen b WHERE b.datum BETWEEN ? AND ? ORDER BY b.datum DESC, b.id DESC`,
    from, to
  );
  res.json(rows);
});

router.post("/buchungen", async (req, res) => {
  const b = req.body ?? {};
  if (!b.datum) return res.status(400).json({ error: "Datum fehlt" });
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag <= 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const art = b.art === "eingang" ? "eingang" : "ausgang";
  const info = await db.schreibe(
    `INSERT INTO buchungen (datum, art, betrag, kategorie, empfaenger, konto, notiz, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    b.datum, art, betrag, b.kategorie || null, b.empfaenger || null, b.konto || null, b.notiz || null, now()
  );
  res.json({ id: info.id });
});

router.put("/buchungen/:id", async (req, res) => {
  const b = req.body ?? {};
  const betrag = Number(b.betrag);
  if (!b.datum) return res.status(400).json({ error: "Datum fehlt" });
  if (!Number.isFinite(betrag) || betrag <= 0) return res.status(400).json({ error: "ungültiger Betrag" });
  await db.schreibe(
    `UPDATE buchungen SET datum=?, art=?, betrag=?, kategorie=?, empfaenger=?, konto=?, notiz=? WHERE id=?`,
    b.datum, b.art === "eingang" ? "eingang" : "ausgang", betrag,
    b.kategorie || null, b.empfaenger || null, b.konto || null, b.notiz || null, req.params.id
  );
  res.json({ ok: true });
});

router.delete("/buchungen/:id", async (req, res) => {
  await db.schreibe("DELETE FROM fixkosten_buchungen WHERE buchung_id=?", req.params.id);
  await db.schreibe("DELETE FROM buchungen WHERE id=?", req.params.id);
  res.json({ ok: true });
});

// --- Konto umziehen ------------------------------------------------------------

/*
 * Bankwechsel: Fixkosten und Einnahmen, die vom alten Konto laufen, auf das
 * neue umstellen. Buchungen bleiben bewusst, wo sie sind — die sind damals
 * wirklich ueber das alte Konto gelaufen, und so soll es im Jahresbericht und
 * in den Auswertungen auch stehen bleiben.
 */
async function umzugZaehlen(von: string) {
  const n = async (tabelle: "fixkosten" | "einnahmen" | "buchungen") =>
    (await db.eine<{ n: number }>(
      `SELECT COUNT(*) n FROM ${tabelle} WHERE LOWER(TRIM(konto)) = LOWER(TRIM(?))`, von
    ))!.n;
  return { fixkosten: await n("fixkosten"), einnahmen: await n("einnahmen"), buchungen: await n("buchungen") };
}

router.get("/konto-umzug", async (req, res) => {
  const von = String(req.query.von ?? "").trim();
  if (!von) return res.status(400).json({ error: "Altes Konto fehlt" });
  res.json(await umzugZaehlen(von));
});

router.post("/konto-umzug", async (req, res) => {
  const von = String(req.body?.von ?? "").trim();
  const nach = String(req.body?.nach ?? "").trim();
  if (!von || !nach) return res.status(400).json({ error: "Bitte altes und neues Konto angeben." });
  if (von.toLowerCase() === nach.toLowerCase())
    return res.status(400).json({ error: "Altes und neues Konto sind dasselbe." });
  const ergebnis = await db.transaktion(async () => {
    const f = await db.schreibe(
      "UPDATE fixkosten SET konto = ? WHERE LOWER(TRIM(konto)) = LOWER(TRIM(?))", nach, von
    );
    const e = await db.schreibe(
      "UPDATE einnahmen SET konto = ? WHERE LOWER(TRIM(konto)) = LOWER(TRIM(?))", nach, von
    );
    return { fixkosten: f.zeilen, einnahmen: e.zeilen };
  });
  res.json(ergebnis);
});

// --- Uebertrag aus dem Vormonat --------------------------------------------

/*
 * Was am Monatsende uebrig ist, steht im naechsten Monat als Uebertrag. Das
 * ist bewusst KEINE Buchung: sonst zaehlte der Jahresbericht dasselbe Geld
 * einmal im alten und noch einmal im neuen Monat als Einnahme. Der Uebertrag
 * ist die Summe aller Monate davor — ab einem Startmonat, damit grob
 * nachgetragene Altmonate den Stand nicht verfaelschen.
 */
const UEBERTRAG_AB = "haushalt_uebertrag_ab";

/** Startmonat der Rechnung: eingestellt, sonst der Monat der ersten Buchung. */
async function uebertragAb(): Promise<string | null> {
  const gesetzt = await getSetting(UEBERTRAG_AB);
  if (gesetzt && /^\d{4}-\d{2}$/.test(gesetzt)) return gesetzt;
  const erste = await db.eine<{ d: string | null }>("SELECT MIN(datum) d FROM buchungen");
  return erste?.d ? erste.d.slice(0, 7) : null;
}

/** Stand am Ende des Vormonats von `periode` (YYYY-MM). */
async function uebertragVor(periode: string): Promise<number> {
  const ab = await uebertragAb();
  if (!ab || periode <= ab) return 0;
  const r = (await db.eine<{ s: number }>(
    `SELECT COALESCE(SUM(CASE WHEN art = 'eingang' THEN betrag ELSE -betrag END), 0) s
       FROM buchungen WHERE datum >= ? AND datum < ?`,
    `${ab}-01`, `${periode}-01`
  ))!;
  // Gegen Gleitkomma-Krumen hinter der zweiten Nachkommastelle — es geht um Cent.
  return Math.round(r.s * 100) / 100;
}

router.get("/uebertrag", async (req, res) => {
  const monat = /^\d{4}-\d{2}$/.test(String(req.query.monat ?? "")) ? String(req.query.monat) : periodeHeute();
  res.json({
    monat,
    ab: await uebertragAb(),
    eingestellt: (await getSetting(UEBERTRAG_AB)) != null,
    betrag: await uebertragVor(monat),
  });
});

router.put("/uebertrag", async (req, res) => {
  const ab = String(req.body?.ab ?? "");
  if (ab && !/^\d{4}-\d{2}$/.test(ab)) return res.status(400).json({ error: "Monat als JJJJ-MM angeben" });
  if (ab) await setSetting(UEBERTRAG_AB, ab);
  else await db.schreibe("DELETE FROM settings WHERE key = ?", UEBERTRAG_AB);
  res.json({ ok: true, ab: await uebertragAb() });
});

// --- Kontoauszug importieren -------------------------------------------------

type ImportZeile = {
  ref: string; datum: string; art: "eingang" | "ausgang"; betrag: number;
  empfaenger: string | null; notiz: string | null; kategorie?: string | null;
  /** Haushaltsdatum, wenn es vom Buchungstag der Bank abweicht (Monatswechsel). */
  buchen_am?: string | null;
};

const TAG_MS = 86_400_000;
/** Abstand zweier YYYY-MM-DD in ganzen Tagen. */
const tageZwischen = (a: string, b: string) =>
  Math.abs(Math.round((alsDate(a).getTime() - alsDate(b).getTime()) / TAG_MS));
const plusTage = (iso: string, n: number) => {
  const d = alsDate(iso);
  d.setDate(d.getDate() + n);
  return isoLokal(d);
};
/** Der Erste des Folgemonats. */
const ersterDanach = (iso: string) => {
  const d = alsDate(iso);
  return isoLokal(new Date(d.getFullYear(), d.getMonth() + 1, 1));
};

// Monatswechsel: Was im Haushaltsbuch am 1. steht, bucht die Bank oft schon
// ein paar Tage vorher (Buergergeld zum Monatsende, Lastschriften vor dem
// Wochenende). Ab diesem Tag im Monat gilt eine Zahlung als „frueh dran".
const FRUEH_AB_TAG = 24;
// Normaler Abstand zwischen Handbuchung und Bank — und der erweiterte, wenn
// die Handbuchung am 1.-3. steht und die Bank im Vormonat gebucht hat.
const NAH_TAGE = 5;
const WECHSEL_TAGE = 10;

const tagImMonat = (iso: string) => Number(iso.slice(8, 10));
const falteName = (s: string | null | undefined) =>
  (s ?? "").toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]/g, "");

/** Passt eine Handbuchung (Datum `hand`) zeitlich zu einer Bankzeile (Datum `bank`)? Liefert den Abstand oder null. */
function abstand(hand: string, bank: string): number | null {
  const t = tageZwischen(hand, bank);
  if (t <= NAH_TAGE) return t;
  // Ueber den Monatswechsel: Bank frueh im alten Monat, Hand am Anfang des neuen.
  if (t <= WECHSEL_TAGE && hand > bank && hand.slice(0, 7) !== bank.slice(0, 7) && tagImMonat(hand) <= 3) return t;
  return null;
}

type Vorhanden = {
  id: number; datum: string; art: string; betrag: number; empfaenger: string | null;
  kategorie: string | null; konto: string | null; import_ref: string | null; bank_datum: string | null;
};
type Bankzeile = { empfaenger: string | null; notiz: string | null; art: string; betrag: number; datum: string };

/** Steht `name` (mind. drei Zeichen) im Empfaenger oder Verwendungszweck? */
function nameIn(name: string, z: Bankzeile): boolean {
  const n = falteName(name);
  return n.length >= 3 && (falteName(z.empfaenger).includes(n) || falteName(z.notiz).includes(n));
}

/**
 * Liest den Auszug und sortiert jede Zeile ein. Schreibt nichts.
 *
 * - `importiert`: schon uebernommen — am Fingerabdruck erkannt oder, wenn die
 *   Datei anders aussieht als beim letzten Mal, an Buchungstag + Betrag.
 * - `erfasst`: vermutlich schon von Hand eingetragen (gleiche Richtung, gleicher
 *   Betrag, nahe beieinander — ueber den Monatswechsel bis zehn Tage).
 * - `neu`: fehlt im Haushaltsbuch. Gehoert sie erkennbar zum Folgemonat, steht
 *   in `buchen_am` der 1. des Folgemonats und in `grund` warum.
 *
 * Mit `von`/`bis` zaehlt nur dieser Ausschnitt; der Rest der Datei hilft
 * trotzdem beim Abgleich (die Zahlung vom 30.10. fuer den 01.11.).
 * `nurImBuch` sind Handbuchungen im Ausschnitt, die im Auszug fehlen — sie
 * sind entweder doppelt, falsch oder liefen ueber ein anderes Konto.
 */
router.post("/import/vorschau", async (req, res) => {
  const text = String(req.body?.text ?? "");
  if (!text.trim()) return res.status(400).json({ error: "Die Datei ist leer." });
  let auszug;
  try { auszug = leseAuszug(text); }
  catch (e) { return res.status(400).json({ error: (e as Error).message }); }

  const isoOk = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);
  let von = isoOk(req.body?.von) ? String(req.body.von) : auszug.von;
  let bis = isoOk(req.body?.bis) ? String(req.body.bis) : auszug.bis;
  if (von > bis) [von, bis] = [bis, von];
  const konto = req.body?.konto ? String(req.body.konto).trim() : "";

  const vorhanden = await db.alle<Vorhanden>(
    `SELECT id, datum, art, betrag, empfaenger, kategorie, konto, import_ref, bank_datum
       FROM buchungen WHERE datum BETWEEN ? AND ?`,
    plusTage(auszug.von < von ? auszug.von : von, -(WECHSEL_TAGE + 1)),
    plusTage(auszug.bis > bis ? auszug.bis : bis, WECHSEL_TAGE + 1)
  );
  const refs = new Set(
    (await db.alle<{ r: string }>("SELECT import_ref r FROM buchungen WHERE import_ref IS NOT NULL")).map((x) => x.r)
  );

  // Kategorie vorschlagen: die zuletzt benutzte fuer denselben Empfaenger.
  const katRows = await db.alle<{ e: string; k: string }>(
    `SELECT LOWER(empfaenger) e, kategorie k FROM buchungen
      WHERE empfaenger IS NOT NULL AND kategorie IS NOT NULL ORDER BY datum ASC, id ASC`
  );
  const katJe = new Map(katRows.map((r) => [r.e, r.k]));

  // Was gehoert zum 1.? Einnahmen und Fixkosten mit Zahltag 1.-3., dazu
  // Empfaenger, die er bisher fast immer am Monatsanfang gebucht hat.
  const einnahmen = await db.alle<{ name: string; betrag: number; tag: number }>(
    "SELECT name, betrag, tag FROM einnahmen WHERE aktiv = 1"
  );
  const fixkosten = await db.alle<{ name: string; betrag: number; faellig: string | null }>(
    "SELECT name, betrag, faellig FROM fixkosten WHERE aktiv = 1"
  );
  const monatsanfang = await db.alle<{ e: string; art: string; anfang: number; n: number }>(
    `SELECT LOWER(empfaenger) e, art,
            SUM(CASE WHEN CAST(substr(datum, 9, 2) AS INTEGER) <= 3 THEN 1 ELSE 0 END) anfang, COUNT(*) n
       FROM buchungen WHERE empfaenger IS NOT NULL AND import_ref IS NULL GROUP BY LOWER(empfaenger), art`
  );
  function gehoertZumFolgemonat(z: Bankzeile): string | null {
    if (tagImMonat(z.datum) < FRUEH_AB_TAG) return null;
    if (z.art === "eingang") {
      const e = einnahmen.find((e) => e.tag <= 3 && nameIn(e.name, z) && Math.abs(e.betrag - z.betrag) <= e.betrag * 0.1);
      if (e) return `Einnahme „${e.name}“ kommt zum ${e.tag}.`;
    } else {
      const f = fixkosten.find((f) => {
        const tag = Number.parseInt(f.faellig ?? "", 10);
        return tag >= 1 && tag <= 3 && Math.abs(f.betrag - z.betrag) < 0.005 && nameIn(f.name, z);
      });
      if (f) return `Fixkosten „${f.name}“ fällig zum ${Number.parseInt(f.faellig ?? "", 10)}.`;
    }
    const h = z.empfaenger
      ? monatsanfang.find((m) => m.e === z.empfaenger!.toLowerCase() && m.art === z.art)
      : undefined;
    if (h && h.n >= 2 && h.anfang / h.n >= 0.75) return `„${z.empfaenger}“ steht bei dir sonst am Monatsanfang`;
    return null;
  }

  // Erst die schon importierten Zeilen erkennen, dann die Handbuchungen —
  // jede vorhandene Buchung zaehlt hoechstens fuer eine Auszugszeile.
  const vergeben = new Set<number>();
  for (const v of vorhanden) if (v.import_ref && refs.has(v.import_ref) && auszug.zeilen.some((z) => z.ref === v.import_ref)) vergeben.add(v.id);
  const bankTag = (v: Vorhanden) => v.bank_datum ?? v.datum;
  const wieder = auszug.zeilen.map((z) => {
    if (refs.has(z.ref)) return true;
    // Andere Datei, gleiche Zahlung: gleicher Buchungstag, Betrag, Richtung.
    const v = vorhanden.find((v) =>
      v.import_ref && !vergeben.has(v.id) && v.art === z.art &&
      Math.abs(v.betrag - z.betrag) < 0.005 && bankTag(v) === z.datum
    );
    if (v) vergeben.add(v.id);
    return !!v;
  });

  const alle = auszug.zeilen.map((z, i) => {
    if (wieder[i]) return { ...z, status: "importiert" as const, kategorie: null, treffer: null, buchen_am: null, grund: null };
    let treffer: Vorhanden | null = null;
    let bester = Infinity;
    for (const v of vorhanden) {
      if (v.import_ref || vergeben.has(v.id) || v.art !== z.art || Math.abs(v.betrag - z.betrag) > 0.004) continue;
      const t = abstand(v.datum, z.datum);
      if (t == null) continue;
      // Gleich weit weg: die mit passendem Empfaenger gewinnt.
      const wert = t - (v.empfaenger && nameIn(v.empfaenger, z) ? 0.5 : 0);
      if (wert < bester) { bester = wert; treffer = v; }
    }
    if (treffer) vergeben.add(treffer.id);
    const grund = treffer ? null : gehoertZumFolgemonat(z);
    return {
      ...z,
      status: treffer ? ("erfasst" as const) : ("neu" as const),
      kategorie: treffer?.kategorie ?? (z.empfaenger ? katJe.get(z.empfaenger.toLowerCase()) ?? null : null),
      treffer: treffer ? { id: treffer.id, datum: treffer.datum, empfaenger: treffer.empfaenger } : null,
      buchen_am: grund ? ersterDanach(z.datum) : null,
      grund,
    };
  });

  // Im Ausschnitt ist, was die Bank in [von, bis] gebucht hat — und was ins
  // Haushaltsbuch dieses Zeitraums gehoert, obwohl die Bank es frueher gebucht
  // hat (Buergergeld vom 30.10. fuer November).
  const drin = (d: string | null | undefined) => !!d && d >= von && d <= bis;
  const zeilen = alle.filter((z) => drin(z.datum) || drin(z.buchen_am) || drin(z.treffer?.datum));

  // Handbuchungen im Ausschnitt ohne Gegenstueck im Auszug. Bargeld & Co.
  // stehen nie auf dem Kontoauszug — deshalb nur das gewaehlte Konto (und
  // Buchungen ohne Konto). Ohne gewaehltes Konto wird diese Liste nicht gebildet.
  const kontoKlein = konto.toLowerCase();
  const nurImBuch = !konto ? [] : vorhanden
    .filter((v) => !v.import_ref && !vergeben.has(v.id) && v.datum >= von && v.datum <= bis &&
      (!v.konto || v.konto.toLowerCase() === kontoKlein))
    .sort((a, b) => a.datum.localeCompare(b.datum) || a.id - b.id)
    .map((v) => ({
      id: v.id, datum: v.datum, art: v.art, betrag: v.betrag, empfaenger: v.empfaenger, konto: v.konto,
      // Am Rand der Datei kann das Gegenstueck einfach ausserhalb liegen.
      rand: v.datum <= plusTage(auszug.von, WECHSEL_TAGE) ? ("anfang" as const)
        : v.datum >= plusTage(auszug.bis, -NAH_TAGE) ? ("ende" as const) : null,
    }));

  res.json({
    trennzeichen: auszug.trennzeichen,
    spalten: auszug.spalten,
    uebersprungen: auszug.uebersprungen,
    nichtGebucht: auszug.nichtGebucht,
    datei: { von: auszug.von, bis: auszug.bis, zeilen: auszug.zeilen.length },
    von, bis,
    zeilen,
    nurImBuch,
  });
});

/**
 * Uebernimmt die gewaehlten Zeilen. `zuordnen` markiert von Hand erfasste
 * Buchungen mit dem Fingerabdruck ihrer Auszugszeile — dann gelten sie beim
 * naechsten Import desselben Zeitraums als erledigt statt erneut als Treffer.
 * `loeschen` entfernt Handbuchungen, die er in der Vorschau ausdruecklich als
 * falsch markiert hat — nur solche ohne Auszugsbezug.
 */
router.post("/import", async (req, res) => {
  const b = req.body ?? {};
  const konto = b.konto ? String(b.konto) : null;
  const zeilen: ImportZeile[] = Array.isArray(b.zeilen) ? b.zeilen : [];
  const zuordnen: { buchung_id: number; ref: string; bank_datum?: string }[] =
    Array.isArray(b.zuordnen) ? b.zuordnen : [];
  const loeschen: number[] = Array.isArray(b.loeschen)
    ? b.loeschen.map(Number).filter((n: number) => Number.isInteger(n))
    : [];
  const iso = (v: unknown) => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v);

  const ergebnis = await db.transaktion(async () => {
    let angelegt = 0, doppelt = 0, zugeordnet = 0, geloescht = 0, verschoben = 0;
    for (const z of zeilen) {
      const betrag = Number(z.betrag);
      if (!z.ref || !iso(z.datum) || !Number.isFinite(betrag) || betrag <= 0) continue;
      if (await db.eine("SELECT 1 FROM buchungen WHERE import_ref = ?", String(z.ref))) { doppelt++; continue; }
      const am = iso(z.buchen_am) ? String(z.buchen_am) : String(z.datum);
      if (am !== z.datum) verschoben++;
      await db.schreibe(
        `INSERT INTO buchungen (datum, art, betrag, kategorie, empfaenger, konto, notiz, created_at, import_ref, bank_datum)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        am, z.art === "eingang" ? "eingang" : "ausgang", betrag,
        z.kategorie || null, z.empfaenger || null, konto, z.notiz || null, now(), String(z.ref), String(z.datum)
      );
      angelegt++;
    }
    for (const t of zuordnen) {
      if (!t.ref) continue;
      const r = await db.schreibe(
        "UPDATE buchungen SET import_ref = ?, bank_datum = ? WHERE id = ? AND import_ref IS NULL",
        String(t.ref), iso(t.bank_datum) ? String(t.bank_datum) : null, Number(t.buchung_id)
      );
      zugeordnet += r.zeilen;
    }
    for (const id of loeschen) {
      const r = await db.schreibe("DELETE FROM buchungen WHERE id = ? AND import_ref IS NULL", id);
      if (r.zeilen) await db.schreibe("DELETE FROM fixkosten_buchungen WHERE buchung_id = ?", id);
      geloescht += r.zeilen;
    }
    return { angelegt, doppelt, zugeordnet, geloescht, verschoben };
  });
  res.json(ergebnis);
});

// --- Jahresbericht --------------------------------------------------------

/** Monatszeilen eines Jahres plus Jahressumme. */
router.get("/jahr/:jahr", async (req, res) => {
  const jahr = Number(req.params.jahr);
  if (!Number.isFinite(jahr)) return res.status(400).json({ error: "ungültiges Jahr" });
  const rows = await db.alle<{ monat: string; eingang: number; ausgang: number }>(
    `SELECT substr(datum, 6, 2) AS monat,
            COALESCE(SUM(CASE WHEN art = 'eingang' THEN betrag END), 0) AS eingang,
            COALESCE(SUM(CASE WHEN art = 'ausgang' THEN betrag END), 0) AS ausgang
       FROM buchungen WHERE substr(datum, 1, 4) = ?
      GROUP BY monat ORDER BY monat`,
    String(jahr)
  );

  const monate = Array.from({ length: 12 }, (_, i) => {
    const key = String(i + 1).padStart(2, "0");
    const t = rows.find((r) => r.monat === key);
    return { monat: i + 1, eingang: t?.eingang ?? 0, ausgang: t?.ausgang ?? 0 };
  });
  const eingang = monate.reduce((s, m) => s + m.eingang, 0);
  const ausgang = monate.reduce((s, m) => s + m.ausgang, 0);
  const uebertrag = await db.eine<{ jahr: number; eingang: number; ausgang: number; notiz: string | null }>(
    "SELECT * FROM jahres_uebertrag WHERE jahr = ?", jahr
  );

  res.json({ jahr, monate, eingang, ausgang, differenz: eingang - ausgang, uebertrag: uebertrag ?? null });
});

/** Alle Jahre im Überblick — echte Buchungen und Altbestand zusammengeführt. */
router.get("/jahre", async (_req, res) => {
  const echte = await db.alle<{ jahr: number; eingang: number; ausgang: number; buchungen: number }>(
    `SELECT CAST(substr(datum, 1, 4) AS INTEGER) AS jahr,
            COALESCE(SUM(CASE WHEN art = 'eingang' THEN betrag END), 0) AS eingang,
            COALESCE(SUM(CASE WHEN art = 'ausgang' THEN betrag END), 0) AS ausgang,
            COUNT(*) AS buchungen
       FROM buchungen GROUP BY jahr`
  );
  const alte = await db.alle<{ jahr: number; eingang: number; ausgang: number; notiz: string | null }>(
    "SELECT * FROM jahres_uebertrag"
  );

  const map = new Map<number, { jahr: number; eingang: number; ausgang: number; buchungen: number; historisch: boolean }>();
  for (const a of alte) map.set(a.jahr, { jahr: a.jahr, eingang: a.eingang, ausgang: a.ausgang, buchungen: 0, historisch: true });
  for (const e of echte) {
    const v = map.get(e.jahr);
    if (v) { v.eingang += e.eingang; v.ausgang += e.ausgang; v.buchungen = e.buchungen; }
    else map.set(e.jahr, { ...e, historisch: false });
  }
  const jahre = [...map.values()]
    .map((j) => ({ ...j, differenz: j.eingang - j.ausgang }))
    .sort((a, b) => b.jahr - a.jahr);
  res.json(jahre);
});

router.put("/jahre/:jahr", async (req, res) => {
  const jahr = Number(req.params.jahr);
  const b = req.body ?? {};
  await db.schreibe(
    `INSERT INTO jahres_uebertrag (jahr, eingang, ausgang, notiz) VALUES (?, ?, ?, ?)
     ON CONFLICT(jahr) DO UPDATE SET eingang = excluded.eingang, ausgang = excluded.ausgang, notiz = excluded.notiz`,
    jahr, Number(b.eingang) || 0, Number(b.ausgang) || 0, b.notiz || null
  );
  res.json({ ok: true });
});

// --- Schulden -------------------------------------------------------------

router.get("/schulden", async (_req, res) => {
  const rows = await db.alle<{ id: number; gesamt: number; bezahlt: number }>(
    `SELECT s.*,
            COALESCE((SELECT SUM(betrag) FROM schulden_zahlungen z WHERE z.schuld_id = s.id), 0) AS bezahlt
       FROM schulden s ORDER BY s.erledigt, s.person`
  );
  res.json(rows.map((r) => ({ ...r, offen: Math.max(0, r.gesamt - r.bezahlt) })));
});

/**
 * Zieht `schulden.gesamt` auf die Summe der Posten nach. Immer nach jeder
 * Aenderung an `schulden_posten` aufrufen — die Spalte ist die Fassung, aus der
 * Uebersichtskachel, Suche und Terminfaden lesen, und darf nicht davonlaufen.
 */
async function summeNachziehen(schuldId: Wert): Promise<void> {
  await db.schreibe(
    `UPDATE schulden
        SET gesamt = COALESCE((SELECT SUM(betrag) FROM schulden_posten WHERE schuld_id = ?), 0)
      WHERE id = ?`,
    schuldId, schuldId
  );
}

router.post("/schulden", async (req, res) => {
  const b = req.body ?? {};
  const person = String(b.person ?? "").trim();
  if (!person) return res.status(400).json({ error: "Name fehlt" });
  const gesamt = Number(b.gesamt);
  if (!Number.isFinite(gesamt) || gesamt < 0) return res.status(400).json({ error: "ungültiger Betrag" });
  // Der Anfangsbetrag ist selbst schon ein Posten — sonst faengt der Verlauf
  // eines frisch angelegten Eintrags mit einer Luecke an.
  const id = await db.transaktion(async () => {
    const info = await db.schreibe(
      "INSERT INTO schulden (person, gesamt, notiz, created_at) VALUES (?, ?, ?, ?)",
      person, gesamt, b.notiz || null, now()
    );
    if (gesamt > 0) {
      await db.schreibe(
        "INSERT INTO schulden_posten (schuld_id, datum, betrag, notiz) VALUES (?, ?, ?, ?)",
        info.id, String(b.datum || heuteLokal()), gesamt, b.notiz || null
      );
    }
    return info.id;
  });
  res.json({ id });
});

router.put("/schulden/:id", async (req, res) => {
  const b = req.body ?? {};
  const person = String(b.person ?? "").trim();
  if (!person) return res.status(400).json({ error: "Name fehlt" });
  // `gesamt` wird bewusst NICHT uebernommen: die Summe ergibt sich aus den
  // Posten. Wer sie aendern will, aendert einen Posten.
  await db.schreibe(
    "UPDATE schulden SET person=?, notiz=?, erledigt=? WHERE id=?",
    person, b.notiz || null, b.erledigt ? 1 : 0, req.params.id
  );
  res.json({ ok: true });
});

router.delete("/schulden/:id", async (req, res) => {
  // Aussenstand, Leihen und Rueckzahlungen sind eine Einheit: bliebe der Posten
  // nach einem Fehler stehen, staende er ploetzlich wieder in voller Hoehe da.
  await db.transaktion(async () => {
    await db.schreibe("DELETE FROM schulden_zahlungen WHERE schuld_id=?", req.params.id);
    await db.schreibe("DELETE FROM schulden_posten WHERE schuld_id=?", req.params.id);
    await db.schreibe("DELETE FROM schulden WHERE id=?", req.params.id);
  });
  res.json({ ok: true });
});

// --- Posten: die einzelnen Leihen -----------------------------------------

router.get("/schulden/:id/posten", async (req, res) => {
  res.json(
    await db.alle(
      "SELECT * FROM schulden_posten WHERE schuld_id=? ORDER BY datum DESC, id DESC", req.params.id
    )
  );
});

router.post("/schulden/:id/posten", async (req, res) => {
  const b = req.body ?? {};
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag <= 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const id = await db.transaktion(async () => {
    const info = await db.schreibe(
      "INSERT INTO schulden_posten (schuld_id, datum, betrag, notiz) VALUES (?, ?, ?, ?)",
      req.params.id, b.datum || heuteLokal(), betrag, b.notiz || null
    );
    await summeNachziehen(req.params.id);
    return info.id;
  });
  res.json({ id });
});

router.put("/posten/:id", async (req, res) => {
  const b = req.body ?? {};
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag <= 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const treffer = await db.transaktion(async () => {
    const zeile = await db.eine<{ schuld_id: number }>(
      "SELECT schuld_id FROM schulden_posten WHERE id=?", req.params.id
    );
    if (!zeile) return false;
    await db.schreibe(
      "UPDATE schulden_posten SET datum=?, betrag=?, notiz=? WHERE id=?",
      b.datum || heuteLokal(), betrag, b.notiz || null, req.params.id
    );
    await summeNachziehen(zeile.schuld_id);
    return true;
  });
  if (!treffer) return res.status(404).json({ error: "nicht gefunden" });
  res.json({ ok: true });
});

router.delete("/posten/:id", async (req, res) => {
  await db.transaktion(async () => {
    const zeile = await db.eine<{ schuld_id: number }>(
      "SELECT schuld_id FROM schulden_posten WHERE id=?", req.params.id
    );
    if (!zeile) return;
    await db.schreibe("DELETE FROM schulden_posten WHERE id=?", req.params.id);
    await summeNachziehen(zeile.schuld_id);
  });
  res.json({ ok: true });
});

router.get("/schulden/:id/zahlungen", async (req, res) => {
  res.json(
    await db.alle(
      "SELECT * FROM schulden_zahlungen WHERE schuld_id=? ORDER BY datum DESC, id DESC", req.params.id
    )
  );
});

router.post("/schulden/:id/zahlungen", async (req, res) => {
  const b = req.body ?? {};
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag <= 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const info = await db.schreibe(
    "INSERT INTO schulden_zahlungen (schuld_id, datum, betrag, notiz) VALUES (?, ?, ?, ?)",
    req.params.id, b.datum || heuteLokal(), betrag, b.notiz || null
  );
  res.json({ id: info.id });
});

router.put("/zahlungen/:id", async (req, res) => {
  const b = req.body ?? {};
  const betrag = Number(b.betrag);
  if (!Number.isFinite(betrag) || betrag <= 0) return res.status(400).json({ error: "ungültiger Betrag" });
  const info = await db.schreibe(
    "UPDATE schulden_zahlungen SET datum=?, betrag=?, notiz=? WHERE id=?",
    b.datum || heuteLokal(), betrag, b.notiz || null, req.params.id
  );
  if (!info.zeilen) return res.status(404).json({ error: "nicht gefunden" });
  res.json({ ok: true });
});

router.delete("/zahlungen/:id", async (req, res) => {
  await db.schreibe("DELETE FROM schulden_zahlungen WHERE id=?", req.params.id);
  res.json({ ok: true });
});

/**
 * Meldung an den gemeinsamen Terminfaden. Der Haushalt liefert zwei Sorten:
 *
 * - **Kuendigungsfristen** aus den Fixkosten. Gerechnet wird mit derselben
 *   `vertragsInfo()` wie im Fixkosten-Tab, damit nirgends eine zweite Wahrheit
 *   entsteht. Verpasste Fristen kommen mit — sie sind erst recht eine Meldung.
 * - **Zahltage** der wiederkehrenden Einnahmen, ueber `buchungsDatum()`, das
 *   den Tag aufs Monatsende kappt (der 31. im Februar wird zum 28./29.).
 */
async function termine(von: string, bis: string): Promise<Termin[]> {
  const ergebnis: Termin[] = [];

  const posten = await db.alle<VertragFelder & { id: number; name: string }>(
    "SELECT * FROM fixkosten WHERE aktiv = 1"
  );
  for (const p of posten) {
    const info = vertragsInfo(p);
    if (!info) continue;
    if (info.status === "ausgelaufen") continue; // nichts mehr zu tun
    if (info.kuendbarBis < von || info.kuendbarBis > bis) continue;
    ergebnis.push({
      id: `haushalt:frist:${p.id}`,
      datum: info.kuendbarBis,
      titel: `${p.name} kündbar bis`,
      notiz: info.status === "verpasst"
        ? `Frist verpasst · Laufzeit bis ${info.laufzeitBis}`
        : `Laufzeit bis ${info.laufzeitBis}${info.verlaengert ? " (verlängert)" : ""}`,
      art: "frist",
      modul: "haushalt",
      dringend: info.status === "dringend" || info.status === "verpasst",
    });
  }

  const einnahmen = await db.alle<EinnahmeRow>("SELECT * FROM einnahmen WHERE aktiv = 1");
  for (const e of einnahmen) {
    // Jeden Monat im Fenster einzeln pruefen — ein Zeitraum kann zwei
    // Monatswechsel enthalten, wenn jemand weit nach vorne schaut.
    for (const periode of perioden(von.slice(0, 7), bis.slice(0, 7), e.ende)) {
      if (periode < e.start) continue;
      const datum = buchungsDatum(periode, e.tag);
      if (datum < von || datum > bis) continue;
      ergebnis.push({
        id: `haushalt:zahltag:${e.id}:${periode}`,
        datum,
        titel: e.name,
        notiz: e.betrag > 0 ? `+ ${e.betrag.toFixed(2).replace(".", ",")} €` : null,
        art: "zahltag",
        modul: "haushalt",
      });
    }
  }

  return ergebnis;
}

/** Meldung an die globale Suche: Fixkosten, Buchungen, Aussenstaende. */
async function suche(begriff: string, grenze: number): Promise<Treffer[]> {
  const m = `%${begriff}%`;
  const je = Math.max(2, Math.floor(grenze / 3));
  const treffer: Treffer[] = [];

  for (const f of await db.alle<{ id: number; name: string; betrag: number; kategorie: string | null }>(
    "SELECT id, name, betrag, kategorie FROM fixkosten WHERE name LIKE ? OR kategorie LIKE ? OR notiz LIKE ? LIMIT ?",
    m, m, m, je
  )) {
    treffer.push({
      id: `haushalt:fixkost:${f.id}`,
      titel: f.name,
      untertitel: `${f.betrag.toFixed(2).replace(".", ",")} € · ${f.kategorie ?? "ohne Kategorie"}`,
      modul: "haushalt",
      art: "Fixkosten",
    });
  }

  for (const b of await db.alle<{
    id: number; datum: string; art: string; betrag: number; empfaenger: string | null; notiz: string | null;
  }>(
    `SELECT id, datum, art, betrag, empfaenger, notiz FROM buchungen
      WHERE empfaenger LIKE ? OR notiz LIKE ? OR kategorie LIKE ?
      ORDER BY datum DESC LIMIT ?`,
    m, m, m, je
  )) {
    treffer.push({
      id: `haushalt:buchung:${b.id}`,
      titel: b.empfaenger || b.notiz || "Buchung",
      untertitel: `${b.art === "eingang" ? "+" : "−"} ${b.betrag.toFixed(2).replace(".", ",")} €`,
      modul: "haushalt",
      art: "Buchung",
      datum: b.datum,
    });
  }

  for (const a of await db.alle<{ id: number; person: string; gesamt: number }>(
    "SELECT id, person, gesamt FROM schulden WHERE person LIKE ? OR notiz LIKE ? LIMIT ?",
    m, m, je
  )) {
    treffer.push({
      id: `haushalt:aussenstand:${a.id}`,
      titel: a.person,
      untertitel: `${a.gesamt.toFixed(2).replace(".", ",")} € geliehen`,
      modul: "haushalt",
      art: "Außenstand",
    });
  }

  return treffer;
}

/**
 * Meldung ans Profil: die vier Zahlen, wegen derer man das Modul aufmacht.
 *
 * „Übrig im Monat" ist die wichtigste davon und steht sonst hinter zwei
 * Klicks (Haushalt → Fixkosten → Fuss der Tabelle). Sie darf als einzige
 * negativ werden — dann ist sie rot, und das ist keine Dekoration.
 */
async function profil(von: string, bis: string): Promise<ProfilBeitrag> {
  /**
   * Mit Tausenderpunkt und echtem Minuszeichen (U+2212, nicht dem
   * Bindestrich). Bei 24 Pixel Schriftgroesse ist „15918,00" eine Ziffernkette
   * und „15.918,00" eine Zahl.
   */
  const euro = (n: number) =>
    `${n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("de-DE", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} €`;

  const fix = await db.alle<{ betrag: number; intervall: string }>(
    "SELECT betrag, intervall FROM fixkosten WHERE aktiv = 1"
  );
  const fixProMonat = fix.reduce((s, r) => s + monatsAnteil(r.betrag, r.intervall), 0);
  const einnahmen = await einnahmenProMonat();
  const uebrig = einnahmen - fixProMonat;

  const jahr = heuteLokal().slice(0, 4);
  const saldo = (await db.eine<{ ein: number; aus: number; n: number }>(
    `SELECT COALESCE(SUM(CASE WHEN art = 'eingang' THEN betrag END), 0) AS ein,
            COALESCE(SUM(CASE WHEN art = 'ausgang' THEN betrag END), 0) AS aus,
            COUNT(*) AS n
       FROM buchungen WHERE substr(datum, 1, 4) = ?`,
    jahr
  ))!;

  const offen = (await db.eine<{ summe: number; n: number }>(
    `SELECT COALESCE(SUM(MAX(0, s.gesamt - COALESCE(
              (SELECT SUM(betrag) FROM schulden_zahlungen z WHERE z.schuld_id = s.id), 0))), 0) AS summe,
            COUNT(*) AS n
       FROM schulden s WHERE s.erledigt = 0`
  ))!;

  const letzte = await db.alle<{
    id: number; datum: string; art: string; betrag: number;
    empfaenger: string | null; kategorie: string | null; notiz: string | null;
  }>(
    `SELECT id, datum, art, betrag, empfaenger, kategorie, notiz FROM buchungen
      ORDER BY datum DESC, id DESC LIMIT 6`
  );

  const zahlen: ProfilZahl[] = [
    { id: "haushalt:fix", wert: euro(fixProMonat), label: "fest im Monat", hinweis: `${fix.length} Positionen` },
    {
      id: "haushalt:uebrig",
      wert: euro(uebrig),
      label: "übrig im Monat",
      hinweis: `${euro(einnahmen)} rein`,
      ton: uebrig < 0 ? "schlecht" : "gut",
    },
    {
      id: "haushalt:saldo",
      wert: euro(saldo.ein - saldo.aus),
      label: `Saldo ${jahr}`,
      hinweis: `${saldo.n} Buchungen`,
      ton: saldo.ein - saldo.aus < 0 ? "schlecht" : "gut",
    },
  ];
  if (offen.n > 0) {
    zahlen.push({
      id: "haushalt:aussenstaende",
      wert: euro(offen.summe),
      label: "Außenstände",
      hinweis: `bei ${offen.n} ${offen.n === 1 ? "Person" : "Personen"}`,
      ton: "achtung",
    });
  }

  return {
    zahlen,
    tage: await tageZaehlen("buchungen", "datum", von, bis),
    ereignisse: letzte.map((b) => ({
      id: `haushalt:buchung:${b.id}`,
      datum: b.datum,
      titel: b.empfaenger || b.notiz || b.kategorie || "Buchung",
      detail: `${b.art === "eingang" ? "+" : "−"} ${euro(Math.abs(b.betrag))}`,
      art: b.art === "eingang" ? "Eingang" : "Ausgang",
      modul: "haushalt",
    })),
    seit: await fruehestes("buchungen", "datum"),
  };
}

/**
 * Bilder aus dem Haushalt.
 *
 * Das erste ist bewusst ein SPIEGEL an einer Nulllinie und kein Liniendiagramm
 * mit zwei Kurven: Einnahmen und Ausgaben sind keine zwei Messreihen, die man
 * vergleicht, sondern zwei Richtungen desselben Kontos. Gruen nach oben, rot
 * nach unten, und der Abstand zur Nulllinie ist die Antwort.
 */
async function diagramme(von: string, bis: string): Promise<Diagramm[]> {
  const euro = (n: number) =>
    `${n < 0 ? "−" : ""}${Math.abs(n).toLocaleString("de-DE", { maximumFractionDigits: 0 })} €`;

  const out: Diagramm[] = [];

  const ein = await jeMonat("buchungen", "datum", "COALESCE(SUM(betrag),0)", von, bis, "art = 'eingang'");
  const aus = await jeMonat("buchungen", "datum", "COALESCE(SUM(betrag),0)", von, bis, "art = 'ausgang'");
  const summeEin = ein.reduce((s, p) => s + p.y, 0);
  const summeAus = aus.reduce((s, p) => s + p.y, 0);

  if (summeEin > 0 || summeAus > 0) {
    out.push({
      id: "haushalt:kontobewegung",
      titel: "Ein und aus",
      hinweis: "je Monat",
      form: "spiegel",
      einheit: "euro",
      breite: "voll",
      kennzahl: { wert: euro(summeEin - summeAus), label: "Saldo im Zeitraum" },
      reihen: [
        { id: "haushalt:ein", name: "Eingang", farbe: "green", punkte: ein },
        // Nach unten gespiegelt: der Betrag bleibt positiv, die Form traegt
        // das Vorzeichen. Negative Zahlen in den Daten waeren doppelt gemoppelt.
        { id: "haushalt:aus", name: "Ausgang", farbe: "red", punkte: aus },
      ],
    });
  }

  // Fixkosten sind ein Bestand, kein Verlauf — sie aendern sich selten, aber
  // man will wissen, WOHIN sie gehen. Ein Monatsanteil je Kategorie.
  const kat = await db.alle<{ betrag: number; intervall: string; kategorie: string | null }>(
    "SELECT betrag, intervall, kategorie FROM fixkosten WHERE aktiv = 1 AND betrag > 0"
  );
  if (kat.length >= 2) {
    const summen = new Map<string, number>();
    for (const r of kat) {
      const k = r.kategorie || "ohne Kategorie";
      summen.set(k, (summen.get(k) ?? 0) + monatsAnteil(r.betrag, r.intervall));
    }
    const punkte = [...summen.entries()]
      .map(([x, y]) => ({ x, y: Math.round(y * 100) / 100 }))
      .sort((a, b) => b.y - a.y);
    out.push({
      id: "haushalt:fixkosten",
      titel: "Fixkosten je Kategorie",
      hinweis: "Monatsanteil, alle Intervalle umgerechnet",
      form: "balken",
      einheit: "euro",
      breite: "halb",
      kennzahl: {
        wert: euro(punkte.reduce((s, p) => s + p.y, 0)),
        label: "fest im Monat",
      },
      reihen: [{ id: "haushalt:fix", name: "Fixkosten", farbe: "pink", punkte }],
    });
  }

  return out;
}

export const haushaltModule: ServerModule = {
  id: "haushalt",
  title: "Haushalt",
  router,
  einrichten,
  termine,
  suche,
  profil,
  diagramme,
};
