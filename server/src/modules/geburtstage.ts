import { machRouter } from "../route.js";
import { db } from "../db.js";
import { EingabeFehler } from "../eingabe.js";
import { mussTreffen, textOderNull, textPflicht, zahlOderNull, zahlPflicht } from "./angaben.js";
import type { ProfilBeitrag, ProfilZahl, ServerModule, Termin, Treffer } from "./index.js";

// --- Schema ---------------------------------------------------------------

async function einrichten(): Promise<void> {
  await db.exec(`
    CREATE TABLE IF NOT EXISTS geburtstage (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL,
      tag        INTEGER NOT NULL,   -- 1-31
      monat      INTEGER NOT NULL,   -- 1-12
      jahr       INTEGER,            -- Geburtsjahr, falls bekannt
      verstorben INTEGER,            -- Todesjahr; gesetzt = Gedenktag statt Geburtstag
      notiz      TEXT,
      created_at TEXT NOT NULL
    );
  `);
}

const now = () => new Date().toISOString();

// Frueher stand hier eine einmalige Uebernahme von 31 echten Geburtstagen aus
// dem alten Kalender des Entwicklers. Sie ist entfernt: ausgelieferter Code
// enthaelt keine Namen und Geburtsdaten von Menschen. Bestehende Eintraege
// bleiben davon unberuehrt — sie stehen laengst in der Datenbank.

// --- Helfer ---------------------------------------------------------------

/** Tage bis zum naechsten Vorkommen von tag./monat. — heute = 0. */
function tageBis(tag: number, monat: number, heute = new Date()): number {
  const jetzt = new Date(heute.getFullYear(), heute.getMonth(), heute.getDate());
  let ziel = new Date(jetzt.getFullYear(), monat - 1, tag);
  // Der 29.02. faellt in Nicht-Schaltjahren auf den 01.03. — Date rollt selbst.
  if (ziel < jetzt) ziel = new Date(jetzt.getFullYear() + 1, monat - 1, tag);
  return Math.round((ziel.getTime() - jetzt.getTime()) / 86400000);
}

// --- Router ---------------------------------------------------------------

const router = machRouter();

/** Eine Zeile der Tabelle, soweit sie hier gebraucht wird. */
type Zeile = {
  id: number; name: string; tag: number; monat: number; jahr: number | null; verstorben: number | null;
};

router.get("/", async (_req, res) => {
  const rows = await db.alle<Zeile>("SELECT * FROM geburtstage ORDER BY monat, tag, name");
  const heute = new Date();
  res.json(
    rows.map((r) => {
      const tage = tageBis(r.tag, r.monat, heute);
      // Alter, das die Person an diesem Termin erreicht (bzw. erreicht haette).
      const jahrDesTermins = heute.getFullYear() + (tage === 0 ? 0 : new Date(heute.getFullYear(), r.monat - 1, r.tag) < heute ? 1 : 0);
      return {
        ...r,
        tageBis: tage,
        alter: r.jahr ? jahrDesTermins - r.jahr : null,
      };
    })
  );
});

/** Die naechsten Termine — fuer Kachel und Erinnerung. */
router.get("/naechste", async (req, res) => {
  const tage = Number(req.query.tage) || 30;
  const rows = await db.alle<Zeile>("SELECT * FROM geburtstage");
  const heute = new Date();
  const naechste = rows
    .map((r) => ({ ...r, tageBis: tageBis(r.tag, r.monat, heute) }))
    .filter((r) => r.tageBis <= tage)
    .sort((a, b) => a.tageBis - b.tageBis);
  res.json({ anzahl: rows.length, naechste });
});

/** Laenge der Monate. Der 29.02. gilt, das Jahr ist oft nicht bekannt. */
const TAGE_JE_MONAT = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** Die Felder eines Eintrags, geprueft. */
function liesGeburtstag(b: any) {
  const name = textPflicht(b?.name, "Name");
  const monat = zahlPflicht(b?.monat, "Monat", { von: 1, bis: 12, ganz: true });
  const tag = zahlPflicht(b?.tag, "Tag", { von: 1, bis: 31, ganz: true });
  // Ohne diese Zeile stand der 31. Februar im Kalender und rutschte still auf
  // den 3. Maerz.
  if (tag > TAGE_JE_MONAT[monat - 1]) throw new EingabeFehler("Diesen Tag gibt es in dem Monat nicht.");

  const diesesJahr = new Date().getFullYear();
  const jahreszahl = (wert: unknown, feld: string) => {
    const jahr = zahlOderNull(wert, feld, { ganz: true });
    if (jahr === null) return null;
    if (jahr < 1000) throw new EingabeFehler(`${feld}: Bitte das Jahr vierstellig angeben.`);
    if (jahr > diesesJahr) throw new EingabeFehler(`${feld}: Das Jahr liegt in der Zukunft.`);
    return jahr;
  };
  const jahr = jahreszahl(b?.jahr, "Geburtsjahr");
  const verstorben = jahreszahl(b?.verstorben, "Todesjahr");
  if (jahr !== null && tag === 29 && monat === 2 && new Date(jahr, 1, 29).getMonth() !== 1)
    throw new EingabeFehler(`Im Jahr ${jahr} gab es keinen 29. Februar.`);
  if (jahr !== null && verstorben !== null && verstorben < jahr)
    throw new EingabeFehler("Das Todesjahr liegt vor dem Geburtsjahr.");
  return [name, tag, monat, jahr, verstorben, textOderNull(b?.notiz, "Notiz")];
}

router.post("/", async (req, res) => {
  const info = await db.schreibe(
    "INSERT INTO geburtstage (name, tag, monat, jahr, verstorben, notiz, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    ...liesGeburtstag(req.body), now()
  );
  res.json({ id: info.id });
});

router.put("/:id", async (req, res) => {
  const { zeilen } = await db.schreibe(
    "UPDATE geburtstage SET name=?, tag=?, monat=?, jahr=?, verstorben=?, notiz=? WHERE id=?",
    ...liesGeburtstag(req.body), req.params.id
  );
  mussTreffen(zeilen);
  res.json({ ok: true });
});

router.delete("/:id", async (req, res) => {
  mussTreffen((await db.schreibe("DELETE FROM geburtstage WHERE id=?", req.params.id)).zeilen);
  res.json({ ok: true });
});

/**
 * Meldung an den gemeinsamen Terminfaden.
 *
 * Gerechnet wird ueber das naechste Vorkommen, nicht ueber das Geburtsjahr —
 * ein Geburtstag ist ein jaehrlich wiederkehrender Termin. Gedenktage
 * (verstorben) kommen mit, aber ohne Altersangabe und mit †.
 */
async function termine(von: string, bis: string): Promise<Termin[]> {
  const rows = await db.alle<Zeile>("SELECT * FROM geburtstage");
  const heute = new Date();
  const ergebnis: Termin[] = [];
  for (const r of rows) {
    const tage = tageBis(r.tag, r.monat, heute);
    const datum = new Date(heute.getFullYear(), heute.getMonth(), heute.getDate() + tage);
    const iso = `${datum.getFullYear()}-${String(datum.getMonth() + 1).padStart(2, "0")}-${String(datum.getDate()).padStart(2, "0")}`;
    if (iso < von || iso > bis) continue;
    const alter = r.jahr ? datum.getFullYear() - r.jahr : null;
    ergebnis.push({
      id: `geburtstage:geburtstag:${r.id}`,
      datum: iso,
      titel: r.verstorben ? `${r.name} †` : r.name,
      notiz: r.verstorben
        ? `Gedenktag${r.jahr ? ` · ${r.jahr}–${r.verstorben}` : ""}`
        : alter !== null ? `wird ${alter}` : null,
      art: "geburtstag",
      modul: "geburtstage",
    });
  }
  return ergebnis;
}

/** Meldung an die globale Suche: Namen. */
async function suche(begriff: string, grenze: number): Promise<Treffer[]> {
  const rows = await db.alle<{ id: number; name: string; tag: number; monat: number; verstorben: number | null }>(
    "SELECT id, name, tag, monat, verstorben FROM geburtstage WHERE name LIKE ? ORDER BY name LIMIT ?",
    `%${begriff}%`, grenze
  );
  return rows.map((r) => ({
    id: `geburtstage:person:${r.id}`,
    titel: r.verstorben ? `${r.name} †` : r.name,
    untertitel: `${r.tag}.${r.monat}.`,
    modul: "geburtstage",
    art: r.verstorben ? "Gedenktag" : "Geburtstag",
  }));
}

/**
 * Meldung ans Profil: wie viele Menschen im Kalender stehen, und wer als
 * naechstes dran ist.
 *
 * KEIN Beitrag zum Aktivitaetsraster und kein Verlauf: Ein Geburtstag ist
 * kein Tag, an dem ICH etwas getan habe. Das Raster soll die eigene Spur
 * zeigen, nicht den Kalender fremder Leute.
 */
async function profil(_von: string, _bis: string): Promise<ProfilBeitrag> {
  const rows = await db.alle<{ name: string; tag: number; monat: number; verstorben: number | null }>(
    "SELECT name, tag, monat, verstorben FROM geburtstage"
  );
  if (rows.length === 0) return {};

  const heute = new Date();
  const naechster = rows
    .map((r) => ({ ...r, tage: tageBis(r.tag, r.monat, heute) }))
    .sort((a, b) => a.tage - b.tage)[0];
  const gedenktage = rows.filter((r) => r.verstorben).length;

  const zahlen: ProfilZahl[] = [
    {
      id: "geburtstage:anzahl",
      wert: String(rows.length),
      label: "im Kalender",
      hinweis: gedenktage > 0 ? `davon ${gedenktage} Gedenktage` : null,
    },
    {
      id: "geburtstage:naechster",
      wert: naechster.tage === 0 ? "heute" : `${naechster.tage} ${naechster.tage === 1 ? "Tag" : "Tage"}`,
      label: naechster.verstorben ? "bis zum Gedenktag" : "bis zum nächsten",
      hinweis: naechster.name,
      ton: naechster.tage <= 7 ? "achtung" : "neutral",
    },
  ];
  return { zahlen };
}

export const geburtstageModule: ServerModule = {
  id: "geburtstage",
  title: "Geburtstage",
  router,
  einrichten,
  termine,
  suche,
  profil,
};
