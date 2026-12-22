import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { neuesteZuerst, ueberzaehlige, zeitAusName } from "../src/db/namen.js";
import { SqliteTreiber } from "../src/db/sqlite.js";
import { neueInstanz, PASSWORT, type Instanz } from "./instanz.js";

const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function instanz(t: TestContext, opt: Parameters<typeof neueInstanz>[0] = {}): Promise<Instanz> {
  const i = await neueInstanz(opt);
  t.after(() => i.raeumeAuf());
  return i;
}
function ordner(t: TestContext): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ctrl-deck-ziel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  return dir;
}

const db = (i: Instanz) => path.join(i.daten, "ctrl-deck.db");
const backups = (i: Instanz) => path.join(i.daten, "backups");
const anhangVon = (name: string) => name.replace(/\.(db|json)$/, ".dateien");
function mit<T>(datei: string, tu: (d: DatabaseSync) => T): T {
  const d = new DatabaseSync(datei);
  try { return tu(d); } finally { d.close(); }
}

/** Je ein Eintrag mit Anhang in Dokumenten und Tresor, dazu eine Notiz. */
async function fuelle(i: Instanz, was: string): Promise<void> {
  await i.sende("/notizen", { titel: was, inhalt: `Inhalt ${was}` });
  const kopf = { "Content-Type": "application/octet-stream", "x-datei-name": Buffer.from(`${was}.txt`).toString("base64") };
  const dok = await i.sende("/dokumente", { titel: was });
  assert.equal((await i.frage("POST", `/dokumente/${dok.inhalt.id}/dateien`, Buffer.from(`dok ${was}`), kopf)).status, 200);
  const tr = await i.sende("/tresor", { titel: was, wert: was });
  assert.equal((await i.frage("POST", `/tresor/${tr.inhalt.id}/dateien`, Buffer.from(`tresor ${was}`), kopf)).status, 200);
}

/** Was die Oberflaeche zu sehen bekaeme, Anhaenge eingeschlossen. */
async function stand(i: Instanz) {
  const notizen = (await i.hole("/notizen")).inhalt.map((n: any) => n.titel).sort();
  const dateien: string[] = [];
  for (const modul of ["dokumente", "tresor"])
    for (const e of (await i.hole(`/${modul}`)).inhalt)
      for (const d of e.dateien) dateien.push(`${modul}: ${(await i.hole(`/${modul}/dateien/${d.id}`)).inhalt}`);
  return { notizen, dateien: dateien.sort() };
}

const sichere = async (i: Instanz): Promise<string> => {
  const a = await i.sende("/backup");
  assert.equal(a.status, 200, JSON.stringify(a.inhalt));
  return path.basename(a.inhalt.path);
};
const zurueck = (i: Instanz, name: string) => i.sende("/backups/restore", { name });

/** Laesst Kopien, deren Ziel den Text in der Schalterdatei enthaelt, wie bei voller Platte abbrechen. */
function stoerung(t: TestContext) {
  const dir = ordner(t);
  const schalter = path.join(dir, "schalter");
  const skript = path.join(dir, "stoerung.mjs");
  fs.writeFileSync(skript, `import fs from "node:fs"; import path from "node:path";
    const an = (ziel) => { try { const s = fs.readFileSync(${JSON.stringify(schalter)}, "utf8"); return s && String(ziel).includes(s); } catch { return false; } };
    const voll = () => Object.assign(new Error("ENOSPC: no space left on device"), { code: "ENOSPC" });
    const halb = (von, nach) => { fs.mkdirSync(path.dirname(nach), { recursive: true });
      if (fs.statSync(von).isDirectory()) { fs.mkdirSync(nach, { recursive: true }); const n = fs.readdirSync(von)[0]; if (n) fs.writeFileSync(path.join(nach, n), "halb"); }
      else fs.writeFileSync(nach, "halb"); };
    for (const [wo, name] of [[fs.promises, "cp"], [fs.promises, "copyFile"]]) { const echt = wo[name];
      wo[name] = async (a, b, ...r) => { if (an(b)) { halb(a, b); throw voll(); } return echt.call(wo, a, b, ...r); }; }
    for (const name of ["cpSync", "copyFileSync"]) { const echt = fs[name];
      fs[name] = (a, b, ...r) => { if (an(b)) { halb(a, b); throw voll(); } return echt(a, b, ...r); }; }`);
  return {
    umgebung: { NODE_OPTIONS: `--import ${pathToFileURL(skript).href}` },
    an: (text: string) => fs.writeFileSync(schalter, text),
    aus: () => fs.rmSync(schalter, { force: true }),
  };
}

// --- Namen und Aufraeumen -------------------------------------------------

test("Aufraeumen richtet sich nach der Zeit im Namen, nicht nach der Art der Sicherung", () => {
  const alt = [1, 2, 3, 4, 5, 6, 7].map((n) => `ctrl-deck_2026-11-0${n}T10-00-00.db`);
  const jung = [15, 16, 17, 18, 19, 20, 21].map((n) => `auto_2026-12-${n}T06-00-00.db`);
  assert.deepEqual(ueberzaehlige([...alt, ...jung], 7).sort(), alt);
  assert.equal(neuesteZuerst([...alt, "pre-restore_2026-01-01T00-00-00.db", ...jung])[0], jung[6]);
  assert.equal(zeitAusName("auto_2026-12-15T06-00-00.db"), "2026-12-15T06:00:00.000Z");
  // Fremdes zaehlt nicht mit und wird nie genannt; die eben erstellte bleibt auch bei falscher Uhr.
  assert.deepEqual(ueberzaehlige(["umzug.db", "liste.json", ...jung], 7), []);
  const falscheUhr = "ctrl-deck_2020-01-01T00-00-00.db";
  assert.deepEqual(ueberzaehlige([...jung, falscheUhr], 7, falscheUhr), []);
});

test("Nach dem Zurueckspielen einer alten Sicherung bleibt die naechste liegen", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "alt");
  const erste = await sichere(i);
  const alt = "ctrl-deck_2026-01-01T10-00-00.db";
  fs.renameSync(path.join(backups(i), erste), path.join(backups(i), alt));
  fs.renameSync(path.join(backups(i), anhangVon(erste)), path.join(backups(i), anhangVon(alt)));
  for (let n = 10; n < 23; n++) fs.copyFileSync(path.join(backups(i), alt), path.join(backups(i), `auto_2026-02-${n}T10-00-00.db`));

  assert.equal((await zurueck(i, alt)).status, 200);
  const neu = await sichere(i);
  const liste = (await i.hole("/backups")).inhalt;
  assert.equal(liste.length, 14);
  assert.equal(liste[0].name, neu);
  assert.equal(liste[0].at, zeitAusName(neu));
  assert.ok(liste[0].size > 0);
});

test("Zwei Sicherungen in derselben Sekunde ueberschreiben sich nicht", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "a");
  const namen = await Promise.all([sichere(i), sichere(i), sichere(i)]);
  assert.equal(new Set(namen).size, 3);
  for (const l of (await i.hole("/backups")).inhalt) assert.equal(l.dateien, 2, l.name);
});

// --- Inhalt der Sicherung -------------------------------------------------

test("Sichern, loeschen, zurueckspielen: alles ist wieder da", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "eins");
  await fuelle(i, "zwei");
  const vorher = await stand(i);
  const name = await sichere(i);
  await i.loesche("/tresor");
  for (const d of (await i.hole("/dokumente")).inhalt) await i.loesche(`/dokumente/${d.id}?endgueltig=1`);
  await fuelle(i, "drei");

  const a = await zurueck(i, name);
  assert.equal(a.status, 200);
  assert.equal(a.inhalt.fehlendeAnhaenge, 0);
  assert.deepEqual(await stand(i), vorher);
  // Und der Stand von eben steckt vollstaendig in der Sicherheitskopie.
  assert.equal((await zurueck(i, a.inhalt.safetyBackup)).status, 200);
  assert.ok((await stand(i)).notizen.includes("drei"));
});

test("Die Sicherung ist vollstaendig, auch wenn ein anderes Programm mitliest", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "vorher");
  const leser = new DatabaseSync(db(i));
  try {
    leser.exec("BEGIN");
    leser.prepare("SELECT COUNT(*) FROM notizen").get();
    await i.sende("/notizen", { titel: "nachher", inhalt: "x" });
    const name = await sichere(i);
    const titel = mit(path.join(backups(i), name), (d) => d.prepare("SELECT titel FROM notizen ORDER BY id").all().map((z) => z.titel));
    assert.deepEqual(titel, ["vorher", "nachher"]);

    // Zurueckspielen mischte in dieser Lage alten und neuen Stand.
    const a = await zurueck(i, name);
    if (process.platform === "win32") assert.equal(a.status, 409);
    assert.deepEqual((await stand(i)).notizen, ["nachher", "vorher"]);
  } finally {
    leser.close();
  }
  await i.sende("/notizen", { titel: "danach", inhalt: "x" });
  assert.equal((await stand(i)).notizen.length, 3);
});

test("Volle Platte: keine halbe Sicherung in der Liste, der Grund steht in der Antwort", async (t) => {
  const s = stoerung(t);
  const i = await instanz(t, { umgebung: s.umgebung });
  await fuelle(i, "a");
  s.an("backups");
  const a = await i.sende("/backup");
  assert.equal(a.status, 500);
  assert.match(a.inhalt.error, /kein Platz/);
  assert.deepEqual((await i.hole("/backups")).inhalt, []);
  assert.deepEqual(fs.readdirSync(backups(i)), []);
  s.aus();
  await sichere(i);
});

// --- Zurueckspielen, wenn etwas nicht stimmt ------------------------------

test("Beschaedigte, leere und fremde Dateien werden abgelehnt, der Bestand bleibt", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "da");
  const vorher = await stand(i);
  const gut = fs.readFileSync(path.join(backups(i), await sichere(i)));
  const wo = (name: string) => path.join(backups(i), name);
  fs.writeFileSync(wo("muell.db"), Buffer.alloc(50_000, 0x41));
  fs.writeFileSync(wo("leer.db"), "");
  fs.writeFileSync(wo("halb.db"), gut.subarray(0, gut.length / 2));
  mit(wo("fremd.db"), (d) => d.exec("CREATE TABLE x (a)"));
  fs.writeFileSync(wo("fremd.json"), '{"name":"x"}');
  fs.writeFileSync(wo("leer.json"), '{"v":1,"tabellen":[]}');
  for (const name of ["muell.db", "leer.db", "halb.db", "fremd.db", "fremd.json", "leer.json"]) {
    const a = await zurueck(i, name);
    assert.equal(a.status, 400, name);
    assert.match(a.inhalt.error, /nichts verändert/, name);
    assert.deepEqual(await stand(i), vorher, name);
  }
  assert.ok(!fs.readdirSync(i.daten).some((n) => n.includes("tausch")));
  assert.equal(await i.neustart(), true);
  assert.deepEqual(await stand(i), vorher);
});

test("Bricht das Zurueckspielen ab, gilt der bisherige Stand", async (t) => {
  const s = stoerung(t);
  const i = await instanz(t, { umgebung: s.umgebung });
  await fuelle(i, "alt");
  const name = await sichere(i);
  await fuelle(i, "neu");
  const vorher = await stand(i);

  s.an("dokumente"); // Platte voll beim Bereitlegen der Anhaenge
  assert.equal((await zurueck(i, name)).status, 500);
  s.aus();
  assert.deepEqual(await stand(i), vorher);

  // Erst nach dem Austausch zu merken: Die Tabellen lassen sich nicht nachziehen.
  mit(path.join(backups(i), name), (d) => d.exec("DROP TABLE dokument_dateien; CREATE VIEW dokument_dateien AS SELECT 1 AS id, 1 AS dokument_id"));
  const a = await zurueck(i, name);
  assert.equal(a.status, 500);
  assert.match(a.inhalt.error, /bisherige Stand/);
  assert.deepEqual(await stand(i), vorher);
  assert.equal(await i.neustart(), true);
  assert.deepEqual(await stand(i), vorher);
});

test("Fehlende Anhaenge einer Sicherung werden gemeldet", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "a");
  const name = await sichere(i);
  fs.rmSync(path.join(backups(i), anhangVon(name), "tresor"), { recursive: true });
  assert.equal((await zurueck(i, name)).inhalt.fehlendeAnhaenge, 1);
});

test("Stromausfall mitten im Austausch: der naechste Start nimmt ihn zurueck", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "a");
  const vorher = await stand(i);
  await i.stoppe();
  // Lage nach dem Umbenennen der Datenbank und eines der beiden Ordner.
  mit(db(i), (d) => d.exec("PRAGMA journal_mode = DELETE"));
  fs.renameSync(db(i), `${db(i)}.tausch-alt`);
  fs.renameSync(path.join(i.daten, "tresor"), path.join(i.daten, "tresor.tausch-alt"));
  fs.mkdirSync(path.join(i.daten, "tresor"));
  fs.mkdirSync(path.join(i.daten, "dokumente.tausch-neu"));
  assert.equal(await i.starte(), true);
  assert.deepEqual(await stand(i), vorher);
  assert.ok(!fs.readdirSync(i.daten).some((n) => n.includes("tausch")));
});

test("Aeltere Sicherung: fehlende Tabellen und Spalten sind ohne Neustart da", async (t) => {
  const i = await instanz(t);
  await i.sende("/notizen", { titel: "bleibt", inhalt: "x" });
  const name = await sichere(i);
  mit(path.join(backups(i), name), (d) => d.exec(
    "ALTER TABLE buchungen DROP COLUMN bank_datum; DROP TABLE dokument_dateien; DROP TABLE dokumente; DROP TABLE schulden_posten"));
  assert.equal((await zurueck(i, name)).status, 200);
  assert.deepEqual((await stand(i)).notizen, ["bleibt"]);
  assert.equal((await i.sende("/dokumente", { titel: "neu" })).status, 200);
  assert.equal((await i.sende("/haushalt/schulden", { person: "A", gesamt: 5 })).status, 200);
  assert.ok(mit(db(i), (d) => d.prepare("PRAGMA table_info(buchungen)").all().some((c) => c.name === "bank_datum")));
});

// --- Anmeldung und Rechner-Einstellungen ----------------------------------

test("Zurueckspielen laesst Anmeldepasswort, Sitzung und zweites Laufwerk in Ruhe", async (t) => {
  const i = await instanz(t);
  const ziel = ordner(t);
  await i.sende("/notizen", { titel: "alt", inhalt: "x" });
  const name = await sichere(i);
  const alteSitzung = i.cookie;
  const neuesPasswort = "nur-zum-testen-2";
  assert.equal((await i.setze("/auth/passwort", { aktuell: PASSWORT, neu: neuesPasswort })).status, 200);
  assert.equal((await i.setze("/extern", { pfad: ziel })).status, 200);
  const jetzige = i.cookie;

  assert.equal((await zurueck(i, name)).status, 200);
  assert.equal((await i.hole("/notizen")).status, 200, "weiter angemeldet");
  assert.equal((await i.hole("/extern")).inhalt.pfad, ziel);
  i.cookie = alteSitzung;
  assert.equal((await i.hole("/notizen")).status, 401, "Sitzung aus der Sicherung gilt nicht");
  assert.equal((await i.sende("/auth/anmelden", { passwort: PASSWORT })).status, 401);
  assert.equal((await i.sende("/auth/anmelden", { passwort: neuesPasswort })).status, 200);
  i.cookie = jetzige;
});

test("Sicherung von vor der Einrichtung: das Konto bleibt", async (t) => {
  const i = await instanz(t, { eingerichtet: false });
  await i.neustart(); // der zweite Start sichert den Stand ohne Konto
  const [davor] = fs.readdirSync(backups(i)).filter((n) => n.startsWith("auto_"));
  assert.ok(davor);
  await i.sende("/auth/einrichten", { passwort: PASSWORT, name: "Test" });
  await i.sende("/notizen", { titel: "weg", inhalt: "x" });
  assert.equal((await zurueck(i, davor)).status, 200);
  assert.deepEqual((await i.hole("/auth/status")).inhalt, { eingerichtet: true, angemeldet: true });
  assert.deepEqual((await stand(i)).notizen, []);
});

test("JSON-Export einspielen: Bestand ersetzt, Konto und Sitzung bleiben", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "hier");
  const zeit = "2026-01-01T00:00:00.000Z";
  const notiz = { id: 7, titel: "aus dem Export", inhalt: "x", created_at: zeit, updated_at: zeit };
  const schreibe = (name: string, notizen: object[]) => fs.writeFileSync(path.join(backups(i), name), JSON.stringify({ v: 1, tabellen: [
    { name: "settings", zeilen: [{ key: "user_name", value: "Export" }] },
    { name: "konto", zeilen: [{ id: 1, passwort: "scrypt$1$1$1$x$x", angelegt: zeit }] },
    { name: "notizen", zeilen: notizen },
    { name: "gibt_es_nicht_mehr", zeilen: [{ a: 1 }] },
  ] }));

  const vorher = await stand(i);
  schreibe("kaputt.json", [notiz, { spalte_gibt_es_nicht: 1 }]);
  assert.equal((await zurueck(i, "kaputt.json")).status, 500);
  assert.deepEqual(await stand(i), vorher);

  schreibe("gut.json", [notiz]);
  assert.equal((await zurueck(i, "gut.json")).status, 200);
  assert.deepEqual(await stand(i), { notizen: ["aus dem Export"], dateien: [] });
  assert.equal((await i.hole("/me")).inhalt.name, "Export");
  assert.equal((await i.sende("/auth/anmelden", { passwort: PASSWORT })).status, 200);
});

// --- Zweites Laufwerk -----------------------------------------------------

test("Extern: eine veraltete Sammlung fuellt sich von selbst mit den neuesten", async (t) => {
  const i = await instanz(t);
  const ziel = ordner(t);
  const vorlage = path.join(backups(i), await sichere(i));
  const alt = [1, 2, 3, 4, 5, 6, 7].map((n) => `ctrl-deck_2026-01-0${n}T10-00-00.db`);
  const jung = [15, 16, 17, 18, 19, 20, 21].map((n) => `auto_2026-02-${n}T06-00-00.db`);
  for (const n of alt) fs.copyFileSync(vorlage, path.join(ziel, n));
  for (const n of [...alt, ...jung]) fs.copyFileSync(vorlage, path.join(backups(i), n));
  fs.rmSync(vorlage);
  // Fremdes im Zielordner: weder zaehlen noch anfassen.
  for (const n of ["Film.teil", "Urlaub.db", "liste.json"]) fs.writeFileSync(path.join(ziel, n), "x".repeat(1000));
  fs.writeFileSync(path.join(ziel, "auto_2026-02-01T06-00-00.db.teil"), "eigener Rest");

  const a = await i.setze("/extern", { pfad: ziel });
  assert.equal(a.inhalt.ok, true);
  assert.deepEqual(fs.readdirSync(ziel).sort(), ["Film.teil", "Urlaub.db", ...jung, "liste.json"].sort());
  assert.equal(a.inhalt.status.anzahl, 7);
  assert.equal(a.inhalt.status.groesse, 7 * fs.statSync(path.join(ziel, jung[0])).size);
  assert.equal((await i.sende("/extern/sync")).inhalt.kopiert, 0);
});

test("Extern: Datei und eigener Datenordner werden als Ziel abgelehnt", async (t) => {
  const i = await instanz(t);
  const dir = ordner(t);
  const datei = path.join(dir, "datei.txt");
  fs.writeFileSync(datei, "x");
  await i.setze("/extern", { pfad: dir });
  for (const pfad of [datei, path.join(datei, "darunter"), backups(i), path.join(backups(i), "tiefer", "noch"), path.join(i.daten, "tresor"), "nur-ein-name"]) {
    const a = await i.setze("/extern", { pfad });
    assert.equal(a.status, 400, pfad);
    assert.match(a.inhalt.error, /\.$/);
  }
  assert.equal((await i.hole("/extern")).inhalt.pfad, dir, "das bisherige Ziel bleibt");
  assert.equal((await i.setze("/extern", { pfad: "" })).inhalt.status.aktiv, false);
});

test("Extern: wird das Ziel spaeter unbrauchbar, laeuft der Server trotzdem", async (t) => {
  const i = await instanz(t);
  const ziel = path.join(ordner(t), "ziel");
  assert.equal((await i.setze("/extern", { pfad: ziel })).inhalt.ok, true);
  await i.stoppe();
  fs.rmSync(ziel, { recursive: true });
  fs.writeFileSync(ziel, "jetzt eine Datei");
  assert.equal(await i.starte(), true);
  await warte(500);
  assert.equal(i.lebt, true);
  const s = (await i.hole("/extern")).inhalt;
  assert.match(s.fehler, /Datei/);
  assert.equal((await i.sende("/backup")).status, 200);
});

// --- Loeschen -------------------------------------------------------------

test("Loeschen: eine geoeffnete Sicherung bleibt mitsamt ihren Anhaengen", async (t) => {
  const i = await instanz(t);
  await fuelle(i, "a");
  const name = await sichere(i);
  if (process.platform === "win32") {
    const offen = new DatabaseSync(path.join(backups(i), name));
    const a = await i.loesche(`/backups/${name}`);
    offen.close();
    assert.equal(a.status, 409);
    assert.equal((await i.hole("/backups")).inhalt[0].dateien, 2);
  }
  assert.equal((await i.loesche(`/backups/${name}`)).status, 200);
  assert.deepEqual(fs.readdirSync(backups(i)), []);
  assert.equal((await i.loesche(`/backups/${name}`)).status, 404);
});

// --- Start ----------------------------------------------------------------

test("Tagessicherung: vor den Migrationen, einmal am Tag in Ortszeit, Fehler sichtbar", async (t) => {
  const s = stoerung(t);
  const i = await instanz(t, { umgebung: { ...s.umgebung, TZ: "Europe/Berlin" } });
  await i.sende("/notizen", { titel: "alt", inhalt: "x" });
  const autos = () => fs.readdirSync(backups(i)).filter((n) => n.startsWith("auto_"));
  assert.deepEqual(autos(), [], "von einer leeren Datenbank gibt es nichts zu sichern");
  await i.stoppe();
  mit(db(i), (d) => d.exec("ALTER TABLE buchungen DROP COLUMN bank_datum"));

  // 00:30 Uhr hier ist in UTC noch der Vortag.
  assert.equal(await i.starte("2026-12-23T00:30:00"), true);
  assert.equal(autos().length, 1);
  const spalten = mit(path.join(backups(i), autos()[0]), (d) => d.prepare("PRAGMA table_info(buchungen)").all().map((c) => c.name));
  assert.ok(!spalten.includes("bank_datum"), "gesichert ist der Stand vor der Migration");
  assert.equal(mit(db(i), (d) => d.prepare("SELECT value FROM settings WHERE key='last_auto_backup'").get()!.value), "2026-12-23");
  await i.neustart("2026-12-23T18:00:00");
  assert.equal(autos().length, 1);
  assert.equal((await i.hole("/backups/tagessicherung")).inhalt.fehler, null);

  await fuelle(i, "anhang");
  s.an("backups");
  assert.equal(await i.neustart("2026-12-24T08:00:00"), true, "startet auch ohne Sicherung");
  assert.match((await i.hole("/backups/tagessicherung")).inhalt.fehler, /kein Platz/);
  assert.equal(autos().length, 1);
});

test("Nach einem Update mit Umbau wird auch am selben Tag noch einmal gesichert", async (t) => {
  const i = await instanz(t, { uhr: "2026-12-22T06:35:00" });
  await i.neustart("2026-12-22T08:00:00");
  // So sieht der Bestand einer aelteren Fassung aus, die heute schon gesichert hat.
  await i.stoppe();
  mit(db(i), (d) => d.exec(`DELETE FROM settings WHERE key IN ('gesichert_vor_umbau', 'datei_bereinigt');
    INSERT OR REPLACE INTO settings (key, value) VALUES ('last_auto_backup', '2026-12-22');`));
  const autos = () => fs.readdirSync(backups(i)).filter((n) => n.startsWith("auto_")).length;
  const vorher = autos();
  assert.equal(await i.starte("2026-12-22T14:00:00"), true);
  assert.equal(autos(), vorher + 1, "vor dem Umbau gesichert");
  await i.neustart("2026-12-22T15:00:00");
  assert.equal(autos(), vorher + 1, "danach wieder einmal am Tag");
});

test("Geloeschter Klartext bleibt nicht in der Datei stehen", async (t) => {
  const i = await instanz(t);
  const frueher = "FRUEHER-GELOESCHT-", jetzt = "JETZT-VERSCHLUESSELT-";
  await i.stoppe();
  // So hinterliess es eine Fassung ohne `secure_delete`.
  mit(db(i), (d) => {
    d.exec("PRAGMA secure_delete = OFF; DELETE FROM settings WHERE key = 'datei_bereinigt'");
    d.prepare("INSERT INTO settings (key, value) VALUES ('probe', ?)").run(frueher.repeat(1000));
    d.exec("DELETE FROM settings WHERE key = 'probe'; PRAGMA wal_checkpoint(TRUNCATE)");
  });
  assert.ok(fs.readFileSync(db(i)).includes(frueher), "der Test stellt die Lage wirklich her");
  const inDateien = (text: string) => fs.readdirSync(i.daten).filter((n) => n.startsWith("ctrl-deck.db"))
    .filter((n) => fs.readFileSync(path.join(i.daten, n)).includes(text));

  assert.equal(await i.starte(), true);
  assert.deepEqual(inDateien(frueher), []);
  const { id } = (await i.sende("/notizen", { titel: "a", inhalt: jetzt.repeat(1000) })).inhalt;
  await i.setze(`/notizen/${id}`, { inhalt: "chiffrat" });
  await sichere(i);
  assert.deepEqual(inDateien(jetzt), []);
});

// --- Treiber --------------------------------------------------------------

test("Ein fremder Schreibzugriff geraet nicht in eine laufende Transaktion", async (t) => {
  const tr = new SqliteTreiber(path.join(ordner(t), "t.db"));
  await tr.exec("CREATE TABLE a (x TEXT)");
  const scheitert = (x: string) => tr.transaktion(async () => {
    await tr.schreibe("INSERT INTO a VALUES (?)", [x]);
    await warte(10);
    throw new Error("absichtlich");
  }).catch(() => {});

  // Gleichzeitig angekommen, und hinter einer dritten Transaktion wartend.
  const f1 = tr.schreibe("INSERT INTO a VALUES ('fremd 1')");
  const t1 = scheitert("weg 1");
  const f2 = tr.schreibe("INSERT INTO a VALUES ('fremd 2')");
  const t2 = scheitert("weg 2");
  await Promise.all([f1, t1, f2, t2]);
  const inhalt = async () => (await tr.alle<{ x: string }>("SELECT x FROM a")).map((z) => z.x);
  assert.deepEqual(await inhalt(), ["fremd 1", "fremd 2"]);
  await tr.exklusiv(() => tr.transaktion(() => tr.schreibe("INSERT INTO a VALUES ('innen')")));
  assert.deepEqual(await inhalt(), ["fremd 1", "fremd 2", "innen"]);
  await tr.schliesse();
});
