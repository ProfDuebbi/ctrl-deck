import { Icon } from "../../core/Icon";

/**
 * Etwas liess sich nicht laden.
 *
 * Eine eigene Auskunft, weil „leer" und „nicht erreichbar" zweierlei sind:
 * Antwortete der Server gerade nicht, bot der Tresor vorher an, ihn neu
 * einzurichten.
 */
export function LadeFehler({ text, onErneut }: { text: string; onErneut: () => void }) {
  return (
    <div className="empty" role="alert">
      <p><Icon name="warnung" /> {text}</p>
      <button type="button" className="btn ghost small" onClick={onErneut}>Erneut versuchen</button>
    </div>
  );
}
