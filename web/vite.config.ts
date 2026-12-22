import crypto from "node:crypto";
import net from "node:net";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { inhaltsregeln, istLoopback, schutzkopfzeilen } from "../server/src/schutz";

const PORT = 5180;

/**
 * `localhost` UND `127.0.0.1`.
 *
 * Vite lauscht auf genau einer Adresse, und unter Windows ist „localhost" die
 * IPv6-Seite (::1) — http://127.0.0.1:5180 lief dort ins Leere. Diese
 * Erweiterung nimmt Verbindungen auf der jeweils anderen Seite an und reicht
 * sie weiter. Beides ist nur dieser Rechner; wer Vite mit `--host` ins Netz
 * stellt, bekommt davon nichts.
 */
function beideSeitenVonLocalhost(): Plugin {
  return {
    name: "beide-seiten-von-localhost",
    configureServer({ httpServer }) {
      httpServer?.once("listening", () => {
        const hier = httpServer.address() as net.AddressInfo;
        if (!istLoopback(hier.address)) return;
        const andere = net.createServer((verbindung) => httpServer.emit("connection", verbindung));
        // Kein IPv6 auf diesem Rechner, Port vergeben: dann bleibt es bei einer.
        andere.on("error", () => {});
        andere.listen(hier.port, hier.address === "::1" ? "127.0.0.1" : "::1");
        httpServer.once("close", () => andere.close());
      });
    },
  };
}

export default defineConfig(({ command }) => {
  // Vite schreibt im Entwicklungsbetrieb eigene Skripte in die Seite. Die
  // Kennung macht sie als erlaubt kenntlich, ohne Skripte allgemein zu
  // erlauben; im gebauten Stand gibt es sie nicht.
  const kennung = crypto.randomBytes(16).toString("base64");

  return {
    plugins: [react(), beideSeitenVonLocalhost()],
    html: command === "serve" ? { cspNonce: kennung } : undefined,
    server: {
      port: PORT,
      strictPort: true,
      open: false,
      // Von Haus aus erlaubt Vite jeder Seite auf irgendeinem localhost-Port,
      // hier mitzulesen — auch das, was der Proxy unten von /api holt.
      cors: false,
      headers: schutzkopfzeilen(inhaltsregeln({
        skript: `'nonce-${kennung}'`,
        // Die Leitung, ueber die Vite Aenderungen in die offene Seite bringt.
        verbindung: `ws://localhost:${PORT} ws://127.0.0.1:${PORT}`,
      })),
      // API-Aufrufe an das lokale Backend weiterreichen (kein CORS-Aerger)
      // Ausdruecklich 127.0.0.1, nicht "localhost": Der Server lauscht bewusst
      // nur dort, und "localhost" kann unter Windows zuerst auf ::1 zeigen.
      proxy: {
        "/api": "http://127.0.0.1:8787",
      },
    },
  };
});
