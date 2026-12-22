/**
 * Bewegung, die etwas erklaert (Regel 5 in theme.css).
 *
 * Die View-Transitions-API laesst den Browser selbst herausfinden, was sich
 * von wo nach wo bewegt hat: Man sagt ihm, WAS sich aendert, nicht WIE es
 * aussehen soll. Dadurch gibt es hier keine Rechnerei mit Koordinaten und
 * keine Animation, die bei zwoelf Karten anders laeuft als bei drei.
 *
 * Kennt der Browser sie nicht, passiert die Aenderung sofort — dann fehlt die
 * Erklaerung, aber nie die Funktion.
 */

import { flushSync } from "react-dom";

type MitUebergang = Document & {
  startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> };
};

/** Will der Mensch ueberhaupt Bewegung sehen? */
function bewegungErwuenscht(): boolean {
  return !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * Fuehrt `aendern` so aus, dass der Browser den Weg dorthin zeigen kann.
 *
 * WICHTIG: `aendern` muss den Zustand SYNCHRON setzen. `flushSync` zeichnet
 * ihn dann noch im selben Zug — React wuerde ihn sonst erst danach zeichnen,
 * und der Browser faende den neuen Stand nur zufaellig vor.
 *
 * Bewegt wird nur, was einen `viewTransitionName` traegt. Die Seite selbst ist
 * in theme.css ausgenommen: Ihre Ueberblendung legte eine Viertelsekunde lang
 * ein Standbild ueber alles, und jeder Klick darauf ging verloren.
 */
export function mitUebergang(aendern: () => void): void {
  const doc = document as MitUebergang;
  if (!doc.startViewTransition || !bewegungErwuenscht()) {
    aendern();
    return;
  }
  const lauf = doc.startViewTransition(() => flushSync(aendern));
  // Beginnt der naechste Wechsel, bevor dieser fertig ist, bricht der Browser
  // ihn ab und meldet das als Fehler. Es ist keiner: Der Zustand steht laengst.
  lauf.ready.catch(() => {});
  lauf.finished.catch(() => {});
}

/**
 * Name, unter dem der Browser ein Element ueber einen Zustandswechsel hinweg
 * wiedererkennt. Muss zu JEDEM Zeitpunkt eindeutig sein — deshalb je Modul
 * genau ein Symbol mit diesem Namen.
 */
export const uebergangsName = (id: string) => `cd-ico-${id}`;
