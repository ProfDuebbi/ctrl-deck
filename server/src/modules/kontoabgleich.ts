import type { AuszugZeile } from "./kontoauszug.js";

/*
 * Ordnet die Zeilen eines Kontoauszugs ein: schon importiert, schon von Hand
 * oder aus einer Regel gebucht, oder neu.
 *
 * Reine Funktionen ohne Datenbank. Hier entscheidet sich, ob Geld doppelt im
 * Haushaltsbuch landet oder gar nicht, deshalb soll es pruefbar sein.
 *
 * Zwei Grundsaetze:
 * - Zugeordnet wird immer das beste Paar zuerst, nicht die erste Zeile der
 *   Datei. Sonst nimmt der Baecker vom Mittwoch dem vom Montag die Buchung weg.
 * - Was nicht eindeutig ist (`sicher: false`), wird nur gezeigt und nicht
 *   vorausgewaehlt.
 */

// --- Tage und Monate --------------------------------------------------------

export const p2 = (n: number) => String(n).padStart(2, "0");

/** Date -> YYYY-MM-DD, lokal. */
export const isoLokal = (d: Date) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;

export const alsDate = (iso: string) => {
  const [j, m, t] = iso.split("-").map(Number);
  return new Date(j, m - 1, t);
};

/** Abstand zweier YYYY-MM-DD in ganzen Tagen. */
export const tageZwischen = (a: string, b: string) =>
  Math.abs(Math.round((alsDate(a).getTime() - alsDate(b).getTime()) / 86_400_000));

export const plusTage = (iso: string, n: number) => {
  const d = alsDate(iso);
  d.setDate(d.getDate() + n);
  return isoLokal(d);
};

/** Der Erste des Folgemonats. */
const ersterDanach = (iso: string) => {
  const d = alsDate(iso);
  return isoLokal(new Date(d.getFullYear(), d.getMonth() + 1, 1));
};

/** YYYY-MM um `n` Monate verschoben. */
export function monatPlus(periode: string, n: number): string {
  const [j, m] = periode.split("-").map(Number);
  const d = new Date(j, m - 1 + n, 1);
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
}

/**
 * Konkretes Buchungsdatum einer Periode. Ein Zahltag jenseits des Monatsendes
 * rutscht auf den letzten Tag — sonst faellt der 31. in halben Jahren aus.
 */
export function buchungsDatum(periode: string, tag: number): string {
  const [j, m] = periode.split("-").map(Number);
  const letzter = new Date(j, m, 0).getDate();
  return `${periode}-${p2(Math.min(Math.max(1, tag), letzter))}`;
}

const tagImMonat = (iso: string) => Number(iso.slice(8, 10));

// --- Spielraeume ------------------------------------------------------------

// Monatswechsel: Was im Haushaltsbuch am 1. steht, bucht die Bank oft schon
// ein paar Tage vorher (Zahlungen zum Monatsende, Lastschriften vor dem
// Wochenende). Ab diesem Tag im Monat gilt eine Zahlung als „frueh dran".
const FRUEH_AB_TAG = 24;
// Normaler Abstand zwischen Handbuchung und Bank — und der erweiterte: ueber
// den Monatswechsel und fuer alles, was aus einer Regel gebucht wurde.
const NAH_TAGE = 5;
export const WEIT_TAGE = 10;
// Regeln nennen den erwarteten Betrag, die Bank den wirklichen.
const SPIELRAUM = 0.1;

const cent = (n: number) => Math.round(n * 100);
export const betragNah = (erwartet: number, ist: number) => cent(Math.abs(erwartet - ist)) <= cent(erwartet * SPIELRAUM);

// --- Vergleichen ------------------------------------------------------------

const falteName = (s: string | null | undefined) =>
  (s ?? "").toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z0-9]/g, "");

/** Steht `name` (mind. drei Zeichen) im Empfaenger oder Verwendungszweck? */
export function nameIn(name: string | null, z: { empfaenger: string | null; notiz: string | null }): boolean {
  const n = falteName(name);
  return n.length >= 3 && (falteName(z.empfaenger).includes(n) || falteName(z.notiz).includes(n));
}

const kontoKlein = (k: string | null | undefined) => (k ?? "").trim().toLocaleLowerCase("de");
/** "offen" heisst: Auf einer Seite steht kein Konto, es widerspricht sich also nichts. */
export function kontoLage(a: string | null | undefined, b: string | null | undefined): "gleich" | "offen" | "anders" {
  const [x, y] = [kontoKlein(a), kontoKlein(b)];
  return !x || !y ? "offen" : x === y ? "gleich" : "anders";
}
/** Wie `kontoLage`, aber Bargeld steht auch ohne gewaehltes Konto nie auf einem Auszug. */
const lageImAuszug = (buch: string | null, auszug: string) =>
  !auszug && /^bar(geld)?$/.test(kontoKlein(buch)) ? "anders" : kontoLage(buch, auszug);

/** Passt eine Handbuchung zeitlich zu einer Bankzeile? */
function handNah(hand: string, bank: string): boolean {
  const t = tageZwischen(hand, bank);
  if (t <= NAH_TAGE) return true;
  // Ueber den Monatswechsel: Bank frueh im alten Monat, Hand am Anfang des neuen.
  return t <= WEIT_TAGE && hand > bank && hand.slice(0, 7) !== bank.slice(0, 7) && tagImMonat(hand) <= 3;
}

// --- Eingaben und Ergebnis ----------------------------------------------------

export interface Vorhanden {
  id: number; datum: string; art: string; betrag: number; empfaenger: string | null;
  kategorie: string | null; konto: string | null; import_ref: string | null; bank_datum: string | null;
  /** Name der wiederkehrenden Einnahme bzw. Fixkost, aus der sie entstand. */
  einnahme: string | null; fixkost: string | null;
}
export interface Regel {
  id: number; name: string; betrag: number; tag: number; konto: string | null;
  kategorie: string | null; start: string; ende: string | null;
}
export interface Umfeld {
  /** Konto, zu dem der Auszug gehoert; leer, wenn keins gewaehlt ist. */
  konto: string;
  /** Buchungen rund um den Zeitraum der Datei. */
  vorhanden: Vorhanden[];
  /** Alle uebernommenen Auszugszeilen, egal wie alt. */
  importiert: { id: number; ref: string; art: string; konto: string | null; datum: string; empfaenger: string | null }[];
  regeln: Regel[];
  /** "id|JJJJ-MM" fuer jeden Monat, den eine Regel schon hinter sich hat. */
  belegt: Set<string>;
  fixkosten: { name: string; betrag: number; faellig: string | null }[];
  /** Alle Buchungen mit Empfaenger, aelteste zuerst. */
  verlauf: { empfaenger: string; art: string; datum: string; betrag: number; kategorie: string | null }[];
}

export interface Eingeordnet extends AuszugZeile {
  status: "neu" | "erfasst" | "importiert";
  kategorie: string | null;
  /** Bei „erfasst": die Buchung, die vermutlich dieselbe ist. */
  treffer: { id: number; datum: string; betrag: number; empfaenger: string | null; sicher: boolean } | null;
  /** Haushaltsdatum, wenn die Zahlung zum Folgemonat gehoert, und warum. */
  buchen_am: string | null;
  grund: string | null;
  /** Diese Zahlung ist die wiederkehrende Einnahme des Monats — dann bucht die Regel ihn nicht mehr. */
  einnahme: { id: number; name: string; periode: string; sicher: boolean } | null;
  /** Woran „importiert" erkannt wurde, oder die gleiche Zeile auf einem anderen Konto. */
  bekannt: { datum: string; empfaenger: string | null; konto: string | null } | null;
}

/** Nimmt die Paare in der Reihenfolge ihrer Guete, jede Seite hoechstens einmal. */
function bestePaare<P extends { zeile: number; ziel: string | number; rang: number[] }>(paare: P[]): P[] {
  const zeilen = new Set<number>();
  const ziele = new Set<string | number>();
  const vergleiche = (a: number[], b: number[]) => {
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
    return 0;
  };
  return [...paare].sort((a, b) => vergleiche(a.rang, b.rang)).filter((p) => {
    if (zeilen.has(p.zeile) || ziele.has(p.ziel)) return false;
    zeilen.add(p.zeile);
    ziele.add(p.ziel);
    return true;
  });
}

function gruppiere<T>(liste: T[], schluessel: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const t of liste) {
    const k = schluessel(t);
    const da = m.get(k);
    if (da) da.push(t); else m.set(k, [t]);
  }
  return m;
}

// --- Schritt 1: schon importiert -----------------------------------------------

type Bekannt = NonNullable<Eingeordnet["bekannt"]>;

/**
 * Am Fingerabdruck erkannt oder, wenn die Datei anders aufgebaut ist als beim
 * letzten Mal, an Buchungstag, Betrag und Richtung.
 *
 * Das Konto muss dazu passen: Zwei Konten derselben Bank haben am selben Tag
 * dieselbe Gebuehr mit demselben Text, und das sind zwei Buchungen.
 */
function findeImportierte(zeilen: AuszugZeile[], u: Umfeld) {
  const erkannt = new Map<number, Bekannt>();
  const anderesKonto = new Map<number, Bekannt>();
  const vergeben = new Set<number>();
  const jeRef = gruppiere(u.importiert, (b) => b.ref);

  zeilen.forEach((z, i) => {
    const gleiche = [z.ref, z.refFrueher].flatMap((r) => (r ? jeRef.get(r) ?? [] : [])).filter((b) => b.art === z.art);
    const hier = gleiche.find((b) => kontoLage(b.konto, u.konto) !== "anders");
    if (hier) { erkannt.set(i, hier); vergeben.add(hier.id); }
    else if (gleiche.length) anderesKonto.set(i, gleiche[0]);
  });

  // Steht fast alles, was die Datei in diesen Tagen hat, schon auf einem
  // anderen Konto, dann ist es derselbe Auszug unter anderem Kontonamen. Immer
  // nur dieselbe Gebuehr reicht dafuer nicht: Die faellt auf jedem Konto an.
  const verschiedene = new Set([...anderesKonto.keys()].map((i) => `${zeilen[i].empfaenger}|${cent(zeilen[i].betrag)}`));
  if (verschiedene.size >= 2) {
    const tage = [...anderesKonto.keys()].map((i) => zeilen[i].datum).sort();
    const imZeitraum = zeilen.filter((z) => z.datum >= tage[0] && z.datum <= tage[tage.length - 1]).length;
    if (anderesKonto.size / imZeitraum >= 0.5) {
      for (const [i, b] of anderesKonto) erkannt.set(i, b);
      anderesKonto.clear();
    }
  }

  const schluessel = (art: string, betrag: number, tag: string) => `${art}|${cent(betrag)}|${tag}`;
  const frei = gruppiere(
    u.vorhanden.filter((v) => v.import_ref && !vergeben.has(v.id) && kontoLage(v.konto, u.konto) !== "anders"),
    (v) => schluessel(v.art, v.betrag, v.bank_datum ?? v.datum)
  );
  const paare = zeilen.flatMap((z, i) =>
    erkannt.has(i) ? [] : (frei.get(schluessel(z.art, z.betrag, z.datum)) ?? [])
      .map((v) => ({ zeile: i, ziel: v.id, v, rang: [nameIn(v.empfaenger, z) ? 0 : 1] }))
  );
  for (const p of bestePaare(paare)) erkannt.set(p.zeile, p.v);
  return { erkannt, anderesKonto };
}

// --- Schritt 2: schon gebucht ----------------------------------------------------

/**
 * Buchungen ohne Auszugsbezug, die dieselbe Zahlung sein duerften.
 *
 * Handbuchungen muessen auf den Cent stimmen. Was aus einer Regel kam (Einnahme
 * am Zahltag, Fixkost per „Buchen"), nennt nur den erwarteten Betrag und Tag
 * und hat deshalb mehr Spielraum — aber nur, wenn noch etwas anderes passt.
 */
function findeGebuchte(zeilen: AuszugZeile[], offen: number[], u: Umfeld) {
  const vonHand = u.vorhanden.filter((v) => !v.import_ref && lageImAuszug(v.konto, u.konto) !== "anders");
  const jeBetrag = gruppiere(vonHand, (v) => `${v.art}|${cent(v.betrag)}`);
  const ausRegel = vonHand.filter((v) => v.einnahme || v.fixkost);

  const paare = offen.flatMap((i) => {
    const z = zeilen[i];
    const kandidaten = new Set([...(jeBetrag.get(`${z.art}|${cent(z.betrag)}`) ?? []), ...ausRegel.filter((v) => v.art === z.art)]);
    return [...kandidaten].flatMap((v) => {
      const exakt = cent(v.betrag) === cent(z.betrag);
      const tage = tageZwischen(v.datum, z.datum);
      const name = [v.empfaenger, v.einnahme, v.fixkost].some((n) => nameIn(n, z));
      let sicher: boolean;
      if (exakt && handNah(v.datum, z.datum)) sicher = true;
      else if (!(v.einnahme || v.fixkost) || tage > WEIT_TAGE || !betragNah(v.betrag, z.betrag)) return [];
      else if (name || (v.einnahme && (exakt || kontoLage(v.konto, u.konto) === "gleich"))) sicher = true;
      else if (v.einnahme || exakt) sicher = false;
      else return [];
      return [{ zeile: i, ziel: v.id, v, sicher, rang: [sicher ? 0 : 1, name ? 0 : 1, exakt ? 0 : 1, tage, cent(Math.abs(v.betrag - z.betrag))] }];
    });
  });
  return new Map(bestePaare(paare).map((p) => [p.zeile, p]));
}

// --- Schritt 3: wiederkehrende Einnahmen -------------------------------------------

/** Der Monat der Regel, dessen Zahltag nahe an `datum` liegt. */
export function periodeNahe(r: Pick<Regel, "tag" | "start" | "ende">, datum: string): string | null {
  const hier = datum.slice(0, 7);
  const nah = [hier, monatPlus(hier, 1), monatPlus(hier, -1)]
    .map((p) => ({ p, tage: tageZwischen(buchungsDatum(p, r.tag), datum) }))
    .filter(({ p, tage }) => tage <= WEIT_TAGE && p >= r.start && (!r.ende || p <= r.ende))
    .sort((a, b) => a.tage - b.tage)[0];
  return nah?.p ?? null;
}

/**
 * Welche Bankzeile ist die wiederkehrende Einnahme eines Monats, den die Regel
 * noch nicht gebucht hat? Ohne diese Zuordnung kaeme das Geld am Zahltag ein
 * zweites Mal ins Buch.
 */
function findeEinnahmen(zeilen: AuszugZeile[], offen: number[], u: Umfeld) {
  const paare = offen.filter((i) => zeilen[i].art === "eingang").flatMap((i) => {
    const z = zeilen[i];
    return u.regeln.flatMap((r) => {
      const lage = lageImAuszug(r.konto, u.konto);
      if (r.betrag <= 0 || lage === "anders" || !betragNah(r.betrag, z.betrag)) return [];
      const periode = periodeNahe(r, z.datum);
      if (!periode || u.belegt.has(`${r.id}|${periode}`)) return [];
      const name = nameIn(r.name, z);
      const exakt = cent(r.betrag) === cent(z.betrag);
      const sicher = name || exakt || lage === "gleich";
      return [{
        zeile: i, ziel: `${r.id}|${periode}`, regel: r, periode, sicher, name,
        rang: [sicher ? 0 : 1, name ? 0 : 1, exakt ? 0 : 1, tageZwischen(buchungsDatum(periode, r.tag), z.datum), cent(Math.abs(r.betrag - z.betrag))],
      }];
    });
  });
  const beste = bestePaare(paare);
  const vergeben = new Set(beste.map((p) => p.ziel));
  return new Map(beste.map((p) => {
    // Kaeme genauso gut eine andere Regel infrage, ist es nicht eindeutig.
    const auchAndere = paare.some((q) => q.zeile === p.zeile && !vergeben.has(q.ziel) && q.name === p.name && q.sicher);
    return [p.zeile, { ...p, sicher: p.sicher && !auchAndere }];
  }));
}

// --- Schritt 4: gehoert zum Folgemonat? ----------------------------------------------

/**
 * Empfaenger, die einmal im Monat und dann am Monatsanfang auftauchen. Zwei
 * Einkaeufe am 1. und 3. desselben Monats sind keine Gewohnheit: Es braucht
 * zwei verschiedene Monate mit je einer Buchung.
 */
function amMonatsanfang(verlauf: Umfeld["verlauf"], betrag: number): boolean {
  const monate = [...gruppiere(verlauf, (b) => b.datum.slice(0, 7)).entries()].sort((a, b) => b[0].localeCompare(a[0])).slice(0, 6);
  if (monate.length < 2 || monate.some(([, b]) => b.length > 1)) return false;
  const anfang = monate.filter(([, [b]]) => tagImMonat(b.datum) <= 3).length;
  return anfang / monate.length >= 0.75 && betragNah(monate[0][1][0].betrag, betrag);
}

// --- Alles zusammen -------------------------------------------------------------------

/** Ordnet jede Zeile ein. `vergeben` sind die Buchungen, die ein Gegenstueck haben. */
export function ordneEin(zeilen: AuszugZeile[], u: Umfeld): { zeilen: Eingeordnet[]; vergeben: Set<number> } {
  const { erkannt, anderesKonto } = findeImportierte(zeilen, u);
  const offen = zeilen.flatMap((_, i) => (erkannt.has(i) ? [] : [i]));
  const gebucht = findeGebuchte(zeilen, offen, u);
  // Stammt die gefundene Buchung selbst aus einer Regel, ist deren Monat erledigt.
  const einnahmen = findeEinnahmen(zeilen, offen.filter((i) => !gebucht.get(i)?.v.einnahme), u);

  const jeEmpfaenger = gruppiere(u.verlauf, (b) => `${b.art}|${b.empfaenger.toLowerCase()}`);
  // Kategorie vorschlagen: die zuletzt benutzte fuer denselben Empfaenger.
  const kategorie = new Map(u.verlauf.filter((b) => b.kategorie).map((b) => [b.empfaenger.toLowerCase(), b.kategorie]));

  const folgemonat = (z: AuszugZeile, e: { regel: Regel; periode: string; sicher: boolean } | undefined): string | null => {
    if (tagImMonat(z.datum) < FRUEH_AB_TAG) return null;
    if (e?.sicher && e.regel.tag <= 3 && e.periode > z.datum.slice(0, 7)) return `Einnahme „${e.regel.name}“ kommt zum ${e.regel.tag}.`;
    if (z.art === "ausgang") {
      const f = u.fixkosten.find((f) => {
        const tag = Number.parseInt(f.faellig ?? "", 10);
        return tag >= 1 && tag <= 3 && cent(f.betrag) === cent(z.betrag) && nameIn(f.name, z);
      });
      if (f) return `Fixkosten „${f.name}“ fällig zum ${Number.parseInt(f.faellig ?? "", 10)}.`;
    }
    const bisher = z.empfaenger ? jeEmpfaenger.get(`${z.art}|${z.empfaenger.toLowerCase()}`) : undefined;
    return bisher && amMonatsanfang(bisher, z.betrag) ? `„${z.empfaenger}“ steht bei dir sonst am Monatsanfang` : null;
  };

  const vergeben = new Set<number>();
  return {
    vergeben,
    zeilen: zeilen.map((z, i) => {
      const { refFrueher: _, ...zeile } = z;
      const g = gebucht.get(i);
      const e = einnahmen.get(i);
      if (g?.sicher) vergeben.add(g.v.id);
      const vorschlag = (z.empfaenger && kategorie.get(z.empfaenger.toLowerCase())) || (e?.sicher ? e.regel.kategorie : null);
      const bekannt = erkannt.get(i) ?? anderesKonto.get(i);
      const grund = erkannt.has(i) || g?.sicher ? null : folgemonat(z, e);
      return {
        ...zeile,
        status: erkannt.has(i) ? "importiert" : g ? "erfasst" : "neu",
        kategorie: g?.v.kategorie ?? vorschlag ?? null,
        treffer: g ? { id: g.v.id, datum: g.v.datum, betrag: g.v.betrag, empfaenger: g.v.empfaenger, sicher: g.sicher } : null,
        buchen_am: grund ? ersterDanach(z.datum) : null,
        grund,
        einnahme: e ? { id: e.regel.id, name: e.regel.name, periode: e.periode, sicher: e.sicher } : null,
        bekannt: bekannt ? { datum: bekannt.datum, empfaenger: bekannt.empfaenger, konto: bekannt.konto } : null,
      };
    }),
  };
}
