import { useSyncExternalStore } from "react";
import { wennSitzungEndet } from "../../core/api";

/**
 * Wo der entsperrte Schluessel wohnt.
 *
 * Bewusst NICHT im React-State: die Tresor-Ansicht wird beim Wechsel auf ein
 * anderes Modul ausgehaengt, und dann waere der Tresor jedes Mal wieder zu.
 * Bewusst auch NICHT im localStorage — dort ueberlebt er den Neustart, und
 * genau das soll er nicht. Ein Neuladen der Seite sperrt.
 */

/** Nach so langer Untaetigkeit sperrt sich der Tresor von selbst. */
const LEERLAUF_MS = 15 * 60 * 1000;

let schluessel: CryptoKey | null = null;
let letzteAktivitaet = 0;
let wecker: number | undefined;

const horcher = new Set<() => void>();
const melden = () => horcher.forEach((h) => h());

function subscribe(h: () => void): () => void {
  horcher.add(h);
  return () => horcher.delete(h);
}

const istOffen = () => schluessel !== null;

/** React-Hook: ist der Tresor gerade entsperrt? */
export function useEntsperrt(): boolean {
  return useSyncExternalStore(subscribe, istOffen, () => false);
}

const fristVorbei = () => schluessel !== null && Date.now() - letzteAktivitaet >= LEERLAUF_MS;

function pruefeLeerlauf() {
  if (fristVorbei()) sperren();
}

export function holeSchluessel(): CryptoKey | null {
  if (!fristVorbei()) return schluessel;
  // Nicht sofort sperren: Gefragt wird auch mitten im Zeichnen einer Ansicht,
  // und dort darf sich kein fremder Zustand aendern.
  queueMicrotask(pruefeLeerlauf);
  return null;
}

/**
 * Jede Bedienung schiebt die Leerlaufsperre nach hinten — aber nur, solange
 * sie noch nicht faellig ist. Der Wecker geht nur alle 20 Sekunden und schlaeft
 * mit dem Rechner; ohne den Blick auf die Uhr haette der erste Tastendruck nach
 * einer Stunde Pause den Tresor offen gehalten statt ihn zu schliessen.
 */
export function angefasst(): void {
  if (fristVorbei()) sperren();
  else letzteAktivitaet = Date.now();
}

/**
 * Wer Klartext im Arbeitsspeicher haelt, haengt sich hier ein. Die Funktion
 * laeuft, solange der Schluessel noch da ist, und kann den Text damit
 * verschliessen, statt ihn wegzuwerfen.
 */
type MitSchluessel = (key: CryptoKey) => void;
const vorDemSperren = new Set<MitSchluessel>();
const nachDemEntsperren = new Set<MitSchluessel>();
export const beimSperren = (fn: MitSchluessel): void => { vorDemSperren.add(fn); };
export const beimEntsperren = (fn: MitSchluessel): void => { nachDemEntsperren.add(fn); };

export function entsperren(key: CryptoKey): void {
  schluessel = key;
  letzteAktivitaet = Date.now();
  window.clearInterval(wecker);
  wecker = window.setInterval(pruefeLeerlauf, 20_000);
  // Tastatur und Maus in der ganzen App zaehlen als Lebenszeichen — sonst
  // sperrt der Tresor mitten im Tippen, wenn man nur lange liest.
  window.addEventListener("keydown", angefasst, true);
  window.addEventListener("pointerdown", angefasst, true);
  for (const fn of nachDemEntsperren) fn(key);
  melden();
}

export function sperren(): void {
  if (!schluessel) return;
  const key = schluessel;
  schluessel = null;
  for (const fn of vorDemSperren) fn(key);
  window.clearInterval(wecker);
  wecker = undefined;
  window.removeEventListener("keydown", angefasst, true);
  window.removeEventListener("pointerdown", angefasst, true);
  melden();
}

// Ist die Sitzung zu Ende, laeuft die Seite hinter dem Anmeldebildschirm
// weiter. Ohne das stuende der Tresor nach der naechsten Anmeldung offen.
wennSitzungEndet(sperren);
