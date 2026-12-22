import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, before, test } from "node:test";
import { neuerDatenschluessel, verschluesseln, verschluesselnBytes } from "../../web/src/modules/tresor/crypto.js";
import {
  anzeigeArt, dateiHochladen, dateiHolen, dk, dokumentAendern, leererEntwurf, zumAnzeigen, zumSenden,
  type Entwurf,
} from "../../web/src/modules/dokumente/api.js";
import { heuteLokal } from "../src/eingabe.js";
import { neueInstanz, type Instanz } from "./instanz.js";
import { stoere, verbinde } from "./webseite.js";

let i: Instanz;
let key: CryptoKey;
before(async () => { i = await neueInstanz(); verbinde(() => i); key = await neuerDatenschluessel(); });
after(() => i.raeumeAuf());

const text = (b: ArrayBuffer) => new TextDecoder().decode(b);
const entwurf = (mehr: Partial<Entwurf> = {}): Entwurf => ({ ...leererEntwurf(), titel: "Police", ...mehr });

/** Ein Dokument mit zwei Dateien, wie die Ansicht es anlegt. */
async function mitDateien(e: Entwurf): Promise<number> {
  const { id } = await dk.anlegenRoh(await zumSenden(e, key));
  for (const n of ["eins", "zwei"])
    await dateiHochladen(id, new File([`Inhalt ${n}`], `${n}.txt`, { type: "text/plain" }), e.verschluesselt, key);
  return id;
}
/** Alles, was die Ansicht zu einem Dokument zeigen koennte. */
async function lies(id: number) {
  const d = await zumAnzeigen(await dk.eine(id), key);
  const dateien = await Promise.all(d.dateien.map(async (f) => ({ name: f.name, chiffriert: f.chiffriert, inhalt: text(await dateiHolen(f, key)) })));
  return { d, dateien: dateien.sort((a, b) => a.name.localeCompare(b.name)) };
}
const beide = (chiffriert: boolean) => [
  { name: "eins.txt", chiffriert, inhalt: "Inhalt eins" },
  { name: "zwei.txt", chiffriert, inhalt: "Inhalt zwei" },
];

test("Umstellen: eine Ablehnung laesst Dokument und Dateien unberuehrt", async () => {
  const lang = "x".repeat(4001);
  const id = await mitDateien(entwurf({ notiz: lang, verschluesselt: true }));
  await assert.rejects(dokumentAendern(id, entwurf({ notiz: lang }), key), /zu lang.*4000/);
  const { d, dateien } = await lies(id);
  assert.equal(d.verschluesselt, 1);
  assert.equal(d.notiz, lang);
  assert.deepEqual(dateien, beide(true));
});

for (const [ziel, wie] of [[true, "vorher"], [true, "antwort-weg"], [false, "vorher"], [false, "antwort-weg"]] as const)
  test(`Umstellen: Abbruch an jeder Stelle, erneutes Speichern heilt (${ziel ? "ver" : "ent"}schluesseln, ${wie})`, async () => {
    for (let stelle = 1; ; stelle++) {
      const id = await mitDateien(entwurf({ verschluesselt: !ziel }));
      let nummer = 0;
      stoere(() => {
        if (++nummer !== stelle) return;
        if (wie === "antwort-weg") return wie;
        throw new TypeError("fetch failed");
      });
      const fehler = await dokumentAendern(id, entwurf({ verschluesselt: ziel }), key).then(() => null, (e) => e);
      stoere(null);
      if (!fehler) { assert.ok(stelle > 5, "keine Stelle erwischt"); return; }

      // Mittendrin: jede Datei genau einmal da und lesbar.
      assert.deepEqual((await lies(id)).dateien.map((f) => f.inhalt), ["Inhalt eins", "Inhalt zwei"], `Stelle ${stelle}`);
      await dokumentAendern(id, entwurf({ verschluesselt: ziel }), key);
      const { d, dateien } = await lies(id);
      assert.equal(!!d.verschluesselt, ziel);
      assert.deepEqual(dateien, beide(ziel), `Stelle ${stelle}`);
    }
  });

test("Umstellen: danach liegt kein Klartext mehr in data/dokumente", async () => {
  const id = await mitDateien(entwurf());
  await dokumentAendern(id, entwurf({ verschluesselt: true }), key);
  const { dateien } = await dk.eine(id);
  for (const d of dateien) assert.doesNotMatch(fs.readFileSync(path.join(i.daten, "dokumente", `${d.id}.bin`), "latin1"), /Inhalt/);
  // Zu jeder Zeile genau eine Datei, keine zurueckgelassene alte Fassung.
  const zeilen = [...(await dk.liste()), ...(await dk.liste(true))].flatMap((x) => x.dateien.map((f) => `${f.id}.bin`));
  assert.deepEqual(fs.readdirSync(path.join(i.daten, "dokumente")).sort(), zeilen.sort());
});

test("Ersetzen geht nur innerhalb desselben Dokuments", async () => {
  const [a, b] = [await mitDateien(entwurf()), await mitDateien(entwurf())];
  const fremd = (await dk.eine(b)).dateien[0].id;
  await assert.rejects(dateiHochladen(a, new File(["x"], "x.txt"), false, null, fremd), /nicht mehr da/);
  assert.equal((await dk.eine(a)).dateien.length, 2);
  assert.equal((await dk.eine(b)).dateien.length, 2);
});

test("Bestand aelterer Staende: Kennzeichen nachgetragen, frueher beschaedigte Dateien wieder lesbar", async () => {
  // So hinterliess es ein Abbruch: Datei 1 im Klartext an einem verschluesselten
  // Dokument, Datei 2 doppelt verschluesselt.
  const id = await mitDateien(entwurf({ verschluesselt: true }));
  const [a, b] = (await dk.eine(id)).dateien.map((d) => d.id);
  await i.stoppe();
  const ablage = (n: number) => path.join(i.daten, "dokumente", `${n}.bin`);
  const name = await verschluesseln(key, await verschluesseln(key, "zwei.txt"));
  const einmal = await verschluesselnBytes(key, new TextEncoder().encode("Inhalt zwei").buffer as ArrayBuffer);
  fs.writeFileSync(ablage(a), "Inhalt eins");
  fs.writeFileSync(ablage(b), await verschluesselnBytes(key, einmal.buffer as ArrayBuffer));
  const datei = fs.readdirSync(i.daten).find((n) => n.endsWith(".db"))!;
  const roh = new DatabaseSync(path.join(i.daten, datei));
  roh.prepare("UPDATE dokument_dateien SET dateiname='eins.txt' WHERE id=?").run(a);
  roh.prepare("UPDATE dokument_dateien SET dateiname=? WHERE id=?").run(name, b);
  roh.exec("ALTER TABLE dokument_dateien DROP COLUMN verschluesselt");
  roh.close();
  await i.starte();

  assert.deepEqual((await lies(id)).dateien, [{ ...beide(true)[0], chiffriert: false }, beide(true)[1]]);
  await dokumentAendern(id, entwurf({ verschluesselt: true }), key);
  assert.deepEqual((await lies(id)).dateien, beide(true));
  assert.ok((await zumAnzeigen(await dk.eine(id), key)).dateien.every((f) => f.lagen === 1));

  // Zweiter Start: nichts wird noch einmal angefasst.
  await i.neustart();
  assert.deepEqual((await lies(id)).dateien, beide(true));
});

test("Eine Datei an der Grenze von 64 MB laesst sich auch verschluesselt ablegen", async () => {
  const { id } = await dk.anlegenRoh(await zumSenden(entwurf({ verschluesselt: true }), key));
  await dateiHochladen(id, new File([new Uint8Array(64 * 1024 * 1024)], "gross.bin"), true, key);
  assert.equal((await dk.eine(id)).dateien[0].groesse, 64 * 1024 * 1024);
  await dk.loeschen(id, true);
});

test("Unlesbares wird als defekt gemeldet, seine lesbaren Dateien bleiben erreichbar", async () => {
  const id = await mitDateien(entwurf({ verschluesselt: true }));
  await dk.aendernRoh(id, { titel: await verschluesseln(await neuerDatenschluessel(), "fremd"), verschluesselt: 1 });
  const { d, dateien } = await lies(id);
  assert.equal(d.defekt, true);
  assert.deepEqual(dateien, beide(true));
});

test("Datumsfelder: Unfug wird abgelehnt", async () => {
  for (const ablauf of ["0026-05-01", "2026-02-31", "bald"]) {
    const r = await i.sende("/dokumente", { titel: "x", ablauf });
    assert.equal(r.status, 400, ablauf);
    assert.match(r.inhalt.error, /Gültig bis/);
  }
  assert.equal((await i.sende("/dokumente", { titel: "x", datum: "" })).status, 200);
});

test("Terminfaden: abgelaufene Dokumente bleiben stehen", async () => {
  const jahr = Number(heuteLokal().slice(0, 4));
  const { inhalt } = await i.sende("/dokumente", { titel: "Reisepass", ablauf: `${jahr - 1}-03-01` });
  await i.sende("/dokumente", { titel: "In ferner Zukunft", ablauf: `${jahr + 5}-03-01` });
  const faden = (await i.hole("/termine?tage=30")).inhalt.termine;
  const pass = faden.find((t: any) => t.id === `dokumente:ablauf:${inhalt.id}`);
  assert.equal(pass?.titel, "Reisepass");
  assert.equal(pass.dringend, true);
  assert.ok(pass.tageBis < 0);
  assert.ok(!faden.some((t: any) => t.titel === "In ferner Zukunft"));
});

test("Vorschau: nichts mit Skript bekommt eine blob:-Adresse mit seinem Typ", () => {
  for (const typ of ["text/html", "application/xhtml+xml", "text/xml", "image/tiff", "", "text/html; charset=utf-8"])
    assert.equal(anzeigeArt(typ), null, typ);
  for (const typ of ["image/svg+xml", "IMAGE/SVG+XML; charset=utf-8"]) assert.equal(anzeigeArt(typ)?.adresse, "data", typ);
  assert.deepEqual(anzeigeArt("image/png"), { art: "bild", adresse: "blob", typ: "image/png" });
  assert.equal(anzeigeArt("application/pdf")?.art, "pdf");
});
