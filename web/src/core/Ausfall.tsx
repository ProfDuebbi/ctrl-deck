import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";
import { lesefehlerSeit, pruefeVerbindung, useVerbindung } from "./verbindung";

/**
 * Was die Oberflaeche tut, wenn der Server weg ist — und wenn er wiederkommt.
 *
 * Beides steht hier und nicht in den Modulen. Kein Modul weiss, ob seine Liste
 * leer ist, weil nichts darin steht, oder weil niemand geantwortet hat; der
 * Streifen ueber dem Inhalt sagt es fuer alle.
 */

/** Scheitert der erste Abruf, steht der Ausfall spaetestens nach dieser Zeit fest. */
const ANLAUF_MS = 10_000;

/**
 * Entscheidet nach einem Ausfall, ob eine Ansicht neu geladen wird.
 *
 * `runde` gehoert in den `key` der Ansicht: Eine neue Zahl baut sie frisch auf.
 * Von selbst passiert das nur, wenn dabei nichts verloren geht, also wenn sie
 * waehrend des Ausfalls geoeffnet wurde und niemand etwas eingegeben hat. In
 * jedem anderen Fall fragt `angebot`.
 */
export function useNeuAufbau(seite: string, ohneEingaben: boolean) {
  const { zustand, rueckkehr } = useVerbindung();
  const [runde, setRunde] = useState(0);
  const [angebot, setAngebot] = useState(false);
  const seit = useRef(0);
  const leerGeoeffnet = useRef(false);
  const getippt = useRef(false);
  const gesehen = useRef(rueckkehr);

  const neuAufbauen = () => { setAngebot(false); setRunde((r) => r + 1); };

  useEffect(() => {
    seit.current = Date.now();
    leerGeoeffnet.current = false;
    getippt.current = false;
    setAngebot(false);
  }, [seite, runde]);

  useEffect(() => {
    if (zustand === "weg" && Date.now() - seit.current < ANLAUF_MS) leerGeoeffnet.current = true;
  }, [zustand, seite, runde]);

  useEffect(() => {
    const merken = () => { getippt.current = true; };
    document.addEventListener("input", merken, true);
    return () => document.removeEventListener("input", merken, true);
  }, []);

  useEffect(() => {
    if (gesehen.current === rueckkehr) return;
    gesehen.current = rueckkehr;
    if (!lesefehlerSeit(seit.current)) return;
    const offenerDialog = document.querySelector("[aria-modal=true]") !== null;
    if (ohneEingaben || (leerGeoeffnet.current && !getippt.current && !offenerDialog)) neuAufbauen();
    else setAngebot(true);
  }, [rueckkehr, ohneEingaben]);

  return { runde, angebot, neuAufbauen, ablehnen: () => setAngebot(false) };
}

/** Der Streifen ueber dem Inhalt. Steht in beiden Haeuten an derselben Stelle. */
export function VerbindungsStreifen({
  angebot, onNeu, onAblehnen,
}: { angebot: boolean; onNeu: () => void; onAblehnen: () => void }) {
  const { zustand } = useVerbindung();
  const [prueft, setPrueft] = useState(false);

  if (zustand === "weg")
    return (
      <div className="verbindung weg" role="alert">
        <Icon name="warnung" />
        <span>
          <strong>Keine Verbindung zum Server.</strong> Was hier fehlt oder leer aussieht, ist
          vielleicht nur nicht geladen, und Speichern geht gerade nicht. CTRL·DECK versucht es von
          selbst weiter.
        </span>
        <button
          type="button"
          className="btn ghost small"
          disabled={prueft}
          onClick={() => { setPrueft(true); void pruefeVerbindung().finally(() => setPrueft(false)); }}
        >
          {prueft ? "prüft…" : "Jetzt versuchen"}
        </button>
      </div>
    );

  if (angebot)
    return (
      <div className="verbindung" role="status">
        <Icon name="neuladen" />
        <span>
          <strong>Die Verbindung ist wieder da.</strong> Diese Ansicht zeigt vielleicht noch einen
          alten Stand. Beim Neuladen geht verloren, was du hier eingegeben und nicht gespeichert hast.
        </span>
        <button type="button" className="btn ghost small" onClick={onNeu}>Ansicht neu laden</button>
        <button type="button" className="btn ghost small" onClick={onAblehnen}>So lassen</button>
      </div>
    );

  return null;
}
