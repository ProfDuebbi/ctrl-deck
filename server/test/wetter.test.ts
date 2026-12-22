import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => {
  const dienst = new URL("./wetterdienst.mjs", import.meta.url).href;
  i = await neueInstanz({ umgebung: { NODE_OPTIONS: `--import ${dienst}` } });
});
after(() => i.raeumeAuf());

const ort = (lat: unknown, lon: unknown = 13.4) => i.sende("/wetter/location", { label: "Berlin", lat, lon });

test("Schweigt der Wetterdienst, kommt trotzdem eine Antwort", { timeout: 5000 }, async () => {
  await ort(1);
  for (const pfad of ["/wetter/current", "/wetter/orte?q=Stille"]) {
    const r = await i.hole(pfad);
    assert.equal(r.status, 504, pfad);
    assert.match(r.inhalt.error, /antwortet gerade nicht/);
  }
  assert.deepEqual((await i.hole("/wetter/summary")).inhalt, { set: true, label: "Berlin", error: true });
});

test("Fehler und Unsinn vom Dienst werden zu einem Satz", async () => {
  await ort(2);
  for (const pfad of ["/wetter/current", "/wetter/orte?q=Fehler", "/wetter/orte?q=Unsinn"]) {
    const r = await i.hole(pfad);
    assert.equal(r.status, 502, pfad);
    assert.match(r.inhalt.error, /nicht erreichbar/);
  }
});

test("Ortssuche und Standort", async () => {
  assert.equal((await i.hole("/wetter/orte?q=Berlin")).inhalt[0].label, "Berlin, DE");
  assert.equal((await ort(52.5)).status, 200);
  for (const [lat, lon] of [[999, 0], [0, 999], ["52", 13], [null, null]]) assert.equal((await ort(lat, lon)).status, 400);
  assert.deepEqual((await i.hole("/wetter/location")).inhalt, { label: "Berlin", lat: 52.5, lon: 13.4 });
});
