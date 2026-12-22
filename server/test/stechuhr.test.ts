import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dauerAusFormular } from "../../web/src/modules/stechuhr/api.js";
import { altdaten } from "./altdaten.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
// Ein Mittwoch; die Woche laeuft vom 21. bis zum 27.
before(async () => { i = await neueInstanz({ uhr: "2026-12-23T12:00:00" }); });
after(() => i.raeumeAuf());

test("Dauer: neu gerechnet wird nur, wenn sich die Zeiten aendern", () => {
  const lang = { start: "09:00", ende: "10:00", minuten: 2940 }; // Stempel ueber zwei Tage
  const f = (von: string, bis: string, dauer = "", getippt = false) => ({ von, bis, dauer, getippt });
  assert.deepEqual(dauerAusFormular(f("09:00", "10:00", "2940"), lang), { minuten: 2940 });
  assert.deepEqual(dauerAusFormular(f("09:00", "11:00", "2940"), lang), { minuten: 120 });
  assert.deepEqual(dauerAusFormular(f("08:00", "08:00", "1"), { start: "08:00", ende: "08:00", minuten: 1 }), { minuten: 1 });
  assert.deepEqual(dauerAusFormular(f("", "", "2401"), { start: null, ende: null, minuten: 2401 }), { minuten: 2401 });

  // Von Hand getippt gilt auch neben von und bis — neu wie beim Bearbeiten.
  assert.deepEqual(dauerAusFormular(f("08:00", "17:00", "480", true), null), { minuten: 480 });
  assert.deepEqual(dauerAusFormular(f("09:00", "10:00", "2880", true), lang), { minuten: 2880 });
  assert.deepEqual(dauerAusFormular(f("22:00", "06:00"), null), { minuten: 480 });

  for (const [form, alt] of [
    [f("", "", "abc", true), null], [f("", "", "0", true), null], [f("08:00", ""), null], [f("", ""), null],
    [f("08:00", "08:00"), null], [f("09:00", "10:00", "", true), lang],
  ] as const) assert.ok("fehler" in dauerAusFormular(form, alt), JSON.stringify(form));
});

test("Verlauf: Monate ohne Eintrag stehen als Null in der Reihe", async () => {
  for (const datum of ["2026-08-10", "2026-11-10"]) await i.sende("/stechuhr/entries", { datum, minuten: 60 });
  altdaten(i, "INSERT INTO time_entries (datum, minuten, quelle, created_at) VALUES ('0026-12-22', 30, 'manuell', 'x')");
  assert.deepEqual((await i.hole("/stechuhr/verlauf")).inhalt, [
    { monat: "2026-08", minuten: 60 }, { monat: "2026-09", minuten: 0 },
    { monat: "2026-10", minuten: 0 }, { monat: "2026-11", minuten: 60 },
  ]);
});

test("Jahr 0026 im Bestand verdirbt weder Diagramm noch „dabei seit“", async () => {
  const { diagramme } = (await i.hole("/diagramme?monate=0")).inhalt;
  const punkte = diagramme.find((d: any) => d.id === "stechuhr:verlauf").reihen[0].punkte;
  assert.equal(punkte[0].x, "2026-08");
  assert.equal(punkte.at(-1).x, "2026-12");
  assert.ok((await i.hole("/profil")).inhalt.seit >= "2026-08-10");
});

test("Diese Woche endet am Sonntag", async () => {
  const projektId = (await i.sende("/stechuhr/projects", { name: "Garten" })).inhalt.id;
  for (const datum of ["2026-12-21", "2026-12-27", "2026-12-28"])
    await i.sende("/stechuhr/entries", { datum, minuten: 10, projektId });
  assert.equal((await i.hole("/stechuhr/summary")).inhalt.weekMin, 20);
  assert.equal((await i.hole("/stechuhr/projects")).inhalt[0].wocheMin, 20);
});

test("Falsche Angaben und unbekannte Eintraege werden abgelehnt", async () => {
  const gut = { datum: "2026-12-22", minuten: 30 };
  const { id } = (await i.sende("/stechuhr/entries", gut)).inhalt;
  for (const b of [{ ...gut, minuten: -5 }, { ...gut, minuten: "abc" }, { minuten: 30 }, { ...gut, datum: "2026-02-31" },
    { ...gut, start: "9 Uhr" }, { ...gut, projektId: 9999 }]) {
    assert.equal((await i.sende("/stechuhr/entries", b)).status, 400, JSON.stringify(b));
    assert.equal((await i.setze(`/stechuhr/entries/${id}`, b)).status, 400, JSON.stringify(b));
  }
  assert.equal((await i.setze("/stechuhr/entries/9999", gut)).status, 404);
  assert.equal((await i.loesche("/stechuhr/entries/9999")).status, 404);
  assert.equal((await i.setze("/stechuhr/projects/9999", { name: "Neu" })).status, 404);
  assert.equal((await i.loesche("/stechuhr/projects/9999")).status, 404);
  assert.equal((await i.sende("/stechuhr/punch/in", { projektId: 9999 })).status, 400);
  assert.equal((await i.sende("/stechuhr/punch/switch", { projektId: 9999 })).status, 400);
  assert.equal((await i.hole("/stechuhr/status")).inhalt.running, false);
});
