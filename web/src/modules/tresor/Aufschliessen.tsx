import { useCallback, useEffect, useState } from "react";
import { useAktion } from "../../core/aktion";
import { Icon } from "../../core/Icon";
import { LadeFehler } from "./LadeFehler";
import { tr, tresorOeffnen } from "./api";
import { entsperren } from "./vault";

/**
 * Das kleine Schloss fuer verschluesselte Eintraege in FACHMODULEN.
 *
 * Bewusst nicht die grosse Tresortuer aus `Schloss.tsx`: Die fuellt eine
 * ganze Seite und bietet nebenbei an, den Tresor zurueckzusetzen. Wer hier
 * steht, will eine Notiz lesen oder ein Dokument aufmachen, nicht den Tresor
 * verwalten.
 *
 * Entsperrt wird trotzdem der EINE Tresor — danach sind auch das Tresormodul
 * und alle anderen Fachmodule offen, und die Leerlaufsperre dort gilt genauso.
 *
 * Steht hier und nicht im aufrufenden Modul, weil es inzwischen zwei Nutzer
 * hat (Notizen, Dokumente). Es entsperrt den Tresor — dann gehoert es auch
 * zum Tresor, sonst leiht sich das dritte Modul es beim zweiten.
 */
export function Aufschliessen({ hinweis }: { hinweis: string }) {
  const [zustand, setZustand] = useState<"laedt" | "fehler" | "fehlt" | "da">("laedt");
  const [pw, setPw] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const { laeuft, ausfuehren } = useAktion(setFehler);

  const holen = useCallback(() => {
    setZustand("laedt");
    tr.meta().then((a) => setZustand(a.meta ? "da" : "fehlt")).catch(() => setZustand("fehler"));
  }, []);
  useEffect(holen, [holen]);

  async function oeffnen(e: React.FormEvent) {
    e.preventDefault();
    setFehler(null);
    await ausfuehren(async () => entsperren(await tresorOeffnen(pw)));
  }

  if (zustand === "laedt") return <p className="empty">lädt…</p>;
  if (zustand === "fehler")
    return <LadeFehler text="Der Tresor antwortet gerade nicht." onErneut={holen} />;

  if (zustand === "fehlt") {
    return (
      <div className="schloss-klein">
        <div className="schloss-klein-ico"><Icon name="schloss" /></div>
        <p className="schloss-klein-text">
          Zum Verschlüsseln braucht es den Tresor — und der ist noch nicht
          eingerichtet. Das geht einmalig im Modul <strong>Tresor</strong>; danach
          gilt dasselbe Master-Passwort auch hier.
        </p>
      </div>
    );
  }

  return (
    <form className="schloss-klein" onSubmit={oeffnen}>
      <div className="schloss-klein-ico"><Icon name="schloss" /></div>
      <p className="schloss-klein-text">{hinweis}</p>
      <input
        type="password"
        placeholder="Master-Passwort"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        autoComplete="current-password"
      />
      <button className="btn" type="submit" disabled={laeuft || pw.length === 0}>
        {laeuft ? "einen Moment…" : "Aufschließen"}
      </button>
      {fehler && <p className="schloss-klein-fehler" role="alert"><Icon name="warnung" /> {fehler}</p>}
    </form>
  );
}
