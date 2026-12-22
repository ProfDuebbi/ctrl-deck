/*
 * Uhrzeit, Zahl und Text aus einer Eingabe — fuer die Zeit- und Messmodule.
 *
 * Tage prueft `../eingabe.ts`. Was hier steht, fehlte dort: Ein „abc" als
 * Dauer wurde gespeichert und stand danach als „NaN min" im Protokoll, und
 * eine unlesbare Zahl verschwand still zu „leer".
 */
import { EingabeFehler, istUhrzeit } from "../eingabe.js";

const leer = (wert: unknown) => wert === undefined || wert === null || wert === "";

/**
 * Eine Uhrzeit als HH:MM; leer ist erlaubt und wird zu `null`.
 *
 * `bisher` ist der gespeicherte Wert beim Aendern. Steht dort etwas aus einer
 * frueheren Uebernahme („ca. 22 Uhr"), bleibt es unveraendert gueltig — sonst
 * liesse sich an so einem Eintrag nicht einmal mehr die Bemerkung ergaenzen.
 */
export function uhrzeitOderNull(wert: unknown, feld = "Uhrzeit", bisher: string | null = null): string | null {
  if (leer(wert)) return null;
  if (bisher !== null && wert === bisher) return bisher;
  if (!istUhrzeit(wert)) throw new EingabeFehler(`${feld}: Bitte Stunde und Minute angeben, zum Beispiel 08:30.`);
  return wert;
}

export interface Grenzen {
  von?: number;
  bis?: number;
  /** Nur ganze Zahlen annehmen. */
  ganz?: boolean;
}

/**
 * Eine Zahl; leer ist erlaubt und wird zu `null`.
 *
 * Text wird abgelehnt, auch wenn er wie eine Zahl aussieht: „12.345" heisst
 * hier zwoelftausend, `Number()` macht zwoelf daraus. Die deutsche Schreibweise
 * liest die Oberflaeche (`leseZahl`), hier kommen nur noch echte Zahlen an.
 */
export function zahlOderNull(wert: unknown, feld: string, g: Grenzen = {}): number | null {
  if (leer(wert)) return null;
  if (typeof wert !== "number" || !Number.isFinite(wert))
    throw new EingabeFehler(`${feld}: Das ist keine Zahl.`);
  if (g.ganz && !Number.isInteger(wert)) throw new EingabeFehler(`${feld}: Bitte eine ganze Zahl angeben.`);
  if (g.von !== undefined && wert < g.von) throw new EingabeFehler(`${feld}: Der Wert ist zu klein.`);
  if (g.bis !== undefined && wert > g.bis) throw new EingabeFehler(`${feld}: Der Wert ist zu groß.`);
  return wert;
}

/** Wie `zahlOderNull`, aber leer ist ein Fehler. */
export function zahlPflicht(wert: unknown, feld: string, g: Grenzen = {}): number {
  const zahl = zahlOderNull(wert, feld, g);
  if (zahl === null) throw new EingabeFehler(`${feld}: Bitte eine Zahl angeben.`);
  return zahl;
}

/** Text ohne Rand; leer wird zu `null`. Eine nackte Zahl gilt als Text. */
export function textOderNull(wert: unknown, feld: string): string | null {
  if (leer(wert)) return null;
  if (typeof wert !== "string" && typeof wert !== "number")
    throw new EingabeFehler(`${feld}: Bitte einen Text angeben.`);
  return String(wert).trim() || null;
}

/** Wie `textOderNull`, aber leer ist ein Fehler. */
export function textPflicht(wert: unknown, feld: string): string {
  const text = textOderNull(wert, feld);
  if (text === null) throw new EingabeFehler(`${feld}: Bitte ausfüllen.`);
  return text;
}

/** Einer von mehreren festen Werten; leer wird zur Vorgabe. */
export function einesVon<T extends string>(wert: unknown, erlaubt: readonly T[], vorgabe: T, feld: string): T {
  if (leer(wert)) return vorgabe;
  if (!erlaubt.includes(wert as T)) throw new EingabeFehler(`${feld}: Diese Auswahl gibt es nicht.`);
  return wert as T;
}

/**
 * Traf das Schreiben ueberhaupt eine Zeile?
 *
 * Ohne die Pruefung meldete das Aendern oder Loeschen eines Eintrags, den ein
 * anderes Fenster laengst entfernt hat, „gespeichert".
 */
export function mussTreffen(zeilen: number, satz = "Diesen Eintrag gibt es nicht mehr."): void {
  if (zeilen === 0) throw new EingabeFehler(satz, 404);
}
