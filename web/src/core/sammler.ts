/**
 * Aenderungen sofort zeigen, gesammelt und der Reihe nach speichern.
 *
 * Fuer alles, was man ohne „Speichern"-Knopf verstellt: Regler, Schalter, die
 * Reihenfolge der Kacheln. Ein Regler schickte frueher jeden Zwischenschritt
 * einzeln, und jede Antwort setzte ihn auf den Stand zurueck, zu dem sie
 * gehoerte — er sprang unter der Hand und blieb am Ende daneben stehen.
 *
 * Hier gilt immer: Gezeigt wird das zuletzt Eingestellte. Es laeuft hoechstens
 * eine Anfrage; was waehrenddessen dazukommt, geht danach gebuendelt raus.
 * Scheitert eine, gilt wieder, was der Server zuletzt bestaetigt hat.
 */

interface Wartender {
  fertig: () => void;
  fehler: (grund: unknown) => void;
}

export class Sammler<T extends object> {
  private bestaetigt: T;
  private unterwegs: Partial<T> = {};
  private offen: Partial<T> = {};
  private wartende: Wartender[] = [];
  private sendet = false;
  private uhr: ReturnType<typeof setTimeout> | undefined;

  constructor(
    start: T,
    private readonly senden: (teil: Partial<T>) => Promise<T>,
    private readonly zeigen: (stand: T) => void,
    /** So lange muss Ruhe sein, bevor etwas rausgeht (ms). */
    private readonly pause: number
  ) {
    this.bestaetigt = start;
  }

  /** Was gerade zu sehen ist: der bestaetigte Stand plus alles Ungespeicherte. */
  get stand(): T {
    return { ...this.bestaetigt, ...this.unterwegs, ...this.offen };
  }

  /** Frisch gelesener Stand. Ungespeichertes liegt weiter darueber. */
  vomServer(stand: T): void {
    this.bestaetigt = stand;
    this.zeigen(this.stand);
  }

  /** Erfuellt sich, sobald genau diese Aenderung gespeichert ist. */
  aendern(teil: Partial<T>): Promise<void> {
    this.offen = { ...this.offen, ...teil };
    this.zeigen(this.stand);
    return new Promise((fertig, fehler) => {
      this.wartende.push({ fertig, fehler });
      this.anstossen();
    });
  }

  private anstossen(): void {
    if (this.sendet) return; // meldet sich nach der laufenden Anfrage wieder
    clearTimeout(this.uhr);
    this.uhr = setTimeout(() => void this.abschicken(), this.pause);
  }

  private async abschicken(): Promise<void> {
    const wartende = this.wartende;
    this.wartende = [];
    this.unterwegs = this.offen;
    this.offen = {};
    this.sendet = true;
    try {
      this.bestaetigt = await this.senden(this.unterwegs);
      this.unterwegs = {};
      for (const w of wartende) w.fertig();
    } catch (grund) {
      this.unterwegs = {};
      for (const w of wartende) w.fehler(grund);
    }
    this.sendet = false;
    this.zeigen(this.stand);
    if (this.wartende.length > 0) this.anstossen();
  }
}
