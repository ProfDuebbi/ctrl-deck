import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { abschnitte, rechneAbrechnung, schnittJeTag } from "../../web/src/modules/zaehlerstaende/api.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => { i = await neueInstanz({ uhr: "2026-12-22T12:00:00" }); });
after(() => i.raeumeAuf());

// 300 Tage lang 10 kWh am Tag, dann Zaehlertausch, danach 270 Tage lang wieder 10.
const TAUSCH = [
  { datum: "2025-03-01", stand: 10000 }, { datum: "2025-12-26", stand: 13000 },
  { datum: "2025-12-26", stand: 0 }, { datum: "2026-09-22", stand: 2700 },
];

test("Zaehlertausch: abschnittsweise gerechnet, kein negativer Verbrauch", () => {
  assert.deepEqual(abschnitte(TAUSCH).map((a) => a.verbrauch), [3000, null, 2700]);
  assert.equal(schnittJeTag(TAUSCH), 10);
  const jahr = rechneAbrechnung({ preis: 0.3, grundpreis: 10, abschlag: 100 }, schnittJeTag(TAUSCH)! * 365, 365)!;
  assert.equal(Math.round(jahr.differenz!), -15, "Nachzahlung statt erfundenem Guthaben");
});

test("Ohne Tausch bleibt es beim Schnitt ueber die ganze Spanne", () => {
  const reihe = [{ datum: "2026-01-01", stand: 100 }, { datum: "2026-01-01", stand: 102 }, { datum: "2026-01-11", stand: 200 }];
  assert.equal(schnittJeTag(reihe), 10);
  assert.equal(schnittJeTag(reihe.slice(0, 1)), null);
  assert.equal(schnittJeTag([{ datum: "2026-01-01", stand: 100 }, { datum: "2026-02-01", stand: 5 }]), null);
});

test("Kachel, Profil und Diagramm lassen den Tausch aus", async () => {
  const { id } = (await i.sende("/zaehlerstaende/meters", { name: "Pumpe", einheit: "kWh", preis: 0.3 })).inhalt;
  for (const a of [...TAUSCH, { datum: "2026-10-02", stand: 2800 }]) await i.sende(`/zaehlerstaende/meters/${id}/readings`, a);
  await i.sende(`/zaehlerstaende/meters/${id}/readings`, { datum: "2026-10-05", stand: 3 });
  const kachel = (await i.hole("/zaehlerstaende/summary")).inhalt.find((m: any) => m.id === id);
  assert.deepEqual([kachel.lastStand, kachel.perDay], [3, 10]);
  const zahl = (await i.hole("/profil")).inhalt.gruppen.flatMap((g: any) => g.zahlen).find((z: any) => z.id === `zaehlerstaende:${id}`);
  assert.equal(zahl.wert, "10,00 kWh");
  const bild = (await i.hole("/diagramme?monate=0")).inhalt.diagramme.find((d: any) => d.id === `zaehlerstaende:${id}`);
  assert.deepEqual(bild.reihen[0].punkte.map((p: any) => p.y), [10, 10, 10]);
});

test("Falsche Angaben und unbekannte Zaehler werden abgelehnt", async () => {
  const [strom] = (await i.hole("/zaehlerstaende/meters")).inhalt;
  const gut = { datum: "2026-12-01", stand: 5 };
  for (const b of [{ ...gut, stand: null }, { ...gut, stand: "" }, { ...gut, stand: "12.345" }, { ...gut, datum: "0026-12-01" }, { stand: 5 }])
    assert.equal((await i.sende(`/zaehlerstaende/meters/${strom.id}/readings`, b)).status, 400, JSON.stringify(b));
  assert.equal((await i.sende("/zaehlerstaende/meters", { name: "x", preis: "0,32 ct" })).status, 400);
  assert.equal((await i.sende("/zaehlerstaende/meters", { name: 5 })).status, 200);
  assert.equal((await i.sende("/zaehlerstaende/meters/9999/readings", gut)).status, 404);
  assert.equal((await i.setze("/zaehlerstaende/readings/9999", gut)).status, 404);
  assert.equal((await i.loesche("/zaehlerstaende/readings/9999")).status, 404);
  assert.equal((await i.setze("/zaehlerstaende/meters/9999", { name: "x" })).status, 404);
  assert.equal((await i.loesche("/zaehlerstaende/meters/9999")).status, 404);
});
