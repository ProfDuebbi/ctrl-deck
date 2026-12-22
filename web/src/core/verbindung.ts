import { useSyncExternalStore } from "react";

/**
 * Steht die Verbindung zum Server?
 *
 * Frueher fragte die Oberflaeche einmal beim Start und zeigte danach fuer
 * immer „Backend verbunden" — auch wenn der Server laengst aus war und jede
 * Liste nur deshalb leer aussah.
 *
 * Die Antwort faellt nebenbei an: Jede Anfrage ueber `api()` meldet hier, ob
 * der Server geantwortet hat. Eigens nachgefragt wird nur, wenn laenger nichts
 * lief oder die Verbindung gerade fehlt, und nie in einem Tab, den niemand
 * sieht.
 */

export type Zustand = "unbekannt" | "da" | "weg";

export interface Verbindung {
  zustand: Zustand;
  /** Zaehlt hoch, sobald der Server nach einem Ausfall wieder antwortet.
   *  Steht er in den Abhaengigkeiten eines Effekts, laedt der dann neu. */
  rueckkehr: number;
}

/** So lange gilt das letzte Lebenszeichen als frisch. */
export const RUHE_MS = 30_000;
/** So oft wird waehrend eines Ausfalls nachgefragt. */
export const AUSFALL_MS = 4_000;

/** Der naechste Stand. Gibt bei Nicht-Aenderung denselben zurueck. */
export function naechster(alt: Verbindung, da: boolean): Verbindung {
  const zustand: Zustand = da ? "da" : "weg";
  if (alt.zustand === zustand) return alt;
  return { zustand, rueckkehr: alt.rueckkehr + (alt.zustand === "weg" ? 1 : 0) };
}

/** Muss jetzt nachgefragt werden? */
export function istFaellig(zustand: Zustand, seitLetztem: number): boolean {
  return seitLetztem >= (zustand === "weg" ? AUSFALL_MS : RUHE_MS);
}

let stand: Verbindung = { zustand: "unbekannt", rueckkehr: 0 };
let zuletzt = 0;
let laeuft: Promise<boolean> | null = null;
let letzterLesefehler = 0;
const horcher = new Set<() => void>();

function melde(da: boolean): void {
  zuletzt = Date.now();
  const neu = naechster(stand, da);
  if (neu === stand) return;
  stand = neu;
  for (const h of horcher) h();
}

/** Der Server hat geantwortet — egal was. */
export function serverHatGeantwortet(): void {
  melde(true);
}

/**
 * Eine Anfrage kam nicht durch. Das allein heisst noch nicht „Server weg"
 * (der Browser bricht Anfragen auch von sich aus ab), deshalb wird
 * nachgefragt, bevor es jemand zu lesen bekommt.
 */
export function anfrageKamNichtDurch(nurGelesen: boolean): void {
  if (nurGelesen) letzterLesefehler = Date.now();
  void pruefeVerbindung();
}

/** Ging seit diesem Zeitpunkt eine Leseanfrage verloren? */
export function lesefehlerSeit(zeitpunkt: number): boolean {
  return letzterLesefehler >= zeitpunkt;
}

/** Fragt beim Server nach. Mehrere Rufer teilen sich eine Anfrage. */
export function pruefeVerbindung(): Promise<boolean> {
  laeuft ??= fragen().then((da) => {
    laeuft = null;
    melde(da);
    return da;
  });
  return laeuft;
}

async function fragen(): Promise<boolean> {
  try {
    const res = await fetch("/api/health", { cache: "no-store", signal: AbortSignal.timeout(5000) });
    // Nicht nur auf den Status sehen: Der Entwicklungsserver antwortet auch
    // dann, wenn hinter ihm niemand mehr ist.
    return res.ok && (await res.json())?.ok === true;
  } catch {
    return false;
  }
}

/** Beginnt mit dem Nachsehen. Liefert die Funktion, die es beendet. */
export function beobachteVerbindung(): () => void {
  const nachsehen = () => {
    if (document.hidden) return;
    if (istFaellig(stand.zustand, Date.now() - zuletzt)) void pruefeVerbindung();
  };
  const uhr = setInterval(nachsehen, 1000);
  document.addEventListener("visibilitychange", nachsehen);
  nachsehen();
  return () => {
    clearInterval(uhr);
    document.removeEventListener("visibilitychange", nachsehen);
  };
}

function abonniere(h: () => void): () => void {
  horcher.add(h);
  return () => { horcher.delete(h); };
}

export function useVerbindung(): Verbindung {
  return useSyncExternalStore(abonniere, () => stand);
}
