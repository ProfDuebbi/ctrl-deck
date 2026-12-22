import { anfrageKamNichtDurch, serverHatGeantwortet } from "./verbindung";

/**
 * Wird gerufen, sobald der Server eine Anfrage als „nicht angemeldet"
 * zurueckweist. Die Tuer haengt sich hier ein und zeigt wieder den
 * Anmeldebildschirm — sonst liefe die Oberflaeche mit einer abgelaufenen
 * Sitzung weiter und wuerfe an zufaelligen Stellen Fehler.
 */
let beiAbmeldung: (() => void) | null = null;
export function meldeAbmeldungAn(fn: (() => void) | null): void {
  beiAbmeldung = fn;
}

/**
 * Wer beim Ende der Sitzung etwas wegraeumen muss (der Tresor seinen
 * Schluessel), haengt sich hier ein. Bleibt bestehen, anders als die Tuer.
 */
const beiSitzungsende = new Set<() => void>();
export function wennSitzungEndet(fn: () => void): void {
  beiSitzungsende.add(fn);
}

/** Fuer Anfragen, die nicht durch `api()` laufen (Dateien). */
export function sitzungIstZuEnde(): void {
  for (const fn of beiSitzungsende) fn();
  beiAbmeldung?.();
}

/** Fehler, den eine abgewiesene Anfrage wirft — von Aufrufern erkennbar. */
export class NichtAngemeldet extends Error {
  constructor() {
    super("nicht angemeldet");
    this.name = "NichtAngemeldet";
  }
}

/**
 * Die Anfrage hat den Server nicht erreicht. Bleibt ein TypeError wie der, den
 * `fetch` selbst wirft — nur mit einem Satz statt „Failed to fetch".
 */
export class KeineVerbindung extends TypeError {
  constructor() {
    super("Der Server antwortet nicht.");
    this.name = "KeineVerbindung";
  }
}

/**
 * Steht der Entwicklungsserver zwischen Browser und Server, antwortet ER,
 * wenn hinter ihm niemand mehr ist: mit 500 und ohne Text. Der Server selbst
 * erklaert jeden Fehler als JSON.
 */
function nurDerVermittler(res: Response): boolean {
  return res.status >= 500 && !res.headers.get("content-type")?.includes("json");
}

// Duenne Hilfsschicht fuer Aufrufe ans lokale Backend.
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const nurGelesen = !init?.method || init.method === "GET";
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      headers: { "Content-Type": "application/json" },
      ...init,
    });
  } catch (fehler) {
    // Selbst abgebrochen ist kein Ausfall.
    if (init?.signal?.aborted) throw fehler;
    anfrageKamNichtDurch(nurGelesen);
    throw new KeineVerbindung();
  }
  if (nurDerVermittler(res)) {
    anfrageKamNichtDurch(nurGelesen);
    throw new KeineVerbindung();
  }
  serverHatGeantwortet();
  if (res.status === 401) {
    sitzungIstZuEnde();
    throw new NichtAngemeldet();
  }
  if (!res.ok) throw new Error(await fehlerText(res, `API ${path}: ${res.status}`));
  return res.json() as Promise<T>;
}

/**
 * Der Server erklaert Fehler im Klartext (`{ error: "…" }`) — und zwar in
 * ganzen deutschen Saetzen, die man einem Menschen zeigen kann. Vorher warf
 * `api()` stattdessen „API /me: 400" weg; jedes Formular haette sich seine
 * eigene fetch-Schleife bauen muessen, um an die Begruendung zu kommen.
 */
export async function fehlerText(res: Response, ersatz: string): Promise<string> {
  try {
    const d = await res.json();
    return typeof d?.error === "string" ? d.error : ersatz;
  } catch {
    return nurDerVermittler(res) ? "Der Server antwortet nicht." : ersatz;
  }
}

export interface Me {
  name: string;
  appName: string;
  /** Data-URL des Profilbilds, oder null fuer „zeig die Initialen". */
  avatar: string | null;
}
