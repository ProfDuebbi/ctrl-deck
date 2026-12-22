/*
 * Zahlen und Tage, wie Menschen sie hier tippen.
 *
 * Vorher ersetzte jedes Modul selbst das Komma durch einen Punkt. Aus dem
 * Zaehlerstand „12.345" wurde damit 12,345, obwohl die Oberflaeche Staende
 * genau so anzeigt.
 */

/**
 * Liest eine deutsch geschriebene Zahl; `NaN`, wenn es keine ist.
 *
 * - „1.234,56" und „1234,56": Komma trennt die Nachkommastellen.
 * - „1.250" und „1.234.567": Punkte vor genau drei Ziffern sind Tausenderpunkte.
 * - „12.50" und „0.321": Punkt als Komma, weil es kein Tausenderpunkt sein kann.
 */
export function leseZahl(text: string): number {
  const t = text.replace(/[\s\u00a0\u202f€]/g, "").replace(/^[−–]/, "-");
  if (!/^[+-]?[\d.,]*\d[\d.,]*$/.test(t)) return NaN;
  if (/^[+-]?(\d+|[1-9]\d{0,2}(\.\d{3})+)?(,\d*)?$/.test(t))
    return Number(t.replace(/\./g, "").replace(",", "."));
  if (/^[+-]?\d*\.\d+$/.test(t)) return Number(t);
  return NaN;
}

/** Heute in der Zeitzone des Rechners. `toISOString()` liefert nachts den Vortag. */
export function heuteLokal(jetzt = new Date()): string {
  const zwei = (n: number) => String(n).padStart(2, "0");
  return `${jetzt.getFullYear()}-${zwei(jetzt.getMonth() + 1)}-${zwei(jetzt.getDate())}`;
}
