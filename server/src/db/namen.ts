/*
 * Was der Name einer Sicherung sagt.
 *
 * Sortiert und aufgeraeumt wird nach dem Zeitstempel im NAMEN, nirgends nach
 * dem Datum der Datei: Unter Windows uebernimmt eine Kopie das Datum ihrer
 * Quelle, auf dem zweiten Laufwerk traegt sie das des Kopierens. Und nie nach
 * dem ganzen Namen: Dann stuende jede `pre-restore_` vor jeder `ctrl-deck_` und
 * diese vor jeder `auto_`, egal wie alt.
 */

const EIGENER_NAME = /^(ctrl-deck|auto|pre-restore)_(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})\.(db|json)$/;
const EIGENER_REST = /^(ctrl-deck|auto|pre-restore)_\d{4}-\d{2}-\d{2}T[\d-]+\.(db|json|dateien)\.teil$/;

/** Von CTRL·DECK vergeben? Nur solche Dateien werden je von selbst geloescht. */
export const istEigene = (name: string) => EIGENER_NAME.test(name);

/** Bruchstueck eines eigenen, abgebrochenen Laufs. Fremde `.teil`-Dateien gehen uns nichts an. */
export const istEigenerRest = (name: string) => EIGENER_REST.test(name);

/** Der Stand, den der Name nennt, als ISO-Zeit; `null` bei fremden Namen. */
export function zeitAusName(name: string): string | null {
  const t = EIGENER_NAME.exec(name);
  return t ? `${t[2]}T${t[3]}:${t[4]}:${t[5]}.000Z` : null;
}

/** Zeitstempel fuer einen neuen Namen (UTC, damit die Zeitumstellung nichts vertauscht). */
export const stempel = (zeit: Date) => zeit.toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** Die eigenen Sicherungen aus `namen`, neueste zuerst. */
export function neuesteZuerst(namen: string[]): string[] {
  return namen.filter(istEigene).sort((a, b) =>
    zeitAusName(b)!.localeCompare(zeitAusName(a)!) || b.localeCompare(a));
}

/**
 * Welche Sicherungen ueber `behalten` hinausgehen. `eben` ist nie dabei: Geht
 * die Uhr falsch, waere sonst die gerade erstellte die aelteste.
 */
export function ueberzaehlige(namen: string[], behalten: number, eben?: string): string[] {
  return neuesteZuerst(namen).slice(behalten).filter((n) => n !== eben);
}
