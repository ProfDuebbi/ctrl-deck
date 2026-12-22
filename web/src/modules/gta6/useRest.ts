import { useEffect, useState } from "react";
import { rest, type Rest } from "./countdown";

/**
 * Der laufende Countdown. Kachel und Vollansicht brauchen ihn beide —
 * einmal geschrieben ist besser als zwei Uhren, die auseinanderlaufen.
 *
 * Ist der Termin da, reicht ein Takt je Minute: Sekunden laufen dann
 * keine mehr, aber „seit N Tagen" muss nach Mitternacht weiterzaehlen.
 */
export function useRest(): Rest {
  const [wert, setWert] = useState<Rest>(() => rest());

  useEffect(() => {
    const id = window.setInterval(() => setWert(rest()), wert.vorbei ? 60_000 : 1000);
    return () => window.clearInterval(id);
  }, [wert.vorbei]);

  return wert;
}
