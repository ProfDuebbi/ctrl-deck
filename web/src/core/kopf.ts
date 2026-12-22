import { useEffect, useState } from "react";
import { api } from "./api";
import { Sammler } from "./sammler";
import { useVerbindung } from "./verbindung";

/**
 * Aussehen des Kopfbereichs auf der Startseite.
 *
 * Die Form spiegelt `server/src/kopf.ts` — beim Aendern beide Seiten anfassen.
 * Der Server saeubert jeden Wert nach, das Frontend darf also grosszuegig
 * sein; umgekehrt gilt das nicht.
 */

export type Position = "oben" | "mitte" | "unten";
export type Groesse = "kompakt" | "gross";
export type Format = "24" | "12";
export type Unterzeile = "ortszeit" | "datum" | "keine";

export interface Kopf {
  bild: string | null;
  staerke: number;
  position: Position;
  abdunkeln: number;
  weichzeichnen: number;
  groesse: Groesse;
  uhrZeigen: boolean;
  uhrSekunden: boolean;
  uhrFormat: Format;
  uhrUnterzeile: Unterzeile;
  wetterZeigen: boolean;
  wetterDetails: boolean;
  wetterOrt: boolean;
}

/** Muss mit VORGABE in server/src/kopf.ts uebereinstimmen — sonst springt
 *  der Kopfbereich beim ersten Laden einmal sichtbar um. */
export const KOPF_VORGABE: Kopf = {
  bild: null,
  staerke: 22,
  position: "mitte",
  abdunkeln: 0,
  weichzeichnen: 0,
  groesse: "gross",
  uhrZeigen: true,
  uhrSekunden: true,
  uhrFormat: "24",
  uhrUnterzeile: "ortszeit",
  wetterZeigen: true,
  wetterDetails: true,
  wetterOrt: true,
};

export const kopfApi = {
  lesen: () => api<Kopf>("/kopf"),
  /** Teilweise Aenderung: nur mitschicken, was sich aendert. Das Bild bleibt
   *  dabei absichtlich draussen — es waere bei jedem Reglerschub dabei. */
  setzen: (teil: Partial<Kopf>) =>
    api<Kopf>("/kopf", { method: "PUT", body: JSON.stringify(teil) }),
};

/**
 * Der Kopfbereich wird an zwei Stellen gebraucht: die Startseite zeigt ihn,
 * das Profil stellt ihn ein. Beide sollen dieselbe Wahrheit sehen, ohne dass
 * die eine die andere kennt — deshalb ein winziger geteilter Speicher statt
 * eines Zustands, der durch die halbe App gereicht wird.
 */
let geladen = false;
const horcher = new Set<(k: Kopf) => void>();

const sammler = new Sammler<Kopf>(
  KOPF_VORGABE,
  kopfApi.setzen,
  (stand) => { for (const h of horcher) h(stand); },
  // Kurz genug, um nicht aufzufallen; lang genug, dass aus einem Reglerzug
  // eine Anfrage wird und nicht dreissig.
  250
);

/** Sofort sichtbar, kurz darauf gespeichert. Scheitert das, gilt der alte Stand. */
export const kopfAendern = (teil: Partial<Kopf>): Promise<void> => sammler.aendern(teil);

export function useKopf(): Kopf {
  const [kopf, setKopf] = useState<Kopf>(sammler.stand);
  const { rueckkehr } = useVerbindung();

  useEffect(() => {
    horcher.add(setKopf);
    setKopf(sammler.stand);
    return () => { horcher.delete(setKopf); };
  }, []);

  useEffect(() => {
    if (geladen) return;
    kopfApi.lesen()
      .then((k) => { geladen = true; sammler.vomServer(k); })
      .catch(() => { /* Vorgabe steht ja schon da */ });
  }, [rueckkehr]);

  return kopf;
}
