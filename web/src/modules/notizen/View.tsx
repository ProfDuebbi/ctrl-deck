import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAktion } from "../../core/aktion";
import { heuteLokal } from "../../core/eingabe";
import { Icon } from "../../core/Icon";
import { useConfirm } from "../../core/ui";
import { useEntsperrt, holeSchluessel } from "../tresor/vault";
import { Aufschliessen } from "../tresor/Aufschliessen";
import { LadeFehler } from "../tresor/LadeFehler";
import { SicherungsHinweis } from "../tresor/SicherungsHinweis";
import { Editor } from "./Editor";
import { Markdown } from "./markdown";
import { aendere, beginne, gesichert, gleich, liesArbeit, ungespeichert, useArbeit, verwirf } from "./entwurf";
import {
  datumDe, kurzfassung, leererEntwurf, nz, OHNE_TITEL, schlagwortListe,
  titelKlartext, wannText, zumBearbeiten, zumSenden,
  type Entwurf, type NotizZeile,
} from "./api";

/**
 * NOTIZEN — links die Ablage, rechts das Blatt.
 *
 * Drei Entscheidungen praegen diese Ansicht:
 *
 * 1. LESEN UND SCHREIBEN SIND ZWEI ZUSTAENDE. Eine Notiz liegt normalerweise
 *    zum Lesen da; wer sie aendern will, drueckt „Bearbeiten" und danach
 *    „Speichern". Das schuetzt vor dem Tippfehler, den man beim Nachschlagen
 *    macht, ohne es zu merken — und es macht „gespeichert" zu einer Aussage
 *    statt zu einer Vermutung.
 * 2. ES GIBT KEINE ORDNER. Ordner sind Arbeit bei JEDEM Anlegen, Schlagworte
 *    sind Arbeit nur dann, wenn man sie will. Sortiert wird nach „zuletzt
 *    angefasst", und was oben bleiben soll, wird angeheftet.
 * 3. WAS GESCHRIEBEN WIRD, SIEHT AUS WIE DAS ERGEBNIS. Der Editor zeigt
 *    fetten Text fett; das Markdown darunter bekommt niemand zu sehen.
 *
 * Woran gerade geschrieben wird, liegt nicht hier, sondern in `entwurf.ts`:
 * Diese Ansicht wird beim Modulwechsel ausgehaengt, und der Text soll das
 * ueberleben.
 */

/** Was zur gewaehlten Notiz geladen wurde. Traegt ihre Kennung immer bei sich. */
type Blatt = { id: number; stand: string } & (
  | { zustand: "offen"; entwurf: Entwurf }
  /** Verschluesselt, und der Tresor ist zu. */
  | { zustand: "zu" }
  /** Verschluesselt, aber nicht mit diesem Schluessel. */
  | { zustand: "defekt" }
  | { zustand: "fehler" }
);

async function ladeBlatt(id: number): Promise<Blatt> {
  try {
    const roh = await nz.eine(id);
    const kopf = { id, stand: roh.updated_at };
    const key = holeSchluessel();
    if (roh.verschluesselt && !key) return { ...kopf, zustand: "zu" };
    try {
      return { ...kopf, zustand: "offen", entwurf: await zumBearbeiten(roh, key) };
    } catch {
      return { ...kopf, zustand: "defekt" };
    }
  } catch {
    return { id, stand: "", zustand: "fehler" };
  }
}

/** Ist an dieser Notiz ueberhaupt etwas dran? */
const leer = (e: Entwurf) =>
  !e.titel.trim() && !e.inhalt.trim() && !e.schlagworte.trim() && !e.wiedervorlage;

export function View() {
  const confirm = useConfirm();
  const entsperrt = useEntsperrt();
  /** Die Notiz im Editor, oder null: dann wird gelesen. */
  const arbeit = useArbeit();

  const [liste, setListe] = useState<NotizZeile[] | null>(null);
  const [ladeFehler, setLadeFehler] = useState(false);
  const [papierkorb, setPapierkorb] = useState(false);
  const [gewaehlt, setGewaehlt] = useState<number | null>(() => liesArbeit()?.id ?? null);
  const [geladen, setGeladen] = useState<Blatt | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [suchtext, setSuchtext] = useState("");
  const [tag, setTag] = useState<string | null>(null);
  /** Aufgeschlossene Titel verschluesselter Notizen — nur im Arbeitsspeicher. */
  const [klartitel, setKlartitel] = useState<Map<number, string>>(new Map());
  const [toast, setToast] = useState<string | null>(null);
  const titelFeld = useRef<HTMLInputElement>(null);

  const geaendert = !!arbeit?.text && !gleich(arbeit.text.arbeit, arbeit.text.gespeichert);
  /*
   * Schon beim Zeichnen entschieden und nicht erst in einem Effekt danach:
   * Sperrt der Tresor, ist der Klartext im selben Bild weg.
   */
  const blatt: Blatt | null =
    geladen?.id !== gewaehlt ? null
      : geladen?.zustand === "offen" && geladen.entwurf.verschluesselt && !entsperrt
        ? { id: geladen.id, stand: geladen.stand, zustand: "zu" }
        : geladen;

  const flash = (m: string) => {
    setToast(m);
    window.setTimeout(() => setToast(null), 3000);
  };
  const { laeuft, ausfuehren } = useAktion(setFehler);
  const { laeuft: beschaeftigt, ausfuehren: handgriff } = useAktion(flash);

  // --- Laden ------------------------------------------------------------

  const laden = async (imPapierkorb = papierkorb) => {
    try {
      setListe(await nz.liste(imPapierkorb));
      setLadeFehler(false);
    } catch {
      setLadeFehler(true);
    }
  };

  useEffect(() => {
    void laden(false);
    if (ungespeichert()) flash("Dein angefangener Text ist noch da.");
    // Beim Verlassen bleibt nur liegen, was auch jemand geschrieben hat.
    return () => { if (!ungespeichert()) verwirf(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Die gewaehlte Notiz holen. Kommt die Antwort erst, wenn laengst eine andere
   * gewaehlt ist, wird sie verworfen — sonst stuende der Text der einen unter
   * dem Titel der anderen, und Speichern ueberschriebe die falsche.
   */
  const schreibt = arbeit !== null;
  const holen = useCallback(() => {
    if (gewaehlt === null || schreibt) return;
    if (geladen?.id === gewaehlt && !(geladen.zustand === "zu" && entsperrt)) return;
    let verworfen = false;
    void ladeBlatt(gewaehlt).then((b) => { if (!verworfen) setGeladen(b); });
    return () => { verworfen = true; };
  }, [gewaehlt, schreibt, entsperrt, geladen]);
  useEffect(holen, [holen]);

  /**
   * Titel verschluesselter Notizen aufschliessen, sobald der Tresor offen
   * ist. Der Inhalt bleibt dabei unangetastet — fuer die Liste reicht der
   * Titel, und was nicht geholt wird, kann auch nicht herumliegen.
   */
  useEffect(() => {
    const key = holeSchluessel();
    if (!liste || !key) return;
    const offen = liste.filter((z) => z.verschluesselt && !klartitel.has(z.id));
    if (offen.length === 0) return;
    let abgebrochen = false;
    void (async () => {
      const paare: [number, string][] = [];
      for (const z of offen) {
        try { paare.push([z.id, await titelKlartext(z, key)]); } catch { /* defekt */ }
      }
      if (abgebrochen || paare.length === 0) return;
      setKlartitel((m) => {
        const neu = new Map(m);
        for (const [id, t] of paare) neu.set(id, t);
        return neu;
      });
    })();
    return () => { abgebrochen = true; };
  }, [liste, entsperrt, klartitel]);

  /**
   * Sperrt der Tresor, verschwindet der Klartext auch aus dem Speicher dieser
   * Ansicht. Ein zugesperrter Tresor, neben dem noch alle Titel stehen, waere
   * ein Schloss mit Fenster. Den Text im Editor verschliesst `entwurf.ts`.
   */
  useEffect(() => {
    if (entsperrt) return;
    setKlartitel(new Map());
    setGeladen((b) =>
      b?.zustand === "offen" && b.entwurf.verschluesselt ? { id: b.id, stand: b.stand, zustand: "zu" } : b
    );
  }, [entsperrt]);

  // --- Speichern --------------------------------------------------------

  /**
   * Schreiben, aber nicht ueber eine fremde Aenderung hinweg.
   *
   * Lehnt der Server ab, wird nachgesehen, warum: Hat sich die Notiz seit dem
   * Oeffnen geaendert, entscheidet der Mensch, welche Fassung gilt.
   */
  const aendernAufDemServer = async (
    id: number, koerper: Record<string, unknown>, bisher: string | null
  ): Promise<string> => {
    try {
      return (await nz.aendernRoh(id, { ...koerper, bisher })).updated_at;
    } catch (grund) {
      const jetzt = await nz.eine(id).catch(() => null);
      if (!jetzt || jetzt.updated_at === bisher) throw grund;
      // Schon angekommen, nur die Antwort ging verloren.
      if (jetzt.titel === koerper.titel && jetzt.inhalt === koerper.inhalt) return jetzt.updated_at;
      const ersetzen = await confirm({
        title: "Inzwischen geändert",
        message:
          "Diese Notiz wurde seit dem Öffnen an anderer Stelle geändert, zum Beispiel in einem zweiten Fenster. " +
          "Soll deine Fassung die andere ersetzen?",
        confirmLabel: "Ersetzen",
        danger: true,
      });
      if (!ersetzen)
        throw new Error("Nicht gespeichert. Dein Text steht noch hier, die andere Fassung ist unverändert.");
      return (await nz.aendernRoh(id, { ...koerper, bisher: jetzt.updated_at })).updated_at;
    }
  };

  const speichern = (): Promise<boolean> => ausfuehren(async () => {
    const a = liesArbeit();
    if (!a?.text) return;
    const text = a.text.arbeit;
    if (a.id === null && leer(text)) throw new Error("Die Notiz ist noch leer.");
    setFehler(null);

    const koerper = await zumSenden(text, holeSchluessel());
    let { id } = a;
    let stand: string;
    if (id === null) {
      const neue = await nz.anlegenRoh(koerper);
      id = neue.id;
      stand = neue.updated_at;
    } else {
      stand = await aendernAufDemServer(id, koerper, a.stand);
    }
    const nummer = id;
    // Erst das Blatt, dann den Entwurf freigeben — sonst blitzt der alte Stand auf.
    setGeladen(
      text.verschluesselt && !holeSchluessel()
        ? { id: nummer, stand, zustand: "zu" }
        : { id: nummer, stand, zustand: "offen", entwurf: text }
    );
    setGewaehlt(nummer);
    const alles = gesichert(a.fassung, nummer, stand, text);
    if (text.verschluesselt && holeSchluessel()) setKlartitel((m) => new Map(m).set(nummer, text.titel));
    if (a.id === null) await laden(false);
    // Die Zeile in der Liste nachziehen, statt alles neu zu holen.
    else setListe((l) =>
      l?.map((z) => z.id !== nummer ? z : {
        ...z,
        titel: String(koerper.titel ?? ""),
        auszug: text.verschluesselt ? "" : kurzfassung(text.inhalt),
        schlagworte: text.schlagworte,
        verschluesselt: text.verschluesselt ? 1 : 0,
        wiedervorlage: text.wiedervorlage || null,
        updated_at: stand,
      }) ?? l
    );
    if (!alles) flash("Gespeichert. Was du währenddessen geschrieben hast, steht noch im Feld.");
  });

  /** Fragt, bevor Geschriebenes wegfaellt. */
  const wegwerfen = async (): Promise<boolean> => {
    if (ungespeichert()) {
      const ok = await confirm({
        title: "Änderungen verwerfen",
        message: "Was du seit dem letzten Speichern geschrieben hast, geht verloren.",
        confirmLabel: "Verwerfen",
        danger: true,
      });
      if (!ok) return false;
    }
    verwirf();
    setFehler(null);
    return true;
  };

  /**
   * Vor jedem Wechsel: Offene Aenderungen muessen entschieden werden.
   *
   * Bewusst ohne „einfach verwerfen"-Ausgang — den gibt es an genau einer
   * Stelle, und die heisst „Abbrechen". Ein Dialog, bei dem der bequeme Knopf
   * Text wegwirft, ist eine Falle.
   */
  const darfWechseln = async (): Promise<boolean> => {
    if (!ungespeichert()) { verwirf(); setFehler(null); return true; }
    // Verschlossenes laesst sich nicht speichern, nur aufschliessen oder aufgeben.
    if (!liesArbeit()?.text) return wegwerfen();
    const ok = await confirm({
      title: "Ungespeicherte Änderungen",
      message: "Diese Notiz ist noch nicht gespeichert. Jetzt speichern und weiter?",
      confirmLabel: "Speichern",
    });
    if (!ok) return false;
    return (await speichern()) && !ungespeichert();
  };

  // --- Auswahl ----------------------------------------------------------

  const waehle = async (id: number) => {
    if (id === (arbeit ? arbeit.id : gewaehlt)) return;
    if (!(await darfWechseln())) return;
    // Erst jetzt neu sortieren — waehrend des Schreibens bleibt die Liste stehen.
    setListe((l) => l && [...l].sort(
      (a, b) => b.angeheftet - a.angeheftet || b.updated_at.localeCompare(a.updated_at)
    ));
    setGeladen(null);
    setGewaehlt(id);
  };

  /** Eine neue Notiz entsteht erst beim ersten Speichern. Bis dahin gibt es sie
   *  nur hier — so bleiben keine leeren Zettel zurueck. */
  const neu = async () => {
    if (!(await darfWechseln())) return;
    setGewaehlt(null);
    beginne(null, null, leererEntwurf());
    setFehler(null);
    window.setTimeout(() => titelFeld.current?.focus(), 0);
  };

  const bearbeiten = () => {
    if (blatt?.zustand !== "offen") return;
    beginne(blatt.id, blatt.stand, blatt.entwurf);
    setFehler(null);
  };

  // --- Einzelne Handgriffe ---------------------------------------------

  const anheften = (z: NotizZeile) => handgriff(async () => {
    const an = z.angeheftet ? 0 : 1;
    await nz.aendernRoh(z.id, { angeheftet: an });
    setListe((l) => l?.map((x) => (x.id === z.id ? { ...x, angeheftet: an } : x)) ?? l);
  });

  const inPapierkorb = async (id: number) => {
    const ok = await confirm({
      title: "In den Papierkorb",
      message: "Die Notiz landet im Papierkorb und lässt sich von dort zurückholen.",
      confirmLabel: "In den Papierkorb",
    });
    if (!ok) return;
    await handgriff(async () => {
      await nz.loeschen(id);
      setGewaehlt(null);
      await laden();
      flash("In den Papierkorb gelegt.");
    });
  };

  const zurueckholen = (id: number) => handgriff(async () => {
    await nz.zurueck(id);
    await laden();
    flash("Zurückgeholt.");
  });

  const endgueltig = async (z: NotizZeile) => {
    const ok = await confirm({
      title: "Endgültig löschen",
      message: `„${zeilenTitel(z)}" wird unwiderruflich gelöscht.`,
      confirmLabel: "Löschen",
      danger: true,
    });
    if (!ok) return;
    await handgriff(async () => {
      await nz.loeschen(z.id, true);
      await laden();
    });
  };

  const leeren = async () => {
    const ok = await confirm({
      title: "Papierkorb leeren",
      message: "Alle Notizen im Papierkorb werden unwiderruflich gelöscht.",
      confirmLabel: "Leeren",
      danger: true,
    });
    if (!ok) return;
    await handgriff(async () => {
      const r = await nz.papierkorbLeeren();
      await laden();
      flash(`${r.geloescht} ${r.geloescht === 1 ? "Notiz" : "Notizen"} gelöscht.`);
    });
  };

  const schlossUmlegen = async () => {
    if (!arbeit?.text) return;
    if (!arbeit.text.arbeit.verschluesselt) {
      if (!holeSchluessel()) {
        setFehler("Zum Verschlüsseln muss der Tresor offen sein.");
        return;
      }
      aendere({ verschluesselt: true });
      flash("Wird beim Speichern verschlüsselt — und ist dann nicht mehr durchsuchbar.");
      return;
    }
    const ok = await confirm({
      title: "Verschlüsselung aufheben",
      message:
        "Die Notiz liegt nach dem Speichern im Klartext in der Datenbank und erscheint wieder in der globalen Suche.",
      confirmLabel: "Aufheben",
    });
    if (!ok) return;
    aendere({ verschluesselt: false });
  };

  const papierkorbUmschalten = async () => {
    if (!(await darfWechseln())) return;
    const neuerModus = !papierkorb;
    setPapierkorb(neuerModus);
    setGewaehlt(null);
    setTag(null);
    setListe(null);
    await laden(neuerModus);
  };

  // --- Abgeleitetes -----------------------------------------------------

  const zeilenTitel = (z: NotizZeile): string =>
    z.verschluesselt
      ? (entsperrt && klartitel.get(z.id)) || "— verschlüsselt —"
      : z.titel.trim() || OHNE_TITEL;

  const schlagworte = useMemo(() => {
    const zaehler = new Map<string, number>();
    for (const z of liste ?? [])
      for (const w of schlagwortListe(z.schlagworte)) zaehler.set(w, (zaehler.get(w) ?? 0) + 1);
    return [...zaehler.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "de"));
  }, [liste]);

  const gefiltert = useMemo(() => {
    const q = suchtext.trim().toLowerCase();
    return (liste ?? []).filter((z) => {
      if (tag && !schlagwortListe(z.schlagworte).some((w) => w.toLowerCase() === tag.toLowerCase()))
        return false;
      if (!q) return true;
      // Bei verschluesselten Notizen kann nur getroffen werden, was der
      // Browser gerade offen hat — der Text selbst liegt hier nicht.
      return [zeilenTitel(z), z.auszug, z.schlagworte].join(" ").toLowerCase().includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liste, suchtext, tag, klartitel, entsperrt]);

  /** Die Zeile zur offenen Notiz — fuer Anheften und Zeitangabe. */
  const offeneZeile = liste?.find((z) => z.id === gewaehlt) ?? null;
  const text = arbeit?.text ?? null;

  // --- Anzeige ----------------------------------------------------------

  return (
    <div className="module-view nz">
      <div className="nz-raster">
        <aside className="nz-spalte">
          <div className="nz-spalte-kopf">
            <button className="btn small" onClick={() => void neu()} disabled={papierkorb}>
              <Icon name="plus" /> Neue Notiz
            </button>
            <button
              className={`icon-btn ${papierkorb ? "an" : ""}`}
              title={papierkorb ? "Zurück zu den Notizen" : "Papierkorb"}
              aria-pressed={papierkorb}
              onClick={() => void papierkorbUmschalten()}
            >
              <Icon name={papierkorb ? "zurueck" : "loeschen"} />
            </button>
          </div>

          <div className="suchfeld nz-suchfeld">
            <Icon name="suchen" />
            <input
              placeholder={papierkorb ? "Papierkorb durchsuchen…" : "Notizen durchsuchen…"}
              value={suchtext}
              onChange={(e) => setSuchtext(e.target.value)}
            />
          </div>

          {!papierkorb && schlagworte.length > 0 && (
            <div className="nz-tags">
              {schlagworte.map(([wort, n]) => (
                <button
                  key={wort}
                  className={`nz-tag ${tag === wort ? "an" : ""}`}
                  onClick={() => setTag(tag === wort ? null : wort)}
                >
                  {wort} <span className="nz-tag-zahl">{n}</span>
                </button>
              ))}
            </div>
          )}

          <ul className="nz-liste">
            {ladeFehler && (
              <li><LadeFehler text="Die Notizen ließen sich nicht laden." onErneut={() => void laden()} /></li>
            )}
            {liste === null && !ladeFehler && <li className="empty">lädt…</li>}
            {liste !== null && gefiltert.length === 0 && (
              <li className="empty">
                {papierkorb
                  ? "Der Papierkorb ist leer."
                  : liste.length === 0
                    ? "Noch keine Notiz. Fang oben an."
                    : "Nichts gefunden."}
              </li>
            )}
            {gefiltert.map((z) => (
              <li
                key={z.id}
                className={`nz-zeile ${z.id === (arbeit ? arbeit.id : gewaehlt) ? "an" : ""} ${z.angeheftet ? "fest" : ""}`}
              >
                <button
                  className="nz-zeile-text"
                  onClick={() => (papierkorb ? undefined : void waehle(z.id))}
                  disabled={papierkorb}
                >
                  <span className="nz-zeile-titel">
                    {/* `!!` ist Pflicht: `verschluesselt` ist 0 oder 1, und
                        React setzt eine 0 als Text in die Zeile. */}
                    {!!z.verschluesselt && <Icon name="schloss" />}
                    {zeilenTitel(z)}
                  </span>
                  <span className="nz-zeile-auszug">
                    {z.verschluesselt && !z.auszug ? "verschlüsselt" : z.auszug || "leer"}
                  </span>
                  <span className="nz-zeile-fuss">
                    {wannText(z.geloescht_at ?? z.updated_at)}
                    {z.wiedervorlage && (
                      <>
                        {" · "}
                        <Icon name="glocke" /> {z.wiedervorlage.slice(8)}.{z.wiedervorlage.slice(5, 7)}.
                      </>
                    )}
                    {schlagwortListe(z.schlagworte).map((w) => (
                      <span className="nz-zeile-tag" key={w}>{w}</span>
                    ))}
                  </span>
                </button>
                <div className="nz-zeile-knoepfe">
                  {papierkorb ? (
                    <>
                      <button className="icon-btn" title="Zurückholen" onClick={() => void zurueckholen(z.id)}>
                        <Icon name="zurueckholen" />
                      </button>
                      <button className="icon-btn danger" title="Endgültig löschen" onClick={() => void endgueltig(z)}>
                        <Icon name="loeschen" />
                      </button>
                    </>
                  ) : (
                    <button
                      className={`icon-btn ${z.angeheftet ? "an" : ""}`}
                      title={z.angeheftet ? "Nicht mehr anheften" : "Oben anheften"}
                      aria-pressed={!!z.angeheftet}
                      onClick={() => void anheften(z)}
                    >
                      <Icon name="nadel" />
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>

          {papierkorb && (liste?.length ?? 0) > 0 && (
            <button className="btn ghost small nz-leeren" onClick={() => void leeren()}>
              Papierkorb leeren
            </button>
          )}
          {papierkorb && (
            <p className="nz-fussnote">
              Was länger als 30 Tage hier liegt, wird beim nächsten Start des Servers gelöscht.
            </p>
          )}
        </aside>

        <section className="nz-blatt">
          {papierkorb ? (
            <p className="empty">
              Gelöschte Notizen lassen sich zurückholen oder endgültig entfernen —
              geschrieben wird hier nicht.
            </p>
          ) : arbeit && !text ? (
            // --- Angefangen, und der Tresor hat sich gesperrt --------------
            entsperrt ? <p className="empty">wird aufgeschlossen…</p> : (
              <>
                <Aufschliessen hinweis="Der Tresor hat sich gesperrt und deinen angefangenen Text mit eingeschlossen. Nach dem Aufschließen steht er wieder da, wo du aufgehört hast." />
                <div className="nz-fuss">
                  <span className="nz-stand geaendert">nicht gespeichert</span>
                  <span className="nz-fuss-knoepfe">
                    <button className="btn ghost small" onClick={() => void wegwerfen()}>Verwerfen</button>
                  </span>
                </div>
              </>
            )
          ) : arbeit && text ? (
            // --- Bearbeiten ------------------------------------------------
            <>
              <div className="nz-blatt-kopf">
                <input
                  ref={titelFeld}
                  className="nz-titel"
                  placeholder="Titel"
                  value={text.arbeit.titel}
                  onChange={(e) => aendere({ titel: e.target.value })}
                />
                <div className="nz-werkzeuge">
                  <button
                    className={`icon-btn ${text.arbeit.verschluesselt ? "an" : ""}`}
                    title={text.arbeit.verschluesselt ? "Verschlüsselung aufheben" : "Verschlüsseln"}
                    aria-pressed={text.arbeit.verschluesselt}
                    onClick={() => void schlossUmlegen()}
                  >
                    <Icon name={text.arbeit.verschluesselt ? "schloss" : "schluessel"} />
                  </button>
                </div>
              </div>

              <div className="nz-meta">
                <label className="feld-mit-label">
                  <span>Schlagworte</span>
                  <input
                    placeholder="z. B. Haus, Auto"
                    value={text.arbeit.schlagworte}
                    onChange={(e) => aendere({ schlagworte: e.target.value })}
                  />
                </label>
                <label className="feld-mit-label" title="Erscheint an diesem Tag im Terminfaden">
                  <span>Wiedervorlage</span>
                  <input
                    type="date"
                    min={heuteLokal()}
                    value={text.arbeit.wiedervorlage}
                    onChange={(e) => aendere({ wiedervorlage: e.target.value })}
                  />
                </label>
              </div>

              {arbeit.id !== null && text.arbeit.verschluesselt && !text.gespeichert.verschluesselt && (
                <SicherungsHinweis />
              )}

              <Editor
                key={arbeit.nr}
                start={text.arbeit.inhalt}
                onChange={(md) => aendere({ inhalt: md })}
                onSpeichern={() => void speichern()}
              />

              <div className="nz-fuss">
                <span className={`nz-stand ${geaendert ? "geaendert" : ""}`}>
                  {laeuft ? "wird gespeichert…" : geaendert ? "nicht gespeichert" : "keine Änderung"}
                </span>
                {fehler && <span className="nz-fuss-fehler" role="alert"><Icon name="warnung" /> {fehler}</span>}
                <span className="nz-fuss-knoepfe">
                  <button className="btn ghost small" onClick={() => void wegwerfen()} disabled={laeuft}>
                    Abbrechen
                  </button>
                  <button
                    className="btn small"
                    onClick={() => void speichern()}
                    disabled={laeuft}
                    title="Strg+S"
                  >
                    Speichern
                  </button>
                </span>
              </div>
            </>
          ) : gewaehlt === null ? (
            <div className="nz-leerblatt">
              <Icon name="notizen" />
              <p>Links eine Notiz wählen — oder oben eine neue anfangen.</p>
              <p className="nz-leerblatt-klein">
                Geschrieben wird mit Knöpfen wie in einem Textprogramm; gespeichert
                wird trotzdem eine schlichte Textdatei.
              </p>
            </div>
          ) : blatt === null ? (
            <p className="empty">lädt…</p>
          ) : blatt.zustand === "fehler" ? (
            <LadeFehler text="Die Notiz ließ sich nicht laden." onErneut={() => setGeladen(null)} />
          ) : blatt.zustand === "defekt" ? (
            <div className="nz-leerblatt">
              <Icon name="warnung" />
              <p>Diese Notiz lässt sich mit dem aktuellen Schlüssel nicht entschlüsseln.</p>
              <p className="nz-leerblatt-klein">
                Sie bleibt unverändert liegen, falls der passende Schlüssel wieder auftaucht,
                etwa aus einer Sicherung.
              </p>
            </div>
          ) : blatt.zustand === "zu" ? (
            <Aufschliessen hinweis="Diese Notiz ist verschlüsselt. Zum Lesen den Tresor aufschließen." />
          ) : (
            // --- Ansicht ---------------------------------------------------
            <>
              <div className="nz-blatt-kopf">
                <h2 className="nz-titel-fest">
                  {blatt.entwurf.verschluesselt && <Icon name="schloss" />}
                  {blatt.entwurf.titel.trim() || OHNE_TITEL}
                </h2>
                <div className="nz-werkzeuge">
                  <button className="btn small" onClick={bearbeiten}>
                    <Icon name="bearbeiten" /> Bearbeiten
                  </button>
                  {offeneZeile && (
                    <button
                      className={`icon-btn ${offeneZeile.angeheftet ? "an" : ""}`}
                      title={offeneZeile.angeheftet ? "Nicht mehr anheften" : "Oben anheften"}
                      aria-pressed={!!offeneZeile.angeheftet}
                      disabled={beschaeftigt}
                      onClick={() => void anheften(offeneZeile)}
                    >
                      <Icon name="nadel" />
                    </button>
                  )}
                  <button
                    className="icon-btn danger"
                    title="In den Papierkorb"
                    onClick={() => void inPapierkorb(blatt.id)}
                  >
                    <Icon name="loeschen" />
                  </button>
                </div>
              </div>

              <div className="nz-schild">
                {schlagwortListe(blatt.entwurf.schlagworte).map((w) => (
                  <span className="nz-zeile-tag" key={w}>{w}</span>
                ))}
                {blatt.entwurf.wiedervorlage && (
                  <span className="nz-schild-teil">
                    <Icon name="glocke" /> Wiedervorlage {datumDe(blatt.entwurf.wiedervorlage)}
                  </span>
                )}
                {blatt.entwurf.verschluesselt && (
                  <span className="nz-schild-teil">
                    <Icon name="schloss" /> verschlüsselt · nicht in der globalen Suche
                  </span>
                )}
                {offeneZeile && (
                  <span className="nz-schild-teil rechts">
                    zuletzt geändert {wannText(offeneZeile.updated_at)}
                  </span>
                )}
              </div>

              <div className="nz-md nz-lesen">
                {blatt.entwurf.inhalt.trim()
                  ? <Markdown text={blatt.entwurf.inhalt} />
                  : <p className="empty">Noch nichts geschrieben. Über „Bearbeiten" geht es los.</p>}
              </div>
            </>
          )}
        </section>
      </div>

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
