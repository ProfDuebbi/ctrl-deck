import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { schluessigeStaende, verbrauch } from "../../web/src/modules/fahrzeug/api.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => { i = await neueInstanz({ uhr: "2026-12-22T12:00:00" }); });
after(() => i.raeumeAuf());

type Tankung = { datum: string; km: number | null; liter: number | null; art?: string };
const faelle: { name: string; tankungen: Tankung[]; liter100: number | null; km: number }[] = [
  {
    name: "Liter ohne km-Stand zaehlen zur naechsten Tankung",
    tankungen: [
      { datum: "2026-10-01", km: 50000, liter: 40 }, { datum: "2026-10-10", km: null, liter: 40 },
      { datum: "2026-10-20", km: 51000, liter: 40 },
    ],
    liter100: 8, km: 1000,
  },
  {
    name: "eine Null zu viel verdirbt nichts",
    tankungen: [
      { datum: "2026-10-01", km: 50000, liter: 40 }, { datum: "2026-10-10", km: 510000, liter: 40 },
      { datum: "2026-10-20", km: 51000, liter: 40 },
    ],
    liter100: 8, km: 1000,
  },
  {
    name: "ohne Liter zaehlt der Abschnitt nicht",
    tankungen: [
      { datum: "2026-10-01", km: 50000, liter: 40 }, { datum: "2026-10-10", km: 50500, liter: null },
      { datum: "2026-10-20", km: 51000, liter: 35 },
    ],
    liter100: 7, km: 1000,
  },
  { name: "eine Tankung ist noch kein Verbrauch", tankungen: [{ datum: "2026-10-01", km: 50000, liter: 40 }], liter100: null, km: 0 },
];

test("Verbrauch und Strecke: Profil und Fahrtenbuch rechnen gleich", async () => {
  for (const f of faelle) {
    const { id } = (await i.sende("/fahrzeug", { name: "Testwagen" })).inhalt;
    for (const t of f.tankungen) await i.sende(`/fahrzeug/${id}/eintraege`, { art: "tanken", ...t });

    const eintraege = (await i.hole(`/fahrzeug/${id}/eintraege`)).inhalt;
    const { liter100 } = verbrauch(eintraege);
    assert.equal(liter100 === null ? null : Math.round(liter100 * 10) / 10, f.liter100, f.name);
    const folge = schluessigeStaende<any>(eintraege);
    assert.equal(folge.at(-1).km - folge[0].km, f.km, f.name);

    const { zahlen } = (await i.hole("/profil")).inhalt.gruppen.find((g: any) => g.modul === "fahrzeug") ?? { zahlen: [] };
    const wert = (z: string) => zahlen.find((x: any) => x.id === `fahrzeug:${z}`)?.wert;
    assert.equal(wert("verbrauch"), f.liter100 === null ? undefined : `${f.liter100.toFixed(1).replace(".", ",")} l`, f.name);
    assert.equal(wert("km"), f.km ? `${f.km.toLocaleString("de-DE")} km` : undefined, f.name);
    await i.loesche(`/fahrzeug/${id}`);
  }
});

test("Eintraege lassen sich aendern", async () => {
  const { id } = (await i.sende("/fahrzeug", { name: "Testwagen" })).inhalt;
  const e = (await i.sende(`/fahrzeug/${id}/eintraege`, { datum: "2026-12-01", km: 510000 })).inhalt.id;
  assert.equal((await i.setze(`/fahrzeug/eintraege/${e}`, { datum: "2026-12-02", art: "wartung", km: 51000, betrag: 120.5 })).status, 200);
  const [zeile] = (await i.hole(`/fahrzeug/${id}/eintraege`)).inhalt;
  assert.deepEqual([zeile.datum, zeile.art, zeile.km, zeile.betrag, zeile.fahrzeug_id], ["2026-12-02", "wartung", 51000, 120.5, id]);
});

test("Falsche Angaben und unbekannte Fahrzeuge werden abgelehnt", async () => {
  const { id } = (await i.sende("/fahrzeug", { name: "Testwagen" })).inhalt;
  for (const b of [{ datum: "2026-02-31" }, { datum: "2026-12-01", km: "abc" }, { datum: "2026-12-01", liter: "12.345" }, { datum: "2026-12-01", betrag: -1 }])
    assert.equal((await i.sende(`/fahrzeug/${id}/eintraege`, b)).status, 400, JSON.stringify(b));
  assert.equal((await i.sende("/fahrzeug", { name: "x", hu_bis: "0026-12-01" })).status, 400);
  const gut = { datum: "2026-12-01" };
  assert.equal((await i.sende("/fahrzeug/9999/eintraege", gut)).status, 404);
  assert.equal((await i.setze("/fahrzeug/eintraege/9999", gut)).status, 404);
  assert.equal((await i.loesche("/fahrzeug/eintraege/9999")).status, 404);
  assert.equal((await i.setze("/fahrzeug/9999", { name: "x" })).status, 404);
  assert.equal((await i.loesche("/fahrzeug/9999")).status, 404);
});
