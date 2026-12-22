import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { berichtHtml } from "../../web/src/modules/laermprotokoll/report.js";
import { altdaten } from "./altdaten.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => { i = await neueInstanz({ uhr: "2026-12-23T00:30:00" }); });
after(() => i.raeumeAuf());

const eintrag = async (id: number) => (await i.hole<any[]>("/laermprotokoll/own")).inhalt.find((r) => r.id === id);
const kopf = { mieter: "", vermieter: "" };

test("Ueber Mitternacht: neue und alte Eintraege haben eine Dauer", async () => {
  const neu = await i.sende("/laermprotokoll/own", { datum: "2026-12-20", start: "22:00", ende: "01:30" });
  assert.equal((await eintrag(neu.inhalt.id)).dauer_min, 210);

  // So haben es alle Fassungen bis 0.4.1 abgelegt: Zeiten da, Dauer leer.
  altdaten(i, `INSERT INTO noise_own (id, datum, start, ende, dauer_min, aktivitaet, created_at) VALUES
    (101, '2026-12-21', '23:00', '00:15', NULL, 'Musik', 'x'),
    (102, '2026-12-21', '20:00', '20:00', NULL, 'Musik', 'x'),
    (103, '2026-12-21', NULL, NULL, NULL, 'Ruhe', 'x'),
    (104, '2026-12-21', '10:00', '12:00', 95, 'Musik', 'x')`);
  assert.equal((await eintrag(101)).dauer_min, 75);
  assert.equal((await eintrag(102)).dauer_min, null, "gleiche Zeiten bleiben ohne Dauer");
  assert.equal((await eintrag(103)).dauer_min, null);
  assert.equal((await eintrag(104)).dauer_min, 95, "Gespeichertes gilt vor Gerechnetem");

  const { own } = (await i.hole("/laermprotokoll/summary")).inhalt;
  assert.deepEqual([own.entries, own.sessions, own.totalMin, own.longestMin], [5, 3, 380, 210]);

  const txt = (await i.sende("/laermprotokoll/export")).inhalt;
  assert.match(txt.ownTxt, /2026-12-21 \| 23:00 \| 00:15 \| 75 min/);
  assert.match(txt.ownTxt, /5 Einträge \(3 Sessions \+ 2 Ruhephasen\)/);
  assert.match(txt.ownPath, /_2026-12-23\.txt$/, "Dateiname traegt den Tag am Ort, nicht den in UTC");
  assert.ok(fs.existsSync(txt.ownPath));

  const html = berichtHtml((await i.hole("/laermprotokoll/own")).inhalt, [], { from: "", to: "" }, kopf);
  assert.match(html, /<b>3<\/b><span>Sessions/);
  assert.match(html, /<b>2<\/b><span>dok\. Ruhephasen/);
});

test("Eine gespeicherte Dauer bleibt, solange die Zeiten bleiben", async () => {
  altdaten(i, `INSERT INTO noise_own (id, datum, start, ende, dauer_min, aktivitaet, created_at) VALUES
    (201, '2026-12-01', '10:00', '12:00', 95, 'Musik', 'x'), (202, '2026-12-01', NULL, NULL, 40, 'Musik', 'x')`);
  const basis = { datum: "2026-12-01", aktivitaet: "Musik", bemerkung: "ergaenzt" };
  await i.setze("/laermprotokoll/own/201", { ...basis, start: "10:00", ende: "12:00" });
  await i.setze("/laermprotokoll/own/202", { ...basis, start: "", ende: "" });
  assert.equal((await eintrag(201)).dauer_min, 95);
  assert.equal((await eintrag(202)).dauer_min, 40);
  await i.setze("/laermprotokoll/own/201", { ...basis, start: "10:00", ende: "12:30" });
  assert.equal((await eintrag(201)).dauer_min, 150);
  await i.setze("/laermprotokoll/own/201", { ...basis, start: "10:00", ende: "" });
  assert.equal((await eintrag(201)).dauer_min, null);
});

test("Uebernommene Uhrzeiten in Worten bleiben beim Aendern erhalten", async () => {
  altdaten(i, `INSERT INTO noise_foreign (id, datum, uhrzeit, verursacher, art, created_at) VALUES (301, '2026-12-01', 'ca. 22 Uhr', 'A', 'B', 'x')`);
  const b = { datum: "2026-12-01", verursacher: "A", art: "B", bemerkung: "ergaenzt" };
  assert.equal((await i.setze("/laermprotokoll/foreign/301", { ...b, uhrzeit: "ca. 22 Uhr" })).status, 200);
  const [r] = (await i.hole<any[]>("/laermprotokoll/foreign")).inhalt.filter((x) => x.id === 301);
  assert.deepEqual([r.uhrzeit, r.bemerkung], ["ca. 22 Uhr", "ergaenzt"]);
  assert.equal((await i.setze("/laermprotokoll/foreign/301", { ...b, uhrzeit: "spaeter" })).status, 400);
});

test("Falsche Angaben und unbekannte Eintraege werden abgelehnt", async () => {
  for (const b of [{ datum: "0026-12-22" }, { datum: "2026-12-22", start: "25:00" }, { datum: "2026-12-22", dauer_min: "abc" }, {}])
    assert.equal((await i.sende("/laermprotokoll/own", b)).status, 400, JSON.stringify(b));
  assert.equal((await i.sende("/laermprotokoll/foreign", { datum: "gestern" })).status, 400);
  for (const art of ["own", "foreign"]) {
    assert.equal((await i.setze(`/laermprotokoll/${art}/9999`, { datum: "2026-12-22" })).status, 404);
    assert.equal((await i.loesche(`/laermprotokoll/${art}/9999`)).status, 404);
  }
});

test("Bericht: Tagesfolge, Erstellungsdatum und maskiertes Datum", () => {
  const e = (datum: string, start: string) =>
    ({ id: 1, datum, start, ende: null, dauer_min: null, aktivitaet: `A${start}`, lautstaerke: null, bemerkung: null });
  const html = berichtHtml(
    [e("2026-12-20", "21:00"), e("2026-12-20", "09:00"), e("<img src=x>", "10:00")],
    [{ id: 1, datum: "<img src=y>", uhrzeit: null, verursacher: "A", art: "B", bemerkung: null }],
    { from: "", to: "" }, kopf, "2026-12-23"
  );
  assert.ok(html.indexOf("A09:00</td>") < html.indexOf("A21:00</td>"));
  assert.match(html, /Erstellt am 23\.12\.2026/);
  assert.doesNotMatch(html, /<img/);
});
