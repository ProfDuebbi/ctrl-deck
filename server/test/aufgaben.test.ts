import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { dueLabel, type Task } from "../../web/src/modules/aufgaben/api.js";
import { faelligText } from "../../web/src/modules/aufgaben/notify.js";
import { altdaten } from "./altdaten.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => { i = await neueInstanz({ uhr: "2026-12-22T12:00:00" }); });
after(() => i.raeumeAuf());

const lege = async (faellig_datum: string | null, wiederholung = "einmalig") =>
  (await i.sende("/aufgaben/tasks", { titel: "Test", faellig_datum, wiederholung })).inhalt.id as number;
const lies = async (id: number) => (await i.hole<any[]>("/aufgaben/tasks")).inhalt.find((t) => t.id === id);
/** Abhaken, wie es die Oberflaeche tut: mit dem Termin, den sie zeigt. */
const hake = async (id: number) =>
  (await i.sende(`/aufgaben/tasks/${id}/done`, { faellig_datum: (await lies(id)).faellig_datum })).inhalt;

test("Monatlich zum 31.: nach dem Februar wieder der 31.", async () => {
  const id = await lege("2027-01-31", "monatlich");
  const termine = [];
  for (let n = 0; n < 4; n++) termine.push((await hake(id)).next);
  assert.deepEqual(termine, ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"]);
});

test("Der gemeinte Tag bleibt bei einer Notiz und wechselt mit dem Termin", async () => {
  const id = await lege("2027-01-31", "monatlich");
  await hake(id);
  await i.setze(`/aufgaben/tasks/${id}`, { titel: "Test", notiz: "neu", faellig_datum: "2027-02-28", wiederholung: "monatlich" });
  assert.equal((await hake(id)).next, "2027-03-31");
  await i.setze(`/aufgaben/tasks/${id}`, { titel: "Test", faellig_datum: "2027-04-15", wiederholung: "monatlich" });
  assert.equal((await hake(id)).next, "2027-05-15");
});

test("Bestand ohne gemeinten Tag: der jetzige gilt", async () => {
  altdaten(i, `INSERT INTO tasks (id, titel, faellig_datum, wiederholung, created_at) VALUES (501, 'Alt', '2027-02-28', 'monatlich', 'x')`);
  assert.equal((await hake(501)).next, "2027-03-28");
});

test("Eine Datenbank von frueher wird beim Start ergaenzt, auch mehrfach", async () => {
  altdaten(i, "ALTER TABLE tasks DROP COLUMN soll_tag; DROP TABLE task_erledigungen");
  const vorher = (await i.hole("/aufgaben/tasks")).inhalt.length;
  for (let n = 0; n < 2; n++) assert.equal(await i.neustart("2026-12-22T12:00:00"), true, i.protokoll);
  assert.equal((await i.hole("/aufgaben/tasks")).inhalt.length, vorher);
  assert.equal((await hake(await lege("2027-01-31", "monatlich"))).next, "2027-02-28");
});

test("Zweimal abhaken springt nur einmal", async () => {
  const id = await lege("2026-12-22", "taeglich");
  const klick = () => i.sende(`/aufgaben/tasks/${id}/done`, { faellig_datum: "2026-12-22" });
  const [a, b] = await Promise.all([klick(), klick()]);
  assert.equal([a, b].filter((r) => r.inhalt.unveraendert).length, 1);
  assert.equal((await lies(id)).faellig_datum, "2026-12-23");
});

test("Lange liegen geblieben: ein Haken fuehrt ins Heute", async () => {
  assert.equal((await hake(await lege("2026-12-12", "taeglich"))).next, "2026-12-22");
  assert.equal((await hake(await lege("2026-12-01", "woechentlich"))).next, "2026-12-22");
  assert.equal((await hake(await lege("2026-08-31", "monatlich"))).next, "2026-12-31");
});

test("Wiederkehrende Haken zaehlen im Profil", async () => {
  const zahl = async () => Number((await i.hole("/profil")).inhalt.gruppen
    .find((g: any) => g.modul === "aufgaben").zahlen.find((z: any) => z.id === "aufgaben:erledigt").wert);
  const vorher = await zahl();
  const id = await lege("2026-12-22", "taeglich");
  await hake(id);
  await hake(await lege(null));
  assert.equal(await zahl(), vorher + 2);
  await i.loesche(`/aufgaben/tasks/${id}`);
  assert.equal(await zahl(), vorher + 1);
});

test("Falsche Angaben und unbekannte Aufgaben werden abgelehnt", async () => {
  for (const b of [{ titel: "" }, { titel: { a: 1 } }, { titel: "x", faellig_datum: "2026-02-31" }, { titel: "x", faellig_zeit: "7" },
    { titel: "x", prioritaet: "sofort" }, { titel: "x", wiederholung: "stuendlich" }])
    assert.equal((await i.sende("/aufgaben/tasks", b)).status, 400, JSON.stringify(b));
  assert.equal((await i.sende("/aufgaben/tasks", { titel: 2027 })).status, 200);
  assert.equal((await i.setze("/aufgaben/tasks/9999", { titel: "x" })).status, 404);
  assert.equal((await i.loesche("/aufgaben/tasks/9999")).status, 404);
  assert.equal((await i.sende("/aufgaben/tasks/9999/reopen")).status, 404);
  assert.equal((await i.sende("/aufgaben/tasks/9999/done")).status, 404);
});

test("Heute ohne Uhrzeit ist heute, nicht ueberfaellig", () => {
  const tag = (n: number) => {
    const d = new Date(); d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const t = (n: number) => ({ faellig_datum: tag(n), faellig_zeit: null }) as Task;
  assert.deepEqual(dueLabel(t(0)), { text: "heute", state: "today" });
  assert.equal(dueLabel(t(-1))!.state, "overdue");
  assert.equal(faelligText({ faellig_datum: "2026-12-15", faellig_zeit: null }, "2026-12-22"), "Fällig seit 15.12.2026");
  assert.equal(faelligText({ faellig_datum: "2026-12-22", faellig_zeit: "18:00" }, "2026-12-22"), "Heute fällig, 18:00 Uhr");
});
