import { api } from "../../core/api";

export type FahrzeugArt = "auto" | "motorrad" | "roller" | "fahrrad" | "anderes";
export type FristStatus = "abgelaufen" | "dringend" | "bald" | "offen";

export interface Frist {
  feld: "hu_bis" | "versicherung_bis" | "steuer_bis" | "inspektion_bis";
  label: string;
  datum: string;
  tage: number;
  status: FristStatus;
}

export interface Fahrzeug {
  id: number;
  name: string;
  kennzeichen: string | null;
  art: FahrzeugArt;
  hu_bis: string | null;
  versicherung_bis: string | null;
  steuer_bis: string | null;
  inspektion_bis: string | null;
  notiz: string | null;
  aktiv: number;
  fristen: Frist[];
}

export type EintragArt = "tanken" | "wartung" | "reparatur" | "sonstiges";

export interface Eintrag {
  id: number;
  fahrzeug_id: number;
  datum: string;
  art: EintragArt;
  km: number | null;
  liter: number | null;
  betrag: number | null;
  notiz: string | null;
}

export interface Uebersicht {
  anzahl: number;
  naechste: (Frist & { fahrzeug: string }) | null;
  dringend: number;
  kostenJahr: number;
}

const base = "/fahrzeug";

export const fz = {
  liste: () => api<Fahrzeug[]>(base),
  uebersicht: () => api<Uebersicht>(`${base}/uebersicht`),
  anlegen: (f: Partial<Fahrzeug>) =>
    api<{ id: number }>(base, { method: "POST", body: JSON.stringify(f) }),
  aendern: (id: number, f: Partial<Fahrzeug>) =>
    api(`${base}/${id}`, { method: "PUT", body: JSON.stringify(f) }),
  loeschen: (id: number) => api(`${base}/${id}`, { method: "DELETE" }),
  eintraege: (id: number) => api<Eintrag[]>(`${base}/${id}/eintraege`),
  eintragen: (id: number, e: Partial<Eintrag>) =>
    api<{ id: number }>(`${base}/${id}/eintraege`, { method: "POST", body: JSON.stringify(e) }),
  eintragAendern: (id: number, e: Partial<Eintrag>) =>
    api(`${base}/eintraege/${id}`, { method: "PUT", body: JSON.stringify(e) }),
  eintragLoeschen: (id: number) => api(`${base}/eintraege/${id}`, { method: "DELETE" }),
};

export const ARTEN: { wert: FahrzeugArt; label: string }[] = [
  { wert: "auto", label: "Auto" },
  { wert: "motorrad", label: "Motorrad" },
  { wert: "roller", label: "Roller" },
  { wert: "fahrrad", label: "Fahrrad / E-Bike" },
  { wert: "anderes", label: "Anderes" },
];

export const EINTRAG_ARTEN: { wert: EintragArt; label: string }[] = [
  { wert: "tanken", label: "Tanken / Laden" },
  { wert: "wartung", label: "Wartung" },
  { wert: "reparatur", label: "Reparatur" },
  { wert: "sonstiges", label: "Sonstiges" },
];

export const euro = (n: number) =>
  n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";

/** „in 12 Tagen" / „seit 3 Tagen abgelaufen". */
export function fristText(tage: number): string {
  if (tage === 0) return "heute fällig";
  if (tage === 1) return "morgen fällig";
  if (tage === -1) return "seit gestern abgelaufen";
  if (tage < 0) return `seit ${-tage} Tagen abgelaufen`;
  if (tage < 31) return `in ${tage} Tagen`;
  const monate = Math.round(tage / 30.4);
  return `in ${monate} ${monate === 1 ? "Monat" : "Monaten"}`;
}

// --- Kilometer und Verbrauch ------------------------------------------------
//
// Dieselbe Rechnung steht in `server/src/modules/fahrzeug.ts` fuer das Profil.
// Ein Test vergleicht beide.

type KmEintrag = Pick<Eintrag, "id" | "datum" | "art" | "km" | "liter"> & { betrag?: number | null };

/** Mehr faehrt niemand an einem Tag; was darueber liegt, ist vertippt. */
const MAX_KM_JE_TAG = 2000;

const nachDatum = (a: KmEintrag, b: KmEintrag) => a.datum.localeCompare(b.datum) || a.id - b.id;

/**
 * Die laengste Folge von Kilometerstaenden, die zueinander passen.
 *
 * Ein einziger Stand mit einer Null zu viel (510000 statt 51000) verdarb sonst
 * Kilometerstand und Verbrauch. Wer aus der Reihe tanzt, bleibt aussen vor.
 */
export function schluessigeStaende<T extends KmEintrag>(eintraege: T[]): T[] {
  const alle = eintraege.filter((e) => e.km !== null).sort(nachDatum);
  const laenge = alle.map(() => 1);
  const vorgaenger = alle.map(() => -1);
  let ende = -1;
  for (let i = 0; i < alle.length; i++) {
    for (let j = 0; j < i; j++) {
      const strecke = alle[i].km! - alle[j].km!;
      const tage = Math.max(1, Math.round((Date.parse(alle[i].datum) - Date.parse(alle[j].datum)) / 864e5));
      if (strecke < 0 || strecke > MAX_KM_JE_TAG * tage) continue;
      if (laenge[j] + 1 >= laenge[i]) { laenge[i] = laenge[j] + 1; vorgaenger[i] = j; }
    }
    if (ende < 0 || laenge[i] >= laenge[ende]) ende = i;
  }
  const folge: T[] = [];
  for (let i = ende; i >= 0; i = vorgaenger[i]) folge.unshift(alle[i]);
  return folge;
}

/**
 * Verbrauch nach der Voll-zu-Voll-Rechnung.
 *
 * Die Liter einer Tankung gehoeren zur Strecke DAVOR; die erste fuellt nur den
 * Ausgangszustand. Fehlt bei einer Tankung der Kilometerstand, zaehlen ihre
 * Liter zur naechsten mit Stand. Sind die Liter unbekannt, zaehlt der ganze
 * Abschnitt nicht — lieber kein Ergebnis als ein falsches.
 */
export function verbrauch(eintraege: KmEintrag[]): { liter100: number | null; proKm: number | null } {
  const verlaesslich = new Set(schluessigeStaende(eintraege).map((e) => e.id));
  let [liter, kosten, strecke, offenLiter, offenKosten] = [0, 0, 0, 0, 0];
  let letzterStand: number | null = null;
  let luecke = false;
  for (const e of eintraege.filter((x) => x.art === "tanken").sort(nachDatum)) {
    if (e.liter) offenLiter += e.liter;
    else luecke = true;
    offenKosten += e.betrag ?? 0;
    if (!verlaesslich.has(e.id)) continue;
    if (letzterStand !== null && !luecke) {
      liter += offenLiter;
      kosten += offenKosten;
      strecke += e.km! - letzterStand;
    }
    letzterStand = e.km!;
    [offenLiter, offenKosten, luecke] = [0, 0, false];
  }
  if (strecke <= 0) return { liter100: null, proKm: null };
  return { liter100: (liter / strecke) * 100, proKm: kosten > 0 ? kosten / strecke : null };
}
