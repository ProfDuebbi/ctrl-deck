import { Icon } from "../../core/Icon";

/**
 * Was Verschluesseln NICHT leistet.
 *
 * Eine Sicherung von gestern enthaelt den Text von gestern, und den kann
 * niemand nachtraeglich verschluesseln. Wer etwas Vertrauliches umstellt,
 * sollte das in diesem Moment erfahren und nicht erst, wenn eine alte
 * Sicherung in falsche Haende geraet.
 */
export function SicherungsHinweis() {
  return (
    <p className="tresor-hinweis">
      <Icon name="warnung" /> Verschlüsselt wird ab dem Speichern. In Sicherungen von früher steht der
      bisherige Inhalt weiter lesbar, auch in Kopien auf anderen Laufwerken. Lösch sie im
      Backup-Bereich, wenn das stört.
    </p>
  );
}
