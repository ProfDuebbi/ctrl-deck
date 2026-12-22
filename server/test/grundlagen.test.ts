import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { datumOderNull, datumPflicht, heuteLokal, istDatum, istUhrzeit } from "../src/eingabe.js";
import { heuteLokal as heuteWeb, leseZahl } from "../../web/src/core/eingabe.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => { i = await neueInstanz(); });
after(() => i.raeumeAuf());

test("istDatum: nur echte Tage mit vierstelligem Jahr", () => {
  for (const ja of ["2026-12-22", "2028-02-29", "1900-01-01"]) assert.equal(istDatum(ja), true, ja);
  for (const nein of ["0026-12-22", "2026-02-31", "2027-02-29", "2026-13-01", "22.12.2026", "gestern", "", null, 5, "2026-12-22 "])
    assert.equal(istDatum(nein), false, String(nein));
  assert.throws(() => datumPflicht("0026-12-05"), /vierstellig/);
  assert.equal(datumOderNull(""), null);
  assert.equal(istUhrzeit("23:59"), true);
  assert.equal(istUhrzeit("24:00"), false);
});

test("leseZahl: deutsche Schreibweise", () => {
  const faelle: [string, number][] = [
    ["1.250", 1250], ["12.345", 12345], ["50.500", 50500], ["1.234.567", 1234567], ["1.234,50", 1234.5], ["1234,5", 1234.5],
    ["12.50", 12.5], ["12,5", 12.5], ["0.321", 0.321], ["0,321", 0.321], ["-3,20 €", -3.2], ["1 250", 1250], ["7", 7], [",5", 0.5],
  ];
  for (const [text, zahl] of faelle) assert.equal(leseZahl(text), zahl, text);
  for (const text of ["", "abc", "1,2,3", "1.23.4", "1,234.56", "-", ",", "12a"]) assert.ok(Number.isNaN(leseZahl(text)), text);
});

test("heuteLokal: kurz nach Mitternacht schon der neue Tag", () => {
  for (const f of [heuteLokal, heuteWeb]) assert.equal(f(new Date(2026, 11, 23, 0, 30)), "2026-12-23");
});

test("Fehlerantworten: 400 und 413 mit Satz, ohne Pfade", async () => {
  const kaputt = await i.frage("POST", "/auth/anmelden", "{a");
  assert.equal(kaputt.status, 400);
  const gross = await i.frage("POST", "/auth/anmelden", JSON.stringify({ passwort: "x".repeat(20_000_000) }));
  assert.equal(gross.status, 413);
  const ausserhalb = await fetch(`${i.adresse}/x`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{a" });
  assert.equal(ausserhalb.status, 400);
  assert.doesNotMatch(await ausserhalb.text(), /node_modules|[A-Z]:\\/);
});
