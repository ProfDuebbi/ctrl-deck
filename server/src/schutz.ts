import type { RequestHandler } from "express";

/*
 * Was jede Anfrage hinter sich bringt, bevor es um Anmeldung und Module geht:
 * Schutzkopfzeilen, die Pruefung des Hostnamens und die der Herkunft.
 *
 * Diese Datei laedt absichtlich nichts nach (Express nur als Typ): Die
 * Einstellungen von Vite benutzen dieselben Kopfzeilen, denn im Alltag kommt
 * die Oberflaeche von dort (siehe web/vite.config.ts).
 */

// --- Kopfzeilen -----------------------------------------------------------

/**
 * SHA-256 von `window.print()`, dem Druckknopf im Bericht des
 * Laermprotokolls (web/src/modules/laermprotokoll/report.ts). Der Bericht
 * oeffnet sich als `blob:`-Fenster und erbt die Regeln dieser Seite, sein
 * `onclick` braucht deshalb eine Ausnahme — genau diese eine. Aendert jemand
 * den Knopf, faellt `test/zugang.test.ts` durch und nennt den neuen Wert.
 */
const DRUCKKNOPF = "'sha256-MguIPR6qNR8D3B+eAlK+bIRTZe8t3wkOY4B/56Me9FU='";

/**
 * Was die Oberflaeche laden und ausfuehren darf.
 *
 * Der Zweck ist die zweite Linie hinter der Eingabepruefung: Selbst wenn
 * irgendwo fremder Text als Markup durchrutscht, fuehrt der Browser darin kein
 * Skript aus. Bei einer Seite, die den Schluessel des Tresors im Speicher
 * haelt, lohnt sich das.
 *
 * - `style-src 'unsafe-inline'`: der Bericht bringt sein Stylesheet mit.
 * - `data:`/`blob:` bei Bildern: Profil- und Kopfbild, Vorschau der Dokumente.
 * - `frame-src blob:`: PDF-Vorschau. Von woanders wird nichts eingebettet.
 *
 * `skript` und `verbindung` ergaenzt nur der Entwicklungsserver von Vite.
 */
export function inhaltsregeln(zusatz: { skript?: string; verbindung?: string } = {}): string {
  return [
    "default-src 'self'",
    ["script-src 'self' 'unsafe-hashes'", DRUCKKNOPF, zusatz.skript].filter(Boolean).join(" "),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    ["connect-src 'self'", zusatz.verbindung].filter(Boolean).join(" "),
    "frame-src blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join("; ");
}

export function schutzkopfzeilen(csp = inhaltsregeln()): Record<string, string> {
  return {
    "Content-Security-Policy": csp,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
  };
}

const KOPFZEILEN = schutzkopfzeilen();

export const kopfzeilen: RequestHandler = (req, res, next) => {
  res.set(KOPFZEILEN);
  // Haushalt, Notizen und Termine gehoeren nicht in den Zwischenspeicher des
  // Browsers, wo sie das Abmelden ueberdauern.
  if (/^\/api(\/|$)/i.test(req.path)) res.set("Cache-Control", "no-store");
  next();
};

// --- Einstellungen aus der Umgebung ---------------------------------------

/** `ORIGIN`: eigene Adressen der Oberflaeche, durch Komma getrennt. */
export function leseHerkunft(roh: string | undefined): string[] {
  return (roh ?? "").split(",").map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
}

/**
 * `TRUST_PROXY` in das, was Express versteht; `null` heisst: kein Proxy.
 *
 * `true` hiesse bei Express „glaube der gesamten Kette", und damit koennte
 * sich jeder Aufrufer seine Adresse aussuchen und die Bremse gegen das
 * Durchprobieren umgehen. Gemeint ist mit `true` fast immer „da steht ein
 * Proxy davor" — also genau einer.
 */
export function leseTrustProxy(roh: string | undefined): number | string | null {
  const wert = (roh ?? "").trim();
  if (/^(|0|false|no|nein|aus|off)$/i.test(wert)) return null;
  if (/^(true|yes|ja|an|on)$/i.test(wert)) return 1;
  return /^\d+$/.test(wert) ? Number(wert) : wert;
}

/** Ist das eine Adresse, die nur dieser Rechner selbst erreicht? */
export const istLoopback = (host: string): boolean =>
  /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i.test(host);

// --- Tuerspion ------------------------------------------------------------

/** Der Name aus dem Host-Kopf, ohne Port: `localhost:5180`, `[::1]:8787`. */
const hostName = (kopf: string) => kopf.replace(/:\d+$/, "").toLowerCase();

/**
 * Nur Namen annehmen, unter denen dieser Server gemeint sein kann.
 *
 * Wer eine fremde Webseite betreibt, kann ihren Namen nachtraeglich auf
 * 127.0.0.1 zeigen lassen (DNS-Rebinding). Fuer den Browser ist CTRL·DECK dann
 * ein Teil dieser Seite, und sie darf mit ihm reden. Im Host-Kopf steht aber
 * weiterhin der fremde Name.
 *
 * Gilt nur, solange der Server allein auf dem eigenen Rechner lauscht. Im Netz
 * oder hinter einem Proxy sind Namen im Spiel, die er nicht kennen kann.
 */
export function pruefeHost(herkunft: string[]): RequestHandler {
  const eigene = new Set<string>();
  for (const adresse of herkunft) {
    try { eigene.add(new URL(adresse).hostname.toLowerCase()); } catch { /* keine Adresse */ }
  }
  return (req, res, next) => {
    const name = hostName(req.headers.host ?? "");
    if (name === "" || istLoopback(name) || eigene.has(name)) return next();
    res.status(403).json({
      error: "Unter diesem Namen ist CTRL·DECK nicht eingerichtet. " +
        "Steht ein Proxy davor, muss TRUST_PROXY oder ORIGIN gesetzt sein (siehe README).",
    });
  };
}

/**
 * Anfragen abweisen, die eine andere Seite ausgeloest hat.
 *
 * `SameSite` am Cookie haelt fremde Webseiten draussen, aber nicht andere
 * Programme auf diesem Rechner: Fuer den Browser ist jeder Port von
 * `localhost` dieselbe Seite, das Cookie faehrt also mit. Woher eine Anfrage
 * kommt, schreibt der Browser selbst in `Sec-Fetch-Site`; faelschen kann eine
 * Seite das nicht.
 *
 * `same-origin` ist die eigene Oberflaeche, `none` eine getippte Adresse.
 * Fehlt der Kopf (curl, alte Browser, http im WLAN), gilt wie bisher allein
 * die Anmeldung.
 */
export function pruefeAusloeser(herkunft: string[]): RequestHandler {
  return (req, res, next) => {
    const woher = req.headers["sec-fetch-site"];
    if (woher !== "cross-site" && woher !== "same-site") return next();
    if (herkunft.includes(req.headers.origin ?? "")) return next();
    res.status(403).json({ error: "Diese Anfrage kommt von einer anderen Seite und wird nicht angenommen." });
  };
}
