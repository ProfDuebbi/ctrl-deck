import { useEffect, useState } from "react";
import { Icon } from "../../core/Icon";
import { useDialogTaste } from "./dialog";
import { zuB64 } from "../tresor/crypto";
import { anzeigeArt, dateiHolen, groesseText, type Datei } from "./api";

/**
 * Der Betrachter: PDF und Bilder direkt ansehen, ohne sie vorher auszupacken.
 *
 * Der Kniff liegt beim Blob. Eine verschluesselte Datei kann der Browser nicht
 * von einer URL laden — das Chiffrat liegt auf dem Server, den Schluessel hat
 * nur diese Seite. Sie wird also geholt, hier entschluesselt und als
 * `blob:`-Adresse eingehaengt. Fuer `<img>` und `<iframe>` ist das eine ganz
 * gewoehnliche Quelle, und der Klartext hat den Browser nie verlassen.
 *
 * Die Adresse wird beim Schliessen wieder freigegeben. Ohne das haelt der
 * Browser jede je geoeffnete Datei im Speicher, bis die Seite neu laedt — bei
 * einem Ordner voller Scans ist das schnell dreistellig in Megabyte.
 *
 * Es sind zwei Adressen, weil Zeigen und Herunterladen Verschiedenes brauchen:
 * Zum Zeigen muss der Typ stimmen, und der ist auf Harmloses beschraenkt (siehe
 * `anzeigeArt`). Der Knopf zum Herunterladen traegt dagegen nie einen Typ, den
 * ein Browser ausfuehren koennte — auch nicht in einem eigenen Tab.
 */
export function Vorschau({
  datei, schluessel, onClose,
}: {
  datei: Datei;
  schluessel: CryptoKey | null;
  onClose: () => void;
}) {
  const [adressen, setAdressen] = useState<{ zeigen: string | null; laden: string } | null>(null);
  const [fehler, setFehler] = useState<string | null>(null);
  const anzeige = anzeigeArt(datei.typ);

  useDialogTaste(onClose);

  useEffect(() => {
    const angelegt: string[] = [];
    let verworfen = false;
    const blobAdresse = (inhalt: ArrayBuffer, typ: string) => {
      const adresse = URL.createObjectURL(new Blob([inhalt], { type: typ }));
      angelegt.push(adresse);
      return adresse;
    };

    dateiHolen(datei, schluessel)
      .then((inhalt) => {
        // Kam die Antwort erst nach dem Schliessen, gibt es niemanden mehr,
        // der die Adresse je freigäbe — dann gar nicht erst eine anlegen.
        if (verworfen) return;
        const art = anzeigeArt(datei.typ);
        setAdressen({
          zeigen: !art ? null
            : art.adresse === "data" ? `data:${art.typ};base64,${zuB64(inhalt)}`
            : blobAdresse(inhalt, art.typ),
          laden: blobAdresse(inhalt, "application/octet-stream"),
        });
      })
      .catch((e) => {
        if (!verworfen) setFehler(e instanceof Error ? e.message : "Die Datei ließ sich nicht öffnen.");
      });

    return () => {
      verworfen = true;
      for (const adresse of angelegt) URL.revokeObjectURL(adresse);
    };
  }, [datei, schluessel]);

  return (
    <div className="dk-vorschau-huelle" onClick={onClose}>
      <div
        className="dk-vorschau"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label={datei.name}
      >
        <div className="dk-vorschau-kopf">
          <span className="dk-vorschau-name">{datei.name}</span>
          <span className="dk-vorschau-meta">{groesseText(datei.groesse)}</span>
          {adressen && (
            <a className="btn ghost small" href={adressen.laden} download={datei.name}>
              <Icon name="export" /> Herunterladen
            </a>
          )}
          <button className="icon-btn" onClick={onClose} aria-label="Schließen">
            <Icon name="schliessen" />
          </button>
        </div>

        <div className="dk-vorschau-buehne">
          {fehler && <p className="empty"><Icon name="warnung" /> {fehler}</p>}
          {!fehler && !adressen && <p className="empty">wird geöffnet…</p>}
          {!fehler && adressen && !adressen.zeigen && (
            <p className="empty">
              Diesen Dateityp kann der Browser nicht anzeigen — lade sie herunter,
              dann öffnet sie das Programm, das dafür da ist.
            </p>
          )}
          {!fehler && adressen?.zeigen && anzeige?.art === "bild" && (
            <img src={adressen.zeigen} alt={datei.name} />
          )}
          {!fehler && adressen?.zeigen && anzeige?.art === "pdf" && (
            <iframe src={adressen.zeigen} title={datei.name} />
          )}
        </div>
      </div>
    </div>
  );
}
