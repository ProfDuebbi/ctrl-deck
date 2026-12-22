import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  su, fmtHM, fmtClock, mondayOf, addDays, addMonths, localDate, dauerAusFormular,
  spanne, monatKurz,
  type TimeEntry, type Status, type Project, type Stats, type VerlaufRow, type Zeitraum,
} from "./api";
import { ProjektePanel } from "./Projects";
import { useConfirm } from "../../core/ui";
import { useAktion } from "../../core/aktion";
import { Icon } from "../../core/Icon";

const QUELLE_LABEL: Record<string, string> = { stempel: "Stempel", manuell: "Manuell", uebertrag: "Übertrag" };

/** Frisches Formular. Als Funktion, damit das Datum auch dann stimmt, wenn die
 *  App ueber Mitternacht offen bleibt — sonst klebt es am Ladetag fest. */
const leeresFormular = (projektId = "") => ({
  datum: localDate(new Date()), von: "", bis: "", dauer: "", getippt: false, notiz: "", projektId,
});

export function View() {
  const confirm = useConfirm();
  const [art, setArt] = useState<Zeitraum>("woche");
  const [anker, setAnker] = useState<Date>(() => new Date());
  const [filterProjekt, setFilterProjekt] = useState<number | null>(null);

  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [verlauf, setVerlauf] = useState<VerlaufRow[]>([]);
  const [status, setStatus] = useState<Status>({ running: false, since: null, elapsedMin: 0, projektId: null });

  const [tick, setTick] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [form, setForm] = useState(leeresFormular());
  /** Der Eintrag, wie er gespeichert ist — daran haengt, ob die Dauer neu gerechnet wird. */
  const [alt, setAlt] = useState<TimeEntry | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [stempelProjekt, setStempelProjekt] = useState<string>("");

  const datumRef = useRef<HTMLInputElement>(null);
  const vonRef = useRef<HTMLInputElement>(null);
  const bisRef = useRef<HTMLInputElement>(null);
  const dauerRef = useRef<HTMLInputElement>(null);

  const flash = (m: string) => { setToast(m); setTimeout(() => setToast(null), 3500); };
  const { laeuft, ausfuehren } = useAktion(flash);

  const { from, to, label } = useMemo(() => spanne(art, anker), [art, anker]);

  const reloadEntries = useCallback(
    () => su.entries(from, to, filterProjekt).then(setEntries),
    [from, to, filterProjekt]
  );
  const reloadStats = useCallback(() => su.stats(from, to).then(setStats), [from, to]);
  const reloadVerlauf = useCallback(
    () => su.verlauf(filterProjekt).then(setVerlauf),
    [filterProjekt]
  );
  const reloadProjects = useCallback(() => su.projects(true).then(setProjects), []);
  const reloadStatus = useCallback(() => su.status().then(setStatus), []);

  useEffect(() => { reloadEntries(); reloadStats(); }, [reloadEntries, reloadStats]);
  useEffect(() => { reloadVerlauf(); }, [reloadVerlauf]);
  useEffect(() => { reloadProjects(); }, [reloadProjects]);
  useEffect(() => {
    reloadStatus();
    const s = setInterval(reloadStatus, 20000); // gelegentlich mit Server abgleichen
    const t = setInterval(() => setTick((x) => x + 1), 1000); // Sekundentakt fuer Live-Timer
    return () => { clearInterval(s); clearInterval(t); };
  }, [reloadStatus]);

  // Das zuletzt gestempelte Projekt als Vorauswahl — meistens macht man weiter.
  useEffect(() => {
    if (stempelProjekt || projects.length === 0) return;
    const aktiv = projects.filter((p) => !p.archiviert);
    if (aktiv.length) setStempelProjekt(String(status.projektId ?? aktiv[0].id));
  }, [projects, status.projektId, stempelProjekt]);

  // Auch das Formular startet auf dem naheliegendsten Projekt statt auf "ohne".
  // Nur einmalig — eine spaetere bewusste Wahl von "ohne Projekt" bleibt stehen.
  const formVorbelegt = useRef(false);
  useEffect(() => {
    if (formVorbelegt.current || projects.length === 0) return;
    const aktiv = projects.filter((p) => !p.archiviert);
    if (!aktiv.length) return;
    formVorbelegt.current = true;
    setForm((f) => (f.projektId ? f : { ...f, projektId: String(aktiv[0].id) }));
  }, [projects]);

  const aktiveProjekte = useMemo(() => projects.filter((p) => !p.archiviert), [projects]);
  const summeMin = useMemo(() => entries.reduce((s, e) => s + e.minuten, 0), [entries]);
  const laufendesProjekt = projects.find((p) => p.id === status.projektId) ?? null;
  const liveSec = status.running && status.since ? Math.max(0, Math.floor((Date.now() - status.since) / 1000)) : 0;
  void tick; // erzwingt Re-Render im Sekundentakt

  const alles = async () => { await Promise.all([reloadEntries(), reloadStats(), reloadVerlauf(), reloadProjects()]); };

  // --- Stempeluhr ---------------------------------------------------------

  async function ausstempeln() {
    const r = await su.punchOut();
    await Promise.all([reloadStatus(), alles()]);
    flash(`Ausgestempelt: ${fmtHM(r.minuten)} erfasst.`);
  }

  async function einstempeln(projektId: number | null) {
    await su.punchIn(projektId);
    setStempelProjekt(projektId ? String(projektId) : "");
    await reloadStatus();
    const p = projects.find((x) => x.id === projektId);
    flash(p ? `Eingestempelt auf ${p.name}.` : "Eingestempelt. Die Zeit läuft.");
  }

  const punch = () =>
    ausfuehren(() => (status.running ? ausstempeln() : einstempeln(Number(stempelProjekt) || null)));

  async function wechsle(projektId: number) {
    const r = await su.punchSwitch(projektId);
    setStempelProjekt(String(projektId));
    await Promise.all([reloadStatus(), alles()]);
    const p = projects.find((x) => x.id === projektId);
    flash(r.vorher ? `${fmtHM(r.vorher.minuten)} gebucht — weiter auf ${p?.name}.` : `Eingestempelt auf ${p?.name}.`);
  }

  /** Einstempeln, oder — wenn schon etwas laeuft — umsteigen. */
  const starteProjekt = (projektId: number) =>
    ausfuehren(() => (status.running ? wechsle(projektId) : einstempeln(projektId)));

  // --- Formular -----------------------------------------------------------

  const upd = (patch: Partial<typeof form>) => { setForm({ ...form, ...patch }); setFormError(null); };
  /** Uhrzeit geaendert: Beim Bearbeiten laeuft die angezeigte Dauer mit, solange sie niemand getippt hat. */
  const updZeit = (patch: { von?: string; bis?: string }) => {
    const neu = { ...form, ...patch };
    if (alt && !form.getippt) {
      const d = dauerAusFormular(neu, alt);
      neu.dauer = "minuten" in d ? String(d.minuten) : "";
    }
    upd(neu);
  };
  const leeren = () => { setAlt(null); setFormError(null); setForm(leeresFormular(form.projektId)); }; // Projekt bleibt stehen
  const fail = (msg: string, el?: HTMLInputElement | null) => { setFormError(msg); el?.focus(); };

  async function submit(e: React.FormEvent) {
    e.preventDefault();

    // Ein nur teilweise ausgefuelltes date/time-Feld liefert value === "": das Feld
    // sieht gefuellt aus, der Code bekommt aber nichts. Ohne diese Pruefung waere
    // der Klick auf "Hinzufuegen" wirkungslos, ohne dass jemand merkt warum.
    if (datumRef.current?.validity.badInput)
      return fail("Das Datum ist unvollständig — bitte Tag, Monat und Jahr angeben.", datumRef.current);
    if (!form.datum) return fail("Bitte ein Datum angeben.", datumRef.current);

    const vonBad = !!vonRef.current?.validity.badInput;
    const bisBad = !!bisRef.current?.validity.badInput;
    if (vonBad || bisBad)
      return fail("Die Uhrzeit ist unvollständig — bitte Stunde und Minute angeben.", vonBad ? vonRef.current : bisRef.current);

    const ergebnis = dauerAusFormular(form, alt);
    if ("fehler" in ergebnis)
      return fail(ergebnis.fehler, { von: vonRef, bis: bisRef, dauer: dauerRef }[ergebnis.feld].current);
    const { minuten } = ergebnis;

    const payload = {
      datum: form.datum,
      start: form.von || null,
      ende: form.bis || null,
      minuten,
      notiz: form.notiz || null,
      projektId: Number(form.projektId) || null,
    };
    await ausfuehren(async () => {
      if (alt) await su.update(alt.id, payload);
      else await su.create(payload);
      leeren();
      await alles();
      flash(`Eintrag ${alt ? "aktualisiert" : "gespeichert"}: ${fmtHM(minuten)}.`);
    });
  }

  function edit(r: TimeEntry) {
    setAlt(r);
    setFormError(null);
    setForm({
      datum: r.datum,
      von: r.start ?? "",
      bis: r.ende ?? "",
      dauer: String(r.minuten),
      getippt: false,
      notiz: r.notiz ?? "",
      projektId: r.projekt_id ? String(r.projekt_id) : "",
    });
    datumRef.current?.focus();
  }

  async function del(id: number) {
    const ok = await confirm({ title: "Eintrag löschen", message: "Diesen Zeiteintrag wirklich löschen?", confirmLabel: "Löschen", danger: true });
    if (!ok) return;
    await ausfuehren(async () => {
      await su.remove(id);
      if (alt?.id === id) leeren();
      await alles();
      flash("Eintrag gelöscht.");
    });
  }

  // --- Navigation ---------------------------------------------------------

  const blaettern = (richtung: number) =>
    setAnker(art === "monat" ? addMonths(anker, richtung) : addDays(anker, richtung * 7));
  const istJetzt =
    art === "gesamt" ||
    (art === "woche"
      ? localDate(mondayOf(anker)) === localDate(mondayOf(new Date()))
      : anker.getFullYear() === new Date().getFullYear() && anker.getMonth() === new Date().getMonth());

  const maxVerlauf = Math.max(1, ...verlauf.map((v) => v.minuten));

  return (
    <div className="module-view">
      {/* Stempeluhr */}
      <div className={`punch-card ${status.running ? "running" : ""}`}>
        <div className="punch-info">
          <span className="punch-state">
            {status.running ? <><span className="live-dot" /> {laufendesProjekt?.name ?? "Eingestempelt"}</> : "Ausgestempelt"}
          </span>
          <span className="punch-timer">{status.running ? fmtClock(liveSec) : "00:00:00"}</span>
        </div>
        <div className="punch-controls">
          {!status.running && (
            <select
              className="proj-select"
              value={stempelProjekt}
              onChange={(e) => setStempelProjekt(e.target.value)}
              title="Projekt"
            >
              <option value="">— ohne Projekt —</option>
              {aktiveProjekte.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          )}
          <button className={`btn punch-btn ${status.running ? "stop" : ""}`} onClick={punch} disabled={laeuft}>
            {status.running ? <><Icon name="stopp" /> Ausstempeln</> : <><Icon name="abspielen" /> Einstempeln</>}
          </button>
        </div>
      </div>

      {/* Laufendes Projekt wechseln, ohne aus- und wieder einzustempeln */}
      {status.running && aktiveProjekte.length > 1 && (
        <div className="switch-bar">
          <span className="switch-lbl">Wechseln zu:</span>
          {aktiveProjekte
            .filter((p) => p.id !== status.projektId)
            .map((p) => (
              <button key={p.id} className={`chip p-${p.farbe}`} disabled={laeuft} onClick={() => starteProjekt(p.id)}>
                {p.name}
              </button>
            ))}
        </div>
      )}

      {/* Projekte: eroeffnen, beenden, direkt draufstempeln */}
      <ProjektePanel
        projects={projects}
        laufendId={status.projektId}
        laeuft={status.running}
        onStarten={async (id) => { await starteProjekt(id); }}
        onAusstempeln={ausstempeln}
        onChanged={alles}
      />

      {/* Zeitraum + Summe */}
      <div className="view-toolbar">
        <div className="zeitraum-wahl">
          {(["woche", "monat", "gesamt"] as Zeitraum[]).map((z) => (
            <button
              key={z}
              className={`seg-btn ${art === z ? "aktiv" : ""}`}
              onClick={() => { setArt(z); setAnker(new Date()); }}
            >
              {z === "woche" ? "Woche" : z === "monat" ? "Monat" : "Gesamt"}
            </button>
          ))}
        </div>
        {art !== "gesamt" && (
          <div className="week-nav">
            <button className="icon-btn" onClick={() => blaettern(-1)} aria-label="Vorherige Woche"><Icon name="zurueck" /></button>
            <span className="week-label">{label}</span>
            <button className="icon-btn" onClick={() => blaettern(1)} aria-label="Nächste Woche"><Icon name="vor" /></button>
            {!istJetzt && <button className="btn ghost small" onClick={() => setAnker(new Date())}>heute</button>}
          </div>
        )}
        <div className="week-sum">
          {filterProjekt ? projects.find((p) => p.id === filterProjekt)?.name : "Gesamt"}:{" "}
          <strong className="grad">{fmtHM(summeMin)}</strong>
          {status.running && <span className="week-live"> + läuft {fmtClock(liveSec)}</span>}
        </div>
      </div>

      {/* Auswertung: wo steckt die Zeit? */}
      <div className="panel proj-uebersicht">
        <div className="panel-head">
          <h3>Zeit je Projekt <span className="panel-sub">({label})</span></h3>
        </div>
        {stats && stats.proProjekt.length > 0 ? (
          <ul className="proj-balken">
            {stats.proProjekt.map((s) => {
              const max = Math.max(...stats.proProjekt.map((x) => x.minuten), 1);
              const aktiv = filterProjekt === s.id;
              return (
                <li key={s.id}>
                  <button
                    className={`balken-zeile ${aktiv ? "aktiv" : ""}`}
                    title={aktiv ? "Filter aufheben" : `Nur ${s.name} anzeigen`}
                    onClick={() => setFilterProjekt(aktiv ? null : s.id)}
                  >
                    <span className="balken-name">
                      <span className={`proj-punkt p-${s.farbe}`} />
                      {s.name}
                      {/* Ein beendetes Projekt zaehlt weiter mit — das soll man hier sehen. */}
                      {s.archiviert ? <span className="proj-tag">beendet</span> : null}
                    </span>
                    <span className="balken-spur">
                      <span className={`balken-fuell p-${s.farbe}`} style={{ width: `${(s.minuten / max) * 100}%` }} />
                    </span>
                    <span className="balken-wert">{fmtHM(s.minuten)}</span>
                  </button>
                </li>
              );
            })}
            {stats.ohneProjekt.minuten > 0 && (
              <li className="ohne-projekt">
                ohne Projekt: {fmtHM(stats.ohneProjekt.minuten)} ({stats.ohneProjekt.eintraege} Einträge)
              </li>
            )}
          </ul>
        ) : (
          <p className="empty">In diesem Zeitraum wurde nichts erfasst.</p>
        )}
      </div>

      {/* Verlauf ueber Monate */}
      {verlauf.length > 1 && (
        <div className="panel">
          <div className="panel-head">
            <h3>
              Verlauf{" "}
              <span className="panel-sub">
                {filterProjekt ? projects.find((p) => p.id === filterProjekt)?.name : "alle Projekte"} · pro Monat
              </span>
            </h3>
          </div>
          <div className="verlauf">
            {verlauf.map((v) => (
              <div key={v.monat} className="verlauf-saeule" title={`${monatKurz(v.monat)}: ${fmtHM(v.minuten)}`}>
                <div className="verlauf-bar" style={{ height: `${Math.max(4, (v.minuten / maxVerlauf) * 100)}%` }} />
                <span className="verlauf-lbl">{monatKurz(v.monat)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Manueller Eintrag */}
      <form className={`entry-form ${formError ? "has-error" : ""}`} onSubmit={submit} noValidate>
        <input ref={datumRef} type="date" title="Datum" value={form.datum} onChange={(e) => upd({ datum: e.target.value })} />
        <input ref={vonRef} type="time" title="von" value={form.von} onChange={(e) => updZeit({ von: e.target.value })} />
        <input ref={bisRef} type="time" title="bis" value={form.bis} onChange={(e) => updZeit({ bis: e.target.value })} />
        <input ref={dauerRef} inputMode="numeric" title="Dauer in Minuten" placeholder="oder Dauer (Min)" value={form.dauer} onChange={(e) => upd({ dauer: e.target.value, getippt: true })} style={{ maxWidth: 140 }} />
        <select title="Projekt" value={form.projektId} onChange={(e) => upd({ projektId: e.target.value })}>
          <option value="">— ohne Projekt —</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>{p.name}{p.archiviert ? " (Archiv)" : ""}</option>
          ))}
        </select>
        <input className="wide" placeholder="Notiz — woran hast du gearbeitet?" value={form.notiz} onChange={(e) => upd({ notiz: e.target.value })} />
        <button className="btn" type="submit" disabled={laeuft}>{alt ? "Speichern" : <><Icon name="plus" /> Hinzufügen</>}</button>
        {alt && (
          <button type="button" className="btn ghost" onClick={leeren}>
            Abbrechen
          </button>
        )}
      </form>
      {formError && <div className="form-error" role="alert"><Icon name="warnung" /> {formError}</div>}

      {/* Tabelle */}
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr><th>Datum</th><th>Start</th><th>Ende</th><th>Dauer</th><th>Projekt</th><th>Quelle</th><th>Notiz</th><th>Aktionen</th></tr>
          </thead>
          <tbody>
            {entries.map((r) => (
              <tr key={r.id} className={r.quelle === "uebertrag" ? "rest-row" : ""}>
                <td>{r.datum}</td>
                <td>{r.start ?? "–"}</td>
                <td>{r.ende ?? "–"}</td>
                <td>{fmtHM(r.minuten)}</td>
                <td>
                  {r.projektName
                    ? <span className={`chip p-${r.projektFarbe ?? "blue"}`}>{r.projektName}</span>
                    : <span className="text-faint">–</span>}
                </td>
                <td><span className={`q-badge q-${r.quelle}`}>{QUELLE_LABEL[r.quelle]}</span></td>
                <td className="cell-note">{r.notiz}</td>
                <td className="cell-actions">
                  <button className="icon-btn" title="Bearbeiten" onClick={() => edit(r)}><Icon name="bearbeiten" /></button>
                  <button className="icon-btn danger" title="Löschen" onClick={() => del(r.id)}><Icon name="loeschen" /></button>
                </td>
              </tr>
            ))}
            {entries.length === 0 && <tr><td colSpan={8} className="empty">Keine Einträge in diesem Zeitraum.</td></tr>}
          </tbody>
        </table>
      </div>

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
