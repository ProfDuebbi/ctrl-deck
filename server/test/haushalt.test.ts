import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { euro, cent } from "../../web/src/modules/haushalt/api.js";
import { alsAuftrag, vorbelegt, type Zeile } from "../../web/src/modules/haushalt/importAuswahl.js";
import { rechne } from "../../web/src/modules/haushalt/rechnen.js";
import { neueInstanz, PASSWORT, type Instanz } from "./instanz.js";

/* Haushaltsbuch ueber die API. Alle Namen und Betraege sind erfunden. */

let i: Instanz;
before(async () => { i = await neueInstanz({ uhr: "2026-11-10T12:00:00" }); });
after(() => i.raeumeAuf());

// --- Werkzeug ---------------------------------------------------------------

/** Startet den Server an einem anderen Tag neu. Die Sitzung kann dabei ablaufen. */
async function stelleUhr(tag: string) {
  assert.ok(await i.neustart(tag), i.protokoll);
  assert.equal((await i.sende("/auth/anmelden", { passwort: PASSWORT })).status, 200);
}

/** Alle Buchungen als "Tag Betrag Empfaenger", aelteste zuerst. */
async function buch(monat?: string): Promise<string[]> {
  const { inhalt } = await i.hole(monat ? `/haushalt/buchungen?from=${monat}-01&to=${monat}-31` : "/haushalt/buchungen");
  return inhalt.map((b: any) => `${b.datum} ${b.art === "eingang" ? "+" : "-"}${b.betrag} ${b.empfaenger}`).sort();
}

/** Raeumt zwischen den Tests auf, ohne den Server neu zu starten. */
async function leeren() {
  for (const e of (await i.hole("/haushalt/einnahmen")).inhalt) await i.loesche(`/haushalt/einnahmen/${e.id}`);
  for (const f of (await i.hole("/haushalt/fixkosten")).inhalt) await i.loesche(`/haushalt/fixkosten/${f.id}`);
  for (const s of (await i.hole("/haushalt/schulden")).inhalt) await i.loesche(`/haushalt/schulden/${s.id}`);
  for (const b of (await i.hole("/haushalt/buchungen")).inhalt) await i.loesche(`/haushalt/buchungen/${b.id}`);
}

type Umsatz = [tag: string, name: string, betrag: string, zweck?: string];
const csv = (zeilen: Umsatz[]) =>
  "Buchungstag;Empfänger;Verwendungszweck;Betrag\n" + zeilen.map(([t, n, b, z]) => `${t};${n};${z ?? ""};${b}`).join("\n");

/** Vorschau, so wie die Oberflaeche sie zeigt und vorbelegt. */
async function vorschau(zeilen: Umsatz[], konto = "Giro", mehr: object = {}) {
  const r = await i.sende("/haushalt/import/vorschau", { text: csv(zeilen), konto, ...mehr });
  assert.equal(r.status, 200, JSON.stringify(r.inhalt));
  return { ...r.inhalt, zeilen: r.inhalt.zeilen.map((z: any) => vorbelegt(z)) as Zeile[] };
}
async function uebernehme(zeilen: Zeile[], konto = "Giro") {
  const r = await i.sende("/haushalt/import", alsAuftrag(zeilen, konto));
  assert.equal(r.status, 200, JSON.stringify(r.inhalt));
  return r.inhalt;
}
/** Datei waehlen und ohne Aenderung uebernehmen. */
const importiere = async (zeilen: Umsatz[], konto = "Giro") => uebernehme((await vorschau(zeilen, konto)).zeilen, konto);

const einnahme = async (mehr: object) => {
  const r = await i.sende("/haushalt/einnahmen", { name: "Gehalt", betrag: 2500, tag: 15, start: "2026-11", ...mehr });
  assert.equal(r.status, 200, JSON.stringify(r.inhalt));
  return r.inhalt.id as number;
};
const buche = (datum: string, betrag: number, empfaenger: string | null, mehr: object = {}) =>
  i.sende("/haushalt/buchungen", { datum, art: "ausgang", betrag, empfaenger, ...mehr });

// --- Import und wiederkehrende Einnahmen -------------------------------------

test("Import vor dem Zahltag: Die Regel bucht das Gehalt nicht noch einmal", async () => {
  await leeren();
  await stelleUhr("2026-11-14T12:00:00");
  await einnahme({ konto: "Giro" });
  const v = await vorschau([["13.11.2026", "ACME GmbH", "2.500,00", "Lohn 11"]]);
  assert.equal(v.zeilen[0].einnahme.name, "Gehalt");
  assert.equal(v.zeilen[0].einnahme.periode, "2026-11");
  assert.equal(v.zeilen[0].alsEinnahme, true);
  assert.equal((await uebernehme(v.zeilen)).einnahmen, 1);
  await stelleUhr("2026-11-16T12:00:00");
  await i.hole("/haushalt/einnahmen");
  assert.deepEqual(await buch(), ["2026-11-13 +2500 ACME GmbH"]);
  // Im naechsten Monat laeuft die Regel ganz normal weiter.
  await stelleUhr("2026-12-16T12:00:00");
  await i.hole("/haushalt/einnahmen");
  assert.deepEqual(await buch("2026-12"), ["2026-12-15 +2500 Gehalt"]);
});

test("von Hand gebucht, die Bank bestaetigt: Der Monat der Regel ist damit erledigt", async () => {
  await leeren();
  await stelleUhr("2026-11-14T12:00:00");
  await einnahme({ konto: "Giro" });
  await buche("2026-11-13", 2500, "Lohn von ACME", { art: "eingang", konto: "Giro" });
  const v = await vorschau([["13.11.2026", "ACME GmbH", "2.500,00"]]);
  assert.deepEqual([v.zeilen[0].status, v.zeilen[0].an, v.zeilen[0].alsEinnahme], ["erfasst", false, true]);
  assert.equal((await uebernehme(v.zeilen)).einnahmen, 1);
  await stelleUhr("2026-11-16T12:00:00");
  await i.hole("/haushalt/einnahmen");
  assert.deepEqual(await buch(), ["2026-11-13 +2500 Lohn von ACME"]);
});

test("Zahlung vom 30.10. fuer den 1.11.: ein Eintrag im November, nicht zwei", async () => {
  await leeren();
  await stelleUhr("2026-10-31T12:00:00");
  await einnahme({ name: "Rente", betrag: 563, tag: 1 });
  const v = await vorschau([["30.10.2026", "Deutsche Kasse", "563,00", "RENTE NOVEMBER"]]);
  assert.equal(v.zeilen[0].buchen_am, "2026-11-01");
  await uebernehme(v.zeilen);
  await stelleUhr("2026-11-10T12:00:00");
  await i.hole("/haushalt/einnahmen");
  assert.deepEqual(await buch(), ["2026-11-01 +563 Deutsche Kasse"]);
});

test("abgewaehlte Zuordnung: Die Regel bucht trotzdem", async () => {
  await leeren();
  await stelleUhr("2026-11-14T12:00:00");
  await einnahme({ name: "Nebenjob", betrag: 200 });
  const v = await vorschau([["13.11.2026", "ACME GmbH", "200,00", "Nebenjob Erstattung"]]);
  assert.equal(v.zeilen[0].alsEinnahme, true);
  await uebernehme([{ ...v.zeilen[0], alsEinnahme: false }]);
  await stelleUhr("2026-11-16T12:00:00");
  await i.hole("/haushalt/einnahmen");
  assert.deepEqual(await buch(), ["2026-11-13 +200 ACME GmbH", "2026-11-15 +200 Nebenjob"]);
});

test("Regel hat schon gebucht, die Bank kommt spaeter: verknuepft und Betrag berichtigt", async () => {
  await leeren();
  await stelleUhr("2026-11-20T12:00:00");
  await einnahme({ konto: "Giro" });
  const zeilen: Umsatz[] = [["17.11.2026", "ACME GmbH", "2.512,33", "Lohn"]];
  const v = await vorschau(zeilen);
  assert.equal(v.zeilen[0].status, "erfasst");
  assert.equal(v.zeilen[0].an, false);
  await uebernehme(v.zeilen);
  assert.deepEqual(await buch(), ["2026-11-15 +2512.33 Gehalt"]);
  assert.equal((await vorschau(zeilen)).zeilen[0].status, "importiert");
});

test("Fixkost schon gebucht: Miete vom 24.11. ist die vom 1.12.", async () => {
  await leeren();
  await stelleUhr("2026-12-02T12:00:00");
  const f = (await i.sende("/haushalt/fixkosten", { name: "Miete", betrag: 700, faellig: "1." })).inhalt.id;
  await i.sende(`/haushalt/fixkosten/${f}/buchen`, { datum: "2026-12-01", betrag: 700 });
  await importiere([["24.11.2026", "Hausverwaltung", "-712,00", "Miete Dezember"]]);
  assert.deepEqual(await buch(), ["2026-12-01 -712 Miete"]);
});

test("zwei echte Eingaenge werden nicht zu einem", async () => {
  await leeren();
  await stelleUhr("2026-11-20T12:00:00");
  await einnahme({ konto: "Giro" });
  // Gehalt und eine Erstattung in gleicher Hoehe: Nur eins davon ist das Gehalt.
  const v = await vorschau([["16.11.2026", "ACME GmbH", "2.500,00", "Lohn"], ["17.11.2026", "Versicherung", "2.500,00", "Erstattung"]]);
  assert.deepEqual(v.zeilen.map((z) => z.status), ["erfasst", "neu"]);
  await uebernehme(v.zeilen);
  assert.deepEqual(await buch(), ["2026-11-15 +2500 Gehalt", "2026-11-17 +2500 Versicherung"]);
  // Anderes Konto als die Regel: hat nichts miteinander zu tun.
  await leeren();
  await einnahme({ konto: "Tagesgeld" });
  await importiere([["16.11.2026", "Oma", "2.500,00"]]);
  assert.deepEqual(await buch(), ["2026-11-15 +2500 Gehalt", "2026-11-16 +2500 Oma"]);
});

test("nur ein Verdacht: Ein Eingang bleibt aus, eine Ausgabe wird gebucht", async () => {
  await leeren();
  await stelleUhr("2026-11-20T12:00:00");
  await einnahme({}); // Regel ohne Konto, Betrag weicht ab, kein gemeinsamer Name
  const v = await vorschau([["17.11.2026", "ACME GmbH", "2.480,00"]], "Giro", { von: "2026-11-01", bis: "2026-11-30" });
  assert.equal(v.zeilen[0].status, "erfasst");
  assert.equal(v.zeilen[0].treffer!.sicher, false);
  assert.equal(v.zeilen[0].an, false); // sonst stuende das Gehalt zweimal im Buch
  // Beides wird nicht still verknuepft: Die Buchung der Regel bleibt unter „nur im Haushaltsbuch“ stehen, falls sie doch dieselbe ist.
  assert.deepEqual(v.nurImBuch.map((n: any) => n.empfaenger), ["Gehalt"]);
  // Zwei Ausgaben ueber denselben Betrag gibt es staendig.
  const { inhalt: fix } = await i.sende("/haushalt/fixkosten", { name: "Streaming", betrag: 9.99, intervall: "monatlich" });
  await i.sende(`/haushalt/fixkosten/${fix.id}/buchen`, { betrag: 9.99, datum: "2026-11-03" });
  const a = await vorschau([["10.11.2026", "Baumarkt", "-9,99"]], "Giro");
  assert.deepEqual([a.zeilen[0].status, a.zeilen[0].treffer!.sicher, a.zeilen[0].an], ["erfasst", false, true]);
});

test("erst die Datei, dann das Konto: Der Haken folgt der neuen Einordnung", async () => {
  await leeren();
  await einnahme({ konto: "Giro" });
  const datei: Umsatz[] = [["17.11.2026", "ACME GmbH", "2.512,33"], ["18.11.2026", "Kiosk", "-3,00"]];
  const ohne = await vorschau(datei, "");
  assert.deepEqual(ohne.zeilen.map((z) => [z.treffer?.sicher, z.an]), [[false, false], [undefined, true]]); // ohne Konto nur ein Verdacht
  const nachher = async (bisher: Zeile[]) => (await vorschau(datei, "Giro")).zeilen.map((z, n) => vorbelegt(z, bisher[n]));
  assert.deepEqual((await nachher(ohne.zeilen)).map((z) => z.an), [false, true]);
  // Ein Haken, den nur die Vorgabe gesetzt hatte, bleibt nicht stehen.
  const [gehalt] = await nachher([]);
  const vage: Zeile = { ...gehalt, art: "ausgang", an: true, treffer: { ...gehalt.treffer!, sicher: false } };
  assert.equal(vorbelegt({ ...gehalt, art: "ausgang" }, vage).an, false);
  // Von Hand Geaendertes bleibt.
  const geaendert = await nachher([ohne.zeilen[0], { ...ohne.zeilen[1], an: false, kategorie: "Snacks" }]);
  assert.deepEqual([geaendert[1].an, geaendert[1].kategorie], [false, "Snacks"]);
});

test("der Lauf erkennt eine schon importierte Einnahme, aber nur eindeutig", async () => {
  await leeren();
  await stelleUhr("2026-11-20T12:00:00");
  // Erst importiert, die Regel wird danach angelegt.
  await importiere([["13.11.2026", "ACME GmbH", "2.500,00", "Gehalt November"]]);
  await einnahme({});
  assert.deepEqual(await buch(), ["2026-11-13 +2500 ACME GmbH"]);
  // Ohne gemeinsamen Namen: gleiches Konto und genau der Betrag.
  await leeren();
  await importiere([["13.11.2026", "ACME GmbH", "2.500,00"]]);
  await einnahme({ konto: "Giro" });
  assert.equal((await buch()).length, 1);
  // Kein Konto an der Regel oder zwei gleiche Zahlungen: nicht raten.
  await leeren();
  await importiere([["13.11.2026", "ACME GmbH", "2.500,00"]]);
  await einnahme({});
  assert.equal((await buch()).length, 2);
  await leeren();
  await importiere([["13.11.2026", "ACME GmbH", "2.500,00"], ["14.11.2026", "Oma", "2.500,00"]]);
  await einnahme({ konto: "Giro" });
  assert.equal((await buch()).length, 3);
});

// --- Import: schon da oder nicht ----------------------------------------------

test("dieselbe Gebuehr auf zwei Konten sind zwei Buchungen", async () => {
  await leeren();
  const datei: Umsatz[] = [["02.11.2026", "Bank", "-14,90", "Kontofuehrung"], ["03.11.2026", "Laden A", "-5,00"], ["04.11.2026", "Laden B", "-6,00"]];
  await importiere(datei, "Giro");
  const v = await vorschau([["02.11.2026", "Bank", "-14,90", "Kontofuehrung"], ["05.11.2026", "Laden C", "-7,00"]], "Zweitkonto");
  assert.deepEqual(v.zeilen.map((z) => z.status), ["neu", "neu"]);
  assert.equal(v.zeilen[0].bekannt!.konto, "Giro");
  assert.equal((await uebernehme(v.zeilen, "Zweitkonto")).angelegt, 2);
  // Nochmal: jetzt ist beides bekannt, auf jedem Konto fuer sich.
  assert.equal((await importiere(datei, "Giro")).angelegt, 0);
  // Derselbe Auszug unter anderem Kontonamen ist trotzdem derselbe Auszug.
  assert.equal((await importiere(datei, "Girokonto neu")).angelegt, 0);
  // Ein Konto, auf dem nur die Gebuehr anfaellt, ist es nicht.
  const gebuehren: Umsatz[] = [["01.10.2026", "Bank", "-3,90"], ["02.11.2026", "Bank", "-3,90"]];
  await importiere(gebuehren, "Giro");
  assert.equal((await importiere(gebuehren, "Tagesgeld")).angelegt, 2);
});

test("„schon importiert“ laesst sich von Hand doch uebernehmen", async () => {
  await leeren();
  const datei: Umsatz[] = [["02.11.2026", "Kiosk", "-3,00"]];
  await importiere(datei);
  const v = await vorschau(datei);
  assert.equal(v.zeilen[0].status, "importiert");
  assert.equal(v.zeilen[0].an, false);
  assert.equal((await uebernehme([{ ...v.zeilen[0], an: true }])).angelegt, 1);
  assert.equal((await buch()).length, 2);
});

test("Bargeld, fremder Name, naeherer Tag: Es zaehlt das beste Paar", async () => {
  await leeren();
  await buche("2026-11-05", 5, "Eis", { konto: "Bargeld" });
  await buche("2026-11-03", 20, "REWE");
  const v = await vorschau([["02.11.2026", "Dorfladen", "-20,00"], ["04.11.2026", "REWE Markt", "-20,00"], ["07.11.2026", "Kiosk", "-5,00"]]);
  assert.deepEqual(v.zeilen.map((z) => [z.empfaenger, z.status]), [["Dorfladen", "neu"], ["REWE Markt", "erfasst"], ["Kiosk", "neu"]]);
  // Ohne gewaehltes Konto steht Bargeld trotzdem nie auf einem Auszug.
  assert.equal((await vorschau([["07.11.2026", "Kiosk", "-5,00"]], "")).zeilen[0].status, "neu");
});

test("Einkaeufe Ende des Monats bleiben in ihrem Monat", async () => {
  await leeren();
  for (const [tag, b] of [["2026-10-01", 40], ["2026-10-03", 42], ["2026-11-02", 41]] as const) await buche(tag, b, "REWE");
  for (const tag of ["2026-09-01", "2026-10-01", "2026-11-01"]) await buche(tag, 30, "Fitnessstudio");
  const v = await vorschau([["24.11.2026", "REWE", "-41,00"], ["28.11.2026", "REWE", "-39,00"], ["29.11.2026", "Fitnessstudio", "-30,00"]]);
  assert.deepEqual(v.zeilen.map((z) => z.buchen_am), [null, null, "2026-12-01"]);
});

test("Fremdwaehrung kommt in der Vorschau an, eine grosse Datei auch", async () => {
  await leeren();
  const kopf = "Datum;Name;Betrag;Währung\n";
  const r = await i.sende("/haushalt/import/vorschau", { text: kopf + "02.11.2026;Zabka;-200,00;PLN\n03.11.2026;Kiosk;-2,00;EUR" });
  assert.deepEqual(r.inhalt.fremdwaehrung, { anzahl: 1, waehrungen: ["PLN"] });
  assert.equal(r.inhalt.zeilen.length, 1);
  const viele = Array.from({ length: 20_000 }, (_, n) => `0${1 + (n % 9)}.11.2026;Laden ${n} ${"x".repeat(60)};-${1 + (n % 300)},00;EUR`).join("\n");
  assert.ok(viele.length > 1_500_000);
  const gross = await i.sende("/haushalt/import/vorschau", { text: kopf + viele, konto: "Giro" });
  assert.equal(gross.status, 200);
  assert.equal(gross.inhalt.zeilen.length, 20_000);
  assert.equal((await i.sende("/haushalt/import/vorschau", { text: "x".repeat(11_000_000) })).status, 413);
  // Die Ausnahme gilt nur fuer den Import und nur angemeldet.
  assert.equal((await i.sende("/haushalt/buchungen", { notiz: "x".repeat(1_500_000) })).status, 413);
  const fremd = await fetch(`${i.adresse}/api/haushalt/import`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ x: "x".repeat(2_000_000) }) });
  assert.equal(fremd.status, 401);
});

// --- Pausen -------------------------------------------------------------------

test("nach einer Pause geht es ab dem laufenden Monat weiter", async () => {
  await leeren();
  await stelleUhr("2026-08-20T12:00:00");
  const id = await einnahme({ start: "2026-08" });
  const setze = async (mehr: object) => {
    const e = (await i.hole("/haushalt/einnahmen")).inhalt.find((x: any) => x.id === id);
    const { aktiv: _, ...rest } = e;
    return i.setze(`/haushalt/einnahmen/${id}`, { ...rest, ...mehr });
  };
  await setze({ aktiv: false });
  await stelleUhr("2026-12-20T12:00:00");
  // Bearbeiten allein nimmt die Pause nicht zurueck.
  await setze({ notiz: "neu" });
  assert.equal((await i.hole("/haushalt/einnahmen")).inhalt[0].aktiv, 0);
  assert.deepEqual(await buch(), ["2026-08-15 +2500 Gehalt"]);
  await setze({ aktiv: true });
  const erwartet = ["2026-08-15 +2500 Gehalt", "2026-12-15 +2500 Gehalt"];
  assert.deepEqual(await buch(), erwartet);
  // Auch ein spaeterer Lauf holt die Pausenmonate nicht nach.
  await stelleUhr("2026-12-21T12:00:00");
  await i.hole("/haushalt/einnahmen");
  assert.deepEqual(await buch(), erwartet);
  assert.equal((await i.hole("/haushalt/einnahmen")).inhalt[0].zuletzt.periode, "2026-12");
});

test("pausierte Fixkost bleibt beim Bearbeiten pausiert", async () => {
  await leeren();
  const f = (await i.sende("/haushalt/fixkosten", { name: "Zeitung", betrag: 30, aktiv: false })).inhalt.id;
  await i.setze(`/haushalt/fixkosten/${f}`, { name: "Zeitung", betrag: 31 });
  const [p] = (await i.hole("/haushalt/fixkosten")).inhalt;
  assert.deepEqual([p.betrag, p.aktiv], [31, 0]);
});

test("geloeschte Einnahme-Buchung: „Jetzt buchen“ holt sie zurueck, von selbst kommt sie nicht", async () => {
  await leeren();
  await stelleUhr("2026-11-20T12:00:00");
  const id = await einnahme({});
  const [b] = (await i.hole("/haushalt/buchungen")).inhalt;
  await i.loesche(`/haushalt/buchungen/${b.id}`);
  assert.equal((await i.hole("/haushalt/einnahmen")).inhalt[0].zuletzt, null);
  assert.deepEqual(await buch(), []);
  assert.equal((await i.sende(`/haushalt/einnahmen/${id}/jetzt`)).inhalt.gebucht, 1);
  assert.equal((await i.sende(`/haushalt/einnahmen/${id}/jetzt`)).inhalt.gebucht, 0);
  assert.equal((await buch()).length, 1);
});

// --- Summen -------------------------------------------------------------------

test("beendete und kuenftige Einnahmen zaehlen nicht zu „bleibt uebrig“", async () => {
  await leeren();
  await stelleUhr("2026-11-10T12:00:00");
  await i.sende("/haushalt/fixkosten", { name: "Miete", betrag: 700 });
  await einnahme({ betrag: 100, start: "2026-11" });
  await einnahme({ name: "Alt", start: "2026-01", ende: "2026-10" });
  await einnahme({ name: "Neu", start: "2027-01" });
  assert.equal((await i.hole("/haushalt/summary")).inhalt.uebrigProMonat, -600);
  assert.equal((await i.hole("/haushalt/tile")).inhalt.uebrigProMonat, -600);
});

test("Jahressumme mit Altbestand stimmt in beiden Tabellen ueberein", async () => {
  await leeren();
  await i.setze("/haushalt/jahre/2025", { eingang: 1000, ausgang: 400 });
  await buche("2025-05-01", 50, "Laden");
  const detail = (await i.hole("/haushalt/jahr/2025")).inhalt;
  const zeile = (await i.hole("/haushalt/jahre")).inhalt.find((j: any) => j.jahr === 2025);
  assert.deepEqual([detail.eingang, detail.ausgang, detail.differenz], [1000, 450, 550]);
  assert.deepEqual([zeile.eingang, zeile.ausgang, zeile.differenz], [1000, 450, 550]);
});

test("Fixkost gilt nur in dem Monat als gebucht, in dem die Buchung steht", async () => {
  await leeren();
  const f = (await i.sende("/haushalt/fixkosten", { name: "Strom", betrag: 80 })).inhalt.id;
  const b = (await i.sende(`/haushalt/fixkosten/${f}/buchen`, { datum: "2026-11-05", betrag: 80 })).inhalt.id;
  assert.ok((await i.hole("/haushalt/fixkosten")).inhalt[0].gebucht);
  await i.setze(`/haushalt/buchungen/${b}`, { datum: "2026-10-05", art: "ausgang", betrag: 80, empfaenger: "Strom" });
  assert.equal((await i.hole("/haushalt/fixkosten")).inhalt[0].gebucht, null);
});

test("Aussenstaende: Wer alles zurueckgezahlt hat, zaehlt nicht mehr mit", async () => {
  await leeren();
  for (const person of ["A", "B"]) await i.sende("/haushalt/schulden", { person, gesamt: 0.3 });
  const [a] = (await i.hole("/haushalt/schulden")).inhalt;
  for (const betrag of [0.1, 0.2]) await i.sende(`/haushalt/schulden/${a.id}/zahlungen`, { betrag, datum: "2026-11-01" });
  const k = (await i.hole("/haushalt/tile")).inhalt;
  assert.deepEqual([k.schuldenOffen, k.schuldenAnzahl], [0.3, 1]);
  assert.equal((await i.sende("/haushalt/schulden/999999/zahlungen", { betrag: 5 })).status, 404);
  assert.equal((await i.sende("/haushalt/schulden/999999/posten", { betrag: 5 })).status, 404);
});

test("-0,00 € gibt es nicht", () => {
  assert.ok(!euro(-0.001).includes("-"));
  assert.ok(Object.is(cent(-0.004), 0));
});

// --- Eingaben ------------------------------------------------------------------

test("unmoegliche Tage, Monate und Betraege werden mit einem Satz abgelehnt", async () => {
  await leeren();
  for (const datum of ["0026-12-05", "2026-02-31", "31.12.2026", "", undefined])
    assert.equal((await buche(datum as string, 5, "x")).status, 400, String(datum));
  for (const betrag of [0, -5, 1e300, "abc", null, true, [5]])
    assert.equal((await buche("2026-11-01", betrag as number, "x")).status, 400, String(betrag));
  for (const mehr of [{ start: "0026-12" }, { start: "2026-13" }, { start: "2026-11", ende: "2026-10" }, { name: " " }])
    assert.equal((await i.sende("/haushalt/einnahmen", { name: "G", betrag: 5, tag: 1, ...mehr })).status, 400, JSON.stringify(mehr));
  assert.equal((await i.sende("/haushalt/fixkosten", { name: "F", betrag: 5, vertrag_ende: "0026-12-05" })).status, 400);
  assert.equal((await i.sende("/haushalt/schulden", { person: "A", gesamt: 5, datum: "0026-12-05" })).status, 400);
  assert.equal((await i.setze("/haushalt/buchungen/999999", { datum: "2026-11-01", betrag: 5 })).status, 404);
  assert.deepEqual(await buch(), []);
});

test("Rechner liest Tausenderpunkte wie die Betragsfelder", () => {
  assert.equal(rechne("1.250 + 1").wert, 1251);
  assert.equal(rechne("1.234,50 × 2").wert, 2469);
  assert.equal(rechne("12.50 + 3").wert, 15.5);
  assert.ok(rechne("1,2,3").fehler);
});

// --- Vertraege -------------------------------------------------------------------

test("Vertragsende am 31. bleibt am Monatsletzten", async () => {
  await leeren();
  await stelleUhr("2027-01-05T12:00:00");
  await i.sende("/haushalt/fixkosten", { name: "Leitung", betrag: 20, vertrag_ende: "2026-08-31", frist_wert: 1, frist_einheit: "tage", verlaengerung: 1 });
  assert.equal((await i.hole("/haushalt/fixkosten")).inhalt[0].vertrag.laufzeitBis, "2027-01-31");
});

test("verpasste Kuendigungsfrist bleibt im Terminfaden, bis die Laufzeit endet", async () => {
  await leeren();
  await i.sende("/haushalt/fixkosten", { name: "Studio", betrag: 20, vertrag_ende: "2027-02-28", frist_wert: 2, frist_einheit: "monate", verlaengerung: 0 });
  const termine = async () => JSON.stringify((await i.hole("/termine")).inhalt);
  await stelleUhr("2027-02-10T12:00:00");
  assert.match(await termine(), /Studio/);
  await stelleUhr("2027-03-01T12:00:00");
  assert.doesNotMatch(await termine(), /Studio/);
});

// --- Altbestand -------------------------------------------------------------------

test("vorhandene Daten: alte Datenbank wird ergaenzt, Jahr 0026 ist auffindbar", async () => {
  await leeren();
  await buche("2026-10-05", 10, "Laden");
  await i.stoppe();
  // So sah die Datenbank vor dieser Fassung aus.
  const datei = fs.readdirSync(i.daten).find((n) => n.endsWith(".db"))!;
  const db = new DatabaseSync(path.join(i.daten, datei));
  db.exec("ALTER TABLE buchungen DROP COLUMN ohne_regel");
  db.exec("INSERT INTO buchungen (datum, art, betrag, empfaenger, created_at) VALUES ('0026-12-05','ausgang',50,'Tippfehler','x')");
  db.close();
  await stelleUhr("2026-11-10T12:00:00");
  const falsch = (await i.hole("/haushalt/buchungen/unstimmig")).inhalt;
  assert.deepEqual(falsch.map((b: any) => [b.datum, b.betrag]), [["0026-12-05", 50]]);
  // Der Uebertrag beginnt mit der ersten echten Buchung, nicht im Jahr 26.
  const u = (await i.hole("/haushalt/uebertrag?monat=2026-11")).inhalt;
  assert.deepEqual([u.ab, u.betrag], ["2026-10", -10]);
  const { id, ...rest } = falsch[0];
  assert.equal((await i.setze(`/haushalt/buchungen/${id}`, { ...rest, datum: "2026-10-06" })).status, 200);
  assert.deepEqual((await i.hole("/haushalt/buchungen/unstimmig")).inhalt, []);
  assert.deepEqual(await buch(), ["2026-10-05 -10 Laden", "2026-10-06 -50 Tippfehler"]);
});
