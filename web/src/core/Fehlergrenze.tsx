import { Component, type ReactNode } from "react";
import { Icon } from "./Icon";

/**
 * Faengt ab, was beim Zeichnen schiefgeht.
 *
 * Ohne sie nimmt React bei einem Fehler in EINER Kachel die ganze Oberflaeche
 * weg: ein leerer Bildschirm, ohne Navigation und ohne ein Wort dazu. Mit ihr
 * faellt nur der Teil aus, in dem es passiert ist.
 *
 * Zuruecksetzen geht auf zwei Wegen: „Erneut versuchen" baut den Inhalt frisch
 * auf, und ein anderer `key` (das naechste Modul) sowieso.
 */

type Form =
  | "seite"    // der Inhalt eines Moduls oder einer Seite
  | "kachel"   // eine Karte auf der Uebersicht
  | "alles"    // die ganze Oberflaeche — das letzte Netz in main.tsx
  | "rand"     // laeuft unsichtbar mit, meldet sich in der Ecke
  | "still";   // Beiwerk, das ohne Meldung fehlen darf (Zaehler im Menue)

interface Props {
  /** Was ausgefallen ist, so wie es in der Navigation heisst. */
  name?: string;
  form?: Form;
  children: ReactNode;
}

export class Fehlergrenze extends Component<Props, { fehler: unknown; kaputt: boolean }> {
  state = { fehler: null as unknown, kaputt: false };

  // Eigenes Kennzeichen statt `fehler !== null`: Werfen darf man alles, auch null.
  static getDerivedStateFromError(fehler: unknown) {
    return { fehler, kaputt: true };
  }

  nochmal = () => this.setState({ fehler: null, kaputt: false });

  render() {
    if (!this.state.kaputt) return this.props.children;
    const { name, form = "seite" } = this.props;
    if (form === "still") return null;

    const knopf = (
      <button type="button" className="btn ghost small" onClick={this.nochmal}>
        <Icon name="neuladen" /> Erneut versuchen
      </button>
    );

    if (form === "rand")
      return (
        <div className="toast ausfall-rand" role="alert">
          <span>{name} ist ausgefallen.</span> {knopf}
        </div>
      );

    if (form === "kachel")
      return (
        <div className="ausfall-kachel" role="alert">
          <span><Icon name="warnung" /> Diese Kachel lässt sich gerade nicht anzeigen.</span>
          {knopf}
        </div>
      );

    const { fehler } = this.state;
    return (
      <div className={`ausfall ${form === "alles" ? "ausfall-ganz" : ""}`} role="alert">
        <h2 className="ausfall-titel">
          <Icon name="warnung" /> {name ? `„${name}“ lässt sich gerade nicht anzeigen` : "CTRL·DECK lässt sich gerade nicht anzeigen"}
        </h2>
        <p>
          In der Anzeige ist ein Fehler aufgetreten. An deinen Daten ändert er nichts.
          {form === "seite" && " Alle anderen Bereiche kannst du weiter benutzen."}
        </p>
        <p className="ausfall-technik">{fehler instanceof Error ? fehler.message : String(fehler)}</p>
        <div className="ausfall-knoepfe">
          {knopf}
          {form === "alles" && (
            <button type="button" className="btn ghost small" onClick={() => window.location.reload()}>
              Seite neu laden
            </button>
          )}
        </div>
      </div>
    );
  }
}
