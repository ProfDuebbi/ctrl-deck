import fs from "node:fs";
import path from "node:path";
import { BACKUP_DIR, getSetting, setSetting, anhangOrdner } from "./db.js";
import { entferne, grund, verschiebe } from "./db/dateien.js";
import { istEigene, istEigenerRest, neuesteZuerst, ueberzaehlige } from "./db/namen.js";
import { EingabeFehler } from "./eingabe.js";
import { DATA_DIR } from "./paths.js";

/**
 * Sicherung auf ein ZWEITES Laufwerk.
 *
 * Warum es das braucht: `data/ctrl-deck.db`, `data/tresor/` und `data/backups/`
 * liegen auf derselben Platte. Ein Plattenausfall nimmt damit die Daten UND
 * saemtliche Sicherungen mit — die vorhandene Sicherungsfunktion schuetzt
 * bisher nur gegen eigene Fehler (versehentlich geloescht, falsch gebucht),
 * nicht gegen Hardware.
 *
 * Was hier NICHT passiert: es wird nichts neu gesichert. Diese Datei spiegelt
 * nur, was `db.ts` bereits erzeugt hat. `db.ts` bleibt die einzige Stelle, die
 * weiss, woraus eine Sicherung besteht (`.db` + `.dateien/`-Ordner).
 */

/** So viele Staende liegen am externen Ort (lokal sind es 14). */
export const EXTERN_KOPIEN = 7;

const KEY_PFAD = "backup_extern_pfad";
const KEY_ZULETZT = "backup_extern_zuletzt";
const KEY_FEHLER = "backup_extern_fehler";

/*
 * Nur Dateien aus unserer eigenen Namenswelt fassen wir am Zielort an, und nur
 * die zaehlen wir (`istEigene` in `db/namen.ts`). Der Zielordner koennte auch
 * anderes enthalten — jemand traegt seinen Dokumentenordner ein oder gleich
 * eine ganze Platte.
 */

export interface ExternStatus {
  /** Zielordner, "" = nicht eingerichtet. */
  pfad: string;
  /** Ist ueberhaupt ein Ziel hinterlegt? */
  aktiv: boolean;
  /** Existiert das Laufwerk gerade? (USB abgezogen -> false) */
  erreichbar: boolean;
  /** Zeitpunkt der letzten erfolgreichen Spiegelung. */
  zuletzt: string | null;
  /** Grund, warum die letzte Spiegelung nicht klappte. */
  fehler: string | null;
  /** Was am Zielort liegt. */
  anzahl: number;
  groesse: number;
  behalten: number;
}

export async function externPfad(): Promise<string> {
  return ((await getSetting(KEY_PFAD)) ?? "").trim();
}

/**
 * Setzt das Ziel, oder erklaert, warum es nicht geht. Ein gerade nicht
 * angestecktes Laufwerk ist kein Grund abzulehnen.
 */
export async function setzeExternPfad(roh: string): Promise<string> {
  const pfad = roh.trim();
  if (pfad) {
    const einwand = einwandGegen(pfad);
    if (einwand) throw new EingabeFehler(einwand);
  }
  await setSetting(KEY_PFAD, pfad);
  await setSetting(KEY_FEHLER, ""); // alter Fehler gehoert zum alten Ziel
  return pfad;
}

/** Der naechste vorhandene Ordner auf dem Weg nach oben, Verknuepfungen aufgeloest. */
function vorhandenerTeil(pfad: string): { wirklich: string; rest: string } | null {
  for (let p = pfad; ; p = path.dirname(p)) {
    try { return { wirklich: fs.realpathSync.native(p), rest: path.relative(p, pfad) }; } catch { /* eins hoeher */ }
    if (path.dirname(p) === p) return null;
  }
}

/** Warum dieses Ziel nicht taugt, oder `null`. */
function einwandGegen(pfad: string): string | null {
  if (!path.isAbsolute(pfad))
    return "Bitte den vollständigen Pfad angeben, mit Laufwerk und Ordner.";
  const teil = vorhandenerTeil(path.resolve(pfad));
  if (!teil) return null; // Laufwerk steckt nicht
  try {
    if (!fs.statSync(teil.wirklich).isDirectory())
      return "Unter diesem Namen liegt eine Datei. Bitte einen Ordner angeben.";
  } catch (fehler) {
    return `Dieser Ordner lässt sich nicht öffnen. ${grund(fehler)}`;
  }
  // Im Datenordner wuerde das Aufraeumen (7 statt 14) die eigenen Sicherungen
  // kuerzen, und beim Zurueckspielen gingen die Ordner der Anhaenge mit weg.
  const relativ = path.relative(fs.realpathSync.native(DATA_DIR), path.join(teil.wirklich, teil.rest));
  if (relativ === "" || (relativ.split(path.sep)[0] !== ".." && !path.isAbsolute(relativ)))
    return "Dieser Ordner liegt im Datenordner von CTRL·DECK selbst. Bitte einen Ordner auf einem anderen Laufwerk angeben.";
  return null;
}

/**
 * Steckt das Laufwerk? Geprueft wird die Wurzel (`D:\`, `\\server\share\`),
 * nicht der Ordner selbst — den legen wir bei Bedarf an, ein fehlendes
 * Laufwerk kann man dagegen nicht anlegen.
 */
function laufwerkDa(pfad: string): boolean {
  try {
    const root = path.parse(path.resolve(pfad)).root;
    return root ? fs.existsSync(root) : false;
  } catch {
    return false;
  }
}

/** Wie viele eigene Staende dort liegen und was sie belegen. Wirft nie. */
async function zaehleEigene(dir: string): Promise<{ anzahl: number; groesse: number }> {
  let anzahl = 0;
  let groesse = 0;
  const addiere = async (p: string) => {
    try {
      const st = await fs.promises.stat(p);
      if (st.isFile()) groesse += st.size;
    } catch { /* weg ist weg */ }
  };
  try {
    for (const name of (await fs.promises.readdir(dir)).filter(istEigene)) {
      anzahl++;
      await addiere(path.join(dir, name));
      const anhaenge = anhangOrdner(path.join(dir, name));
      if (!fs.existsSync(anhaenge)) continue;
      for (const datei of await fs.promises.readdir(anhaenge, { recursive: true })) await addiere(path.join(anhaenge, datei));
    }
  } catch { /* Ordner fehlt noch oder ist keiner */ }
  return { anzahl, groesse };
}

export async function externStatus(): Promise<ExternStatus> {
  const pfad = await externPfad();
  const fehler = ((await getSetting(KEY_FEHLER)) ?? "").trim();
  const erreichbar = pfad ? laufwerkDa(pfad) : false;
  const inhalt = erreichbar ? await zaehleEigene(pfad) : { anzahl: 0, groesse: 0 };
  return {
    pfad,
    aktiv: pfad !== "",
    erreichbar,
    zuletzt: await getSetting(KEY_ZULETZT),
    fehler: fehler || null,
    anzahl: inhalt.anzahl,
    groesse: inhalt.groesse,
    behalten: EXTERN_KOPIEN,
  };
}

/**
 * Erst neben das Ziel schreiben, dann umbenennen.
 *
 * Bricht die Kopie ab (Stecker raus, Platte voll), bleibt eine `.teil`-Datei
 * liegen — aber niemals eine halbe Datei, die aussieht wie eine vollstaendige
 * Sicherung. Genau darauf verliesse man sich sonst im Ernstfall.
 */
async function kopiere(quelle: string, ziel: string): Promise<void> {
  const temp = `${ziel}.teil`;
  await entferne(temp);
  await fs.promises.cp(quelle, temp, { recursive: true });
  await entferne(ziel);
  await verschiebe(temp, ziel);
}

export interface ExternErgebnis {
  ok: boolean;
  kopiert: number;
  entfernt: number;
  uebersprungen: boolean;
  fehler: string | null;
  status: ExternStatus;
}

/** Nie zwei Spiegelungen gleichzeitig: Sie schrieben an denselben Dateien. */
let schlange: Promise<unknown> = Promise.resolve();

/**
 * Spiegelt die neuesten `EXTERN_KOPIEN` Sicherungen auf das externe Ziel.
 *
 * Wirft nie, solange die Datenbank antwortet. Ein nicht angestecktes Laufwerk
 * ist ein normaler Zustand, kein Fehlerfall — der Start der App darf daran
 * nicht haengen. Sichtbar wird es ueber den Status im Sicherungs-Dialog.
 *
 * `eben` ist eine gerade erstellte Sicherung; sie geht in jedem Fall mit.
 */
export function syncExtern(eben?: string): Promise<ExternErgebnis> {
  const lauf = schlange.then(() => spiegle(eben));
  schlange = lauf.catch(() => {});
  return lauf;
}

async function spiegle(eben?: string): Promise<ExternErgebnis> {
  const antwort = async (
    teil: Partial<ExternErgebnis> & { ok: boolean }
  ): Promise<ExternErgebnis> => ({
    kopiert: 0,
    entfernt: 0,
    uebersprungen: false,
    fehler: null,
    ...teil,
    status: await externStatus(),
  });
  const gescheitert = async (fehler: string, uebersprungen = false) => {
    await setSetting(KEY_FEHLER, fehler);
    return antwort({ ok: false, uebersprungen, fehler });
  };

  const pfad = await externPfad();
  if (!pfad) return antwort({ ok: false, uebersprungen: true });
  if (!laufwerkDa(pfad)) return gescheitert("Laufwerk nicht erreichbar", true);

  try {
    // Auch hier: Das Ziel kann aus einer Zeit stammen, als es noch nicht
    // geprueft wurde, oder inzwischen durch eine Datei ersetzt worden sein.
    const einwand = einwandGegen(pfad);
    if (einwand) return await gescheitert(einwand);

    await fs.promises.mkdir(pfad, { recursive: true });
    // Liegengebliebene Bruchstuecke eines abgebrochenen Laufs.
    for (const name of (await fs.promises.readdir(pfad)).filter(istEigenerRest)) await entferne(path.join(pfad, name));

    // Bereits kopierte Sicherungen aendern sich nie mehr. Was gleich heisst und
    // gleich gross ist, wird deshalb uebersprungen — dadurch kostet ein Lauf
    // ohne neue Sicherung nur ein Verzeichnislisting.
    let kopiert = 0;
    const lokal = neuesteZuerst(fs.readdirSync(BACKUP_DIR));
    const auswahl = lokal.slice(0, EXTERN_KOPIEN);
    if (eben && lokal.includes(eben) && !auswahl.includes(eben)) auswahl.push(eben);
    for (const name of auswahl) {
      const quelle = path.join(BACKUP_DIR, name);
      const ziel = path.join(pfad, name);
      if (!fs.existsSync(quelle)) continue; // inzwischen geloescht
      const da = fs.existsSync(ziel) && fs.statSync(ziel).size === fs.statSync(quelle).size;
      // Die Anhaenge gehoeren zum selben Stand und gehen voran: Erst wenn sie
      // drueben sind, soll dort eine Sicherung zu sehen sein.
      if (fs.existsSync(anhangOrdner(quelle)) && !fs.existsSync(anhangOrdner(ziel)))
        await kopiere(anhangOrdner(quelle), anhangOrdner(ziel));
      if (da) continue;
      await kopiere(quelle, ziel);
      kopiert++;
    }

    // Aufraeumen: nur eigene Dateien, nur die aelteren.
    let entfernt = 0;
    for (const name of ueberzaehlige(await fs.promises.readdir(pfad), EXTERN_KOPIEN, eben)) {
      await entferne(path.join(pfad, name));
      await entferne(anhangOrdner(path.join(pfad, name)));
      entfernt++;
    }

    await setSetting(KEY_ZULETZT, new Date().toISOString());
    await setSetting(KEY_FEHLER, "");
    return await antwort({ ok: true, kopiert, entfernt });
  } catch (e) {
    console.warn("[extern]", e);
    return gescheitert(`Das Spiegeln ist gescheitert. ${grund(e)}`);
  }
}
