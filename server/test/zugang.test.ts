import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import tls from "node:tls";
import { fileURLToPath } from "node:url";
import { inhaltsregeln, istLoopback, leseHerkunft, leseTrustProxy } from "../src/schutz.js";
import { neueInstanz, PASSWORT, type Instanz } from "./instanz.js";

/*
 * Wer hereindarf: Herkunft, Hostname, Bremse, Kopfzeilen, Zertifikat.
 */

const HIER = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.join(HIER, "..");

const aufraeumen: Instanz[] = [];
async function instanz(opt: Parameters<typeof neueInstanz>[0] = {}): Promise<Instanz> {
  const i = await neueInstanz(opt);
  aufraeumen.push(i);
  return i;
}
after(async () => { for (const i of aufraeumen) await i.raeumeAuf(); });

let i: Instanz;
before(async () => { i = await instanz(); });

/** `fetch` laesst den Host-Kopf nicht setzen, `http.request` schon. */
const mitHost = (inst: Instanz, host: string, pfad = "/api/health", methode = "GET") =>
  new Promise<number>((ja, nein) => {
    http.request({ host: "127.0.0.1", port: inst.port, path: pfad, method: methode, headers: { host } }, (r) => {
      r.resume();
      r.on("end", () => ja(r.statusCode ?? 0));
    }).on("error", nein).end();
  });

const anmelden = (inst: Instanz, passwort: unknown, koepfe: Record<string, string> = {}) =>
  inst.frage("POST", "/auth/anmelden", { passwort }, koepfe);

// --- Herkunft -------------------------------------------------------------

test("Anfragen, die eine andere Seite ausloest, werden abgewiesen", async () => {
  for (const woher of ["same-site", "cross-site"]) {
    const koepfe = { "Sec-Fetch-Site": woher, Origin: "http://localhost:4173" };
    const lesen = await i.frage("GET", "/me", undefined, koepfe);
    assert.equal(lesen.status, 403, woher);
    assert.equal(lesen.koepfe.get("access-control-allow-origin"), null);
    assert.equal((await i.frage("POST", "/backup", undefined, koepfe)).status, 403, woher);
    assert.equal((await i.frage("POST", "/auth/abmelden", undefined, koepfe)).status, 403, woher);
  }
  // Auch der Port der eigenen Oberflaeche ist keine Freikarte: Was von dort
  // kommt, laeuft ueber den Proxy und ist `same-origin`.
  assert.equal((await i.frage("GET", "/me", undefined, { "Sec-Fetch-Site": "same-site", Origin: "http://localhost:5180" })).status, 403);
  assert.equal((await i.hole("/me")).status, 200, "die Sitzung lebt noch");
});

test("die eigene Oberflaeche, eine getippte Adresse und curl kommen durch", async () => {
  for (const herkunft of ["http://localhost:5180", "http://127.0.0.1:5180", i.adresse])
    assert.equal((await i.frage("PUT", "/me", { name: "Test" }, { "Sec-Fetch-Site": "same-origin", Origin: herkunft })).status, 200, herkunft);
  assert.equal((await i.frage("GET", "/me", undefined, { "Sec-Fetch-Site": "none" })).status, 200);
  assert.equal((await i.hole("/me")).status, 200);
});

test("ORIGIN laesst genau die genannte Adresse zu", async () => {
  const o = await instanz({ umgebung: { ORIGIN: "https://deck.example.org/, https://zwei.example.org" } });
  const erlaubt = await o.frage("GET", "/me", undefined, { "Sec-Fetch-Site": "cross-site", Origin: "https://deck.example.org" });
  assert.equal(erlaubt.status, 200);
  assert.equal(erlaubt.koepfe.get("access-control-allow-origin"), "https://deck.example.org");
  assert.equal((await o.frage("GET", "/me", undefined, { "Sec-Fetch-Site": "cross-site", Origin: "https://andere.example.org" })).status, 403);
  assert.equal(await mitHost(o, "deck.example.org"), 200);
  assert.equal(await mitHost(o, "andere.example.org"), 403);
});

// --- Hostname -------------------------------------------------------------

test("fremde Namen im Host-Kopf werden abgewiesen, solange nur dieser Rechner gemeint ist", async () => {
  for (const host of ["localhost:5180", "127.0.0.1:5180", `localhost:${i.port}`, "[::1]:8787", "LOCALHOST"])
    assert.equal(await mitHost(i, host), 200, host);
  for (const host of ["fremd.example", "fremd.example:8787", "localhost.fremd.example", "127.0.0.1.fremd.example"])
    assert.equal(await mitHost(i, host), 403, host);

  const frisch = await instanz({ eingerichtet: false });
  assert.equal(await mitHost(frisch, "fremd.example", "/api/auth/einrichten", "POST"), 403);
});

test("hinter einem Proxy zaehlt der Host-Kopf nicht", async () => {
  const p = await instanz({ umgebung: { TRUST_PROXY: "1" } });
  assert.equal(await mitHost(p, "deck.example.org"), 200);
});

test("istLoopback, leseHerkunft, leseTrustProxy", () => {
  for (const ja of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]"]) assert.equal(istLoopback(ja), true, ja);
  for (const nein of ["0.0.0.0", "::", "", "198.51.100.2", "localhost.example"]) assert.equal(istLoopback(nein), false, nein);
  assert.deepEqual(leseHerkunft(undefined), []);
  assert.deepEqual(leseHerkunft(" https://a.example/ ,, http://b.example:8080"), ["https://a.example", "http://b.example:8080"]);
  for (const aus of [undefined, "", "0", "false", " "]) assert.equal(leseTrustProxy(aus), null, String(aus));
  assert.equal(leseTrustProxy("true"), 1);
  assert.equal(leseTrustProxy("2"), 2);
  assert.equal(leseTrustProxy("loopback"), "loopback");
});

test("TRUST_PROXY: true heisst ein Proxy, Unsinn wird erklaert", async () => {
  const p = await instanz({ umgebung: { TRUST_PROXY: "true" } });
  // Die vorderste Adresse kann sich der Aufrufer ausdenken, die letzte kommt vom Proxy.
  for (let n = 0; n < 10; n++)
    assert.equal((await anmelden(p, "falsch", { "X-Forwarded-For": `10.0.0.${n}, 192.0.2.7` })).status, 401);
  assert.equal((await anmelden(p, "falsch", { "X-Forwarded-For": "203.0.113.99, 192.0.2.7" })).status, 429);

  await assert.rejects(neueInstanz({ umgebung: { TRUST_PROXY: "vielleicht" } }), (e: Error) => {
    assert.match(e.message, /TRUST_PROXY=vielleicht ist keine gueltige Angabe/);
    assert.doesNotMatch(e.message, /node_modules/);
    return true;
  });
});

// --- Bremse ---------------------------------------------------------------

test("was kein Passwort mitbringt, zaehlt nicht als Versuch", async () => {
  const b = await instanz();
  for (let n = 0; n < 12; n++) {
    const blind = await b.frage("POST", "/auth/anmelden", "x", { "Content-Type": "text/plain" });
    assert.equal(blind.status, 415);
  }
  for (const wert of [undefined, null, "", 5, [PASSWORT], { a: 1 }]) assert.equal((await anmelden(b, wert)).status, 400);
  for (const rumpf of ["[]", "{}"]) assert.equal((await b.frage("POST", "/auth/anmelden", rumpf)).status, 400);
  assert.equal((await anmelden(b, PASSWORT)).status, 200);
});

test("nach zehn falschen Passwoertern ist Schluss, auch bei gleichzeitigen Anfragen", async () => {
  const b = await instanz();
  const status = (await Promise.all(Array.from({ length: 30 }, (_, n) => anmelden(b, `falsch-${n}`)))).map((a) => a.status);
  assert.equal(status.filter((s) => s === 401).length, 10);
  assert.equal(status.filter((s) => s === 429).length, 20);
  assert.equal((await anmelden(b, PASSWORT)).status, 429);
  assert.equal((await b.hole("/me")).status, 200, "wer angemeldet ist, bleibt es");

  // Der Notausgang setzt das Passwort in einem ZWEITEN Prozess, waehrend der
  // Server laeuft. Danach muss man auch hineinkommen.
  const neu = "neu-gesetzt-1";
  const lauf = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e",
    `const { starteDatenbank } = await import("./src/db.ts"); const a = await import("./src/auth.ts");
     await starteDatenbank(); await a.richteAuthEin(); await a.setzePasswort(${JSON.stringify(neu)}); process.exit(0);`],
    { cwd: SERVER, env: { ...process.env, DATA_DIR: b.daten, DB_URL: "", NODE_TEST_CONTEXT: "" }, encoding: "utf8" });
  assert.equal(lauf.status, 0, lauf.stderr);
  assert.equal((await b.hole("/me")).status, 401, "alte Sitzung ist weg");
  assert.equal((await anmelden(b, PASSWORT)).status, 401, "altes Passwort gilt nicht mehr");
  assert.equal((await anmelden(b, neu)).status, 200);
});

test("IPv6 wird je /64 gezaehlt, IPv4 je Adresse", async () => {
  const p = await instanz({ umgebung: { TRUST_PROXY: "1" } });
  const von = (ip: string) => anmelden(p, "falsch", { "X-Forwarded-For": ip }).then((a) => a.status);
  for (let n = 0; n < 10; n++) assert.equal(await von(`2001:db8:1:2::${n.toString(16)}`), 401);
  assert.equal(await von("2001:db8:1:2:ffff::1"), 429);
  assert.equal(await von("2001:db8:1:3::1"), 401);
  assert.equal(await von("192.0.2.1"), 401);
});

// --- Kopfzeilen -----------------------------------------------------------

test("Schutzkopfzeilen an jeder Antwort, /api wird nicht zwischengespeichert", async () => {
  for (const pfad of ["/", "/api/me", "/api/gibt-es-nicht"]) {
    const r = await fetch(i.adresse + pfad, { headers: { Cookie: i.cookie } });
    assert.equal(r.headers.get("x-powered-by"), null, pfad);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff", pfad);
    assert.equal(r.headers.get("referrer-policy"), "same-origin", pfad);
    // Ohne gebaute Oberflaeche ist "/" die 404-Seite von Express. Die setzt ihre
    // eigene, noch engere Regel, und beides ist in Ordnung.
    const erwartet = r.status === 404 && pfad === "/" ? "default-src 'none'" : inhaltsregeln();
    assert.equal(r.headers.get("content-security-policy"), erwartet, pfad);
    if (pfad.startsWith("/api")) assert.equal(r.headers.get("cache-control"), "no-store", pfad);
  }
  assert.match(inhaltsregeln(), /frame-ancestors 'self'/);
  assert.doesNotMatch(/script-src[^;]*/.exec(inhaltsregeln())![0], /'unsafe-inline'|'unsafe-eval'/);
});

test("jedes onclick, das die Oberflaeche als Text ausgibt, steht mit Pruefsumme in den Inhaltsregeln", () => {
  const web = path.join(HIER, "..", "..", "web", "src");
  let gefunden = 0;
  for (const name of fs.readdirSync(web, { recursive: true, encoding: "utf8" })) {
    if (!/\.tsx?$/.test(name)) continue;
    for (const [, skript] of fs.readFileSync(path.join(web, name), "utf8").matchAll(/\son[a-z]+="([^"]*)"/g)) {
      gefunden++;
      const summe = crypto.createHash("sha256").update(skript).digest("base64");
      assert.ok(inhaltsregeln().includes(`'sha256-${summe}'`), `${name}: ${skript} braucht 'sha256-${summe}' in schutz.ts`);
    }
  }
  assert.ok(gefunden > 0, "der Druckknopf im Bericht wurde nicht gefunden");
});

// --- Zertifikat -----------------------------------------------------------

/** Selbstsigniertes Zertifikat ohne openssl: gerade genug ASN.1 fuer TLS. */
function zertifikat(name: string): { cert: string; key: string } {
  const der = (art: number, ...teile: Buffer[]) => {
    const inhalt = Buffer.concat(teile);
    const laenge = inhalt.length < 128 ? [inhalt.length] : [0x82, inhalt.length >> 8, inhalt.length & 255];
    return Buffer.concat([Buffer.from([art, ...laenge]), inhalt]);
  };
  const folge = (...t: Buffer[]) => der(0x30, ...t);
  const ed25519 = folge(der(0x06, Buffer.from([0x2b, 0x65, 0x70])));
  const wer = folge(der(0x31, folge(der(0x06, Buffer.from([0x55, 4, 3])), der(0x0c, Buffer.from(name)))));
  const zeit = (jahr: string) => der(0x17, Buffer.from(`${jahr}0101000000Z`));
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const inhalt = folge(der(0x02, crypto.randomBytes(8).fill(1, 0, 1)), ed25519, wer, folge(zeit("20"), zeit("49")), wer,
    publicKey.export({ type: "spki", format: "der" }));
  const ganz = folge(inhalt, ed25519, der(0x03, Buffer.from([0]), crypto.sign(null, inhalt, privateKey)));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${ganz.toString("base64").replace(/.{64}/g, "$&\n")}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}

test("ein erneuertes Zertifikat gilt ohne Neustart, ein halbes stoert nicht", async () => {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), "ctrl-deck-tls-"));
  // `zertifikat.ts` haengt an `paths.ts`, und das legt beim Laden Ordner an —
  // deshalb erst hier und mit eigenem Datenordner.
  process.env.DATA_DIR = ordner;
  const { beobachteZertifikat } = await import("../src/zertifikat.js");
  const [certPfad, keyPfad] = [path.join(ordner, "c.pem"), path.join(ordner, "k.pem")];
  const [eins, zwei] = [zertifikat("eins"), zertifikat("zwei")];
  fs.writeFileSync(certPfad, eins.cert);
  fs.writeFileSync(keyPfad, eins.key);
  const s = https.createServer(eins, (_req, res) => res.end("ok"));
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  beobachteZertifikat(s, { certPfad, keyPfad }, 50);
  const wer = () => new Promise<string>((ja, nein) => {
    const v = tls.connect({ port: (s.address() as AddressInfo).port, host: "127.0.0.1", rejectUnauthorized: false }, () => {
      ja(String(v.getPeerCertificate().subject.CN));
      v.destroy();
    }).on("error", nein);
  });
  const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    assert.equal(await wer(), "eins");
    await warte(150);
    fs.writeFileSync(certPfad, zwei.cert);
    await warte(300);
    assert.equal(await wer(), "eins", "Zertifikat und Schluessel passen noch nicht zusammen");
    fs.writeFileSync(keyPfad, zwei.key);
    for (let n = 0; n < 40 && (await wer()) !== "zwei"; n++) await warte(50);
    assert.equal(await wer(), "zwei");
  } finally {
    fs.unwatchFile(certPfad);
    fs.unwatchFile(keyPfad);
    s.close();
    fs.rmSync(ordner, { recursive: true, force: true });
  }
});
