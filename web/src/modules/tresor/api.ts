import { api } from "../../core/api";
import {
  auswickeln,
  einwickeln,
  entschluesseln,
  entschluesselnBytes,
  KDF_ITERATIONEN,
  neuerDatenschluessel,
  neuesSalz,
  passwortSchluessel,
  schluesselAusText,
  verschluesseln,
  verschluesselnBytes,
} from "./crypto";
import { dateiAnfrage } from "./dateien";
import type { Kategorie } from "./vorlagen";

const base = "/tresor";

// --- Formen ---------------------------------------------------------------

export interface TresorMeta {
  v: number;
  kdf: string;
  iter: number;
  salt: string;
  wrapped: string;
  /** Bekannter Text als Chiffrat; fehlt bei Tresoren von frueher. */
  probe?: string;
  created_at: string;
  changed_at: string;
}

export interface AnhangRoh {
  id: number;
  eintrag_id: number;
  dateiname: string; // Chiffrat
  groesse: number;
  created_at: string;
}

export interface EintragRoh {
  id: number;
  kategorie: Kategorie;
  vorlage: string;
  titel: string; // Chiffrat
  wert: string; // Chiffrat
  notiz: string | null; // Chiffrat
  ablauf: string | null;
  vorwarn_tage: number;
  tageBis: number | null;
  created_at: string;
  updated_at: string;
  dateien: AnhangRoh[];
}

export interface Anhang {
  id: number;
  eintrag_id: number;
  /** Entschluesselter Dateiname. */
  name: string;
  /** Entschluesselter MIME-Typ. */
  typ: string;
  groesse: number;
  created_at: string;
}

/** Ein entschluesselter Eintrag — existiert nur im Arbeitsspeicher. */
export interface Eintrag extends Omit<EintragRoh, "titel" | "wert" | "notiz" | "dateien"> {
  titel: string;
  wert: string;
  notiz: string;
  dateien: Anhang[];
  /** Gesetzt, wenn dieser Eintrag sich nicht entschluesseln liess. */
  defekt?: boolean;
}

export interface TresorStatus {
  eingerichtet: boolean;
  anzahl: number;
  dateien: number;
  ablaufend: { id: number; kategorie: Kategorie; ablauf: string; tageBis: number }[];
}

export interface EintragEingabe {
  titel: string;
  wert: string;
  notiz: string;
  kategorie: Kategorie;
  vorlage: string;
  ablauf: string | null;
  vorwarn_tage: number;
}

// --- Rohe Endpunkte -------------------------------------------------------

export const tr = {
  meta: () => api<{ eingerichtet: boolean; meta: TresorMeta | null }>(`${base}/meta`),
  status: () => api<TresorStatus>(`${base}/status`),
  liste: () => api<EintragRoh[]>(`${base}/`),
  remove: (id: number) => api(`${base}/${id}`, { method: "DELETE" }),
  removeDatei: (fid: number) => api(`${base}/dateien/${fid}`, { method: "DELETE" }),
  zuruecksetzen: () => api(`${base}/`, { method: "DELETE" }),
};

// --- Gehoert dieser Schluessel hierher? -----------------------------------

const PROBE_TEXT = "ctrl-deck-tresor";

const passt = (key: CryptoKey, chiffrat: string): Promise<boolean> =>
  entschluesseln(key, chiffrat).then(() => true, () => false);

/** Was ausserhalb des Tresors mit demselben Schluessel verschlossen ist. */
export interface Anderswo {
  /** Je Eintrag ein Chiffrat, der Titel. Den Papierkorb eingeschlossen. */
  notizen: string[];
  dokumente: string[];
}

export async function verschluesseltesAnderswo(): Promise<Anderswo> {
  const hole = async (pfad: string) => {
    const [bestand, papierkorb] = await Promise.all(
      [pfad, `${pfad}?papierkorb=1`].map((p) => api<{ titel: string; verschluesselt: number }[]>(p))
    );
    return [...bestand, ...papierkorb].filter((z) => z.verschluesselt).map((z) => z.titel);
  };
  const [notizen, dokumente] = await Promise.all([hole("/notizen"), hole("/dokumente")]);
  return { notizen, dokumente };
}

/**
 * Prueft einen Schluessel, der nicht aus dem Passwort kam. Dort erledigt das
 * die Pruefsumme beim Auswickeln; ein eingetippter Wiederherstellungsschluessel
 * ist dagegen erst einmal nur ein Haufen Bytes.
 *
 * „ungewiss" heisst: Es gibt keine Probe und nichts Verschluesseltes. Das darf
 * nicht als „passt" durchgehen — ein Schluessel mit Tippfehler oeffnete sonst
 * den leeren Tresor, und mit dem naechsten Passwortwechsel waere er der
 * Schluessel, waehrend der ausgedruckte nicht mehr gilt.
 */
export async function schluesselPruefen(
  key: CryptoKey, meta: TresorMeta
): Promise<"passt" | "passt-nicht" | "ungewiss"> {
  if (meta.probe) return (await passt(key, meta.probe)) ? "passt" : "passt-nicht";
  const [eintraege, anderswo] = await Promise.all([tr.liste(), verschluesseltesAnderswo()]);
  const proben = [...eintraege.map((e) => e.titel), ...anderswo.notizen, ...anderswo.dokumente];
  if (proben.length === 0) return "ungewiss";
  // Ein Treffer genuegt: Einzelne koennen von einem frueheren Tresor stammen.
  for (const chiffrat of proben) if (await passt(key, chiffrat)) return "passt";
  return "passt-nicht";
}

/** Traegt die Probe bei einem Tresor von frueher nach. Gelingt es nicht, eben beim naechsten Mal. */
async function probeNachtragen(key: CryptoKey, meta: TresorMeta): Promise<void> {
  if (meta.probe) return;
  try {
    const probe = await verschluesseln(key, PROBE_TEXT);
    await api(`${base}/probe`, { method: "PUT", body: JSON.stringify({ probe, bisher: meta.salt }) });
  } catch {
    /* siehe oben */
  }
}

/** Der Stand vom Server, nicht der von vorhin: In einem anderen Fenster kann
 *  der Tresor inzwischen ein neues Passwort haben oder ein anderer sein. */
async function aktuelleMeta(): Promise<TresorMeta> {
  const { meta } = await tr.meta();
  if (!meta) throw new Error("Der Tresor ist nicht mehr eingerichtet. Lade die Seite bitte neu.");
  return meta;
}

// --- Einrichten, entsperren, Passwort wechseln ----------------------------

/**
 * Ersteinrichtung: Datenschluessel wuerfeln, mit dem Passwort einwickeln,
 * das Paeckchen ablegen. Zurueck kommt auch der offene Schluessel — der
 * Aufrufer zeigt daraus den Wiederherstellungsschluessel an.
 */
export async function tresorEinrichten(passwort: string): Promise<{ dek: CryptoKey; meta: TresorMeta }> {
  const salt = neuesSalz();
  const kek = await passwortSchluessel(passwort, salt, KDF_ITERATIONEN);
  const dek = await neuerDatenschluessel();
  const meta = {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iter: KDF_ITERATIONEN,
    salt,
    wrapped: await einwickeln(dek, kek),
    probe: await verschluesseln(dek, PROBE_TEXT),
  };
  const res = await api<{ meta: TresorMeta }>(`${base}/init`, {
    method: "POST",
    body: JSON.stringify({ meta }),
  });
  return { dek, meta: res.meta };
}

/** Wirft mit einem Satz fuer den Menschen, wenn das Passwort nicht passt. */
export async function tresorOeffnen(passwort: string): Promise<CryptoKey> {
  const meta = await aktuelleMeta();
  const kek = await passwortSchluessel(passwort, meta.salt, meta.iter);
  const dek = await auswickeln(meta.wrapped, kek).catch(() => {
    // Beim Auswickeln wirft der Browser ohne Grundangabe — das ist richtig so.
    throw new Error("Das Passwort stimmt nicht.");
  });
  void probeNachtragen(dek, meta);
  return dek;
}

/** Mit dem ausgedruckten Schluessel. Wirft, wenn er nicht passt oder sich das nicht feststellen laesst. */
export async function mitSchluesselOeffnen(text: string): Promise<CryptoKey> {
  const key = await schluesselAusText(text);
  const meta = await aktuelleMeta();
  const urteil = await schluesselPruefen(key, meta);
  if (urteil === "passt-nicht") throw new Error("Dieser Schlüssel gehört nicht zu diesem Tresor.");
  if (urteil === "ungewiss")
    throw new Error(
      "Ob dieser Schlüssel stimmt, lässt sich nicht prüfen: Im Tresor, in den Notizen und in den " +
      "Dokumenten liegt nichts Verschlüsseltes. Deshalb bleibt der Tresor zu. Ist das Passwort weg, " +
      "kannst du ihn ohne Verlust zurücksetzen."
    );
  void probeNachtragen(key, meta);
  return key;
}

/** Neues Passwort: derselbe Datenschluessel, nur neu eingewickelt. */
export async function passwortAendern(
  dek: CryptoKey,
  neuesPasswort: string,
  bisher: TresorMeta
): Promise<TresorMeta> {
  // Ein fremder Schluessel wuerde hier dauerhaft zum Schluessel des Tresors,
  // und alles Vorhandene waere nicht mehr zu oeffnen. Moeglich ist das, wenn
  // waehrend des Offenstehens eine Sicherung zurueckgespielt wurde.
  if ((await schluesselPruefen(dek, await aktuelleMeta())) === "passt-nicht")
    throw new Error(
      "Der offene Schlüssel gehört nicht zu diesem Tresor. Das Passwort wurde nicht geändert. " +
      "Sperr den Tresor und schließ ihn neu auf."
    );
  const salt = neuesSalz();
  const kek = await passwortSchluessel(neuesPasswort, salt, KDF_ITERATIONEN);
  const meta = {
    v: 1,
    kdf: "PBKDF2-SHA256",
    iter: KDF_ITERATIONEN,
    salt,
    wrapped: await einwickeln(dek, kek),
    probe: await verschluesseln(dek, PROBE_TEXT),
  };
  const res = await api<{ meta: TresorMeta }>(`${base}/passwort`, {
    method: "PUT",
    body: JSON.stringify({ meta, bisher: bisher.salt }),
  });
  return res.meta;
}

// --- Eintraege ------------------------------------------------------------

async function chiffriere(key: CryptoKey, e: EintragEingabe) {
  return {
    kategorie: e.kategorie,
    vorlage: e.vorlage,
    ablauf: e.ablauf,
    vorwarn_tage: e.vorwarn_tage,
    titel: await verschluesseln(key, e.titel),
    wert: await verschluesseln(key, e.wert),
    notiz: e.notiz ? await verschluesseln(key, e.notiz) : null,
  };
}

export async function eintragAnlegen(key: CryptoKey, e: EintragEingabe): Promise<number> {
  const res = await api<{ id: number }>(`${base}/`, {
    method: "POST",
    body: JSON.stringify(await chiffriere(key, e)),
  });
  return res.id;
}

export async function eintragSpeichern(key: CryptoKey, id: number, e: EintragEingabe): Promise<void> {
  await api(`${base}/${id}`, { method: "PUT", body: JSON.stringify(await chiffriere(key, e)) });
}

/** Dateiname und MIME-Typ liegen als kleines JSON-Paket im Chiffrat. */
async function anhangEntschluesseln(key: CryptoKey, d: AnhangRoh): Promise<Anhang> {
  let name = `Anhang ${d.id}`;
  let typ = "application/octet-stream";
  try {
    const kopf = JSON.parse(await entschluesseln(key, d.dateiname)) as { n?: string; t?: string };
    if (kopf.n) name = kopf.n;
    if (kopf.t) typ = kopf.t;
  } catch {
    name = "unlesbar";
  }
  return { id: d.id, eintrag_id: d.eintrag_id, name, typ, groesse: d.groesse, created_at: d.created_at };
}

/**
 * Alles holen und aufschliessen. Ein einzelner kaputter Eintrag darf nicht die
 * ganze Liste verschlucken — er wird als `defekt` durchgereicht und in der
 * Ansicht markiert.
 */
export async function eintraegeLaden(key: CryptoKey): Promise<Eintrag[]> {
  const roh = await tr.liste();
  return Promise.all(
    roh.map(async (r): Promise<Eintrag> => {
      try {
        return {
          ...r,
          titel: await entschluesseln(key, r.titel),
          wert: await entschluesseln(key, r.wert),
          notiz: r.notiz ? await entschluesseln(key, r.notiz) : "",
          dateien: await Promise.all(r.dateien.map((d) => anhangEntschluesseln(key, d))),
        };
      } catch {
        return { ...r, titel: "— nicht lesbar —", wert: "", notiz: "", dateien: [], defekt: true };
      }
    })
  );
}

/** Nur die Titel — fuer die Kachel, wenn der Tresor offen ist. */
export async function titelLaden(key: CryptoKey, ids: number[]): Promise<Map<number, string>> {
  const roh = await tr.liste();
  const map = new Map<number, string>();
  await Promise.all(
    roh
      .filter((r) => ids.includes(r.id))
      .map(async (r) => {
        try {
          map.set(r.id, await entschluesseln(key, r.titel));
        } catch {
          /* defekt — dann eben ohne Namen */
        }
      })
  );
  return map;
}

// --- Anhaenge -------------------------------------------------------------

export async function anhangHochladen(key: CryptoKey, eintragId: number, datei: File): Promise<void> {
  const paket = await verschluesselnBytes(key, await datei.arrayBuffer());
  // Der Dateiname verraet oft mehr als der Inhalt ("Steuerbescheid_2024.pdf")
  // und faehrt deshalb ebenfalls verschluesselt mit. Das Chiffrat ist Base64
  // und damit unbedenklich fuer einen HTTP-Kopf, egal wie die Datei heisst.
  const kopf = await verschluesseln(
    key,
    JSON.stringify({ n: datei.name, t: datei.type || "application/octet-stream" })
  );
  await dateiAnfrage(`${base}/${eintragId}/dateien`, "Der Anhang ließ sich nicht speichern.", {
    method: "POST",
    headers: {
      "Content-Type": "application/octet-stream",
      "X-Datei-Name": kopf,
      "X-Datei-Groesse": String(datei.size),
    },
    body: paket as BodyInit,
  });
}

/**
 * Holt den Anhang und gibt ihn entschluesselt als Blob zurueck.
 *
 * Bewusst ohne seinen eigentlichen Typ: Der Blob gehoert zum Ursprung dieser
 * Seite, und eine HTML- oder SVG-Datei liefe in einem eigenen Tab mit allen
 * Rechten der Anwendung. Zum Speichern reichen die Bytes und der Name.
 */
export async function anhangHolen(key: CryptoKey, anhang: Anhang): Promise<Blob> {
  const res = await dateiAnfrage(`${base}/dateien/${anhang.id}`, "Der Anhang ließ sich nicht laden.");
  const inhalt = await res.arrayBuffer();
  const klar = await entschluesselnBytes(key, inhalt).catch(() => {
    throw new Error("Der Anhang ist beschädigt oder gehört zu einem anderen Schlüssel.");
  });
  return new Blob([klar], { type: "application/octet-stream" });
}

export function groesseText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
