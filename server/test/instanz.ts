import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/*
 * Startet eine eigene, leere Instanz fuer einen Test: eigener Datenordner im
 * Temp-Verzeichnis, eigener freier Port. Die laufende Installation und ihr
 * `data/`-Ordner werden nie beruehrt.
 */

const HIER = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HIER, "..");
export const PASSWORT = "nur-zum-testen-1";

const freierPort = () =>
  new Promise<number>((ja, nein) => {
    const s = net.createServer();
    s.on("error", nein);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => ja(port));
    });
  });

export interface Antwort<T = any> { status: number; koepfe: Headers; inhalt: T }

export class Instanz {
  cookie = "";
  port = 0;
  private kind: ChildProcess | null = null;
  protokoll = "";
  constructor(readonly daten: string, private umgebung: Record<string, string>) {}

  /** Startet den Server; `false`, wenn er sich dabei beendet. */
  async starte(uhr?: string): Promise<boolean> {
    this.port = await freierPort();
    this.protokoll = "";
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.umgebung, DATA_DIR: this.daten, PORT: String(this.port) };
    // Aus der Umgebung des Aufrufers darf nichts auf eine echte Datenbank zeigen.
    if (!this.umgebung.DB_URL) delete env.DB_URL;
    if (uhr) env.FAKE_UHR = uhr; else delete env.FAKE_UHR;
    delete env.NODE_TEST_CONTEXT;
    const kind = spawn(process.execPath, ["--import", pathToFileURL(path.join(HIER, "uhr.mjs")).href, "--import", "tsx", "src/index.ts"],
      { cwd: SERVER, env, stdio: ["ignore", "pipe", "pipe"] });
    this.kind = kind;
    kind.stdout!.on("data", (d) => (this.protokoll += d));
    kind.stderr!.on("data", (d) => (this.protokoll += d));
    for (let i = 0; i < 300; i++) {
      if (kind.exitCode !== null) return false;
      try { if ((await fetch(`${this.adresse}/api/health`)).ok) return true; } catch { /* noch nicht da */ }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`Server startet nicht:\n${this.protokoll}`);
  }

  get adresse() { return `http://127.0.0.1:${this.port}`; }
  get lebt() { return !!this.kind && this.kind.exitCode === null && this.kind.signalCode === null; }

  async stoppe(): Promise<void> {
    const kind = this.kind;
    if (!kind || !this.lebt) return;
    const weg = new Promise((r) => kind.once("exit", r));
    kind.kill();
    await weg;
  }

  async neustart(uhr?: string): Promise<boolean> { await this.stoppe(); return this.starte(uhr); }

  async frage<T = any>(methode: string, pfad: string, rumpf?: unknown, koepfe: Record<string, string> = {}): Promise<Antwort<T>> {
    const roh = typeof rumpf === "string" || rumpf instanceof Uint8Array;
    const res = await fetch(`${this.adresse}/api${pfad}`, {
      method: methode,
      headers: { ...(rumpf === undefined ? {} : { "Content-Type": "application/json" }), ...(this.cookie ? { Cookie: this.cookie } : {}), ...koepfe },
      body: rumpf === undefined ? undefined : roh ? (rumpf as BodyInit) : JSON.stringify(rumpf),
    });
    const neu = res.headers.get("set-cookie");
    if (neu) this.cookie = neu.split(";")[0];
    const text = await res.text();
    let inhalt: any = text;
    try { inhalt = JSON.parse(text); } catch { /* kein JSON */ }
    return { status: res.status, koepfe: res.headers, inhalt };
  }
  hole = <T = any>(pfad: string) => this.frage<T>("GET", pfad);
  sende = <T = any>(pfad: string, rumpf: unknown = {}) => this.frage<T>("POST", pfad, rumpf);
  setze = <T = any>(pfad: string, rumpf: unknown = {}) => this.frage<T>("PUT", pfad, rumpf);
  loesche = <T = any>(pfad: string) => this.frage<T>("DELETE", pfad);

  /** Server aus, Testdaten weg. Gehoert in `after()`. */
  async raeumeAuf(): Promise<void> {
    await this.stoppe();
    fs.rmSync(this.daten, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

/** Frische Instanz, auf Wunsch gleich eingerichtet und angemeldet. */
export async function neueInstanz(
  opt: { uhr?: string; eingerichtet?: boolean; umgebung?: Record<string, string> } = {}
): Promise<Instanz> {
  const i = new Instanz(fs.mkdtempSync(path.join(os.tmpdir(), "ctrl-deck-test-")), opt.umgebung ?? {});
  if (!(await i.starte(opt.uhr))) throw new Error(`Server hat sich beendet:\n${i.protokoll}`);
  if (opt.eingerichtet !== false) await i.sende("/auth/einrichten", { passwort: PASSWORT, name: "Test" });
  return i;
}
