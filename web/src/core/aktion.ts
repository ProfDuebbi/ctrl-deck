import { useCallback, useRef, useState } from "react";
import { NichtAngemeldet } from "./api";

/** Macht aus dem, was eine Anfrage geworfen hat, einen Satz zum Anzeigen. */
export function fehlerSatz(fehler: unknown): string {
  // `fetch` wirft einen TypeError, wenn gar keine Verbindung zustande kam.
  if (fehler instanceof TypeError)
    return "Der Server antwortet nicht. Es wurde nichts gespeichert, deine Eingabe steht noch da.";
  return fehler instanceof Error && fehler.message ? fehler.message : "Das hat nicht geklappt.";
}

/**
 * Speichern, Loeschen, Abhaken — mit Meldung und ohne Doppelklick.
 *
 * Zwei Fehler steckten in fast jedem Formular: Scheiterte die Anfrage, kam
 * keine Meldung. Und solange sie lief, legte ein zweiter Klick den Eintrag ein
 * zweites Mal an. Beides gehoert an eine Stelle statt in jedes Modul.
 *
 *   const { laeuft, ausfuehren } = useAktion(flash);
 *   ausfuehren(async () => { await ag.create(form); … });
 *   <button disabled={laeuft}>Speichern</button>
 *
 * Die Sperre haengt an der Ref und nicht am Zustand: Zwei Klicks im selben
 * Bild saehen beide noch `laeuft === false`.
 *
 * Liefert `true`, wenn die Arbeit durchlief.
 */
export function useAktion(melde: (satz: string) => void) {
  const gesperrt = useRef(false);
  const meldeRef = useRef(melde);
  meldeRef.current = melde;
  const [laeuft, setLaeuft] = useState(false);

  const ausfuehren = useCallback(async (arbeit: () => Promise<unknown>): Promise<boolean> => {
    if (gesperrt.current) return false;
    gesperrt.current = true;
    setLaeuft(true);
    try {
      await arbeit();
      return true;
    } catch (fehler) {
      // Bei abgelaufener Sitzung uebernimmt die Tuer den Bildschirm.
      if (!(fehler instanceof NichtAngemeldet)) meldeRef.current(fehlerSatz(fehler));
      return false;
    } finally {
      gesperrt.current = false;
      setLaeuft(false);
    }
  }, []);

  return { laeuft, ausfuehren };
}
