import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  hh, euro, cent, alsEingabe, datumLabel, MONATE, periodeLabel, type Vorschlaege,
  type Buchung, type Uebertrag,
} from "./api";
import { useAktion } from "../../core/aktion";
import { heuteLokal as heute, leseZahl } from "../../core/eingabe";
import { useConfirm, Modal } from "../../core/ui";
import { Icon } from "../../core/Icon";
import { useKategorien, useKonten, auswahlNeuLaden } from "./auswahl";
import { Waehler } from "./Waehler";
import { Import } from "./Import";


const leeresFormular = () => ({
  datum: heute(), art: "ausgang" as "eingang" | "ausgang", betrag: "",
  kategorie: "", empfaenger: "", konto: "", notiz: "",
});

/** Einnahmen und Ausgaben eines Monats erfassen. */
export function Buchungen() {
  const konten = useKonten();
  const kategorien = useKategorien();
  const confirm = useConfirm();
  const [anker, setAnker] = useState(() => new Date());
  const [rows, setRows] = useState<Buchung[]>([]);
  const [form, setForm] = useState(leeresFormular());
  const [editId, setEditId] = useState<number | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  // Vorschlaege kommen aus den eigenen Buchungen — nach jeder Aenderung neu,
  // damit ein gerade erfasster Empfaenger beim naechsten Mal schon dasteht.
  const [vorschlaege, setVorschlaege] = useState<Vorschlaege>({ empfaenger: [], kategorien: [], konten: [] });
  const datumRef = useRef<HTMLInputElement>(null);
  const betragRef = useRef<HTMLInputElement>(null);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), 3500); };
  const { laeuft, ausfuehren } = useAktion(flash);
  // Buchungen mit unmöglichem Datum stehen in keinem Monat, also hier.
  const [unstimmig, setUnstimmig] = useState<Buchung[]>([]);

  const [uebertrag, setUebertrag] = useState<Uebertrag | null>(null);
  const [abModal, setAbModal] = useState<string | null>(null);
  const [importOffen, setImportOffen] = useState(false);

  const { from, to, label, periode } = useMemo(() => {
    const j = anker.getFullYear();
    const m = anker.getMonth();
    const p = (n: number) => String(n).padStart(2, "0");
    const letzter = new Date(j, m + 1, 0).getDate();
    return {
      from: `${j}-${p(m + 1)}-01`, to: `${j}-${p(m + 1)}-${p(letzter)}`,
      label: `${MONATE[m]} ${j}`, periode: `${j}-${p(m + 1)}`,
    };
  }, [anker]);

  // Der Uebertrag haengt an allen Buchungen davor — nach jeder Aenderung mitladen.
  const laden = useCallback(async () => {
    const [r, u, x] = await Promise.all([hh.buchungen(from, to), hh.uebertrag(periode), hh.unstimmig()]);
    setRows(r);
    setUebertrag(u);
    setUnstimmig(x);
  }, [from, to, periode]);
  useEffect(() => { laden(); }, [laden]);
  useEffect(() => {
    hh.vorschlaege().then(setVorschlaege).catch(() => { /* Vorschlaege sind Kuer */ });
  }, [rows]);

  const summe = useMemo(() => {
    const ein = rows.filter((r) => r.art === "eingang").reduce((s, r) => s + r.betrag, 0);
    const aus = rows.filter((r) => r.art === "ausgang").reduce((s, r) => s + r.betrag, 0);
    const ueb = uebertrag?.betrag ?? 0;
    return { ein, aus, ueb, diff: cent(ueb + ein - aus) };
  }, [rows, uebertrag]);

  async function abSpeichern() {
    await ausfuehren(async () => {
      await hh.setUebertragAb(abModal || null);
      setAbModal(null);
      await laden();
      flash(abModal ? `Übertrag wird ab ${periodeLabel(abModal)} gerechnet.` : "Übertrag rechnet wieder ab der ersten Buchung.");
    });
  }

  const upd = (patch: Partial<ReturnType<typeof leeresFormular>>) => {
    setForm({ ...form, ...patch });
    setFormError(null);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (datumRef.current?.validity.badInput)
      { setFormError("Das Datum ist unvollständig — bitte Tag, Monat und Jahr angeben."); datumRef.current.focus(); return; }
    if (!form.datum) { setFormError("Bitte ein Datum angeben."); datumRef.current?.focus(); return; }
    const betrag = leseZahl(form.betrag);
    if (!Number.isFinite(betrag) || betrag <= 0) {
      setFormError("Bitte einen Betrag größer als 0 angeben.");
      betragRef.current?.focus();
      return;
    }
    const payload = {
      datum: form.datum, art: form.art, betrag,
      kategorie: form.kategorie || null, empfaenger: form.empfaenger || null,
      konto: form.konto || null, notiz: form.notiz || null,
    };
    await ausfuehren(async () => {
      if (editId != null) await hh.updateBuchung(editId, payload);
      else await hh.createBuchung(payload);
      setForm({ ...leeresFormular(), art: form.art, konto: form.konto });
      setEditId(null);
      setFormError(null);
      await laden();
      auswahlNeuLaden();
      flash(editId != null ? "Buchung aktualisiert." : `${euro(betrag)} gebucht.`);
    });
  }

  function edit(b: Buchung) {
    setEditId(b.id);
    setFormError(null);
    setForm({
      datum: b.datum, art: b.art, betrag: alsEingabe(b.betrag),
      kategorie: b.kategorie ?? "", empfaenger: b.empfaenger ?? "",
      konto: b.konto ?? "", notiz: b.notiz ?? "",
    });
    datumRef.current?.focus();
  }

  async function loeschen(b: Buchung) {
    const ok = await confirm({
      title: "Buchung löschen",
      message: `${euro(b.betrag)} vom ${datumLabel(b.datum)} wirklich löschen?`,
      confirmLabel: "Löschen", danger: true,
    });
    if (!ok) return;
    await ausfuehren(async () => {
      await hh.removeBuchung(b.id);
      await laden();
      flash("Buchung gelöscht.");
    });
  }

  const blaettern = (n: number) => setAnker(new Date(anker.getFullYear(), anker.getMonth() + n, 1));
  const istDieserMonat =
    anker.getFullYear() === new Date().getFullYear() && anker.getMonth() === new Date().getMonth();

  const zeile = (b: Buchung) => (
    <tr key={b.id}>
      <td>{b.datum}</td>
      <td className={`buch-betrag ${b.art}`}>{b.art === "eingang" ? "+" : "−"} {euro(b.betrag)}</td>
      <td>{b.empfaenger ?? "–"}</td>
      <td>{b.kategorie ?? "–"}</td>
      <td>{b.konto ?? "–"}</td>
      <td className="cell-note">{b.notiz}</td>
      <td className="cell-actions">
        <button className="icon-btn" title="Bearbeiten" onClick={() => edit(b)}><Icon name="bearbeiten" /></button>
        <button className="icon-btn danger" title="Löschen" onClick={() => loeschen(b)} disabled={laeuft}><Icon name="loeschen" /></button>
      </td>
    </tr>
  );

  return (
    <>
      <div className="view-toolbar">
        <div className="week-nav">
          <button className="icon-btn" onClick={() => blaettern(-1)} aria-label="Vorheriger Monat"><Icon name="zurueck" /></button>
          <span className="week-label">{label}</span>
          <button className="icon-btn" onClick={() => blaettern(1)} aria-label="Nächster Monat"><Icon name="vor" /></button>
          {!istDieserMonat && <button className="btn ghost small" onClick={() => setAnker(new Date())}>heute</button>}
        </div>
        <div className="buch-summen">
          {uebertrag?.ab && (
            <button
              className={`bs hh-uebertrag ${summe.ueb < 0 ? "minus" : ""}`}
              title={`Stand Ende Vormonat, gerechnet ab ${periodeLabel(uebertrag.ab)} — klicken zum Ändern`}
              onClick={() => setAbModal(uebertrag.ab)}
            >
              Übertrag {euro(summe.ueb)}
            </button>
          )}
          <span className="bs ein">+ {euro(summe.ein)}</span>
          <span className="bs aus">− {euro(summe.aus)}</span>
          <span className={`bs diff ${summe.diff < 0 ? "minus" : ""}`}>= {euro(summe.diff)}</span>
        </div>
        {!importOffen && (
          <button className="btn ghost small" onClick={() => setImportOffen(true)}>
            <Icon name="dokument" /> Kontoauszug importieren
          </button>
        )}
      </div>

      {importOffen && (
        <Import
          onSchliessen={() => setImportOffen(false)}
          onFertig={async (m) => { setImportOffen(false); await laden(); flash(m); }}
        />
      )}

      {abModal != null && (
        <Modal title="Übertrag aus dem Vormonat" onClose={() => setAbModal(null)}>
          <div className="meter-modal-fields">
            <label>Rechnen ab Monat
              <input type="month" value={abModal} onChange={(e) => setAbModal(e.target.value)} autoFocus />
            </label>
            <p className="modal-hinweis">
              Was am Ende eines Monats übrig ist, steht im nächsten als Übertrag, und zwar
              aufsummiert ab diesem Monat. Ältere Monate, die nur grob nachgetragen sind,
              zählen dann nicht mit. Der Übertrag ist keine Buchung und taucht im
              Jahresbericht nicht als Einnahme auf. Feld leeren heißt: ab der ersten Buchung.
            </p>
          </div>
          <div className="modal-actions">
            <button className="btn ghost" onClick={() => setAbModal(null)}>Abbrechen</button>
            <button className="btn" onClick={abSpeichern} disabled={laeuft}>Speichern</button>
          </div>
        </Modal>
      )}

      <form className={`entry-form ${formError ? "has-error" : ""}`} onSubmit={submit} noValidate>
        <div className="art-wahl">
          <button type="button" className={`seg-btn ${form.art === "ausgang" ? "aktiv aus" : ""}`} onClick={() => upd({ art: "ausgang" })}>Ausgabe</button>
          <button type="button" className={`seg-btn ${form.art === "eingang" ? "aktiv ein" : ""}`} onClick={() => upd({ art: "eingang" })}>Einnahme</button>
        </div>
        <input ref={datumRef} type="date" title="Datum" value={form.datum} onChange={(e) => upd({ datum: e.target.value })} />
        <input ref={betragRef} placeholder="Betrag €" value={form.betrag} onChange={(e) => upd({ betrag: e.target.value })} style={{ maxWidth: 110 }} inputMode="decimal" />
        <input placeholder="Empfänger" value={form.empfaenger} onChange={(e) => upd({ empfaenger: e.target.value })} list="hh-empfaenger" style={{ minWidth: 150 }} />
        <Waehler wert={form.kategorie} onWahl={(v) => upd({ kategorie: v })} liste={kategorien} platzhalter="Kategorie" className="hh-waehler" />
        <Waehler wert={form.konto} onWahl={(v) => upd({ konto: v })} liste={konten} platzhalter="Konto" className="hh-waehler" />
        <input className="wide" placeholder="Notiz" value={form.notiz} onChange={(e) => upd({ notiz: e.target.value })} />
        <button className="btn" type="submit" disabled={laeuft}>{editId != null ? "Speichern" : <><Icon name="plus" /> Buchen</>}</button>
        {editId != null && (
          <button type="button" className="btn ghost" onClick={() => { setEditId(null); setFormError(null); setForm(leeresFormular()); }}>
            Abbrechen
          </button>
        )}
      </form>
      {formError && <div className="form-error" role="alert"><Icon name="warnung" /> {formError}</div>}

      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr><th>Datum</th><th>Betrag</th><th>Empfänger</th><th>Kategorie</th><th>Konto</th><th>Notiz</th><th>Aktionen</th></tr>
          </thead>
          <tbody>
            {rows.map(zeile)}
            {rows.length === 0 && <tr><td colSpan={7} className="empty">In {label} wurde noch nichts gebucht.</td></tr>}
          </tbody>
        </table>
      </div>

      {unstimmig.length > 0 && (
        <div className="panel">
          <div className="panel-head">
            <h3>Datum prüfen <span className="panel-sub">{unstimmig.length} {unstimmig.length === 1 ? "Buchung steht" : "Buchungen stehen"} in keinem Monat</span></h3>
          </div>
          <p className="modal-hinweis">
            Diesen Tag gibt es so nicht, meist fehlen beim Jahr die ersten beiden Ziffern. Deshalb zählen diese
            Buchungen in keiner Monatssumme und keinem Übertrag mit. Mit „Bearbeiten“ kannst du das Datum berichtigen.
          </p>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Datum</th><th>Betrag</th><th>Empfänger</th><th>Kategorie</th><th>Konto</th><th>Notiz</th><th>Aktionen</th></tr>
              </thead>
              <tbody>{unstimmig.map(zeile)}</tbody>
            </table>
          </div>
        </div>
      )}

      <datalist id="hh-empfaenger">
        {vorschlaege.empfaenger.map((e) => <option key={e} value={e} />)}
      </datalist>

      {toast && <div className="toast" role="status">{toast}</div>}
    </>
  );
}
