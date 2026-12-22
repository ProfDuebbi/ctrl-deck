import crypto from "node:crypto";

/*
 * Kontoauszuege als CSV lesen.
 *
 * Jede Bank exportiert anders: Commerzbank, Sparkasse, ING, DKB und PayPal
 * benennen ihre Spalten verschieden, manche stellen Kopfzeilen mit Kontodaten
 * davor, manche trennen mit Semikolon, PayPal mit Komma. Statt fuer jede Bank
 * ein eigenes Format zu pflegen, sucht der Leser die Kopfzeile selbst und
 * ordnet die Spalten ueber ihre Namen zu. Was er nicht erkennt, meldet er im
 * Klartext — er raet nicht.
 */

export interface AuszugZeile {
  /** Stabiler Fingerabdruck — dieselbe Zeile ergibt beim zweiten Import denselben Wert. */
  ref: string;
  /** Der Fingerabdruck aus Fassung 0.4.1, wo er anders lautete (Zeilen mit Gebuehr). */
  refFrueher?: string;
  datum: string;            // YYYY-MM-DD
  art: "eingang" | "ausgang";
  betrag: number;           // immer positiv, die Richtung steht in `art`
  empfaenger: string | null;
  notiz: string | null;
}

export interface Auszug {
  trennzeichen: string;
  /** Welche Kopfspalte wofuer genommen wurde — fuer die Anzeige. */
  spalten: { datum: string; betrag: string; empfaenger: string | null; zweck: string | null };
  zeilen: AuszugZeile[];
  /** Zeilen unterhalb der Kopfzeile ohne gueltiges Datum oder ohne Betrag. */
  uebersprungen: number;
  /** Vorgemerkte, abgelehnte oder rueckgaengig gemachte Umsaetze — noch nicht oder nie gebucht. */
  nichtGebucht: number;
  /** Umsaetze in anderer Waehrung — das Haushaltsbuch rechnet in Euro und raet keinen Kurs. */
  fremdwaehrung: { anzahl: number; waehrungen: string[] };
  /** Erster und letzter Buchungstag in der Datei. */
  von: string;
  bis: string;
}

/** Kleinbuchstaben, Umlaute ausgeschrieben, nur Buchstaben — fuer Spaltennamen. */
function falte(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .replace(/[^a-z]/g, "");
}

/**
 * CSV mit Anfuehrungszeichen, verdoppelten "" und Zeilenumbruechen in Feldern.
 *
 * Nicht jede Bank setzt ihre Felder in Anfuehrungszeichen. Dann ist ein
 * einzelnes " im Text (`Monitor 27" schwarz`) nur ein Zollzeichen — als
 * Feldbeginn gelesen, verschluckte es frueher den ganzen Rest der Datei.
 */
function zerlege(text: string, trenner: string): string[][] {
  const out: string[][] = [];
  let zeile: string[] = [];
  let feld = "";
  // "feld": Feld begann mit ". "mitte": ein Paar "…" mitten in einem Feld.
  let inQuote: "" | "feld" | "mitte" = "";

  /** Steht ab `i` nur noch das Feldende (Trenner, Zeilenende, Dateiende)? */
  const feldZuEnde = (i: number) => {
    while (text[i] === " ") i++;
    return i >= text.length || text[i] === trenner || text[i] === "\n" || text[i] === "\r";
  };
  /** Gibt es zum " am Feldanfang ueberhaupt ein schliessendes? */
  let keinesMehr = false;
  const wirdGeschlossen = (i: number) => {
    if (keinesMehr) return false;
    for (let j = text.indexOf('"', i + 1); j >= 0; j = text.indexOf('"', j + 1)) {
      if (text[j + 1] === '"') j++;
      else if (feldZuEnde(j + 1)) return true;
    }
    keinesMehr = true;
    return false;
  };
  /** Das naechste " in derselben Zeile, sonst -1. */
  const naechstes = (i: number) => {
    for (let j = i + 1; j < text.length && text[j] !== "\n" && text[j] !== "\r"; j++) if (text[j] === '"') return j;
    return -1;
  };
  /** Das " bei `i` steht mitten im Text: Kommt das echte Feldende noch in dieser Zeile? */
  const endetSpaeter = (i: number) => {
    for (let j = naechstes(i); j >= 0; j = naechstes(j)) {
      if (text[j - 1] === trenner) return false;
      if (feldZuEnde(j + 1)) return true;
    }
    return false;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuote) {
      if (c === '"') {
        if (text[i + 1] === '"') { feld += '"'; i++; }
        else if (inQuote === "mitte" || feldZuEnde(i + 1) || !endetSpaeter(i)) inQuote = "";
      } else feld += c;
    } else if (c === '"') {
      if (!feld.trim()) { if (wirdGeschlossen(i)) inQuote = "feld"; }
      else if (naechstes(i) >= 0) inQuote = "mitte";
    } else if (c === trenner) { zeile.push(feld); feld = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      zeile.push(feld);
      out.push(zeile);
      zeile = [];
      feld = "";
    } else feld += c;
  }
  if (feld || zeile.length) { zeile.push(feld); out.push(zeile); }
  return out.map((z) => z.map((f) => f.trim()));
}

/** Das Trennzeichen, das in den ersten Zeilen am haeufigsten vorkommt. */
function trennzeichen(text: string): string {
  const probe = text.split(/\r?\n/).slice(0, 40).join("\n");
  let bestes = ";";
  let max = -1;
  for (const t of [";", "\t", ","]) {
    // Inhalt in Anfuehrungszeichen nicht mitzaehlen — "1,50" ist kein Trenner.
    const n = probe.replace(/"[^"]*"/g, "").split(t).length;
    if (n > max) { max = n; bestes = t; }
  }
  return bestes;
}

// Spaltennamen in Vorrang-Reihenfolge, gefaltet. Der erste Treffer gewinnt —
// deshalb steht "buchungstag" vor "valuta"/"wertstellung", die nie gemeint sind.
// Revolut hat zwei Daten: Beginn und Abschluss. Gebucht ist erst der Abschluss.
const DATUM = [
  "buchungstag", "buchungsdatum", "completeddate", "datumdesabschlusses", "abschlussdatum",
  "datum", "date", "bookingdate", "starteddate", "startdatum",
  "buchung", // ING
];
const BETRAG = ["betrag", "betrageur", "betragineur", "umsatz", "umsatzineur", "amount", "brutto", "gross"];
// PayPal rechnet die Gebuehr selbst aus. Was wirklich ankam, steht im Netto.
const NETTO = ["netto", "net"];
const SOLL = ["soll", "sollineur", "lastschrift", "ausgang", "belastung"];
const HABEN = ["haben", "habenineur", "gutschrift", "eingang"];
const EMPFAENGER = [
  "beguenstigterzahlungspflichtiger", "zahlungsempfaengerin", "zahlungspflichtiger",
  "auftraggeberempfaenger", "auftraggeberbeguenstigter", "empfaenger", "beguenstigter",
  "zahlungsempfaenger", "auftraggeber", "name", "payee", "gegenkontoname",
];
// DKB nennt beide Seiten. Bei einem Eingang ist der Empfaenger man selbst,
// gefragt ist dann der Zahler.
const VON = ["zahlungspflichtiger"];
const AN = ["zahlungsempfaengerin", "zahlungsempfaenger"];
// Eigene Spalte fuer die Richtung (aeltere Volksbank-Exporte, DATEV).
const RICHTUNG = ["sollhaben", "sollhabenkennzeichen", "sollhabenkz", "sh", "shkennzeichen"];
const WAEHRUNG = ["waehrung", "currency"];
// Revolut fuehrt die Gebuehr getrennt vom Betrag.
const GEBUEHR = ["fee", "gebuehr", "gebuehren"];
// Status-Spalte (Revolut "State", Sparkasse "Info"). Nur diese Werte heissen:
// nicht oder noch nicht gebucht. Alles andere gilt als gebucht.
const STATUS = ["state", "status", "info"];
const NICHT_GEBUCHT = ["vorgemerkt", "pending", "ausstehend", "reverted", "rueckgaengig", "declined", "abgelehnt", "failed", "fehlgeschlagen", "storniert"];
const ZWECK = ["verwendungszweck", "buchungstext", "beschreibung", "description", "betreff", "text", "vorgang"];

// Diese Namen gelten nur ganz: "buchung" steckt auch in "Buchungstext".
const NUR_GANZ = new Set(["buchung", "netto", "net", "gross", "sh"]);

function finde(kopf: string[], namen: string[], schonVergeben: Set<number>, nurGanz = false): number {
  const gefaltet = kopf.map(falte);
  for (const n of namen) {
    const i = gefaltet.findIndex((k, idx) => k === n && !schonVergeben.has(idx));
    if (i >= 0) return i;
  }
  if (nurGanz) return -1;
  // Zweiter Durchgang: "Betrag (EUR)" o. ae. — Name steckt am Anfang.
  for (const n of namen) {
    if (NUR_GANZ.has(n)) continue;
    const i = gefaltet.findIndex((k, idx) => k.startsWith(n) && !schonVergeben.has(idx));
    if (i >= 0) return i;
  }
  return -1;
}

/** "01.10.2026", "01.10.26", "2026-10-01", "01/10/2026" -> "2026-10-01". */
function datum(s: string): string | null {
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return gueltig(+m[1], +m[2], +m[3]);
  m = /^(\d{1,2})[./](\d{1,2})[./](\d{2,4})(?:[ ,T].*)?$/.exec(s);
  if (!m) return null;
  const jahr = m[3].length === 2 ? 2000 + +m[3] : +m[3];
  return gueltig(jahr, +m[2], +m[1]);
}

function gueltig(j: number, m: number, t: number): string | null {
  const d = new Date(j, m - 1, t);
  if (d.getFullYear() !== j || d.getMonth() !== m - 1 || d.getDate() !== t) return null;
  const p = (n: number) => String(n).padStart(2, "0");
  return `${j}-${p(m)}-${p(t)}`;
}

/**
 * "-1.234,56", "1234,56-", "1,234.56", "+12,50 EUR", "12,50 S" -> Zahl mit Vorzeichen.
 * Das zuletzt stehende Satzzeichen ist das Dezimaltrennzeichen; steht nur ein
 * Punkt mit genau drei Ziffern dahinter, ist er ein Tausenderpunkt.
 */
export function betrag(s: string): number {
  let t = s.replace(/\s|€|eur/gi, "").replace(/[−–]/g, "-");
  if (!t) return NaN;
  let vorzeichen = 1;
  // Soll und Haben hinter dem Betrag.
  if (/^[\d.,]+s$/i.test(t)) { vorzeichen = -1; t = t.slice(0, -1); }
  else if (/^[\d.,]+h$/i.test(t)) t = t.slice(0, -1);
  if (/-$/.test(t)) { vorzeichen = -1; t = t.slice(0, -1); }
  if (/^-/.test(t)) { vorzeichen = -vorzeichen; t = t.slice(1); }
  t = t.replace(/^\+/, "");
  const komma = t.lastIndexOf(",");
  const punkt = t.lastIndexOf(".");
  if (komma > punkt) t = t.replace(/\./g, "").replace(",", ".");
  else if (punkt > komma && komma >= 0) t = t.replace(/,/g, "");
  else if (punkt >= 0 && /^[1-9]\d{0,2}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "");
  if (!/^\d+(\.\d+)?$/.test(t)) return NaN;
  return vorzeichen * Number(t);
}

// Woran ein Buchungstext hinter dem Namen weitergeht — dort wird abgeschnitten,
// wenn die Bank keine eigene Empfaengerspalte liefert (Commerzbank).
const NACH_DEM_NAMEN =
  /\s(End-to-End|Mandatsref|Mandat|Glaeubiger|Gläubiger|Kundenreferenz|Kartenzahlung|Dat\.u\.Zeit|IBAN|BIC|Kd-?Nr|Kundennr|Rechnung|Ref\.|SEPA|\d{6,})/i;

function nameAusText(text: string): string | null {
  const vorn = text.split(NACH_DEM_NAMEN)[0].trim();
  if (!vorn) return null;
  if (vorn.length <= 40) return vorn;
  const kurz = vorn.slice(0, 40);
  return kurz.slice(0, kurz.lastIndexOf(" ") > 15 ? kurz.lastIndexOf(" ") : 40).trim();
}

/** "S", "Soll", "H", "Haben" -> Vorzeichen, sonst null. */
function richtung(s: string): 1 | -1 | null {
  const t = falte(s);
  if (t === "s" || t === "soll") return -1;
  if (t === "h" || t === "haben") return 1;
  return null;
}

/**
 * Sucht die Kopfzeile: die erste mit einer Datums- und einer Betragsspalte.
 * Davor stehen bei manchen Banken Kontonummer, Zeitraum und Saldo.
 *
 * Ganze Spaltennamen haben Vorrang. Sonst gewinnt bei der ING schon die erste
 * Zeile, „Umsatzanzeige;Datei erstellt am: …" — die faengt auch so an.
 */
function findeKopf(zeilen: string[][]): number {
  const leer = new Set<number>();
  for (const nurGanz of [true, false]) {
    for (let i = 0; i < Math.min(zeilen.length, 40); i++) {
      const da = (namen: string[]) => finde(zeilen[i], namen, leer, nurGanz) >= 0;
      if (da(DATUM) && (da(BETRAG) || (da(SOLL) && da(HABEN)))) return i;
    }
  }
  return -1;
}

/** Liest einen Auszug. Wirft mit einer lesbaren Meldung, wenn er nichts erkennt. */
export function leseAuszug(text: string): Auszug {
  const sauber = text.replace(/^\uFEFF/, "");
  const trenner = trennzeichen(sauber);
  const zeilen = zerlege(sauber, trenner);

  const kopfIdx = findeKopf(zeilen);
  if (kopfIdx < 0)
    throw new Error("Keine Kopfzeile mit Datum und Betrag gefunden. Ist das ein Umsatz-Export als CSV?");

  const kopf = zeilen[kopfIdx];
  const inhalt = zeilen.slice(kopfIdx + 1).filter((z) => z.some((f) => f));
  const vergeben = new Set<number>();
  const nimm = (namen: string[]) => {
    const i = finde(kopf, namen, vergeben);
    if (i >= 0) vergeben.add(i);
    return i;
  };
  const iDatum = nimm(DATUM);
  let iBetrag = nimm(BETRAG);
  // Deutsche Bank: "Betrag" ist nur bei Fremdbetraegen gefuellt, gebucht wird
  // in "Soll" und "Haben".
  if (iBetrag >= 0 && inhalt.every((z) => !z[iBetrag]) &&
      finde(kopf, SOLL, vergeben, true) >= 0 && finde(kopf, HABEN, vergeben, true) >= 0) iBetrag = -1;
  const iSoll = iBetrag < 0 ? nimm(SOLL) : -1;
  const iHaben = iBetrag < 0 ? nimm(HABEN) : -1;
  const iEmpf = nimm(EMPFAENGER);
  const iZweck = nimm(ZWECK);
  const iGebuehr = iBetrag >= 0 ? nimm(GEBUEHR) : -1;
  const iStatus = nimm(STATUS);
  const iNetto = iBetrag >= 0 ? nimm(NETTO) : -1;
  const iVon = finde(kopf, VON, new Set(), true);
  const iAn = finde(kopf, AN, new Set(), true);

  // Die Richtungsspalte heisst bei manchen Banken gar nicht: dann verraet sie
  // sich dadurch, dass ueberall S oder H steht.
  let iRichtung = iBetrag >= 0 ? nimm(RICHTUNG) : -1;
  if (iBetrag >= 0 && iRichtung < 0 && inhalt.length > 0)
    iRichtung = kopf.findIndex((k, i) => !falte(k) && !vergeben.has(i) && inhalt.every((z) => /^[SH]$/i.test(z[i] ?? "")));

  // ING hat zwei Waehrungsspalten, die erste gehoert zum Saldo. Gemeint ist
  // die naechste rechts vom Betrag, sonst die erste ueberhaupt.
  const waehrungsSpalten = kopf.flatMap((k, i) => (WAEHRUNG.some((n) => falte(k).startsWith(n)) ? [i] : []));
  // Steht der Euro schon im Spaltennamen, meint die Waehrung den Betrag im Ausland.
  const inEuro = /€|\beur/i.test(kopf[iBetrag >= 0 ? iBetrag : iSoll] ?? "");
  const iWaehrung = inEuro ? -1 : waehrungsSpalten.find((i) => i > Math.max(iBetrag, iSoll, iHaben)) ?? waehrungsSpalten[0] ?? -1;

  const out: AuszugZeile[] = [];
  const zaehler = () => {
    const gesehen = new Map<string, number>();
    return (schluessel: string) => {
      const n = (gesehen.get(schluessel) ?? 0) + 1;
      gesehen.set(schluessel, n);
      return crypto.createHash("sha1").update(`${schluessel}|${n}`).digest("hex").slice(0, 24);
    };
  };
  const fingerabdruck = zaehler();
  const fingerabdruckFrueher = zaehler();
  const fremd = new Map<string, number>();
  let uebersprungen = 0;
  let nichtGebucht = 0;

  for (const z of inhalt) {
    const feld = (i: number) => (i >= 0 ? z[i] ?? "" : "");
    const st = falte(feld(iStatus));
    if (st && NICHT_GEBUCHT.some((w) => st.includes(w))) { nichtGebucht++; continue; }
    const w = feld(iWaehrung).toUpperCase();
    if (/^([A-Z]{3}|[$£¥])$/.test(w) && w !== "EUR") { fremd.set(w, (fremd.get(w) ?? 0) + 1); continue; }

    const d = datum(feld(iDatum));
    let wert: number;
    // Woraus der Fingerabdruck entsteht. Eingefroren: Aendert sich hier etwas,
    // erkennt der naechste Import nichts mehr wieder und legt alles doppelt an.
    let wertRef: number;
    let brutto = 0;
    if (iBetrag >= 0) {
      brutto = betrag(feld(iBetrag));
      const gebuehr = Math.abs(betrag(feld(iGebuehr)) || 0);
      wertRef = brutto - gebuehr;
      const netto = betrag(feld(iNetto));
      wert = Number.isFinite(netto) ? netto : wertRef;
      if (iRichtung >= 0) wert = Math.abs(wert) * (richtung(feld(iRichtung)) ?? NaN);
    } else {
      // Getrennte Spalten: Soll ist ausgehend, egal ob die Bank es mit Minus schreibt.
      const soll = Math.abs(betrag(feld(iSoll)) || 0);
      const haben = Math.abs(betrag(feld(iHaben)) || 0);
      wert = wertRef = haben - soll;
    }
    const cent = Math.round(Math.abs(wert) * 100);
    if (!d || !Number.isFinite(wert) || cent === 0) { uebersprungen++; continue; }

    const zweck = feld(iZweck).replace(/\s+/g, " ");
    const empfRef = feld(iEmpf) ? feld(iEmpf).replace(/\s+/g, " ") : nameAusText(zweck);
    const gegenueber = iVon >= 0 && iAn >= 0 ? feld(wert > 0 ? iVon : iAn).replace(/\s+/g, " ") : "";
    const empf = gegenueber || empfRef;

    // Zwei gleiche Kaffees am selben Tag sind zwei Buchungen. Deshalb zaehlt
    // das wievielte Vorkommen mit — so bleiben beide unterscheidbar und beim
    // erneuten Import trotzdem wiedererkennbar.
    const schluessel = (v: number) =>
      [d, Math.sign(v), Math.round(Math.abs(v) * 100), (empfRef ?? "").toLowerCase(), zweck.toLowerCase()].join("|");

    const refFrueher = iBetrag >= 0 ? fingerabdruckFrueher(schluessel(brutto)) : "";

    out.push({
      ref: fingerabdruck(schluessel(wertRef)),
      ...(iBetrag >= 0 && brutto !== wertRef ? { refFrueher } : {}),
      datum: d,
      art: wert > 0 ? "eingang" : "ausgang",
      betrag: cent / 100,
      empfaenger: empf ? empf.slice(0, 80) : null,
      notiz: zweck ? zweck.slice(0, 300) : null,
    });
  }

  const waehrungen = [...fremd.keys()].sort();
  const fremdZahl = [...fremd.values()].reduce((s, n) => s + n, 0);
  if (out.length === 0)
    throw new Error(
      fremdZahl > 0
        ? `Alle Umsätze stehen in ${waehrungen.join(", ")}. Das Haushaltsbuch rechnet in Euro und kann sie nicht übernehmen.`
        : "Die Kopfzeile wurde erkannt, aber darunter stehen keine lesbaren Umsätze."
    );
  const tage = out.map((z) => z.datum).sort();

  return {
    trennzeichen: trenner === "\t" ? "Tab" : trenner,
    spalten: {
      datum: kopf[iDatum],
      betrag: iBetrag >= 0 ? kopf[iNetto >= 0 ? iNetto : iBetrag] : `${kopf[iSoll] ?? "?"} / ${kopf[iHaben] ?? "?"}`,
      empfaenger: iEmpf >= 0 ? kopf[iEmpf] : null,
      zweck: iZweck >= 0 ? kopf[iZweck] : null,
    },
    zeilen: out,
    uebersprungen,
    nichtGebucht,
    fremdwaehrung: { anzahl: fremdZahl, waehrungen },
    von: tage[0],
    bis: tage[tage.length - 1],
  };
}
