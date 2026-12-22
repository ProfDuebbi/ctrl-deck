import { useCallback, useEffect, useMemo, useState } from "react";
import { Icon } from "../../core/Icon";
import { useConfirm } from "../../core/ui";
import { useAktion } from "../../core/aktion";
import { heuteLokal, leseZahl } from "../../core/eingabe";
import {
  fz, ARTEN, EINTRAG_ARTEN, euro, fristText, schluessigeStaende, verbrauch,
  type Eintrag, type EintragArt, type Fahrzeug, type FahrzeugArt,
} from "./api";

/**
 * Fahrzeug-Ansicht.
 *
 * Oben stehen die Fristen, weil sie das Einzige sind, was Geld kostet, wenn
 * man es verpasst. Alles darunter — Tanken, Wartung, Kilometer — ist
 * Buchfuehrung und darf leer bleiben.
 */

const leeresFormular = () => ({
  name: "", kennzeichen: "", art: "auto" as FahrzeugArt,
  hu_bis: "", versicherung_bis: "", steuer_bis: "", inspektion_bis: "", notiz: "",
});

const leererEintrag = (art: EintragArt = "tanken") => ({
  datum: heuteLokal(), art, km: "", liter: "", betrag: "", notiz: "",
});

const alsText = (n: number | null) => (n === null ? "" : String(n).replace(".", ","));

/** Leer bleibt leer; Unlesbares ist ein Fehler, statt still als „leer" gespeichert zu werden. */
function leseFeld(text: string, feld: string): number | null {
  if (!text.trim()) return null;
  const n = leseZahl(text);
  if (!(n >= 0)) throw new Error(`${feld}: „${text.trim()}“ ist keine Zahl.`);
  return n;
}

export function View() {
  const confirm = useConfirm();
  const [liste, setListe] = useState<Fahrzeug[]>([]);
  const [offenId, setOffenId] = useState<number | null>(null);
  const [eintraege, setEintraege] = useState<Eintrag[]>([]);
  const [form, setForm] = useState(leeresFormular());
  const [editId, setEditId] = useState<number | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const [eintragForm, setEintragForm] = useState(leererEintrag());
  const [eintragId, setEintragId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), 3500); };
  const { laeuft, ausfuehren } = useAktion(flash);

  const laden = useCallback(() => fz.liste().then(setListe), []);
  useEffect(() => { laden(); }, [laden]);
  useEffect(() => {
    setEintragId(null);
    setEintragForm(leererEintrag());
    if (offenId == null) { setEintraege([]); return; }
    fz.eintraege(offenId).then(setEintraege);
  }, [offenId]);

  const offen = liste.find((f) => f.id === offenId) ?? null;
  const werte = useMemo(() => verbrauch(eintraege), [eintraege]);
  const staende = useMemo(() => schluessigeStaende(eintraege), [eintraege]);
  const kmStand = staende[staende.length - 1]?.km ?? null;
  const unpassend = eintraege.filter((e) => e.km != null).length - staende.length;

  const leeren = () => { setEditId(null); setFehler(null); setForm(leeresFormular()); };
  const leereEintrag = () => { setEintragId(null); setEintragForm(leererEintrag(eintragForm.art)); };

  async function speichern(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name.trim()) return setFehler("Bitte einen Namen angeben.");
    const daten = { ...form, name: form.name.trim() };
    await ausfuehren(async () => {
      if (editId != null) await fz.aendern(editId, daten);
      else await fz.anlegen(daten);
      leeren();
      await laden();
      flash(editId != null ? "Fahrzeug aktualisiert." : `„${daten.name}“ angelegt.`);
    });
  }

  function bearbeiten(f: Fahrzeug) {
    setEditId(f.id);
    setFehler(null);
    setForm({
      name: f.name, kennzeichen: f.kennzeichen ?? "", art: f.art,
      hu_bis: f.hu_bis ?? "", versicherung_bis: f.versicherung_bis ?? "",
      steuer_bis: f.steuer_bis ?? "", inspektion_bis: f.inspektion_bis ?? "",
      notiz: f.notiz ?? "",
    });
  }

  async function loeschen(f: Fahrzeug) {
    const ok = await confirm({
      title: "Fahrzeug löschen",
      message: `„${f.name}" mit allen erfassten Tank- und Wartungseinträgen löschen?`,
      confirmLabel: "Löschen", danger: true,
    });
    if (!ok) return;
    await ausfuehren(async () => {
      await fz.loeschen(f.id);
      if (offenId === f.id) setOffenId(null);
      if (editId === f.id) leeren();
      await laden();
      flash("Fahrzeug gelöscht.");
    });
  }

  async function eintragen(e: React.FormEvent) {
    e.preventDefault();
    if (offenId == null) return;
    if (!eintragForm.datum) return flash("Bitte ein Datum angeben.");
    await ausfuehren(async () => {
      const daten = {
        datum: eintragForm.datum,
        art: eintragForm.art,
        km: leseFeld(eintragForm.km, "Kilometerstand"),
        liter: leseFeld(eintragForm.liter, "Liter"),
        betrag: leseFeld(eintragForm.betrag, "Betrag"),
        notiz: eintragForm.notiz || null,
      };
      if (eintragId != null) await fz.eintragAendern(eintragId, daten);
      else await fz.eintragen(offenId, daten);
      leereEintrag();
      setEintraege(await fz.eintraege(offenId));
      flash(eintragId != null ? "Eintrag aktualisiert." : "Eintrag gespeichert.");
    });
  }

  function eintragBearbeiten(e: Eintrag) {
    setEintragId(e.id);
    setEintragForm({
      datum: e.datum, art: e.art, km: alsText(e.km), liter: alsText(e.liter),
      betrag: alsText(e.betrag), notiz: e.notiz ?? "",
    });
  }

  async function eintragLoeschen(e: Eintrag) {
    const ok = await confirm({
      title: "Eintrag löschen", message: "Diesen Eintrag aus dem Fahrtenbuch wirklich löschen?",
      confirmLabel: "Löschen", danger: true,
    });
    if (!ok) return;
    await ausfuehren(async () => {
      await fz.eintragLoeschen(e.id);
      if (eintragId === e.id) leereEintrag();
      setEintraege(await fz.eintraege(e.fahrzeug_id));
      flash("Eintrag gelöscht.");
    });
  }

  return (
    <div className="module-view">
      {liste.length === 0 && (
        <p className="empty">Noch kein Fahrzeug erfasst. Trag unten eines ein.</p>
      )}

      {liste.map((f) => (
        <div className={`panel fz-karte ${f.aktiv ? "" : "still"}`} key={f.id}>
          <div className="panel-head">
            <h3>
              {f.name}
              {f.kennzeichen && <span className="panel-sub">{f.kennzeichen}</span>}
            </h3>
            <div className="cell-actions">
              <button className="btn ghost small" onClick={() => setOffenId(offenId === f.id ? null : f.id)}>
                {offenId === f.id ? "schließen" : "Fahrtenbuch"}
              </button>
              <button className="icon-btn" title="Bearbeiten" onClick={() => bearbeiten(f)}><Icon name="bearbeiten" /></button>
              <button className="icon-btn danger" title="Löschen" onClick={() => loeschen(f)}><Icon name="loeschen" /></button>
            </div>
          </div>

          {f.fristen.length === 0 ? (
            <p className="fz-keine-fristen">Keine Termine hinterlegt — trag HU, Versicherung oder Steuer ein, dann tauchen sie im Terminfaden auf.</p>
          ) : (
            <ul className="fz-fristen">
              {f.fristen.map((fr) => (
                <li className={`fz-frist s-${fr.status}`} key={fr.feld}>
                  <span className="fz-frist-label">{fr.label}</span>
                  <span className="fz-frist-datum">{fr.datum.split("-").reverse().join(".")}</span>
                  <span className="fz-frist-rest">{fristText(fr.tage)}</span>
                </li>
              ))}
            </ul>
          )}

          {offenId === f.id && (
            <div className="fz-buch">
              <div className="fz-kpis">
                <div className="hh-kachel">
                  <span className="hh-lbl">Kilometerstand</span>
                  <span className="hh-wert">{kmStand != null ? kmStand.toLocaleString("de-DE") + " km" : "—"}</span>
                  {unpassend > 0 && (
                    <span className="hh-sub">
                      {unpassend === 1 ? "ein Stand passt nicht zu den anderen" : `${unpassend} Stände passen nicht zu den anderen`}
                    </span>
                  )}
                </div>
                <div className="hh-kachel">
                  <span className="hh-lbl">Verbrauch</span>
                  <span className="hh-wert">
                    {werte.liter100 != null ? werte.liter100.toFixed(1).replace(".", ",") + " l/100 km" : "—"}
                  </span>
                  {werte.liter100 == null && <span className="hh-sub">ab zwei Tankungen mit km-Stand</span>}
                </div>
                <div className="hh-kachel">
                  <span className="hh-lbl">Kosten gesamt</span>
                  <span className="hh-wert">{euro(eintraege.reduce((s, e) => s + (e.betrag ?? 0), 0))}</span>
                </div>
              </div>

              <form className="entry-form" onSubmit={eintragen}>
                <input type="date" aria-label="Datum" value={eintragForm.datum}
                  onChange={(e) => setEintragForm({ ...eintragForm, datum: e.target.value })} />
                <select aria-label="Art" value={eintragForm.art}
                  onChange={(e) => setEintragForm({ ...eintragForm, art: e.target.value as EintragArt })}>
                  {EINTRAG_ARTEN.map((a) => <option key={a.wert} value={a.wert}>{a.label}</option>)}
                </select>
                <input placeholder="km-Stand" inputMode="numeric" style={{ maxWidth: 110 }}
                  value={eintragForm.km} onChange={(e) => setEintragForm({ ...eintragForm, km: e.target.value })} />
                <input placeholder="Liter" inputMode="decimal" style={{ maxWidth: 90 }}
                  value={eintragForm.liter} onChange={(e) => setEintragForm({ ...eintragForm, liter: e.target.value })} />
                <input placeholder="Betrag €" inputMode="decimal" style={{ maxWidth: 100 }}
                  value={eintragForm.betrag} onChange={(e) => setEintragForm({ ...eintragForm, betrag: e.target.value })} />
                <input className="wide" placeholder="Notiz"
                  value={eintragForm.notiz} onChange={(e) => setEintragForm({ ...eintragForm, notiz: e.target.value })} />
                <button className="btn" type="submit" disabled={laeuft}>
                  {eintragId != null ? "Speichern" : <><Icon name="plus" /> Eintrag</>}
                </button>
                {eintragId != null && (
                  <button type="button" className="btn ghost" onClick={leereEintrag}>Abbrechen</button>
                )}
              </form>

              <ul className="fz-liste">
                {eintraege.map((e) => (
                  <li key={e.id}>
                    <span className="fz-datum">{e.datum.split("-").reverse().join(".")}</span>
                    <span className="fz-art">{EINTRAG_ARTEN.find((a) => a.wert === e.art)?.label ?? e.art}</span>
                    <span className="fz-zahl">{e.km != null ? e.km.toLocaleString("de-DE") + " km" : ""}</span>
                    <span className="fz-zahl">{e.liter != null ? e.liter.toFixed(2).replace(".", ",") + " l" : ""}</span>
                    <span className="fz-zahl">{e.betrag != null ? euro(e.betrag) : ""}</span>
                    <span className="fz-notiz">{e.notiz}</span>
                    <button className="icon-btn" title="Bearbeiten" onClick={() => eintragBearbeiten(e)}>
                      <Icon name="bearbeiten" />
                    </button>
                    <button className="icon-btn danger" title="Löschen" onClick={() => eintragLoeschen(e)}>
                      <Icon name="loeschen" />
                    </button>
                  </li>
                ))}
                {eintraege.length === 0 && <li className="empty">Noch nichts erfasst.</li>}
              </ul>
            </div>
          )}
        </div>
      ))}

      <form className={`panel fz-form ${fehler ? "has-error" : ""}`} onSubmit={speichern} noValidate>
        <h3 className="fz-form-titel">{editId != null ? "Fahrzeug bearbeiten" : "Fahrzeug hinzufügen"}</h3>
        <div className="entry-form">
          <input placeholder="Name (z. B. Golf)" style={{ minWidth: 160 }}
            value={form.name} onChange={(e) => { setForm({ ...form, name: e.target.value }); setFehler(null); }} />
          <input placeholder="Kennzeichen" style={{ maxWidth: 150 }}
            value={form.kennzeichen} onChange={(e) => setForm({ ...form, kennzeichen: e.target.value })} />
          <select aria-label="Art" value={form.art}
            onChange={(e) => setForm({ ...form, art: e.target.value as FahrzeugArt })}>
            {ARTEN.map((a) => <option key={a.wert} value={a.wert}>{a.label}</option>)}
          </select>
          <input className="wide" placeholder="Notiz"
            value={form.notiz} onChange={(e) => setForm({ ...form, notiz: e.target.value })} />
        </div>
        <div className="fz-termine-felder">
          <label>Hauptuntersuchung<input type="date" value={form.hu_bis}
            onChange={(e) => setForm({ ...form, hu_bis: e.target.value })} /></label>
          <label>Versicherung<input type="date" value={form.versicherung_bis}
            onChange={(e) => setForm({ ...form, versicherung_bis: e.target.value })} /></label>
          <label>Kfz-Steuer<input type="date" value={form.steuer_bis}
            onChange={(e) => setForm({ ...form, steuer_bis: e.target.value })} /></label>
          <label>Inspektion<input type="date" value={form.inspektion_bis}
            onChange={(e) => setForm({ ...form, inspektion_bis: e.target.value })} /></label>
        </div>
        {fehler && <div className="form-error" role="alert"><Icon name="warnung" /> {fehler}</div>}
        <div className="modal-actions">
          {editId != null && (
            <button type="button" className="btn ghost" onClick={leeren}>
              Abbrechen
            </button>
          )}
          <button className="btn" type="submit" disabled={laeuft}>
            <Icon name={editId != null ? "haken" : "plus"} /> {editId != null ? "Speichern" : "Hinzufügen"}
          </button>
        </div>
      </form>

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
