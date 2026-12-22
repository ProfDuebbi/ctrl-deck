import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { api, fehlerText, KeineVerbindung, NichtAngemeldet } from "../../web/src/core/api.js";
import { beschriftete, schrittweite, veraenderung } from "../../web/src/core/diagramme.js";
import { sortiereModule, umgeschaltet, verschiebe } from "../../web/src/core/moduleOrder.js";
import { Sammler } from "../../web/src/core/sammler.js";
import { AUSFALL_MS, istFaellig, naechster, RUHE_MS } from "../../web/src/core/verbindung.js";

/* Reine Funktionen der Oberflaeche. Was nur im Browser sichtbar ist
   (Klicks, Fehlergrenzen, Fokus), laesst sich hier nicht pruefen. */

const echtesFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = echtesFetch; });

/** Ein Server, der jede Anfrage erst auf Zuruf beantwortet. */
function haendischerServer() {
  const gesendet: { teil: object; antworten: (stand: any) => void; scheitern: (grund: Error) => void }[] = [];
  const senden = (teil: object) =>
    new Promise<any>((antworten, scheitern) => { gesendet.push({ teil, antworten, scheitern }); });
  return { gesendet, senden };
}
const kurz = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test("Sammler: ein gezogener Regler schickt nur den Endstand", async () => {
  const { gesendet, senden } = haendischerServer();
  const s = new Sammler({ deckkraft: 10, uhr: true }, senden, () => {}, 20);
  const fertig = [11, 12, 13, 35].map((deckkraft) => s.aendern({ deckkraft }));
  assert.equal(s.stand.deckkraft, 35);
  await kurz(40);
  assert.deepEqual(gesendet.map((g) => g.teil), [{ deckkraft: 35 }]);
  gesendet[0].antworten({ deckkraft: 35, uhr: true });
  await Promise.all(fertig);
});

test("Sammler: eine alte Antwort setzt nichts Neueres zurueck", async () => {
  const gezeigt: number[] = [];
  const { gesendet, senden } = haendischerServer();
  const s = new Sammler({ n: 0 }, senden, (stand) => gezeigt.push(stand.n), 0);
  const eins = s.aendern({ n: 1 });
  await kurz();
  const zwei = s.aendern({ n: 2 });
  await kurz();
  assert.equal(gesendet.length, 1, "es laeuft hoechstens eine Anfrage");
  gesendet[0].antworten({ n: 1 });
  await eins;
  assert.equal(s.stand.n, 2);
  await kurz();
  gesendet[1].antworten({ n: 2 });
  await zwei;
  assert.deepEqual(gezeigt, [1, 2, 2, 2], "nie zurueck auf 1");
});

test("Sammler: scheitert das Speichern, gilt der bestaetigte Stand und der Rufer erfaehrt es", async () => {
  const { gesendet, senden } = haendischerServer();
  const s = new Sammler({ n: 7 }, senden, () => {}, 0);
  const arbeit = s.aendern({ n: 8 });
  await kurz();
  gesendet[0].scheitern(new Error("Platte voll"));
  await assert.rejects(arbeit, /Platte voll/);
  assert.equal(s.stand.n, 7);
});

test("Sammler: ein frisch gelesener Stand ueberschreibt Ungespeichertes nicht", async () => {
  const { gesendet, senden } = haendischerServer();
  const s = new Sammler({ a: 1, b: 1 }, senden, () => {}, 0);
  const arbeit = s.aendern({ a: 2 });
  s.vomServer({ a: 1, b: 5 });
  assert.deepEqual(s.stand, { a: 2, b: 5 });
  await kurz();
  gesendet[0].antworten({ a: 2, b: 5 });
  await arbeit;
});

test("Verbindung: Ausfall und Rueckkehr werden gezaehlt, Gleichbleibendes nicht", () => {
  const start = { zustand: "unbekannt" as const, rueckkehr: 0 };
  const da = naechster(start, true);
  assert.deepEqual(da, { zustand: "da", rueckkehr: 0 });
  assert.equal(naechster(da, true), da, "keine Aenderung, kein neues Objekt");
  const weg = naechster(da, false);
  assert.deepEqual(weg, { zustand: "weg", rueckkehr: 0 });
  assert.deepEqual(naechster(weg, true), { zustand: "da", rueckkehr: 1 });
});

test("Verbindung: im Ausfall wird haeufiger nachgefragt als im Normalfall", () => {
  assert.equal(istFaellig("da", RUHE_MS - 1), false);
  assert.equal(istFaellig("da", RUHE_MS), true);
  assert.equal(istFaellig("weg", AUSFALL_MS), true);
  assert.equal(istFaellig("weg", AUSFALL_MS - 1), false);
});

test("api: ist der Server weg, steht dort ein Satz statt „Failed to fetch“", async () => {
  globalThis.fetch = async () => { throw new TypeError("Failed to fetch"); };
  await assert.rejects(api("/tasks"), (e) => e instanceof KeineVerbindung && e instanceof TypeError && e.message === "Der Server antwortet nicht.");
  // So antwortet der Entwicklungsserver, wenn hinter ihm niemand mehr ist.
  globalThis.fetch = async () => new Response("", { status: 500, headers: { "content-type": "text/plain" } });
  await assert.rejects(api("/tasks"), KeineVerbindung);
  assert.equal(await fehlerText(new Response("", { status: 500 }), "Ersatz"), "Der Server antwortet nicht.");
});

test("api: was der Server selbst erklaert, bleibt stehen", async () => {
  const antwort = (status: number, d: unknown) => async () => Response.json(d as object, { status });
  globalThis.fetch = antwort(400, { error: "Bitte ein Datum angeben." });
  await assert.rejects(api("/tasks"), /^Error: Bitte ein Datum angeben\.$/);
  globalThis.fetch = antwort(500, { error: "Die Datenbank ist gesperrt." });
  await assert.rejects(api("/tasks"), (e: Error) => !(e instanceof KeineVerbindung) && e.message === "Die Datenbank ist gesperrt.");
  globalThis.fetch = antwort(401, { error: "nicht angemeldet" });
  await assert.rejects(api("/tasks"), NichtAngemeldet);
});

test("Module: ausblenden, einblenden, verschieben, neue haengen hinten an", () => {
  assert.deepEqual(umgeschaltet(["a"], "b"), ["a", "b"]);
  assert.deepEqual(umgeschaltet(["a", "b"], "a"), ["b"]);
  assert.deepEqual(verschiebe(["a", "b", "c"], "a", "c"), ["b", "c", "a"]);
  const gleich = ["a", "b"];
  assert.equal(verschiebe(gleich, "a", "fremd"), gleich);
  const module = ["a", "b", "neu"].map((id) => ({ id }));
  assert.deepEqual(sortiereModule(module, ["b", "a"]).map((m) => m.id), ["b", "a", "neu"]);
});

const punkte = (...x: string[]) => x.map((m, i) => ({ x: m, y: i + 1 }));

test("Diagramm: jeder Monat steht hoechstens einmal an der Achse", () => {
  const p = punkte("2026-01", "2026-01", "2026-01", "2026-02", "2026-02", "2026-03");
  assert.deepEqual([...beschriftete(p, 1)], [0, 3, 5]);
  assert.deepEqual([...beschriftete([], 1)], []);
  assert.equal(schrittweite(12, 440), 2);
  assert.equal(schrittweite(12, 0), 12, "auch ohne gemessene Breite endlich");
});

test("Diagramm: verglichen wird mit dem Vormonat, nicht mit einem Wert desselben Monats", () => {
  const daten = { form: "verlauf" as const, reihen: [{ punkte: [{ x: "2026-01", y: 100 }, { x: "2026-02", y: 110 }, { x: "2026-02", y: 150 }] }] as any };
  assert.equal(veraenderung(daten, "2026-03")?.prozent, 50);
  assert.equal(veraenderung({ ...daten, reihen: [{ punkte: [] }] as any }, "2026-03"), null);
});
