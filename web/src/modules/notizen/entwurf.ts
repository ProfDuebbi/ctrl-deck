import { machFach } from "../tresor/entwurfsfach";
import type { Entwurf } from "./api";

/**
 * Die Notiz, an der gerade geschrieben wird.
 *
 * Es gibt hoechstens eine. Sie ueberlebt den Modulwechsel und auch das Ende
 * der Sitzung; ein vertraulicher Text ueberlebt das Sperren nur verschlossen
 * (siehe `entwurfsfach.ts`).
 */
interface Text {
  /** Der Stand beim Oeffnen. Dagegen wird verglichen, ob etwas geaendert ist. */
  gespeichert: Entwurf;
  arbeit: Entwurf;
}

export interface Arbeit {
  /** null = eine neue Notiz, von der der Server noch nichts weiss. */
  id: number | null;
  /** `updated_at` beim Laden — daran merkt der Server, ob jemand dazwischenkam. */
  stand: string | null;
  /** Zaehlt jedes Oeffnen; damit faengt der Editor jedes Mal frisch an. */
  nr: number;
  /** null = mit dem Tresor verschlossen. */
  text: Text | null;
}

export const gleich = (a: Entwurf, b: Entwurf) =>
  a.titel === b.titel && a.inhalt === b.inhalt && a.schlagworte === b.schlagworte &&
  a.wiedervorlage === b.wiedervorlage && a.verschluesselt === b.verschluesselt;

const geaendert = (t: Text) => !gleich(t.arbeit, t.gespeichert);
// Wird eine Verschluesselung gerade aufgehoben, gilt sie bis zum Speichern.
const vertraulich = (t: Text) => t.arbeit.verschluesselt || t.gespeichert.verschluesselt;

const fach = machFach<Text>((t) =>
  !vertraulich(t) ? "offen" : geaendert(t) ? "verschliessen" : "verwerfen"
);
// Nichts davon ist vertraulich, und es wird auch gebraucht, wenn der Tresor
// sich mitten im Speichern sperrt.
let kopf: Omit<Arbeit, "text"> = { id: null, stand: null, nr: 0 };
/** Zaehlt jede Aenderung am Text. */
let fassung = 0;

const zusammen = (inhalt: Text | null, verschlossen: boolean): Arbeit | null =>
  inhalt || verschlossen ? { ...kopf, text: inhalt } : null;

export function useArbeit(): Arbeit | null {
  const s = fach.useStand();
  return zusammen(s.inhalt, s.verschlossen);
}
export function liesArbeit(): (Arbeit & { fassung: number }) | null {
  const s = fach.lies();
  const a = zusammen(s.inhalt, s.verschlossen);
  return a && { ...a, fassung };
}

export function beginne(id: number | null, stand: string | null, gespeichert: Entwurf): void {
  kopf = { id, stand, nr: kopf.nr + 1 };
  fassung++;
  fach.lege({ gespeichert, arbeit: { ...gespeichert } });
}

export function aendere(teil: Partial<Entwurf>): void {
  const t = fach.lies().inhalt;
  if (!t) return;
  fassung++;
  fach.lege({ ...t, arbeit: { ...t.arbeit, ...teil } });
}

export function verwirf(): void {
  fassung++;
  fach.lege(null);
}

export function ungespeichert(): boolean {
  const s = fach.lies();
  return s.verschlossen || (s.inhalt !== null && geaendert(s.inhalt));
}

/**
 * Der Server hat `gespeichert` angenommen. Wurde waehrenddessen weiter-
 * geschrieben, bleibt die Notiz offen, sonst waeren diese Saetze weg.
 * Liefert, ob alles gespeichert ist.
 */
export function gesichert(vonFassung: number, id: number, stand: string, gespeichert: Entwurf): boolean {
  kopf = { ...kopf, id, stand };
  if (fassung === vonFassung) { fach.lege(null); return true; }
  const t = fach.lies().inhalt;
  if (t) fach.lege({ ...t, gespeichert });
  return false;
}

// Neu laden oder das Fenster schliessen: Dann ist auch der Arbeitsspeicher weg.
// Den Wortlaut der Rueckfrage bestimmt der Browser.
window.addEventListener("beforeunload", (e) => {
  if (ungespeichert()) e.preventDefault();
});
