import { useSyncExternalStore } from "react";
import { entschluesseln, verschluesseln } from "./crypto";
import { beimEntsperren, beimSperren, holeSchluessel } from "./vault";

/**
 * Ein Fach fuer Angefangenes, das noch nicht gespeichert ist.
 *
 * Es liegt bewusst AUSSERHALB der Ansichten: Beim Wechsel in ein anderes Modul
 * wird die Ansicht ausgehaengt, und mit ihr waere der halbe Text weg gewesen,
 * ohne Warnung und ohne Weg zurueck. Nur im Arbeitsspeicher, nie im
 * localStorage — dort laege Klartext auf der Platte.
 *
 * Sperrt der Tresor, darf Vertrauliches hier nicht lesbar liegen bleiben. Es
 * wegzuwerfen waere sicher, aber nach einer Viertelstunde am Telefon auch der
 * Verlust einer Seite Text. Deshalb wird es mit demselben Schluessel
 * verschlossen und taucht nach dem Aufschliessen wieder auf.
 */
export interface Fachstand<T> {
  inhalt: T | null;
  /** Es liegt etwas im Fach, aber nur als Chiffrat. */
  verschlossen: boolean;
}

export function machFach<T>(beimSchliessen: (inhalt: T) => "offen" | "verschliessen" | "verwerfen") {
  let stand: Fachstand<T> = { inhalt: null, verschlossen: false };
  let paket: Promise<string> | null = null;
  const horcher = new Set<() => void>();

  const setze = (neu: Fachstand<T>) => { stand = neu; horcher.forEach((h) => h()); };
  const lege = (inhalt: T | null) => { paket = null; setze({ inhalt, verschlossen: false }); };

  beimSperren((key) => {
    if (stand.inhalt === null) return;
    const umgang = beimSchliessen(stand.inhalt);
    if (umgang === "offen") return;
    if (umgang === "verwerfen") return lege(null);
    paket = verschluesseln(key, JSON.stringify(stand.inhalt));
    setze({ inhalt: null, verschlossen: true });
  });

  beimEntsperren(async (key) => {
    const meins = paket;
    if (!meins) return;
    let inhalt: T | null = null;
    try {
      inhalt = JSON.parse(await entschluesseln(key, await meins)) as T;
    } catch {
      // Ein anderer Schluessel als vorher: Der Tresor wurde inzwischen neu
      // eingerichtet. Dieses Chiffrat macht niemand mehr auf.
    }
    // Inzwischen etwas anderes hineingelegt oder wieder gesperrt?
    if (paket === meins && holeSchluessel() === key) lege(inhalt);
  });

  const lies = () => stand;
  const abonniere = (h: () => void) => { horcher.add(h); return () => { horcher.delete(h); }; };
  return { lies, lege, useStand: () => useSyncExternalStore(abonniere, lies, lies) };
}
