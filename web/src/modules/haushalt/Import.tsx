import { useEffect, useMemo, useRef, useState } from "react";
import { hh, euro, datumLabel, type ImportVorschau, type ImportZeile } from "./api";
import { Icon } from "../../core/Icon";
import { useKategorien, useKonten, auswahlNeuLaden } from "./auswahl";
import { Waehler } from "./Waehler";

/** Banken exportieren mal UTF-8, mal Windows-1252 — erst streng UTF-8, sonst das andere. */
async function leseText(datei: File): Promise<string> {
  const roh = await datei.arrayBuffer();
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(roh);
  } catch {
    return new TextDecoder("windows-1252").decode(roh);
  }
}

// Die Grenze des Servers liegt bei 1 MB JSON — das ist ein Jahr Umsätze mit Luft.
const MAX_BYTES = 900_000;
// Ab diesem Tag im Monat darf eine Zahlung in den Folgemonat geschoben werden.
// Muss zu FRUEH_AB_TAG im Server passen.
const FRUEH_AB_TAG = 24;

const MONATE = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];

function ersterDanach(iso: string): string {
  const [j, m] = iso.split("-").map(Number);
  return m === 12 ? `${j + 1}-01-01` : `${j}-${String(m + 1).padStart(2, "0")}-01`;
}
function monatsende(jm: string): string {
  const [j, m] = jm.split("-").map(Number);
  return `${jm}-${String(new Date(j, m, 0).getDate()).padStart(2, "0")}`;
}
/** Alle Monate (YYYY-MM) zwischen zwei Tagen, beide eingeschlossen. */
function monateZwischen(von: string, bis: string): string[] {
  const out: string[] = [];
  let [j, m] = von.split("-").map(Number);
  const ziel = bis.slice(0, 7);
  for (let i = 0; i < 36; i++) {
    const jm = `${j}-${String(m).padStart(2, "0")}`;
    out.push(jm);
    if (jm >= ziel) break;
    m++; if (m > 12) { m = 1; j++; }
  }
  return out;
}

type Zeile = ImportZeile & { an: boolean; folge: boolean };

/**
 * Umsätze aus einer CSV des Onlinebankings übernehmen. Liest, zeigt vorher
 * jede Zeile mit ihrer Einordnung und schreibt erst auf ausdrücklichen Klick.
 *
 * Ziel ist ein Haushaltsbuch, das für den gewählten Zeitraum genau zum Konto
 * passt: Fehlendes kommt dazu, schon Erfasstes wird nur verknüpft, und was
 * nur im Haushaltsbuch steht, wird gezeigt — gelöscht wird es nur auf Wunsch.
 */
export function Import({ onFertig, onSchliessen }: {
  onFertig: (meldung: string) => void;
  onSchliessen: () => void;
}) {
  const konten = useKonten();
  const kategorien = useKategorien();
  const [konto, setKonto] = useState("");
  const [text, setText] = useState<string | null>(null);
  const [von, setVon] = useState("");
  const [bis, setBis] = useState("");
  const [vorschau, setVorschau] = useState<ImportVorschau | null>(null);
  const [zeilen, setZeilen] = useState<Zeile[]>([]);
  const [weg, setWeg] = useState<Set<number>>(new Set());
  const [fehler, setFehler] = useState<string | null>(null);
  const [laeuft, setLaeuft] = useState(false);
  // Was er in einer Zeile geändert hat, soll einen neuen Zeitraum überleben.
  const bisher = useRef(new Map<string, Zeile>());

  async function datei(f: File | undefined) {
    if (!f) return;
    setFehler(null);
    setVorschau(null);
    bisher.current.clear();
    if (f.size > MAX_BYTES) {
      setFehler("Die Datei ist zu groß. Bitte einen kürzeren Zeitraum exportieren (höchstens etwa ein Jahr).");
      return;
    }
    setVon("");
    setBis("");
    setText(await leseText(f));
  }

  // Vorschau neu holen, sobald Datei, Zeitraum oder Konto wechseln.
  useEffect(() => {
    if (text == null) return;
    let aktuell = true;
    setLaeuft(true);
    hh.importVorschau({ text, von: von || undefined, bis: bis || undefined, konto: konto || undefined })
      .then((v) => {
        if (!aktuell) return;
        setFehler(null);
        setVorschau(v);
        if (!von) setVon(v.von);
        if (!bis) setBis(v.bis);
        // Vorbelegt ist nur, was wirklich neu ist. Was schon von Hand erfasst
        // scheint, bleibt aus — doppelt gebucht ist schlimmer als vergessen.
        setZeilen(v.zeilen.map((z) => {
          const alt = bisher.current.get(z.ref);
          if (alt && alt.status === z.status) return { ...z, an: alt.an, folge: alt.folge, empfaenger: alt.empfaenger, kategorie: alt.kategorie };
          return { ...z, an: z.status === "neu", folge: !!z.buchen_am };
        }));
        setWeg((alt) => new Set([...alt].filter((id) => v.nurImBuch.some((n) => n.id === id))));
      })
      .catch((e) => { if (aktuell) setFehler((e as Error).message); })
      .finally(() => { if (aktuell) setLaeuft(false); });
    return () => { aktuell = false; };
  }, [text, von, bis, konto]);

  useEffect(() => {
    for (const z of zeilen) bisher.current.set(z.ref, z);
  }, [zeilen]);

  const zahl = useMemo(() => {
    const n = { neu: 0, erfasst: 0, importiert: 0, an: 0, folge: 0 };
    for (const z of zeilen) {
      n[z.status]++;
      if (z.an && z.status !== "importiert") { n.an++; if (z.folge) n.folge++; }
    }
    return n;
  }, [zeilen]);

  const setze = (ref: string, patch: Partial<Zeile>) =>
    setZeilen((alt) => alt.map((z) => (z.ref === ref ? { ...z, ...patch } : z)));

  const monate = vorschau ? monateZwischen(vorschau.datei.von, vorschau.datei.bis) : [];
  const ganzeDatei = vorschau && von === vorschau.datei.von && bis === vorschau.datei.bis;

  async function uebernehmen() {
    setLaeuft(true);
    try {
      const r = await hh.importieren({
        konto: konto || null,
        zeilen: zeilen
          .filter((z) => z.an && z.status !== "importiert")
          .map(({ ref, datum, art, betrag, empfaenger, notiz, kategorie, folge }) =>
            ({ ref, datum, art, betrag, empfaenger, notiz, kategorie, buchen_am: folge ? ersterDanach(datum) : null })),
        // Abgewählte Treffer gelten als „hab ich schon" — die Buchung merkt
        // sich die Auszugszeile und taucht beim nächsten Import nicht wieder auf.
        zuordnen: zeilen
          .filter((z) => !z.an && z.status === "erfasst" && z.treffer)
          .map((z) => ({ buchung_id: z.treffer!.id, ref: z.ref, bank_datum: z.datum })),
        loeschen: [...weg],
      });
      const teile = [`${r.angelegt} ${r.angelegt === 1 ? "Buchung" : "Buchungen"} übernommen`];
      if (r.verschoben) teile.push(`davon ${r.verschoben} zum 1. des Folgemonats`);
      if (r.zugeordnet) teile.push(`${r.zugeordnet} vorhandene zugeordnet`);
      if (r.geloescht) teile.push(`${r.geloescht} gelöscht`);
      if (r.doppelt) teile.push(`${r.doppelt} waren schon da`);
      auswahlNeuLaden();
      onFertig(teile.join(", ") + ".");
    } catch (e) {
      setFehler((e as Error).message);
      setLaeuft(false);
    }
  }

  return (
    <div className="panel hh-import">
      <div className="panel-head">
        <h3>Kontoauszug importieren <span className="panel-sub">CSV aus dem Onlinebanking</span></h3>
        <button className="icon-btn" onClick={onSchliessen} aria-label="Import schließen"><Icon name="schliessen" /></button>
      </div>

      <div className="hh-import-wahl">
        <label className="btn ghost">
          <Icon name="dokument" /> {text != null ? "Andere Datei" : "Datei wählen"}
          <input
            type="file" accept=".csv,.txt,text/csv" hidden
            onChange={(e) => { datei(e.target.files?.[0]); e.target.value = ""; }}
          />
        </label>
        <Waehler wert={konto} onWahl={setKonto} liste={konten} platzhalter="Konto" title="Konto, zu dem der Auszug gehört" className="hh-waehler" />
        {vorschau && (
          <>
            <label className="hh-import-datum">
              von <input type="date" value={von} min={vorschau.datei.von} max={vorschau.datei.bis} onChange={(e) => e.target.value && setVon(e.target.value)} />
            </label>
            <label className="hh-import-datum">
              bis <input type="date" value={bis} min={vorschau.datei.von} max={vorschau.datei.bis} onChange={(e) => e.target.value && setBis(e.target.value)} />
            </label>
          </>
        )}
        {vorschau && monate.length > 1 && (
          <div className="zeitraum-wahl hh-import-monate" role="group" aria-label="Zeitraum">
            <button
              type="button" className={`seg-btn ${ganzeDatei ? "aktiv" : ""}`}
              onClick={() => { setVon(vorschau.datei.von); setBis(vorschau.datei.bis); }}
            >ganze Datei</button>
            {monate.map((jm) => {
              const a = jm < vorschau.datei.von.slice(0, 7) ? vorschau.datei.von : `${jm}-01`;
              const e = monatsende(jm) > vorschau.datei.bis ? vorschau.datei.bis : monatsende(jm);
              const aktiv = !ganzeDatei && von === a && bis === e;
              return (
                <button key={jm} type="button" className={`seg-btn ${aktiv ? "aktiv" : ""}`} onClick={() => { setVon(a); setBis(e); }}>
                  {MONATE[Number(jm.slice(5)) - 1]} {jm.slice(2, 4)}
                </button>
              );
            })}
          </div>
        )}
        <p className="modal-hinweis">
          Im Onlinebanking die Umsätze als CSV exportieren (Commerzbank, Sparkasse, ING, DKB, Revolut, PayPal …).
          Die Datei wird nur von diesem CTRL·DECK gelesen. Vor dem Übernehmen siehst du jede Zeile.
          Zahlungen, die die Bank am {FRUEH_AB_TAG}.–31. bucht, die bei dir aber zum 1. gehören, schlage ich für den Folgemonat vor.
        </p>
      </div>

      {laeuft && !vorschau && <p className="empty">Lese die Datei …</p>}
      {fehler && <div className="form-error" role="alert"><Icon name="warnung" /> {fehler}</div>}

      {vorschau && (
        <>
          <p className="hh-import-info">
            {datumLabel(von)} bis {datumLabel(bis)}: {zeilen.length} Umsätze — {zahl.neu} neu
            {zahl.erfasst > 0 && <>, {zahl.erfasst} schon von Hand erfasst</>}
            {zahl.importiert > 0 && <>, {zahl.importiert} schon importiert</>}
            {vorschau.nichtGebucht > 0 && <>, {vorschau.nichtGebucht} vorgemerkt oder storniert (nicht gezählt)</>}
            {vorschau.uebersprungen > 0 && <>, {vorschau.uebersprungen} Zeilen ohne Datum oder Betrag übersprungen</>}.
            <span className="hh-import-spalten">
              Datei: {datumLabel(vorschau.datei.von)} bis {datumLabel(vorschau.datei.bis)}, {vorschau.datei.zeilen} Umsätze.
              Gelesen aus „{vorschau.spalten.datum}“, „{vorschau.spalten.betrag}“
              {vorschau.spalten.empfaenger && <>, „{vorschau.spalten.empfaenger}“</>}
              {vorschau.spalten.zweck && <>, „{vorschau.spalten.zweck}“</>}
            </span>
          </p>

          {zeilen.length === 0 ? (
            <p className="empty">In diesem Zeitraum stehen keine Umsätze.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table">
                <thead>
                  <tr><th></th><th>Bank</th><th>Im Buch am</th><th>Betrag</th><th>Empfänger</th><th>Kategorie</th><th>Stand</th></tr>
                </thead>
                <tbody>
                  {zeilen.map((z) => {
                    const offen = z.status !== "importiert";
                    const schiebbar = z.status === "neu" && Number(z.datum.slice(8)) >= FRUEH_AB_TAG;
                    return (
                      <tr key={z.ref} className={z.an ? "" : "hh-import-aus"}>
                        <td>
                          <input
                            type="checkbox" checked={z.an} disabled={!offen}
                            aria-label="übernehmen" onChange={(e) => setze(z.ref, { an: e.target.checked })}
                          />
                        </td>
                        <td>{datumLabel(z.datum)}</td>
                        <td>
                          {z.status === "erfasst" && z.treffer ? datumLabel(z.treffer.datum)
                            : schiebbar ? (
                              <label className="hh-import-folge" title={z.grund ?? "Zum 1. des Folgemonats buchen"}>
                                <input type="checkbox" checked={z.folge} onChange={(e) => setze(z.ref, { folge: e.target.checked })} />
                                {z.folge ? datumLabel(ersterDanach(z.datum)) : "zum 1."}
                              </label>
                            ) : z.status === "neu" ? datumLabel(z.datum) : "—"}
                        </td>
                        <td className={`buch-betrag ${z.art}`}>{z.art === "eingang" ? "+" : "−"} {euro(z.betrag)}</td>
                        <td>
                          <input
                            className="hh-import-feld" value={z.empfaenger ?? ""} title={z.notiz ?? ""}
                            onChange={(e) => setze(z.ref, { empfaenger: e.target.value || null })}
                            disabled={!offen}
                          />
                        </td>
                        <td>
                          <Waehler
                            wert={z.kategorie ?? ""} liste={kategorien} platzhalter="Kategorie"
                            className="hh-import-feld" disabled={!offen}
                            onWahl={(v) => setze(z.ref, { kategorie: v || null })}
                          />
                        </td>
                        <td className="cell-note">
                          {z.status === "neu" && (z.folge && z.grund ? <>neu · {z.grund}</> : "neu")}
                          {z.status === "importiert" && "schon importiert"}
                          {z.status === "erfasst" && z.treffer && (
                            <>schon erfasst{z.treffer.empfaenger ? ` als ${z.treffer.empfaenger}` : ""}
                              {z.treffer.datum.slice(0, 7) !== z.datum.slice(0, 7) && " (Monatswechsel)"}</>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {!konto && (
            <p className="modal-hinweis">
              Wähle oben das Konto, dann zeige ich auch, was im Haushaltsbuch steht, aber nicht auf dem Auszug.
            </p>
          )}
          {konto && vorschau.nurImBuch.length > 0 && (
            <div className="hh-import-nurbuch">
              <h4>Nur im Haushaltsbuch <span className="panel-sub">{vorschau.nurImBuch.length} Buchungen auf „{konto}“ ohne Gegenstück im Auszug</span></h4>
              <p className="modal-hinweis">
                Das können Doppeleinträge sein, Tippfehler im Betrag oder Zahlungen über ein anderes Konto.
                Nichts wird gelöscht, außer du hakst es hier an.
              </p>
              <div className="table-wrap">
                <table className="data-table">
                  <thead><tr><th>löschen</th><th>Datum</th><th>Betrag</th><th>Empfänger</th><th>Hinweis</th></tr></thead>
                  <tbody>
                    {vorschau.nurImBuch.map((n) => (
                      <tr key={n.id} className={weg.has(n.id) ? "hh-import-weg" : ""}>
                        <td>
                          <input
                            type="checkbox" checked={weg.has(n.id)} aria-label="löschen"
                            onChange={(e) => setWeg((alt) => {
                              const neu = new Set(alt);
                              if (e.target.checked) neu.add(n.id); else neu.delete(n.id);
                              return neu;
                            })}
                          />
                        </td>
                        <td>{datumLabel(n.datum)}</td>
                        <td className={`buch-betrag ${n.art}`}>{n.art === "eingang" ? "+" : "−"} {euro(n.betrag)}</td>
                        <td>{n.empfaenger ?? "—"}</td>
                        <td className="cell-note">
                          {n.rand === "anfang" && `Datei beginnt am ${datumLabel(vorschau.datei.von)} — vielleicht schon im Vormonat abgebucht`}
                          {n.rand === "ende" && `Datei endet am ${datumLabel(vorschau.datei.bis)} — vielleicht noch nicht gebucht`}
                          {!n.rand && !n.konto && "ohne Konto erfasst"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          {konto && vorschau.nurImBuch.length === 0 && (
            <p className="hh-import-info">Alles, was im Haushaltsbuch auf „{konto}“ in diesem Zeitraum steht, findet sich im Auszug.</p>
          )}

          <div className="modal-actions">
            <button className="btn ghost" onClick={onSchliessen}>Abbrechen</button>
            <button
              className="btn" onClick={uebernehmen}
              disabled={laeuft || (zahl.an === 0 && zahl.erfasst === 0 && weg.size === 0)}
            >
              <Icon name="haken" /> {zahl.an} übernehmen{weg.size > 0 && ` · ${weg.size} löschen`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
