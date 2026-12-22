import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { rest, tageSeitZiel } from "../../web/src/modules/gta6/countdown.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => { i = await neueInstanz({ uhr: "2026-12-22T12:00:00" }); });
after(() => i.raeumeAuf());

test("Abgelaufene Fristen und Aufgaben bleiben als Liegengebliebenes im Faden", async () => {
  await i.sende("/fahrzeug", { name: "Testwagen", hu_bis: "2026-12-20", steuer_bis: "2026-12-30", inspektion_bis: "2027-12-01" });
  await i.sende("/aufgaben/tasks", { titel: "Alt", faellig_datum: "2026-12-01" });
  await i.sende("/aufgaben/tasks", { titel: "Heute", faellig_datum: "2026-12-22" });

  const { termine, fehler } = (await i.hole("/termine?tage=14")).inhalt;
  assert.deepEqual(fehler, []);
  assert.deepEqual(termine.map((t: any) => [t.titel, t.tageBis]), [
    ["Alt", -21], ["Hauptuntersuchung — Testwagen", -2], ["Heute", 0], ["Kfz-Steuer — Testwagen", 8],
  ]);
  assert.equal(termine[1].dringend, true);

  const u = (await i.hole("/termine/uebersicht")).inhalt;
  assert.deepEqual([u.anzahl, u.heute, u.ueberfaellig, u.naechster.titel], [2, 1, 2, "Alt"]);
});

test("Geburtstage: nur Tage und Jahre, die es gibt", async () => {
  const gut = { name: "Test", tag: 29, monat: 2 };
  const { id } = (await i.sende("/geburtstage", gut)).inhalt;
  for (const b of [{ ...gut, tag: 31 }, { ...gut, tag: 31, monat: 4 }, { ...gut, tag: 1.5 }, { ...gut, monat: 13 }, { ...gut, jahr: 2001 },
    { ...gut, jahr: 85 }, { ...gut, tag: 1, jahr: 2027 }, { ...gut, tag: 1, jahr: 1980, verstorben: 1970 }, { ...gut, name: " " }]) {
    assert.equal((await i.sende("/geburtstage", b)).status, 400, JSON.stringify(b));
    assert.equal((await i.setze(`/geburtstage/${id}`, b)).status, 400, JSON.stringify(b));
  }
  assert.equal((await i.setze(`/geburtstage/${id}`, { ...gut, jahr: 2000 })).status, 200);
  assert.equal((await i.setze("/geburtstage/9999", gut)).status, 404);
  assert.equal((await i.loesche("/geburtstage/9999")).status, 404);
});

test("GTA-Zaehler zaehlt nach dem Stichtag in Tagen weiter", () => {
  assert.equal(tageSeitZiel(new Date(2026, 10, 18, 23, 59)), -1);
  assert.equal(rest(new Date(2026, 10, 18, 23, 59)).vorbei, false);
  assert.equal(tageSeitZiel(new Date(2026, 10, 19, 0, 0)), 0);
  assert.equal(tageSeitZiel(new Date(2026, 10, 20, 0, 1)), 1);
  assert.equal(tageSeitZiel(new Date(2027, 3, 1, 0, 1)), 133, "auch ueber die Zeitumstellung hinweg");
});
