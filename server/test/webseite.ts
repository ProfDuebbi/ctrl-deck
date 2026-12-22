import type { Instanz } from "./instanz.js";

/*
 * Laesst die Browserseite im Test gegen eine Testinstanz laufen: `fetch` mit
 * einer Adresse wie „/api/…" geht dorthin, mit dem Cookie der Anmeldung. So
 * wird der echte Ablauf geprueft und nicht eine Nachbildung davon.
 */

const echt = globalThis.fetch;

// Was die Module vom Fenster brauchen, ohne dass es eines gibt. Steht hier und
// nicht in `verbinde`, weil sie sich schon beim Laden einhaengen — diese Datei
// muss deshalb VOR ihnen importiert werden.
export const fenster = new EventTarget();
Object.assign(globalThis, {
  window: globalThis,
  addEventListener: fenster.addEventListener.bind(fenster),
  removeEventListener: fenster.removeEventListener.bind(fenster),
});

/**
 * Darf eine Anfrage scheitern lassen: indem sie wirft (kommt nie an), eine
 * eigene Antwort liefert, oder mit „antwort-weg" — dann hat der Server die
 * Arbeit getan, und nur die Antwort ging verloren.
 */
type Eingriff = void | Response | "antwort-weg";
export type Stoerung = (methode: string, pfad: string) => Eingriff | Promise<Eingriff>;
let stoerung: Stoerung | null = null;
export const stoere = (fn: Stoerung | null) => { stoerung = fn; };

export function verbinde(instanz: () => Instanz): void {
  globalThis.fetch = (async (ziel: any, init: RequestInit = {}) => {
    if (typeof ziel !== "string" || !ziel.startsWith("/api/")) return echt(ziel, init);
    const eigene = await stoerung?.(init.method ?? "GET", ziel);
    if (eigene instanceof Response) return eigene;
    const i = instanz();
    const res = await echt(i.adresse + ziel, { ...init, headers: { ...(init.headers as Record<string, string>), Cookie: i.cookie } });
    if (eigene === "antwort-weg") { await res.arrayBuffer(); throw new TypeError("fetch failed"); }
    return res;
  }) as typeof fetch;
}
