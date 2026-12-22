import fs from "node:fs";
import type https from "node:https";
import path from "node:path";
import { TLS_DIR } from "./paths.js";

export interface Zertifikat { certPfad: string; keyPfad: string; cert: Buffer; key: Buffer }

/**
 * Zertifikat einlesen, falls eines da ist.
 *
 * Zwei Wege fuehren hierher: `data/tls/cert.pem` + `key.pem` einfach
 * hinlegen, oder TLS_CERT/TLS_KEY auf beliebige Dateien zeigen lassen (so
 * bindet man z. B. ein Tailscale- oder Let's-Encrypt-Zertifikat ein).
 *
 * Fehlt beides, laeuft der Server auf http — richtig fuer den lokalen
 * Betrieb, wo die Daten den Rechner nie verlassen.
 */
export function leseZertifikat(): Zertifikat | null {
  const certPfad = process.env.TLS_CERT ?? path.join(TLS_DIR, "cert.pem");
  const keyPfad = process.env.TLS_KEY ?? path.join(TLS_DIR, "key.pem");
  const ausdruecklich = !!(process.env.TLS_CERT || process.env.TLS_KEY);
  const daCert = fs.existsSync(certPfad);
  const daKey = fs.existsSync(keyPfad);

  if (daCert && daKey) {
    return { certPfad, keyPfad, cert: fs.readFileSync(certPfad), key: fs.readFileSync(keyPfad) };
  }
  // Halb vorhanden oder ausdruecklich verlangt und nicht da: lauter Abbruch.
  // Ein stiller Rueckfall auf http waere hier die gefaehrlichste Variante —
  // man glaubt, verschluesselt zu senden, und tut es nicht.
  if (ausdruecklich || daCert || daKey) {
    console.error("\n  [!!] HTTPS wurde verlangt, aber das Zertifikat ist unvollstaendig:");
    console.error(`       Zertifikat: ${certPfad} ${daCert ? "(da)" : "FEHLT"}`);
    console.error(`       Schluessel: ${keyPfad} ${daKey ? "(da)" : "FEHLT"}`);
    console.error("       Abbruch — es wird bewusst NICHT auf http zurueckgefallen.\n");
    process.exit(1);
  }
  return null;
}

/**
 * Ein erneuertes Zertifikat uebernehmen, ohne neu zu starten.
 *
 * Let's Encrypt und Tailscale erneuern alle paar Wochen die Dateien. Ohne das
 * hier lieferte ein durchlaufender Server das alte Zertifikat weiter, bis es
 * abgelaufen ist.
 *
 * Passen die Dateien gerade nicht zusammen — eine ist schon neu, die andere
 * noch nicht —, bleibt das bisherige in Betrieb. Die zweite Datei loest beim
 * Eintreffen den naechsten Versuch aus.
 */
export function beobachteZertifikat(
  server: https.Server, { certPfad, keyPfad }: Pick<Zertifikat, "certPfad" | "keyPfad">, alleMs = 60_000
): void {
  const uebernimm = () => {
    try {
      server.setSecureContext({ cert: fs.readFileSync(certPfad), key: fs.readFileSync(keyPfad) });
      console.log("[tls] erneuertes Zertifikat uebernommen");
    } catch (e) {
      console.warn("[tls] neues Zertifikat noch nicht brauchbar, das bisherige bleibt:", (e as Error).message);
    }
  };
  // `watchFile` fragt nach, statt sich benachrichtigen zu lassen: Das geht
  // auch auf Netzlaufwerken und ueber die Verknuepfungen von Let's Encrypt.
  for (const pfad of [certPfad, keyPfad])
    fs.watchFile(pfad, { interval: alleMs, persistent: false }, (neu, alt) => {
      if (neu.mtimeMs !== 0 && neu.mtimeMs !== alt.mtimeMs) uebernimm();
    });
}
