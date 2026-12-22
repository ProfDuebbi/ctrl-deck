import { useEffect, useState } from "react";
import { api } from "./api";

/** Ein Treffer der Ortssuche (Wetter-Standort). */
export interface Ort {
  label: string;
  lat: number;
  lon: number;
  land: string;
  einwohner: number | null;
}

interface Ergebnis {
  /** `null`, solange es nichts zu zeigen gibt. */
  treffer: Ort[] | null;
  /** Warum die Suche nicht ging. „Nichts gefunden" waere dann gelogen. */
  fehler: string | null;
}
const LEER: Ergebnis = { treffer: null, fehler: null };

/**
 * Sucht erst, wenn jemand kurz aufhoert zu tippen — sonst waere es eine Anfrage
 * an Open-Meteo pro Buchstabe. Antworten auf aeltere Eingaben zaehlen nicht mehr.
 */
export function useOrtssuche(eingabe: string, aktiv: boolean): Ergebnis {
  const [ergebnis, setErgebnis] = useState(LEER);
  const q = eingabe.trim();

  useEffect(() => {
    if (!aktiv || q.length < 2) { setErgebnis(LEER); return; }
    let veraltet = false;
    const t = setTimeout(() => {
      api<Ort[]>(`/wetter/orte?q=${encodeURIComponent(q)}`)
        .then((treffer) => { if (!veraltet) setErgebnis({ treffer, fehler: null }); })
        .catch((e) => { if (!veraltet) setErgebnis({ treffer: null, fehler: e.message }); });
    }, 350);
    return () => { veraltet = true; clearTimeout(t); };
  }, [q, aktiv]);

  return ergebnis;
}
