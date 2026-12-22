import { machRouter } from "../route.js";
import { db, getSetting, setSetting, type Wert } from "../db.js";
import { datumOderNull, datumPflicht, EingabeFehler, heuteLokal, istDatum } from "../eingabe.js";
import { leseAuszug } from "./kontoauszug.js";
import {
  alsDate, betragNah, buchungsDatum, isoLokal, kontoLage, monatPlus, nameIn, ordneEin, p2, plusTage, WEIT_TAGE,
  type Eingeordnet, type Regel, type Umfeld, type Vorhanden,
} from "./kontoabgleich.js";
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

  -- Ein Eintrag je erledigtem Monat. Verhindert Doppelbuchungen und markiert
  -- im Buchungsblatt, welche Zeile automatisch entstanden ist. Ohne buchung_id
  -- war die Einnahme in dem Monat pausiert: Er wird nie nachgebucht.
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
  // Beim Import ausdruecklich verneint: Diese Zahlung ist NICHT die
  // wiederkehrende Einnahme des Monats. Der Lauf darf sie dann nicht dafuer halten.
  if (!buchSpalten.has("ohne_regel")) await db.exec("ALTER TABLE buchungen ADD COLUMN ohne_regel INTEGER NOT NULL DEFAULT 0");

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

// --- Eingaben -------------------------------------------------------------

/** Auf Cent gerundet. Das `+ 0` macht aus -0 eine 0, sonst steht „-0,00 €" da. */
const aufCent = (n: number) => Math.round(n * 100) / 100 + 0;

const GELD_MAX = 100_000_000;

/** Ein Geldbetrag aus der Eingabe, auf Cent gerundet. */
function geld(wert: unknown, nullErlaubt = false): number {
  const n = typeof wert === "number" ? wert
    : typeof wert === "string" && /^\d+(\.\d+)?$/.test(wert.trim()) ? Number(wert) : NaN;
  const betrag = aufCent(n);
  if (!Number.isFinite(betrag) || betrag < 0 || (betrag === 0 && !nullErlaubt))
    throw new EingabeFehler(nullErlaubt ? "Der Betrag muss eine Zahl sein und darf nicht negativ sein." : "Bitte einen Betrag größer als 0 angeben.");
  if (betrag > GELD_MAX) throw new EingabeFehler("Dieser Betrag ist zu groß.");
  return betrag;
}

/** Freitext oder null. */
const text = (wert: unknown): string | null =>
  typeof wert === "string" && wert.trim() ? wert.trim() : typeof wert === "number" ? String(wert) : null;

const istMonat = (wert: unknown): wert is string => typeof wert === "string" && istDatum(`${wert}-01`);

/** Ein Monat als JJJJ-MM; leer ist erlaubt. */
function monatOderNull(wert: unknown, feld: string): string | null {
  if (wert === undefined || wert === null || wert === "") return null;
  if (!istMonat(wert)) throw new EingabeFehler(`${feld}: Diesen Monat gibt es nicht. Bitte das Jahr vierstellig angeben.`);
  return wert;
}

/** Ob etwas laeuft oder pausiert. Nicht mitgeschickt heisst: bleibt, wie es war. */
const aktivAus = (wert: unknown, bisher = 1) => (wert === undefined || wert === null ? bisher : wert === false || wert === 0 ? 0 : 1);

const nichtGefunden = (was: string) => new EingabeFehler(`${was} gibt es nicht mehr.`, 404);

/** Monatsanteil einer Position — Vergleichbarkeit ueber alle Intervalle. */
const PRO_MONAT: Record<string, number> = {
  monatlich: 1,
  quartal: 1 / 3,
  halbjahr: 1 / 6,
  jaehrlich: 1 / 12,
};
const monatsAnteil = (betrag: number, intervall: string) =>
  betrag * (PRO_MONAT[intervall] ?? 1);

/** Unbekanntes zaehlte sonst still als monatlich. */
function intervallAus(wert: unknown): string {
  const i = String(wert ?? "monatlich");
  if (!Object.hasOwn(PRO_MONAT, i)) throw new EingabeFehler("Dieses Intervall kenne ich nicht.");
  return i;
}

// --- Wiederkehrende Einnahmen ---------------------------------------------

/** Aktueller Monat als YYYY-MM in lokaler Zeit. */
const periodeHeute = () => heuteLokal().slice(0, 7);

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
        // „Jetzt buchen" holt den laufenden Monat auch zurueck, wenn seine
        // Buchung geloescht wurde. Von selbst kommt sie nicht wieder.
        if (vorziehen && periode === bis) await leerenLaufLoesen(e.id, periode);
        const schon = await db.eine(
          "SELECT 1 FROM einnahmen_laeufe WHERE einnahme_id = ? AND periode = ?", e.id, periode
        );
        if (schon) return false;
        // Zwischen dem Lesen oben und hier kann jemand pausiert oder geloescht haben.
        if (!(await db.eine("SELECT 1 FROM einnahmen WHERE id = ? AND aktiv = 1", e.id))) return false;

        const da = await schonGebucht(e, periode, faellig);
        if (da) {
          await db.schreibe(
            "INSERT INTO einnahmen_laeufe (einnahme_id, periode, buchung_id, datum) VALUES (?, ?, ?, ?)",
            e.id, periode, da.id, da.datum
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
 * Steht die Einnahme dieses Monats schon im Buch? Dann diese Buchung nehmen,
 * statt eine zweite anzulegen.
 *
 * - Von Hand: der Name der Einnahme als Empfaenger, im selben Monat, hoechstens
 *   10 % daneben. Der Name allein reicht nicht, ein haeufiger Name steht auch
 *   an ganz anderen Eingaengen.
 * - Aus dem Kontoauszug: Da steht als Empfaenger der Absender der Bank und der
 *   Name eher im Verwendungszweck, und gebucht wird auch mal im Vormonat.
 *   Ganz ohne Namen („ACME GmbH" gegen „Gehalt") nur, wenn Konto und Betrag
 *   genau stimmen und keine zweite Zahlung infrage kommt.
 */
async function schonGebucht(e: EinnahmeRow, periode: string, faellig: string): Promise<{ id: number; datum: string } | null> {
  const vonHand = await db.eine<{ id: number; datum: string }>(
    `SELECT b.id, b.datum FROM buchungen b
      WHERE b.art = 'eingang' AND b.ohne_regel = 0 AND substr(b.datum, 1, 7) = ?
        AND LOWER(TRIM(b.empfaenger)) = LOWER(TRIM(?))
        AND ABS(b.betrag - ?) <= ? * 0.1
        AND NOT EXISTS (SELECT 1 FROM einnahmen_laeufe l WHERE l.buchung_id = b.id)
      ORDER BY ABS(b.betrag - ?), b.id LIMIT 1`,
    periode, e.name, e.betrag, e.betrag, e.betrag
  );
  if (vonHand) return vonHand;

  const importiert = await db.alle<{ id: number; datum: string; betrag: number; empfaenger: string | null; notiz: string | null; konto: string | null }>(
    `SELECT b.id, b.datum, b.betrag, b.empfaenger, b.notiz, b.konto FROM buchungen b
      WHERE b.art = 'eingang' AND b.ohne_regel = 0 AND b.import_ref IS NOT NULL
        AND COALESCE(b.bank_datum, b.datum) BETWEEN ? AND ?
        AND NOT EXISTS (SELECT 1 FROM einnahmen_laeufe l WHERE l.buchung_id = b.id)
      ORDER BY ABS(b.betrag - ?), b.id`,
    plusTage(faellig, -WEIT_TAGE), plusTage(faellig, WEIT_TAGE), e.betrag
  );
  const nah = importiert.filter((b) => betragNah(e.betrag, b.betrag) && kontoLage(e.konto, b.konto) !== "anders");
  const amNamen = nah.find((b) => nameIn(e.name, b));
  if (amNamen) return amNamen;
  const genau = nah.filter((b) => aufCent(b.betrag) === aufCent(e.betrag) && kontoLage(e.konto, b.konto) === "gleich");
  return genau.length === 1 ? genau[0] : null;
}

/** Nimmt einen Monatseintrag zurueck, hinter dem keine Buchung (mehr) steht. */
async function leerenLaufLoesen(id: number, periode: string): Promise<void> {
  await db.schreibe(
    `DELETE FROM einnahmen_laeufe WHERE einnahme_id = ? AND periode = ?
        AND (buchung_id IS NULL OR NOT EXISTS (SELECT 1 FROM buchungen b WHERE b.id = einnahmen_laeufe.buchung_id))`,
    id, periode
  );
}

/**
 * Eine Einnahme laeuft nach einer Pause weiter: Alle Monate davor, die noch
 * offen sind, gelten als erledigt. Dauerhaft vermerkt statt nur uebergangen —
 * sonst holte der naechste Lauf sie nach, und im Buch stuende Geld, das es
 * nie gab.
 */
async function pauseVermerken(id: number, start: string, ende: string | null): Promise<void> {
  for (const periode of perioden(start, monatPlus(periodeHeute(), -1), ende)) {
    if (await db.eine("SELECT 1 FROM einnahmen_laeufe WHERE einnahme_id = ? AND periode = ?", id, periode)) continue;
    await db.schreibe(
      "INSERT INTO einnahmen_laeufe (einnahme_id, periode, buchung_id, datum) VALUES (?, ?, NULL, ?)",
      id, periode, `${periode}-01`
    );
  }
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

/** Summe der wiederkehrenden Einnahmen, die in diesem Monat laufen — nicht der beendeten oder kuenftigen. */
async function einnahmenProMonat(): Promise<number> {
  const monat = periodeHeute();
  const r = await db.eine<{ s: number }>(
    `SELECT COALESCE(SUM(betrag), 0) s FROM einnahmen
      WHERE aktiv = 1 AND start <= ? AND (ende IS NULL OR ende = '' OR ende >= ?)`,
    monat, monat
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
    // Immer vom eingetragenen Ende aus: Schrittweise weitergezaehlt wuerde aus
    // dem 31. nach dem ersten kurzen Monat fuer immer ein 30. oder 28.
    // Obergrenze, damit ein uraltes Datum keine Endlosschleife baut.
    for (let i = 1; i <= 1200 && kuendbarBis < heute; i++) {
      laufzeitBis = plusMonate(f.vertrag_ende, verlaengerung * i);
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
  const ende = datumOderNull(b.vertrag_ende, "Laufzeitende");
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
  // selbst verbunden: wer sie im Buchungsblatt loescht oder in einen anderen
  // Monat verschiebt, sieht hier wieder „offen".
  const gebucht = await db.alle<{ fixkost_id: number; datum: string; betrag: number }>(
    `SELECT f.fixkost_id, b.datum, b.betrag
       FROM fixkosten_buchungen f JOIN buchungen b ON b.id = f.buchung_id
      WHERE substr(b.datum, 1, 7) = ? ORDER BY b.datum DESC`,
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
  if (!f) throw nichtGefunden("Diese Fixkost");
  const b = req.body ?? {};
  const betrag = geld(b.betrag ?? f.betrag);
  const datum = datumOderNull(b.datum) ?? heuteLokal();
  const id = await db.transaktion(async () => {
    const info = await db.schreibe(
      `INSERT INTO buchungen (datum, art, betrag, kategorie, empfaenger, konto, notiz, created_at)
       VALUES (?, 'ausgang', ?, ?, ?, ?, ?, ?)`,
      datum, betrag, f.kategorie || null, f.name, f.konto || null, text(b.notiz), now()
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
  if (!name) throw new EingabeFehler("Bitte einen Namen angeben.");
  const betrag = geld(b.betrag, true);
  const v = vertragAusBody(b);
  const info = await db.schreibe(
    `INSERT INTO fixkosten (name, betrag, intervall, faellig, konto, kategorie, aktiv, notiz,
                            vertrag_ende, frist_wert, frist_einheit, verlaengerung, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    name, betrag, intervallAus(b.intervall), text(b.faellig),
    text(b.konto), text(b.kategorie), aktivAus(b.aktiv), text(b.notiz),
    v.ende, v.wert, v.einheit, v.verlaengerung, now()
  );
  res.json({ id: info.id });
});

router.put("/fixkosten/:id", async (req, res) => {
  const b = req.body ?? {};
  const name = String(b.name ?? "").trim();
  if (!name) throw new EingabeFehler("Bitte einen Namen angeben.");
  const betrag = geld(b.betrag, true);
  const v = vertragAusBody(b);
  const vorher = await db.eine<{ aktiv: number }>("SELECT aktiv FROM fixkosten WHERE id=?", req.params.id);
  if (!vorher) throw nichtGefunden("Diese Fixkost");
  await db.schreibe(
    `UPDATE fixkosten SET name=?, betrag=?, intervall=?, faellig=?, konto=?, kategorie=?, aktiv=?, notiz=?,
                          vertrag_ende=?, frist_wert=?, frist_einheit=?, verlaengerung=?
      WHERE id=?`,
    name, betrag, intervallAus(b.intervall), text(b.faellig),
    text(b.konto), text(b.kategorie), aktivAus(b.aktiv, vorher.aktiv), text(b.notiz),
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
    uebrigProMonat: aufCent(einnahmen - proMonat),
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

  const schulden = await offeneAussenstaende();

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
    uebrigProMonat: aufCent(einnahmen - fixProMonat),
    monat: { ein: aufCent(saldo.ein), aus: aufCent(saldo.aus), uebertrag, saldo: aufCent(uebertrag + saldo.ein - saldo.aus) },
    schuldenOffen: schulden.summe,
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
      // Ueber die Buchung verbunden: Pausenmonate und Geloeschtes sind nicht gebucht.
      zuletzt:
        (await db.eine<{ periode: string; datum: string }>(
          `SELECT l.periode, b.datum FROM einnahmen_laeufe l JOIN buchungen b ON b.id = l.buchung_id
            WHERE l.einnahme_id = ? ORDER BY l.periode DESC LIMIT 1`,
          e.id
        )) ?? null,
    });
  }
  res.json(out);
});

/** Gemeinsame Pruefung fuer POST und PUT. `bisher` ist der Stand von `aktiv` vor der Aenderung. */
function einnahmeAusBody(b: Record<string, unknown>, bisher = 1) {
  const name = text(b.name);
  if (!name) throw new EingabeFehler("Bitte einen Namen angeben.");
  const start = monatOderNull(b.start, "Start") ?? periodeHeute();
  const ende = monatOderNull(b.ende, "Ende");
  if (ende && ende < start) throw new EingabeFehler("Das Ende darf nicht vor dem Start liegen.");
  return {
    name, start, ende,
    betrag: geld(b.betrag, true),
    tag: Math.min(31, Math.max(1, Math.round(Number(b.tag)) || 1)),
    kategorie: text(b.kategorie), konto: text(b.konto), notiz: text(b.notiz),
    aktiv: aktivAus(b.aktiv, bisher),
  };
}

router.post("/einnahmen", async (req, res) => {
  const v = einnahmeAusBody(req.body ?? {});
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
  const id = Number(req.params.id);
  await db.transaktion(async () => {
    const vorher = await db.eine<EinnahmeRow>("SELECT * FROM einnahmen WHERE id=?", id);
    if (!vorher) throw nichtGefunden("Diese Einnahme");
    const v = einnahmeAusBody(req.body ?? {}, vorher.aktiv);
    await db.schreibe(
      `UPDATE einnahmen SET name=?, betrag=?, tag=?, kategorie=?, konto=?, notiz=?, start=?, ende=?, aktiv=?
        WHERE id=?`,
      v.name, v.betrag, v.tag, v.kategorie, v.konto, v.notiz, v.start, v.ende, v.aktiv, id
    );
    // Im selben Zug, damit kein Lauf dazwischen die Pausenmonate bucht.
    if (!vorher.aktiv && v.aktiv) await pauseVermerken(id, vorher.start < v.start ? vorher.start : v.start, v.ende);
  });
  const gebucht = await einnahmenAusfuehren({ nurId: id });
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

/** Ein Tag, den es gibt, zwischen 1900 und 2100 — dieselbe Grenze wie `istDatum`. */
const ECHTES_DATUM = `datum GLOB '[12][0-9][0-9][0-9]-[01][0-9]-[0-3][0-9]'
  AND datum BETWEEN '1900-01-01' AND '2100-12-31' AND COALESCE(date(datum), '') = datum`;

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

/**
 * Buchungen, deren Datum es nicht gibt oder das nicht gemeint sein kann. Frueher
 * wurde aus einem zweistellig getippten Jahr das Jahr 0026. Solche Zeilen
 * stehen in keinem Monatsblatt — hier sind sie zu finden und zu berichtigen.
 */
router.get("/buchungen/unstimmig", async (_req, res) => {
  res.json(await db.alle(`SELECT * FROM buchungen WHERE NOT (${ECHTES_DATUM}) ORDER BY id DESC`));
});

function buchungAusBody(b: Record<string, unknown>) {
  return {
    datum: datumPflicht(b.datum),
    art: b.art === "eingang" ? "eingang" : "ausgang",
    betrag: geld(b.betrag),
    kategorie: text(b.kategorie), empfaenger: text(b.empfaenger), konto: text(b.konto), notiz: text(b.notiz),
  };
}

router.post("/buchungen", async (req, res) => {
  const b = buchungAusBody(req.body ?? {});
  const info = await db.schreibe(
    `INSERT INTO buchungen (datum, art, betrag, kategorie, empfaenger, konto, notiz, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    b.datum, b.art, b.betrag, b.kategorie, b.empfaenger, b.konto, b.notiz, now()
  );
  res.json({ id: info.id });
});

router.put("/buchungen/:id", async (req, res) => {
  const b = buchungAusBody(req.body ?? {});
  const info = await db.schreibe(
    `UPDATE buchungen SET datum=?, art=?, betrag=?, kategorie=?, empfaenger=?, konto=?, notiz=? WHERE id=?`,
    b.datum, b.art, b.betrag, b.kategorie, b.empfaenger, b.konto, b.notiz, req.params.id
  );
  if (!info.zeilen) throw nichtGefunden("Diese Buchung");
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
  if (istMonat(gesetzt)) return gesetzt;
  // Eine Buchung im Jahr 0026 ist ein Tippfehler und kein Anfang.
  const erste = await db.eine<{ d: string | null }>(`SELECT MIN(datum) d FROM buchungen WHERE ${ECHTES_DATUM}`);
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
  return aufCent(r.s);
}

router.get("/uebertrag", async (req, res) => {
  const monat = istMonat(req.query.monat) ? req.query.monat : periodeHeute();
  res.json({
    monat,
    ab: await uebertragAb(),
    eingestellt: (await getSetting(UEBERTRAG_AB)) != null,
    betrag: await uebertragVor(monat),
  });
});

router.put("/uebertrag", async (req, res) => {
  const ab = monatOderNull(req.body?.ab, "Startmonat");
  if (ab) await setSetting(UEBERTRAG_AB, ab);
  else await db.schreibe("DELETE FROM settings WHERE key = ?", UEBERTRAG_AB);
  res.json({ ok: true, ab: await uebertragAb() });
});

// --- Kontoauszug importieren -------------------------------------------------

/** Die Einnahme, deren Monat diese Zahlung erledigt — so, wie sie in der Vorschau stehen blieb. */
type Zuordnung = { id: number; periode: string } | null;

type ImportZeile = {
  ref: string; datum: string; art: "eingang" | "ausgang"; betrag: number;
  empfaenger: string | null; notiz: string | null; kategorie?: string | null;
  /** Haushaltsdatum, wenn es vom Buchungstag der Bank abweicht (Monatswechsel). */
  buchen_am?: string | null;
  einnahme?: Zuordnung;
  /** Vorgeschlagen, aber abgewaehlt: Das ist nicht die wiederkehrende Einnahme. */
  ohne_regel?: boolean;
  /** Galt als schon importiert und wurde trotzdem angehakt. */
  trotzdem?: boolean;
};

/** Alles, woran `ordneEin` die Zeilen misst. */
async function umfeldFuer(konto: string, von: string, bis: string): Promise<Umfeld> {
  const vorhanden = await db.alle<Vorhanden>(
    `SELECT b.id, b.datum, b.art, b.betrag, b.empfaenger, b.kategorie, b.konto, b.import_ref, b.bank_datum,
            (SELECT e.name FROM einnahmen_laeufe l JOIN einnahmen e ON e.id = l.einnahme_id
              WHERE l.buchung_id = b.id LIMIT 1) AS einnahme,
            (SELECT f.name FROM fixkosten_buchungen fb JOIN fixkosten f ON f.id = fb.fixkost_id
              WHERE fb.buchung_id = b.id LIMIT 1) AS fixkost
       FROM buchungen b WHERE b.datum BETWEEN ? AND ?`,
    plusTage(von, -(WEIT_TAGE + 1)), plusTage(bis, WEIT_TAGE + 1)
  );
  // Ein Monat ist erledigt, wenn seine Buchung noch da ist oder er in eine
  // Pause fiel. Wurde die Buchung geloescht, darf der Auszug sie ersetzen.
  const belegt = await db.alle<{ einnahme_id: number; periode: string }>(
    `SELECT l.einnahme_id, l.periode FROM einnahmen_laeufe l
      WHERE l.buchung_id IS NULL OR EXISTS (SELECT 1 FROM buchungen b WHERE b.id = l.buchung_id)`
  );
  return {
    konto,
    vorhanden,
    importiert: await db.alle(
      "SELECT id, import_ref AS ref, art, konto, datum, empfaenger FROM buchungen WHERE import_ref IS NOT NULL"
    ),
    regeln: await db.alle<Regel>("SELECT id, name, betrag, tag, konto, kategorie, start, ende FROM einnahmen WHERE aktiv = 1"),
    belegt: new Set(belegt.map((l) => `${l.einnahme_id}|${l.periode}`)),
    fixkosten: await db.alle("SELECT name, betrag, faellig FROM fixkosten WHERE aktiv = 1"),
    verlauf: await db.alle(
      "SELECT empfaenger, art, datum, betrag, kategorie FROM buchungen WHERE empfaenger IS NOT NULL ORDER BY datum, id"
    ),
  };
}

/**
 * Liest den Auszug und sortiert jede Zeile ein. Schreibt nichts.
 *
 * - `importiert`: schon uebernommen — am Fingerabdruck erkannt oder, wenn die
 *   Datei anders aussieht als beim letzten Mal, an Buchungstag + Betrag, beides
 *   nur auf demselben Konto.
 * - `erfasst`: vermutlich schon gebucht (gleiche Richtung, gleicher Betrag, nahe
 *   beieinander). Wiederkehrende Einnahmen und gebuchte Fixkosten duerfen bis
 *   zu 10 % und zehn Tage danebenliegen.
 * - `neu`: fehlt im Haushaltsbuch. Gehoert sie erkennbar zum Folgemonat, steht
 *   in `buchen_am` der 1. des Folgemonats und in `grund` warum.
 *
 * Die Regeln dazu stehen in `kontoabgleich.ts`.
 *
 * Mit `von`/`bis` zaehlt nur dieser Ausschnitt; der Rest der Datei hilft
 * trotzdem beim Abgleich (die Zahlung vom 30.10. fuer den 01.11.).
 * `nurImBuch` sind Handbuchungen im Ausschnitt, die im Auszug fehlen — sie
 * sind entweder doppelt, falsch oder liefen ueber ein anderes Konto.
 */
router.post("/import/vorschau", async (req, res) => {
  const inhalt = String(req.body?.text ?? "");
  if (!inhalt.trim()) throw new EingabeFehler("Die Datei ist leer.");
  let auszug;
  try { auszug = leseAuszug(inhalt); }
  catch (e) { throw new EingabeFehler((e as Error).message); }

  let von = istDatum(req.body?.von) ? req.body.von : auszug.von;
  let bis = istDatum(req.body?.bis) ? req.body.bis : auszug.bis;
  if (von > bis) [von, bis] = [bis, von];
  const konto = text(req.body?.konto) ?? "";

  const umfeld = await umfeldFuer(konto, auszug.von < von ? auszug.von : von, auszug.bis > bis ? auszug.bis : bis);
  const { zeilen: alle, vergeben } = ordneEin(auszug.zeilen, umfeld);

  // Im Ausschnitt ist, was die Bank in [von, bis] gebucht hat — und was ins
  // Haushaltsbuch dieses Zeitraums gehoert, obwohl die Bank es frueher gebucht
  // hat (Zahlung vom 30.10. fuer November).
  const drin = (d: string | null | undefined) => !!d && d >= von && d <= bis;
  const zeilen = alle.filter((z: Eingeordnet) => drin(z.datum) || drin(z.buchen_am) || drin(z.treffer?.datum));

  // Handbuchungen im Ausschnitt ohne Gegenstueck im Auszug. Bargeld & Co.
  // stehen nie auf dem Kontoauszug — deshalb nur das gewaehlte Konto (und
  // Buchungen ohne Konto). Ohne gewaehltes Konto wird diese Liste nicht gebildet.
  const nurImBuch = !konto ? [] : umfeld.vorhanden
    .filter((v) => !v.import_ref && !vergeben.has(v.id) && drin(v.datum) && kontoLage(v.konto, konto) !== "anders")
    .sort((a, b) => a.datum.localeCompare(b.datum) || a.id - b.id)
    .map((v) => ({
      id: v.id, datum: v.datum, art: v.art, betrag: v.betrag, empfaenger: v.empfaenger, konto: v.konto,
      // Am Rand der Datei kann das Gegenstueck einfach ausserhalb liegen.
      rand: v.datum <= plusTage(auszug.von, WEIT_TAGE) ? ("anfang" as const)
        : v.datum >= plusTage(auszug.bis, -5) ? ("ende" as const) : null,
    }));

  res.json({
    trennzeichen: auszug.trennzeichen,
    spalten: auszug.spalten,
    uebersprungen: auszug.uebersprungen,
    nichtGebucht: auszug.nichtGebucht,
    fremdwaehrung: auszug.fremdwaehrung,
    datei: { von: auszug.von, bis: auszug.bis, zeilen: auszug.zeilen.length },
    von, bis,
    zeilen,
    nurImBuch,
  });
});

/** Haelt fest, dass diese Buchung den Monat einer wiederkehrenden Einnahme erledigt. */
async function einnahmeErledigen(z: Zuordnung | undefined, buchungId: number, datum: string): Promise<number> {
  if (!z || !istMonat(z.periode)) return 0;
  const id = Number(z.id);
  if (!(await db.eine("SELECT 1 FROM einnahmen WHERE id = ?", id))) return 0;
  await leerenLaufLoesen(id, z.periode);
  if (await db.eine("SELECT 1 FROM einnahmen_laeufe WHERE einnahme_id = ? AND periode = ?", id, z.periode)) return 0;
  await db.schreibe(
    "INSERT INTO einnahmen_laeufe (einnahme_id, periode, buchung_id, datum) VALUES (?, ?, ?, ?)",
    id, z.periode, buchungId, datum
  );
  return 1;
}

/**
 * Uebernimmt die gewaehlten Zeilen. `zuordnen` markiert schon gebuchte
 * Zahlungen mit dem Fingerabdruck ihrer Auszugszeile — dann gelten sie beim
 * naechsten Import desselben Zeitraums als erledigt statt erneut als Treffer.
 * `loeschen` entfernt Handbuchungen, die er in der Vorschau ausdruecklich als
 * falsch markiert hat — nur solche ohne Auszugsbezug.
 */
router.post("/import", async (req, res) => {
  const b = req.body ?? {};
  const konto = text(b.konto);
  const zeilen: ImportZeile[] = Array.isArray(b.zeilen) ? b.zeilen : [];
  const zuordnen: { buchung_id: number; ref: string; bank_datum?: string; betrag?: number; einnahme?: Zuordnung; ohne_regel?: boolean }[] =
    Array.isArray(b.zuordnen) ? b.zuordnen : [];
  const loeschen: number[] = Array.isArray(b.loeschen)
    ? b.loeschen.map(Number).filter((n: number) => Number.isInteger(n))
    : [];

  const ergebnis = await db.transaktion(async () => {
    let angelegt = 0, doppelt = 0, zugeordnet = 0, geloescht = 0, verschoben = 0, einnahmen = 0;
    for (const z of zeilen) {
      const ref = text(z.ref);
      if (!ref) continue;
      const betrag = geld(z.betrag);
      const bankTag = datumPflicht(z.datum);
      const am = datumOderNull(z.buchen_am) ?? bankTag;
      const art = z.art === "eingang" ? "eingang" : "ausgang";
      if (!z.trotzdem) {
        const gleiche = await db.alle<{ art: string; konto: string | null }>("SELECT art, konto FROM buchungen WHERE import_ref = ?", ref);
        if (gleiche.some((g) => g.art === art && kontoLage(g.konto, konto) !== "anders")) { doppelt++; continue; }
      }
      if (am !== bankTag) verschoben++;
      const info = await db.schreibe(
        `INSERT INTO buchungen (datum, art, betrag, kategorie, empfaenger, konto, notiz, created_at, import_ref, bank_datum, ohne_regel)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        am, art, betrag, text(z.kategorie), text(z.empfaenger), konto, text(z.notiz), now(), ref, bankTag, z.ohne_regel ? 1 : 0
      );
      angelegt++;
      if (art === "eingang") einnahmen += await einnahmeErledigen(z.einnahme, info.id, am);
    }
    for (const t of zuordnen) {
      const ref = text(t.ref);
      const da = await db.eine<{ id: number; datum: string; art: string; betrag: number; regel: number }>(
        `SELECT id, datum, art, betrag,
                EXISTS (SELECT 1 FROM einnahmen_laeufe l WHERE l.buchung_id = buchungen.id)
                  OR EXISTS (SELECT 1 FROM fixkosten_buchungen f WHERE f.buchung_id = buchungen.id) AS regel
           FROM buchungen WHERE id = ? AND import_ref IS NULL`,
        Number(t.buchung_id)
      );
      if (!ref || !da) continue;
      // Die Regel kannte nur den erwarteten Betrag. Es gilt, was die Bank gebucht hat.
      const wirklich = t.betrag == null ? da.betrag : geld(t.betrag);
      await db.schreibe(
        "UPDATE buchungen SET import_ref = ?, bank_datum = ?, betrag = ?, ohne_regel = ? WHERE id = ?",
        ref, datumOderNull(t.bank_datum), da.regel && betragNah(da.betrag, wirklich) ? wirklich : da.betrag, t.ohne_regel ? 1 : 0, da.id
      );
      zugeordnet++;
      if (da.art === "eingang") einnahmen += await einnahmeErledigen(t.einnahme, da.id, da.datum);
    }
    for (const id of loeschen) {
      const r = await db.schreibe("DELETE FROM buchungen WHERE id = ? AND import_ref IS NULL", id);
      if (r.zeilen) await db.schreibe("DELETE FROM fixkosten_buchungen WHERE buchung_id = ?", id);
      geloescht += r.zeilen;
    }
    return { angelegt, doppelt, zugeordnet, geloescht, verschoben, einnahmen };
  });
  res.json(ergebnis);
});

// --- Jahresbericht --------------------------------------------------------

/** Monatszeilen eines Jahres plus Jahressumme. */
router.get("/jahr/:jahr", async (req, res) => {
  const jahr = Number(req.params.jahr);
  if (!Number.isInteger(jahr) || jahr < 0 || jahr > 9999) throw new EingabeFehler("Dieses Jahr gibt es nicht.");
  const rows = await db.alle<{ monat: string; eingang: number; ausgang: number }>(
    `SELECT substr(datum, 6, 2) AS monat,
            COALESCE(SUM(CASE WHEN art = 'eingang' THEN betrag END), 0) AS eingang,
            COALESCE(SUM(CASE WHEN art = 'ausgang' THEN betrag END), 0) AS ausgang
       FROM buchungen WHERE substr(datum, 1, 4) = ?
      GROUP BY monat ORDER BY monat`,
    String(jahr).padStart(4, "0")
  );

  const monate = Array.from({ length: 12 }, (_, i) => {
    const key = String(i + 1).padStart(2, "0");
    const t = rows.find((r) => r.monat === key);
    return { monat: i + 1, eingang: aufCent(t?.eingang ?? 0), ausgang: aufCent(t?.ausgang ?? 0) };
  });
  const uebertrag = await db.eine<{ jahr: number; eingang: number; ausgang: number; notiz: string | null }>(
    "SELECT * FROM jahres_uebertrag WHERE jahr = ?", jahr
  );
  // Der Altbestand gehoert zur Jahressumme, genau wie in der Uebersicht aller
  // Jahre — sonst nennen zwei Tabellen auf einer Seite zwei Summen.
  const eingang = aufCent(monate.reduce((s, m) => s + m.eingang, uebertrag?.eingang ?? 0));
  const ausgang = aufCent(monate.reduce((s, m) => s + m.ausgang, uebertrag?.ausgang ?? 0));

  res.json({ jahr, monate, eingang, ausgang, differenz: aufCent(eingang - ausgang), uebertrag: uebertrag ?? null });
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
    .map((j) => ({ ...j, eingang: aufCent(j.eingang), ausgang: aufCent(j.ausgang), differenz: aufCent(j.eingang - j.ausgang) }))
    .sort((a, b) => b.jahr - a.jahr);
  res.json(jahre);
});

router.put("/jahre/:jahr", async (req, res) => {
  const jahr = Number(req.params.jahr);
  if (!Number.isInteger(jahr) || !istMonat(`${jahr}-01`)) throw new EingabeFehler("Bitte das Jahr vierstellig angeben.");
  const b = req.body ?? {};
  await db.schreibe(
    `INSERT INTO jahres_uebertrag (jahr, eingang, ausgang, notiz) VALUES (?, ?, ?, ?)
     ON CONFLICT(jahr) DO UPDATE SET eingang = excluded.eingang, ausgang = excluded.ausgang, notiz = excluded.notiz`,
    jahr, geld(b.eingang ?? 0, true), geld(b.ausgang ?? 0, true), text(b.notiz)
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
  res.json(rows.map((r) => ({
    ...r, gesamt: aufCent(r.gesamt), bezahlt: aufCent(r.bezahlt), offen: aufCent(Math.max(0, r.gesamt - r.bezahlt)),
  })));
});

/** Wie viel steht aus, und bei wie vielen? Wer alles zurueckgezahlt hat, zaehlt nicht mehr mit. */
async function offeneAussenstaende(): Promise<{ summe: number; anzahl: number }> {
  const offen = (await db.alle<{ gesamt: number; bezahlt: number }>(
    `SELECT s.gesamt, COALESCE((SELECT SUM(betrag) FROM schulden_zahlungen z WHERE z.schuld_id = s.id), 0) AS bezahlt
       FROM schulden s WHERE s.erledigt = 0`
  )).map((r) => aufCent(r.gesamt - r.bezahlt)).filter((n) => n > 0);
  return { summe: aufCent(offen.reduce((s, n) => s + n, 0)), anzahl: offen.length };
}

/** Eine Zahlung ohne ihren Aussenstand waere nirgends zu sehen. */
async function schuldPflicht(id: Wert): Promise<void> {
  if (!(await db.eine("SELECT 1 FROM schulden WHERE id=?", id))) throw nichtGefunden("Diesen Eintrag");
}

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
  if (!person) throw new EingabeFehler("Bitte einen Namen angeben.");
  const gesamt = geld(b.gesamt, true);
  const datum = datumOderNull(b.datum) ?? heuteLokal();
  // Der Anfangsbetrag ist selbst schon ein Posten — sonst faengt der Verlauf
  // eines frisch angelegten Eintrags mit einer Luecke an.
  const id = await db.transaktion(async () => {
    const info = await db.schreibe(
      "INSERT INTO schulden (person, gesamt, notiz, created_at) VALUES (?, ?, ?, ?)",
      person, gesamt, text(b.notiz), now()
    );
    if (gesamt > 0) {
      await db.schreibe(
        "INSERT INTO schulden_posten (schuld_id, datum, betrag, notiz) VALUES (?, ?, ?, ?)",
        info.id, datum, gesamt, text(b.notiz)
      );
    }
    return info.id;
  });
  res.json({ id });
});

router.put("/schulden/:id", async (req, res) => {
  const b = req.body ?? {};
  const person = String(b.person ?? "").trim();
  if (!person) throw new EingabeFehler("Bitte einen Namen angeben.");
  // `gesamt` wird bewusst NICHT uebernommen: die Summe ergibt sich aus den
  // Posten. Wer sie aendern will, aendert einen Posten.
  const info = await db.schreibe(
    "UPDATE schulden SET person=?, notiz=?, erledigt=? WHERE id=?",
    person, text(b.notiz), b.erledigt ? 1 : 0, req.params.id
  );
  if (!info.zeilen) throw nichtGefunden("Diesen Eintrag");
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
  const betrag = geld(b.betrag);
  const datum = datumOderNull(b.datum) ?? heuteLokal();
  const id = await db.transaktion(async () => {
    await schuldPflicht(req.params.id);
    const info = await db.schreibe(
      "INSERT INTO schulden_posten (schuld_id, datum, betrag, notiz) VALUES (?, ?, ?, ?)",
      req.params.id, datum, betrag, text(b.notiz)
    );
    await summeNachziehen(req.params.id);
    return info.id;
  });
  res.json({ id });
});

router.put("/posten/:id", async (req, res) => {
  const b = req.body ?? {};
  const betrag = geld(b.betrag);
  const datum = datumOderNull(b.datum) ?? heuteLokal();
  const treffer = await db.transaktion(async () => {
    const zeile = await db.eine<{ schuld_id: number }>(
      "SELECT schuld_id FROM schulden_posten WHERE id=?", req.params.id
    );
    if (!zeile) return false;
    await db.schreibe(
      "UPDATE schulden_posten SET datum=?, betrag=?, notiz=? WHERE id=?",
      datum, betrag, text(b.notiz), req.params.id
    );
    await summeNachziehen(zeile.schuld_id);
    return true;
  });
  if (!treffer) throw nichtGefunden("Diesen Eintrag");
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
  const betrag = geld(b.betrag);
  const datum = datumOderNull(b.datum) ?? heuteLokal();
  const id = await db.transaktion(async () => {
    await schuldPflicht(req.params.id);
    const info = await db.schreibe(
      "INSERT INTO schulden_zahlungen (schuld_id, datum, betrag, notiz) VALUES (?, ?, ?, ?)",
      req.params.id, datum, betrag, text(b.notiz)
    );
    return info.id;
  });
  res.json({ id });
});

router.put("/zahlungen/:id", async (req, res) => {
  const b = req.body ?? {};
  const betrag = geld(b.betrag);
  const datum = datumOderNull(b.datum) ?? heuteLokal();
  const info = await db.schreibe(
    "UPDATE schulden_zahlungen SET datum=?, betrag=?, notiz=? WHERE id=?",
    datum, betrag, text(b.notiz), req.params.id
  );
  if (!info.zeilen) throw nichtGefunden("Diesen Eintrag");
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
    if (info.kuendbarBis > bis) continue;
    // Eine verpasste Frist bleibt stehen, solange der Vertrag noch laeuft:
    // Danach fragt niemand mehr, vorher laesst sich vielleicht noch etwas retten.
    if (info.kuendbarBis < von && info.status !== "verpasst") continue;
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
  const uebrig = aufCent(einnahmen - fixProMonat);

  const jahr = heuteLokal().slice(0, 4);
  const jahresSaldo = (await db.eine<{ ein: number; aus: number; n: number }>(
    `SELECT COALESCE(SUM(CASE WHEN art = 'eingang' THEN betrag END), 0) AS ein,
            COALESCE(SUM(CASE WHEN art = 'ausgang' THEN betrag END), 0) AS aus,
            COUNT(*) AS n
       FROM buchungen WHERE substr(datum, 1, 4) = ?`,
    jahr
  ))!;

  const saldo = aufCent(jahresSaldo.ein - jahresSaldo.aus);

  const offen = await offeneAussenstaende();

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
      wert: euro(saldo),
      label: `Saldo ${jahr}`,
      hinweis: `${jahresSaldo.n} Buchungen`,
      ton: saldo < 0 ? "schlecht" : "gut",
    },
  ];
  if (offen.anzahl > 0) {
    zahlen.push({
      id: "haushalt:aussenstaende",
      wert: euro(offen.summe),
      label: "Außenstände",
      hinweis: `bei ${offen.anzahl} ${offen.anzahl === 1 ? "Person" : "Personen"}`,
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
