import { DatabaseSync, type StatementSync } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import type { Ergebnis, Treiber, Wert, Zeile } from "./schnittstelle.js";

/**
 * Der Standardtreiber: eine SQLite-Datei im Ordner `data/`.
 *
 * `node:sqlite` ist seit Node 22.5 eingebaut — kein nativer Build, keine
 * Abhaengigkeit, kein `node-gyp`. Genau deshalb faellt eine frische
 * Installation von CTRL·DECK nicht ueber Compiler-Fehler, und genau deshalb
 * bleibt dieser Treiber die Vorgabe.
 *
 * Er ist synchron und wird hier in Versprechen verpackt. Das kostet nichts
 * Messbares und erspart dem restlichen Programm zwei Fassungen von allem.
 */

/** Wer die Sperre haelt, und ob er schon in einer Transaktion steckt. */
interface Inhaber { inTransaktion: boolean }

export class SqliteTreiber implements Treiber {
  readonly art = "sqlite" as const;
  readonly datei: string;
  readonly bezeichnung: string;

  private db: DatabaseSync;
  private offen = true;
  /**
   * Vorbereitete Anweisungen, nach ihrem SQL abgelegt.
   *
   * Frueher hielten die Module ihre `db.prepare()`-Ergebnisse selbst fest und
   * riefen sie in Schleifen wieder auf. Diese Schnittstelle nimmt bei jedem
   * Aufruf das SQL entgegen — ohne diesen Zwischenspeicher wuerde jede Zeile
   * einer Schleife die Anweisung neu uebersetzen.
   */
  private vorbereitet = new Map<string, StatementSync>();
  /** Laeuft gerade eine Transaktion? Dann wartet alles Fremde. */
  private klammer: Promise<void> | null = null;
  private inhaber: Inhaber | null = null;
  /**
   * Markiert den Aufrufbaum dessen, der die Sperre haelt.
   *
   * Ohne das wuerde sich die Klammer selbst aussperren: `transaktion()` haelt
   * die Sperre, waehrend `arbeit()` laeuft — und jede Anweisung AUS dieser
   * Arbeit heraus wuerde auf eben diese Sperre warten. `AsyncLocalStorage`
   * traegt die Markierung durch alle `await` hindurch mit, sodass die eigene
   * Arbeit durchgelassen und alles Fremde angehalten wird.
   */
  private marke = new AsyncLocalStorage<Inhaber>();

  constructor(datei: string) {
    this.datei = datei;
    this.bezeichnung = `SQLite-Datei (${datei})`;
    this.db = new DatabaseSync(datei);
    this.einstellen();
  }

  private einstellen(): void {
    // Zuerst: Schreibt kurz ein zweites Programm (`npm run passwort-neu`), wird
    // gewartet statt sofort „database is locked" gemeldet.
    this.db.exec("PRAGMA busy_timeout = 2000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    // Geloeschtes wirklich ueberschreiben. Ohne das stuende eine Notiz, die
    // nachtraeglich verschluesselt wurde, im Klartext weiter in der Datei.
    this.db.exec("PRAGMA secure_delete = ON;");
  }

  private stmt(sql: string): StatementSync {
    let s = this.vorbereitet.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.vorbereitet.set(sql, s);
    }
    return s;
  }

  /** Gehoert dieser Aufruf zu dem, der die Sperre gerade haelt? */
  private eigene(): boolean {
    return this.inhaber !== null && this.marke.getStore() === this.inhaber;
  }

  /**
   * Fuehrt `tu` aus, sobald keine fremde Transaktion laeuft.
   *
   * Zwischen der Pruefung und `tu()` steht absichtlich KEIN `await`. Vorher
   * wartete eine eigene Funktion die Sperre ab, und in dem einen Schritt bis
   * zur Rueckkehr konnte schon die naechste Transaktion begonnen haben — der
   * Schreibzugriff geriet hinein und verschwand mit deren ROLLBACK, obwohl er
   * als gespeichert gemeldet war.
   */
  private async anDerReihe<T>(tu: () => T): Promise<T> {
    while (this.klammer && !this.eigene()) await this.klammer;
    return tu();
  }

  alle<T = Zeile>(sql: string, werte: Wert[] = []): Promise<T[]> {
    return this.anDerReihe(() => this.stmt(sql).all(...(werte as never[])) as T[]);
  }

  eine<T = Zeile>(sql: string, werte: Wert[] = []): Promise<T | undefined> {
    return this.anDerReihe(() => this.stmt(sql).get(...(werte as never[])) as T | undefined);
  }

  schreibe(sql: string, werte: Wert[] = []): Promise<Ergebnis> {
    return this.anDerReihe(() => {
      const info = this.stmt(sql).run(...(werte as never[]));
      return { id: Number(info.lastInsertRowid ?? 0), zeilen: Number(info.changes ?? 0) };
    });
  }

  exec(sql: string): Promise<void> {
    return this.anDerReihe(() => {
      // `exec` kann das Schema aendern; eine gespeicherte Anweisung auf eine
      // Tabelle, die es gerade nicht mehr in dieser Form gibt, waere danach
      // Schrott. Nach jeder Schema-Aenderung also von vorn.
      this.vorbereitet.clear();
      this.db.exec(sql);
    });
  }

  async transaktion<T>(arbeit: () => Promise<T>): Promise<T> {
    // Schon in einer Klammer? Dann gehoert die Arbeit mit hinein. Verschachtelte
    // Transaktionen brauechten Sicherungspunkte (SAVEPOINT) — das waere Aufwand
    // fuer einen Fall, den dieses Programm nicht hat.
    if (this.eigene() && this.inhaber!.inTransaktion) return arbeit();

    return this.exklusiv(async () => {
      const ich = this.inhaber!;
      this.db.exec("BEGIN");
      ich.inTransaktion = true;
      try {
        const ergebnis = await arbeit();
        this.db.exec("COMMIT");
        return ergebnis;
      } catch (fehler) {
        try { this.db.exec("ROLLBACK"); } catch { /* schon zurueckgerollt */ }
        throw fehler;
      } finally {
        ich.inTransaktion = false;
      }
    });
  }

  /**
   * Haelt alles Fremde an, OHNE eine Transaktion zu oeffnen.
   *
   * Fuer Arbeiten, bei denen niemand dazwischenreden darf, die aber selbst
   * keine Transaktion vertragen: `VACUUM INTO` und der Austausch der Datei beim
   * Zurueckspielen. Transaktionen innerhalb der Arbeit sind erlaubt.
   */
  async exklusiv<T>(arbeit: () => Promise<T>): Promise<T> {
    if (this.eigene()) return arbeit();

    while (this.klammer) await this.klammer;
    let loesen!: () => void;
    this.klammer = new Promise<void>((r) => { loesen = r; });
    const ich: Inhaber = { inTransaktion: false };
    this.inhaber = ich;
    try {
      return await this.marke.run(ich, arbeit);
    } finally {
      this.inhaber = null;
      this.klammer = null;
      loesen();
    }
  }

  async schliesse(): Promise<void> {
    this.zu();
  }

  // --- nur fuer den Dateitreiber -----------------------------------------

  /**
   * Schreibt einen vollstaendigen Stand der Datenbank nach `ziel`.
   *
   * Vorher wurde das WAL zusammengefuehrt und die Datei kopiert. Las gerade ein
   * anderes Programm mit, kam das Zusammenfuehren nicht durch, und der Kopie
   * fehlte das Neueste, ohne dass es jemand merkte. `VACUUM INTO` liest ueber
   * die Verbindung und sieht deshalb immer alles. (`sqlite.backup()` koennte
   * das auch, gibt es aber erst seit Node 22.16.)
   */
  kopiereNach(ziel: string): Promise<void> {
    return this.anDerReihe(() => { this.db.prepare("VACUUM INTO ?").run(ziel); });
  }

  /** Schreibt die Datei neu, ohne die Reste geloeschter Eintraege. */
  raeumeAuf(): Promise<void> {
    return this.anDerReihe(() => {
      this.vorbereitet.clear();
      this.db.exec("VACUUM;");
      this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    });
  }

  /**
   * Fuehrt das WAL zusammen und leert es. Klappt das gerade nicht, weil jemand
   * mitliest, geschieht es beim naechsten Mal — verlassen darf sich darauf
   * niemand.
   */
  checkpoint(): Promise<void> {
    return this.anDerReihe(() => { this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);"); });
  }

  /**
   * Schliesst die Datei und oeffnet sie danach neu — der Weg, auf dem eine
   * Wiederherstellung die Datei unter der laufenden Verbindung austauscht.
   * Der Aufrufer tauscht sie zwischen `zu()` und `auf()` und haelt dabei mit
   * `exklusiv()` alle anderen an.
   */
  zu(): void {
    this.vorbereitet.clear();
    if (this.offen) this.db.close();
    this.offen = false;
  }

  auf(): void {
    this.db = new DatabaseSync(this.datei);
    this.offen = true;
    this.einstellen();
  }
}
