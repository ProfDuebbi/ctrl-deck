import { useCallback, useEffect, useRef, useState } from "react";
import { useAktion } from "../../core/aktion";
import { Icon } from "../../core/Icon";
import { Modal } from "../../core/ui";
import { wiederherstellungsSchluessel } from "./crypto";
import { LadeFehler } from "./LadeFehler";
import { aktualisiereStatus } from "./statusStore";
import { entsperren } from "./vault";
import { FRIST_SEKUNDEN, kopiereFluechtig } from "./zwischenablage";
import {
  mitSchluesselOeffnen, passwortAendern, tr, tresorEinrichten, tresorOeffnen, verschluesseltesAnderswo,
  type Anderswo, type TresorMeta,
} from "./api";

/**
 * Alles, was mit dem Schloss selbst zu tun hat: einrichten, entsperren,
 * Passwort wechseln, Wiederherstellungsschluessel zeigen.
 */

const MIN_LAENGE = 10;

/** Grobe Einschaetzung — keine Wissenschaft, nur ein ehrlicher Wink. */
function guete(pw: string): { stufe: 0 | 1 | 2 | 3; text: string } {
  if (pw.length < MIN_LAENGE) return { stufe: 0, text: `noch ${MIN_LAENGE - pw.length} Zeichen` };
  const arten = [/[a-z]/, /[A-Z]/, /\d/, /[^\w]/].filter((r) => r.test(pw)).length;
  if (pw.length >= 20 || (pw.length >= 14 && arten >= 3)) return { stufe: 3, text: "stark" };
  if (pw.length >= 12 && arten >= 2) return { stufe: 2, text: "brauchbar" };
  return { stufe: 1, text: "schwach — lieber ein paar Wörter aneinanderreihen" };
}

// --- Wiederherstellungsschluessel ----------------------------------------

export function SchluesselAnzeige({
  schluessel, onSchliessen, ersteinrichtung,
}: { schluessel: string; onSchliessen: () => void; ersteinrichtung?: boolean }) {
  const [kopiert, setKopiert] = useState(false);
  const [verstanden, setVerstanden] = useState(!ersteinrichtung);

  async function kopieren() {
    try {
      // Dieser Schluessel oeffnet alles. Er darf erst recht nicht liegen bleiben.
      await kopiereFluechtig(schluessel);
      setKopiert(true);
      setTimeout(() => setKopiert(false), 4000);
    } catch {
      setKopiert(false);
    }
  }

  return (
    <Modal title="Wiederherstellungsschlüssel" onClose={verstanden ? onSchliessen : () => {}}>
      <p className="modal-msg">
        Damit kommst du auch dann an deine Daten, wenn du das Master-Passwort vergisst.
        Es ist der einzige Ersatz — ohne Passwort und ohne diesen Schlüssel ist der Inhalt
        des Tresors endgültig verloren.
      </p>
      <div className="tresor-recovery">{schluessel}</div>
      <p className="tresor-hinweis">
        <Icon name="warnung" /> Ausdrucken oder handschriftlich notieren und getrennt vom Rechner
        aufbewahren. Eine Datei auf derselben Platte hebt den Schutz wieder auf.
      </p>
      {ersteinrichtung && (
        <label className="check-lbl" style={{ marginTop: 4 }}>
          <input type="checkbox" checked={verstanden} onChange={(e) => setVerstanden(e.target.checked)} />
          Ich habe den Schlüssel sicher notiert.
        </label>
      )}
      <div className="modal-actions">
        <button className="btn ghost" onClick={kopieren}>
          <Icon name="kopieren" /> {kopiert ? `Kopiert · wird in ${FRIST_SEKUNDEN} s geleert` : "In die Zwischenablage"}
        </button>
        <button className="btn" onClick={onSchliessen} disabled={!verstanden}>
          Fertig
        </button>
      </div>
    </Modal>
  );
}

// --- Ersteinrichtung ------------------------------------------------------

export function Einrichten({ onFertig }: { onFertig: (meta: TresorMeta) => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const [fertig, setFertig] = useState<{ recovery: string; meta: TresorMeta } | null>(null);
  const { laeuft, ausfuehren } = useAktion(setFehler);

  const g = guete(pw);

  async function anlegen(e: React.FormEvent) {
    e.preventDefault();
    if (pw.length < MIN_LAENGE) return setFehler(`Das Passwort braucht mindestens ${MIN_LAENGE} Zeichen.`);
    if (pw !== pw2) return setFehler("Die beiden Eingaben stimmen nicht überein.");
    setFehler(null);
    await ausfuehren(async () => {
      const { dek, meta } = await tresorEinrichten(pw);
      setFertig({ recovery: await wiederherstellungsSchluessel(dek), meta });
      entsperren(dek);
    });
  }

  return (
    <div className="module-view">
      <div className="panel tresor-tor">
        <div className="tresor-tor-ico"><Icon name="tresor" /></div>
        <h2 className="tresor-tor-titel">Tresor einrichten</h2>
        <p className="tresor-tor-text">
          Steuer-ID, Sozialversicherungsnummer, Ausweisnummern — hier liegen sie verschlüsselt.
          Vergeben wird ein Master-Passwort, aus dem der Schlüssel entsteht. Es wird nirgends
          gespeichert und verlässt diesen Rechner nicht. Nimm bitte ein <strong>anderes</strong> als
          dein Anmeldepasswort: dieses hier bekommt der Server nie zu sehen, und genau das ist der
          Schutz.
        </p>
        <form className="tresor-tor-form" onSubmit={anlegen}>
          <input
            type="password"
            autoFocus
            autoComplete="new-password"
            placeholder="Master-Passwort"
            value={pw}
            onChange={(e) => { setPw(e.target.value); setFehler(null); }}
          />
          {pw.length > 0 && (
            <div className={`tresor-guete s${g.stufe}`}>
              <span className="tresor-guete-balken"><i /><i /><i /></span>
              {g.text}
            </div>
          )}
          <input
            type="password"
            autoComplete="new-password"
            placeholder="Passwort wiederholen"
            value={pw2}
            onChange={(e) => { setPw2(e.target.value); setFehler(null); }}
          />
          <button className="btn" type="submit" disabled={laeuft}>
            {laeuft ? "Schlüssel wird erzeugt…" : "Tresor anlegen"}
          </button>
        </form>
        {fehler && <div className="form-error" role="alert"><Icon name="warnung" /> {fehler}</div>}
        <p className="tresor-hinweis">
          <Icon name="warnung" /> Ein vergessenes Passwort kann niemand zurücksetzen — auch dieses
          Programm nicht. Gleich nach dem Anlegen bekommst du einen Wiederherstellungsschlüssel.
        </p>
      </div>

      {fertig && (
        <SchluesselAnzeige schluessel={fertig.recovery} ersteinrichtung onSchliessen={() => onFertig(fertig.meta)} />
      )}
    </div>
  );
}

// --- Entsperren -----------------------------------------------------------

export function Entsperren({
  onZurueckgesetzt, onEntsperrt,
}: { onZurueckgesetzt: () => void; onEntsperrt: (mitSchluessel: boolean) => void }) {
  const [pw, setPw] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const { laeuft, ausfuehren } = useAktion(setFehler);
  const [notausgang, setNotausgang] = useState(false);
  const [recovery, setRecovery] = useState("");
  const [reset, setReset] = useState(false);

  async function oeffnen(e: React.FormEvent) {
    e.preventDefault();
    setFehler(null);
    await ausfuehren(async () => {
      const key = await tresorOeffnen(pw);
      onEntsperrt(false);
      entsperren(key);
    });
  }

  async function mitSchluessel(e: React.FormEvent) {
    e.preventDefault();
    setFehler(null);
    await ausfuehren(async () => {
      const key = await mitSchluesselOeffnen(recovery);
      onEntsperrt(true);
      entsperren(key);
    });
  }

  return (
    <div className="module-view">
      <div className="panel tresor-tor">
        <div className="tresor-tor-ico"><Icon name="schloss" /></div>
        <h2 className="tresor-tor-titel">Tresor ist verschlossen</h2>
        <p className="tresor-tor-text">
          {notausgang
            ? "Gib den Wiederherstellungsschlüssel ein, den du beim Einrichten notiert hast."
            : "Master-Passwort eingeben, um die Einträge zu entschlüsseln."}
        </p>

        {!notausgang ? (
          <form className="tresor-tor-form" onSubmit={oeffnen}>
            <input
              type="password"
              autoFocus
              autoComplete="current-password"
              placeholder="Master-Passwort"
              value={pw}
              onChange={(e) => { setPw(e.target.value); setFehler(null); }}
            />
            <button className="btn" type="submit" disabled={laeuft || !pw}>
              {laeuft ? "Entschlüsseln…" : <><Icon name="schloss-offen" /> Entsperren</>}
            </button>
          </form>
        ) : (
          <form className="tresor-tor-form" onSubmit={mitSchluessel}>
            <textarea
              className="tresor-recovery-eingabe"
              autoFocus
              rows={3}
              spellCheck={false}
              placeholder="XXXXX-XXXXX-XXXXX-…"
              value={recovery}
              onChange={(e) => { setRecovery(e.target.value); setFehler(null); }}
            />
            <button className="btn" type="submit" disabled={laeuft || !recovery.trim()}>
              {laeuft ? "Prüfen…" : <><Icon name="schluessel" /> Mit Schlüssel entsperren</>}
            </button>
          </form>
        )}

        {fehler && <div className="form-error" role="alert"><Icon name="warnung" /> {fehler}</div>}

        <div className="tresor-tor-fuss">
          <button className="back-link" onClick={() => { setNotausgang(!notausgang); setFehler(null); }}>
            {notausgang ? "Zurück zum Passwort" : "Passwort vergessen?"}
          </button>
          <button className="back-link danger" onClick={() => setReset(true)}>
            Tresor zurücksetzen
          </button>
        </div>
      </div>

      {reset && <Zuruecksetzen onSchliessen={() => setReset(false)} onFertig={onZurueckgesetzt} />}
    </div>
  );
}

const zahlwort = (n: number, eins: string, viele: string) => (n === 1 ? eins : `${n} ${viele}`);

/** Etwa „2 verschluesselte Notizen und ein verschluesseltes Dokument"; leer, wenn es keine gibt. */
function anderswoText({ notizen, dokumente }: Anderswo): string {
  return [
    notizen.length && zahlwort(notizen.length, "eine verschlüsselte Notiz", "verschlüsselte Notizen"),
    dokumente.length && zahlwort(dokumente.length, "ein verschlüsseltes Dokument", "verschlüsselte Dokumente"),
  ].filter(Boolean).join(" und ");
}

/**
 * Der Notausgang. Er sagt vorher, was er alles kostet — auch das, was NICHT
 * geloescht wird: Notizen und Dokumente haengen am selben Schluessel und waeren
 * danach noch da, aber fuer immer unlesbar.
 */
function Zuruecksetzen({ onSchliessen, onFertig }: { onSchliessen: () => void; onFertig: () => void }) {
  const [wort, setWort] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const [anderswo, setAnderswo] = useState<Anderswo | null>(null);
  const [ladeFehler, setLadeFehler] = useState(false);
  const { laeuft, ausfuehren } = useAktion(setFehler);

  const zaehlen = useCallback(() => {
    setLadeFehler(false);
    verschluesseltesAnderswo().then(setAnderswo).catch(() => setLadeFehler(true));
  }, []);
  useEffect(zaehlen, [zaehlen]);

  const loeschen = () => ausfuehren(async () => {
    setFehler(null);
    await tr.zuruecksetzen();
    void aktualisiereStatus();
    onFertig();
  });
  const betroffen = anderswo && anderswoText(anderswo);

  return (
    <Modal title="Tresor zurücksetzen" onClose={onSchliessen}>
      <p className="modal-msg">
        Damit werden alle Einträge und Anhänge gelöscht. Ohne Passwort oder
        Wiederherstellungsschlüssel lassen sie sich nicht mehr entschlüsseln — es bleibt also
        nichts Brauchbares zurück. Wiederherstellen kann man das nur noch aus einer Sicherung
        im Backup-Bereich.
      </p>
      {ladeFehler ? (
        <LadeFehler
          text="Ob Notizen oder Dokumente betroffen sind, ließ sich nicht feststellen."
          onErneut={zaehlen}
        />
      ) : anderswo === null ? (
        <p className="modal-msg">Notizen und Dokumente werden geprüft…</p>
      ) : betroffen ? (
        <p className="tresor-hinweis" role="alert">
          <Icon name="warnung" /> Am selben Schlüssel hängen außerdem: {betroffen} (der Papierkorb zählt mit).
          Gelöscht wird davon nichts, aber mit dem Schlüssel verschwindet auch der Zugang: Der Inhalt ist
          danach für immer unlesbar, auch mit dem bisherigen Passwort.
        </p>
      ) : null}
      <p className="modal-msg">
        Zum Bestätigen bitte <b>LÖSCHEN</b> eintippen:
      </p>
      <input
        className="tresor-reset-eingabe"
        autoFocus
        value={wort}
        onChange={(e) => setWort(e.target.value)}
      />
      {fehler && <div className="form-error" role="alert"><Icon name="warnung" /> {fehler}</div>}
      <div className="modal-actions">
        <button className="btn ghost" onClick={onSchliessen}>Abbrechen</button>
        <button
          className="btn btn-danger"
          disabled={laeuft || anderswo === null || wort.trim().toUpperCase() !== "LÖSCHEN"}
          onClick={() => void loeschen()}
        >
          Endgültig löschen
        </button>
      </div>
    </Modal>
  );
}

// --- Passwort wechseln ----------------------------------------------------

export function PasswortWechseln({
  dek, meta, onFertig, onSchliessen,
}: { dek: CryptoKey; meta: TresorMeta; onFertig: (m: TresorMeta) => void; onSchliessen: () => void }) {
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const { laeuft, ausfuehren } = useAktion(setFehler);
  const feld = useRef<HTMLInputElement>(null);

  const g = guete(pw);

  async function speichern(e: React.FormEvent) {
    e.preventDefault();
    if (pw.length < MIN_LAENGE) return setFehler(`Das Passwort braucht mindestens ${MIN_LAENGE} Zeichen.`);
    if (pw !== pw2) return setFehler("Die beiden Eingaben stimmen nicht überein.");
    setFehler(null);
    if (!(await ausfuehren(async () => onFertig(await passwortAendern(dek, pw, meta))))) feld.current?.focus();
  }

  return (
    <Modal title="Master-Passwort ändern" onClose={onSchliessen}>
      <p className="modal-msg">
        Die Einträge selbst bleiben unangetastet — nur der Schlüssel wird neu verschlossen.
        Der Wiederherstellungsschlüssel gilt weiterhin.
      </p>
      <form className="tresor-tor-form" onSubmit={speichern}>
        <input
          ref={feld}
          type="password"
          autoComplete="new-password"
          placeholder="Neues Master-Passwort"
          value={pw}
          onChange={(e) => { setPw(e.target.value); setFehler(null); }}
        />
        {pw.length > 0 && (
          <div className={`tresor-guete s${g.stufe}`}>
            <span className="tresor-guete-balken"><i /><i /><i /></span>
            {g.text}
          </div>
        )}
        <input
          type="password"
          autoComplete="new-password"
          placeholder="Wiederholen"
          value={pw2}
          onChange={(e) => { setPw2(e.target.value); setFehler(null); }}
        />
        {fehler && <div className="form-error" role="alert"><Icon name="warnung" /> {fehler}</div>}
        <div className="modal-actions">
          <button type="button" className="btn ghost" onClick={onSchliessen}>Abbrechen</button>
          <button className="btn" type="submit" disabled={laeuft}>
            {laeuft ? "Wird gewechselt…" : "Passwort ändern"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
