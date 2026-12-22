import { useEffect, useState } from "react";
import { wetter, type Weather } from "../modules/wetter/api";
import { useVerbindung } from "./verbindung";

/** Danach wird neu gefragt — oefter aendert der Wetterdienst seine Werte nicht. */
export const WETTER_MS = 15 * 60_000;
/** Aelter zeigen wir nicht: lieber kein Wetter als das von heute frueh. */
const WETTER_HALTBAR_MS = 2 * 60 * 60_000;

let anstoss: (() => void) | null = null;

/** Nach einem neuen Standort: das Wetter des alten sofort ersetzen. */
export function wetterNeuLaden(): void {
  anstoss?.();
}

/**
 * Das Wetter fuer den Kopfbereich.
 *
 * Das Dashboard bleibt oft tagelang offen. Deshalb wird es nachgeladen, sobald
 * es aelter als eine Viertelstunde ist — aber nur, wenn jemand hinsieht; im
 * Hintergrund-Tab wartet das bis zur Rueckkehr.
 */
export function useWetter(): Weather | null {
  const [stand, setStand] = useState<Weather | null>(null);
  const { rueckkehr } = useVerbindung();

  useEffect(() => {
    let beendet = false;
    let gefragt = 0;
    let geholt = 0;
    let runde = 0;

    const laden = () => {
      const meine = ++runde;
      gefragt = Date.now();
      wetter.current()
        .then((d) => {
          if (beendet || meine !== runde) return;
          geholt = Date.now();
          setStand(d);
        })
        .catch(() => {
          if (beendet || meine !== runde) return;
          if (Date.now() - geholt > WETTER_HALTBAR_MS) setStand(null);
        });
    };
    const nachsehen = () => {
      if (!document.hidden && Date.now() - gefragt >= WETTER_MS) laden();
    };

    laden();
    const uhr = setInterval(nachsehen, 60_000);
    document.addEventListener("visibilitychange", nachsehen);
    anstoss = () => { setStand(null); laden(); };
    return () => {
      beendet = true;
      clearInterval(uhr);
      document.removeEventListener("visibilitychange", nachsehen);
      anstoss = null;
    };
  }, [rueckkehr]);

  return stand;
}
