/*
 * Gemeinsame Pruefung dessen, was von aussen hereinkommt.
 *
 * Vorher prueften die Module Datumsangaben jedes fuer sich — meist nur auf die
 * Form, manche gar nicht. Ein zweistellig getipptes Jahr landete so als Jahr
 * 0026 in der Datenbank, und der 31. Februar galt als Tag.
 */

/**
 * Eine Eingabe, mit der der Server nichts anfangen kann.
 *
 * Einfach werfen: Die Endstation in `index.ts` macht daraus eine Antwort mit
 * passendem Status und genau diesem Satz. Er wird Menschen gezeigt, also ein
 * ganzer deutscher Satz und keine Interna.
 */
export class EingabeFehler extends Error {
  readonly status: number;
  constructor(satz: string, status = 400) {
    super(satz);
    this.name = "EingabeFehler";
    this.status = status;
  }
}

export const JAHR_VON = 1900;
export const JAHR_BIS = 2100;

/** Ein Tag, den es gibt, als JJJJ-MM-TT, zwischen 1900 und 2100. */
export function istDatum(wert: unknown): wert is string {
  if (typeof wert !== "string") return false;
  const t = /^(\d{4})-(\d{2})-(\d{2})$/.exec(wert);
  if (!t) return false;
  const [j, m, d] = [Number(t[1]), Number(t[2]), Number(t[3])];
  if (j < JAHR_VON || j > JAHR_BIS) return false;
  const tag = new Date(Date.UTC(j, m - 1, d));
  return tag.getUTCMonth() === m - 1 && tag.getUTCDate() === d;
}

/** Eine Uhrzeit als HH:MM. */
export function istUhrzeit(wert: unknown): wert is string {
  return typeof wert === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(wert);
}

const leer = (wert: unknown) => wert === undefined || wert === null || wert === "";

/** Das Datum aus der Eingabe, oder ein verstaendlicher Fehler. */
export function datumPflicht(wert: unknown, feld = "Datum"): string {
  if (leer(wert)) throw new EingabeFehler(`${feld}: Bitte ein Datum angeben.`);
  if (!istDatum(wert)) throw new EingabeFehler(`${feld}: Diesen Tag gibt es nicht. Bitte das Jahr vierstellig angeben.`);
  return wert;
}

/** Wie `datumPflicht`, aber leer ist erlaubt und wird zu `null`. */
export function datumOderNull(wert: unknown, feld = "Datum"): string | null {
  return leer(wert) ? null : datumPflicht(wert, feld);
}

/** Heute in der Zeitzone des Rechners, nicht in UTC (siehe CLAUDE.md). */
export function heuteLokal(jetzt = new Date()): string {
  const zwei = (n: number) => String(n).padStart(2, "0");
  return `${jetzt.getFullYear()}-${zwei(jetzt.getMonth() + 1)}-${zwei(jetzt.getDate())}`;
}
