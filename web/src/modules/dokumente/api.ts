import { api, NichtAngemeldet } from "../../core/api";
// Dokumente leihen sich die Verschluesselung des Tresors — bewusst dieselbe,
// nicht eine zweite. Dieselbe Ueberlegung wie bei den Notizen: ein zweites
// Master-Passwort waere ein zweiter Zettel, den man verlieren kann. Der
// Schluessel bleibt im Tresor (`vault.ts`); wer ihn sperrt, sperrt auch hier.
import {
  entschluesseln, entschluesselnBytes, istChiffrat, verschluesseln, verschluesselnBytes,
} from "../tresor/crypto";
import { dateiAnfrage } from "../tresor/dateien";

const base = "/dokumente";

// --- Formen ---------------------------------------------------------------

/** Eine Datei, wie sie in der Datenbank steht. `dateiname` kann Chiffrat sein. */
export interface DateiRoh {
  id: number;
  dokument_id: number;
  dateiname: string;
  /** MIME-Typ, IMMER Klartext — daran haengt die Vorschau. */
  typ: string;
  /** Klartextgroesse in Bytes. */
  groesse: number;
  /** Ob DIESE Datei verschluesselt ist. Danach wird gelesen, nicht nach dem Dokument. */
  verschluesselt: number;
  created_at: string;
}

/** Dieselbe Datei mit lesbarem Namen. */
export interface Datei extends Omit<DateiRoh, "dateiname" | "verschluesselt"> {
  name: string;
  chiffriert: boolean;
  /**
   * Wie oft verschluesselt. Mehr als einmal kommt nur bei Dateien vor, die ein
   * abgebrochenes Umstellen in einer frueheren Fassung zurueckgelassen hat.
   */
  lagen: number;
}

/**
 * Ein Dokument, wie es vom Server kommt. Bei einem verschluesselten Eintrag
 * sind `titel`, `ablageort` und `notiz` Chiffrate.
 */
export interface DokumentRoh {
  id: number;
  titel: string;
  kategorie: string;
  schlagworte: string;
  ablageort: string;
  notiz: string;
  datum: string | null;
  ablauf: string | null;
  vorwarn_tage: number | null;
  verschluesselt: number;
  geloescht_at: string | null;
  created_at: string;
  updated_at: string;
  dateien: DateiRoh[];
}

/** Aufgeschlossen — oder, solange der Tresor zu ist, mit Platzhaltern. */
export interface Dokument extends Omit<DokumentRoh, "dateien"> {
  dateien: Datei[];
  /** Verschluesselt und Tresor zu: Titel und Text sind noch Chiffrat. */
  zu?: boolean;
  /** Verschluesselt, Tresor offen, aber das Chiffrat passt nicht zum Schluessel. */
  defekt?: boolean;
}

/** Was im Formular steht — immer Klartext. */
export interface Entwurf {
  titel: string;
  kategorie: string;
  schlagworte: string;
  ablageort: string;
  notiz: string;
  datum: string;
  ablauf: string;
  vorwarn_tage: number;
  verschluesselt: boolean;
}

export const VORWARN_STANDARD = 30;

export const leererEntwurf = (): Entwurf => ({
  titel: "",
  kategorie: "",
  schlagworte: "",
  ablageort: "",
  notiz: "",
  datum: "",
  ablauf: "",
  vorwarn_tage: VORWARN_STANDARD,
  verschluesselt: false,
});

// --- Rohe Endpunkte -------------------------------------------------------

export const dk = {
  liste: (papierkorb = false) =>
    api<DokumentRoh[]>(`${base}${papierkorb ? "?papierkorb=1" : ""}`),
  eine: (id: number) => api<DokumentRoh>(`${base}/${id}`),
  kategorien: () => api<string[]>(`${base}/kategorien`),
  anlegenRoh: (d: Record<string, unknown>) =>
    api<{ id: number; created_at: string; updated_at: string }>(base, {
      method: "POST",
      body: JSON.stringify(d),
    }),
  aendernRoh: (id: number, d: Record<string, unknown>) =>
    api<{ ok: true; updated_at: string }>(`${base}/${id}`, {
      method: "PUT",
      body: JSON.stringify(d),
    }),
  loeschen: (id: number, endgueltig = false) =>
    api(`${base}/${id}${endgueltig ? "?endgueltig=1" : ""}`, { method: "DELETE" }),
  zurueck: (id: number) => api(`${base}/${id}/zurueck`, { method: "POST" }),
  papierkorbLeeren: () => api<{ geloescht: number }>(`${base}/papierkorb`, { method: "DELETE" }),
  dateiLoeschen: (fid: number) => api(`${base}/dateien/${fid}`, { method: "DELETE" }),
};

// --- Ver- und Entschluesseln ---------------------------------------------

/**
 * Macht aus dem Entwurf das, was auf die Leitung geht.
 *
 * Kategorie, Schlagworte und die beiden Daten bleiben auch bei einem
 * verschluesselten Dokument im Klartext — genau wie das Ablaufdatum im Tresor.
 * Sie sind der Preis dafuer, dass Liste, Fächer-Filter und Terminfaden
 * ueberhaupt etwas anzeigen koennen, solange der Tresor zu ist. Wer das nicht
 * will, laesst sie leer.
 */
export async function zumSenden(e: Entwurf, key: CryptoKey | null): Promise<Record<string, unknown>> {
  const gemeinsam = {
    kategorie: e.kategorie,
    schlagworte: e.schlagworte,
    datum: e.datum || null,
    ablauf: e.ablauf || null,
    vorwarn_tage: e.vorwarn_tage,
    verschluesselt: e.verschluesselt ? 1 : 0,
  };
  if (!e.verschluesselt) {
    return { ...gemeinsam, titel: e.titel, ablageort: e.ablageort, notiz: e.notiz };
  }
  if (!key) throw new Error("Der Tresor ist verschlossen — das Dokument wurde nicht gespeichert.");
  return {
    ...gemeinsam,
    titel: await verschluesseln(key, e.titel),
    ablageort: await verschluesseln(key, e.ablageort),
    notiz: await verschluesseln(key, e.notiz),
  };
}

/** Der Dateiname faehrt bei verschluesselten Dateien selbst als Chiffrat. */
async function dateiKlartext(d: DateiRoh, key: CryptoKey | null): Promise<Datei> {
  const { dateiname, verschluesselt, ...rest } = d;
  if (!verschluesselt) return { ...rest, name: dateiname, chiffriert: false, lagen: 0 };
  if (!key) return { ...rest, name: "Verschlüsselte Datei", chiffriert: true, lagen: 1 };
  try {
    let name = await entschluesseln(key, dateiname);
    let lagen = 1;
    // Name und Inhalt wurden immer gemeinsam verschluesselt: Kommt unter dem
    // Namen noch ein Chiffrat zum Vorschein, steckt auch der Inhalt doppelt.
    for (; lagen < 5 && istChiffrat(name); lagen++) name = await entschluesseln(key, name);
    return { ...rest, name, chiffriert: true, lagen };
  } catch {
    return { ...rest, name: "unlesbar", chiffriert: true, lagen: 1 };
  }
}

/**
 * Ein Dokument zum Anzeigen. Ist es verschluesselt und der Tresor zu, bleiben
 * Titel und Texte weg — es wird als `zu` markiert, damit die Ansicht das kleine
 * Schloss zeigen kann statt Zeichensalat.
 */
export async function zumAnzeigen(r: DokumentRoh, key: CryptoKey | null): Promise<Dokument> {
  const dateien = await Promise.all(r.dateien.map((d) => dateiKlartext(d, key)));
  if (!r.verschluesselt) return { ...r, dateien };
  if (!key) {
    return {
      ...r,
      titel: "", ablageort: "", notiz: "",
      dateien: dateien.map((d) => ({ ...d, name: "Verschlüsselte Datei" })),
      zu: true,
    };
  }
  try {
    return {
      ...r,
      titel: await entschluesseln(key, r.titel),
      ablageort: r.ablageort ? await entschluesseln(key, r.ablageort) : "",
      notiz: r.notiz ? await entschluesseln(key, r.notiz) : "",
      dateien,
    };
  } catch {
    // Ein einzelnes kaputtes Chiffrat darf nicht die ganze Liste verschlucken.
    return { ...r, titel: "", ablageort: "", notiz: "", dateien, defekt: true };
  }
}

/** Ein geladenes Dokument als Entwurf fuers Formular. */
export function zumBearbeiten(d: Dokument): Entwurf {
  return {
    titel: d.titel,
    kategorie: d.kategorie,
    schlagworte: d.schlagworte,
    ablageort: d.ablageort,
    notiz: d.notiz,
    datum: d.datum ?? "",
    ablauf: d.ablauf ?? "",
    vorwarn_tage: d.vorwarn_tage ?? VORWARN_STANDARD,
    verschluesselt: !!d.verschluesselt,
  };
}

// --- Dateien --------------------------------------------------------------

/** 64 MB — dieselbe Grenze wie im Server (`MAX_DATEI`). */
export const MAX_DATEI_BYTES = 64 * 1024 * 1024;

/** UTF-8 nach Base64 — ein HTTP-Kopf vertraegt kein „Prämie.pdf". */
function nachB64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let roh = "";
  for (const b of bytes) roh += String.fromCharCode(b);
  return btoa(roh);
}

/** `ersetzt` nennt die Datei, an deren Stelle diese tritt — in einem Zug. */
export async function dateiHochladen(
  dokumentId: number, datei: File, chiffriert: boolean, key: CryptoKey | null, ersetzt?: number
): Promise<DateiRoh> {
  if (datei.size > MAX_DATEI_BYTES) throw new Error("Die Datei ist größer als 64 MB.");
  if (chiffriert && !key) throw new Error("Der Tresor ist verschlossen.");

  const roh = await datei.arrayBuffer();
  const koerper = chiffriert ? await verschluesselnBytes(key!, roh) : new Uint8Array(roh);
  // Der Name faehrt verschluesselt mit, wenn das Dokument es ist — ein
  // „Kuendigung_Mietvertrag.pdf" ist selbst schon eine Auskunft. Sonst als
  // Base64, weil ein HTTP-Kopf nur Latin-1 kann.
  const name = chiffriert ? await verschluesseln(key!, datei.name) : nachB64(datei.name);

  const res = await dateiAnfrage(`${base}/${dokumentId}/dateien`, "Hochladen fehlgeschlagen", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Datei-Name": name,
      "X-Datei-Typ": datei.type || "application/octet-stream",
      "X-Datei-Groesse": String(datei.size),
      ...(chiffriert ? { "X-Datei-Chiffre": "1" } : {}),
      ...(ersetzt != null ? { "X-Datei-Ersetzt": String(ersetzt) } : {}),
    },
    body: koerper as BodyInit,
  });
  return res.json();
}

/**
 * Eine Datei ablegen, ohne vorher einen Eintrag anzulegen — der entsteht mit.
 *
 * Der Titel ist der Dateiname ohne Endung: „Police 2026.pdf" wird zu
 * „Police 2026". Die Endung steht ohnehin gleich daneben am Dateisymbol, und
 * ein Titel, der sie mitschleppt, liest sich wie ein Verzeichniseintrag statt
 * wie ein Schriftstueck.
 */
export async function dokumentAusDatei(
  datei: File, kategorie: string, chiffriert: boolean, key: CryptoKey | null
): Promise<number> {
  if (datei.size > MAX_DATEI_BYTES) throw new Error(`„${datei.name}" ist größer als 64 MB.`);
  const titel = datei.name.replace(/\.[^.]+$/, "").trim() || datei.name;
  const entwurf: Entwurf = { ...leererEntwurf(), titel, kategorie, verschluesselt: chiffriert };
  const { id } = await dk.anlegenRoh(await zumSenden(entwurf, key));
  try {
    await dateiHochladen(id, datei, chiffriert, key);
  } catch (err) {
    // Ein Eintrag ohne die Datei, wegen der es ihn gibt, ist Muell — weg damit.
    await dk.loeschen(id, true).catch(() => {});
    throw err;
  }
  return id;
}

/** Passt die Datei noch nicht zum Dokument, zu dem sie gehoert? */
export const mussUmgestelltWerden = (d: Datei, soll: boolean): boolean =>
  d.chiffriert !== soll || d.lagen > 1;

/**
 * Bringt alle Dateien eines Dokuments in den Zustand, den das Dokument hat.
 *
 * Ohne das waere der Schalter „Verschlüsseln" eine Luege: Titel und Notiz
 * wuerden zu Chiffrat, die Dateien blieben im Klartext liegen. Der Server kann
 * das nicht tun; er kennt den Schluessel nicht.
 *
 * Gefragt wird der Server nach dem Stand von JETZT und nicht die Liste in der
 * Ansicht: Nach einem Abbruch ist die veraltet, und ein zweiter Anlauf soll
 * genau dort weitermachen, wo der erste stehen blieb.
 */
export async function dateienAngleichen(
  dokumentId: number, soll: boolean, key: CryptoKey | null,
  fortschritt: (nummer: number, von: number) => void = () => {}
): Promise<void> {
  const roh = await dk.eine(dokumentId);
  const dateien = await Promise.all(roh.dateien.map((d) => dateiKlartext(d, key)));
  const offen = dateien.filter((d) => mussUmgestelltWerden(d, soll));
  if (offen.length > 0 && !key) throw new Error("Dafür muss der Tresor offen sein.");
  for (const [i, alt] of offen.entries()) {
    fortschritt(i + 1, offen.length);
    const inhalt = await dateiHolen(alt, key);
    const neu = new File([inhalt], alt.name, { type: alt.typ || "application/octet-stream" });
    await dateiHochladen(dokumentId, neu, soll, key, alt.id);
  }
}

/**
 * Ein Dokument speichern und seine Dateien nachziehen.
 *
 * Die Reihenfolge ist Absicht: Der Server prueft alle Grenzen beim Speichern
 * des Eintrags. Lehnt er ab, ist noch keine Datei angefasst. Bricht es danach
 * ab, bleibt jede Datei lesbar, weil an ihr selbst steht, ob sie verschluesselt
 * ist — und erneutes Speichern holt den Rest nach.
 */
export async function dokumentAendern(
  id: number, e: Entwurf, key: CryptoKey | null,
  fortschritt?: (nummer: number, von: number) => void
): Promise<void> {
  await dk.aendernRoh(id, await zumSenden(e, key));
  try {
    await dateienAngleichen(id, e.verschluesselt, key, fortschritt);
  } catch (fehler) {
    if (fehler instanceof NichtAngemeldet) throw fehler;
    const grund = fehler instanceof TypeError ? "Der Server antwortet nicht." : (fehler as Error).message;
    throw new Error(
      `Der Eintrag ist gespeichert, aber noch nicht jede Datei ist umgestellt. ${grund} ` +
      "Bitte noch einmal speichern, dann geht es an dieser Stelle weiter."
    );
  }
}

/** Holt eine Datei und gibt ihren lesbaren Inhalt zurueck. */
export async function dateiHolen(datei: Datei, key: CryptoKey | null): Promise<ArrayBuffer> {
  const res = await dateiAnfrage(`${base}/dateien/${datei.id}`, "Die Datei ist nicht mehr da.");
  let inhalt = await res.arrayBuffer();
  if (!datei.chiffriert) return inhalt;
  if (!key) throw new Error("Der Tresor ist verschlossen.");
  try {
    for (let i = 0; i < datei.lagen; i++) inhalt = await entschluesselnBytes(key, inhalt);
    return inhalt;
  } catch {
    // Der Browser nennt beim Entschluesseln keinen Grund — der Satz muss von hier kommen.
    throw new Error("Diese Datei lässt sich mit dem aktuellen Schlüssel nicht entschlüsseln.");
  }
}

// --- Kleinkram fuer die Anzeige ------------------------------------------

export const OHNE_TITEL = "Ohne Titel";

/**
 * Kann der Browser das selbst zeigen?
 *
 * Bewusst knapp gehalten: PDF und die gaengigen Bildformate deckt jeder
 * Browser von sich aus ab. Alles andere waere ein eingebauter Betrachter fuer
 * Formate, die auf dem Rechner ohnehin ein besseres Programm haben.
 */
const ZEIGBAR = new Set([
  "application/pdf", "image/svg+xml",
  "image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/x-icon",
]);

/** Der gespeicherte Typ, ohne Beiwerk wie `; charset=utf-8`. */
const reinerTyp = (typ: string) => typ.split(";")[0].trim().toLowerCase();

export const istVorschaubar = (typ: string): boolean => ZEIGBAR.has(reinerTyp(typ));

/**
 * Als was sich eine Datei im Betrachter ausgeben darf.
 *
 * Eine `blob:`-Adresse gehoert zum Ursprung dieser Anwendung. Truege sie den
 * Typ `text/html` oder `image/svg+xml`, liefe ein Skript in der Datei mit
 * allen Rechten der angemeldeten Seite, sobald jemand sie in einem eigenen Tab
 * oeffnet. Deshalb bekommt eine `blob:`-Adresse nur Typen, die kein Skript
 * tragen koennen; ein SVG geht als `data:`-Adresse in das `<img>`, denn die
 * hat ueberhaupt keinen Ursprung.
 */
export function anzeigeArt(typ: string): { art: "bild" | "pdf"; adresse: "blob" | "data"; typ: string } | null {
  const rein = reinerTyp(typ);
  if (!ZEIGBAR.has(rein)) return null;
  return {
    art: rein === "application/pdf" ? "pdf" : "bild",
    adresse: rein === "image/svg+xml" ? "data" : "blob",
    typ: rein,
  };
}

export function groesseText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function schlagwortListe(s: string): string[] {
  return s.split(",").map((w) => w.trim()).filter(Boolean);
}

export function datumDe(iso: string | null): string {
  if (!iso) return "—";
  const [j, m, t] = iso.split("-");
  return t ? `${t}.${m}.${j}` : iso;
}

/** Wie viele Tage noch bis zum Datum? Negativ heisst: schon vorbei. */
export function tageBis(iso: string): number {
  const [j, m, t] = iso.split("-").map(Number);
  const ziel = new Date(j, m - 1, t);
  const heute = new Date();
  const heuteRein = new Date(heute.getFullYear(), heute.getMonth(), heute.getDate());
  return Math.round((ziel.getTime() - heuteRein.getTime()) / 86400000);
}

export type AblaufStatus = "abgelaufen" | "bald" | "offen";

export function ablaufStatus(d: Pick<Dokument, "ablauf" | "vorwarn_tage">): AblaufStatus | null {
  if (!d.ablauf) return null;
  const tage = tageBis(d.ablauf);
  if (tage < 0) return "abgelaufen";
  return tage <= (d.vorwarn_tage ?? VORWARN_STANDARD) ? "bald" : "offen";
}

export function ablaufText(d: Pick<Dokument, "ablauf" | "vorwarn_tage">): string {
  if (!d.ablauf) return "";
  const tage = tageBis(d.ablauf);
  if (tage < 0) return `abgelaufen am ${datumDe(d.ablauf)}`;
  if (tage === 0) return "läuft heute ab";
  if (tage === 1) return "läuft morgen ab";
  if (tage < 60) return `läuft in ${tage} Tagen ab`;
  return `gültig bis ${datumDe(d.ablauf)}`;
}
