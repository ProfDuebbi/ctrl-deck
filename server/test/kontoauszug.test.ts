import assert from "node:assert/strict";
import { test } from "node:test";
import { betrag, leseAuszug } from "../src/modules/kontoauszug.js";

/* Kontoauszuege lesen. Alle Umsaetze sind erfunden. */

/** Kurzform je Zeile: Tag, Betrag mit Vorzeichen, Empfaenger. */
const kurz = (csv: string) =>
  leseAuszug(csv).zeilen.map((z) => [z.datum, z.art === "eingang" ? z.betrag : -z.betrag, z.empfaenger]);

const COMMERZBANK = `Buchungstag;Wertstellung;Umsatzart;Buchungstext;Betrag;Währung
02.11.2026;02.11.2026;Lastschrift;REWE Markt End-to-End-Ref.: 1;-45,10;EUR
02.11.2026;02.11.2026;Lastschrift;REWE Markt End-to-End-Ref.: 1;-45,10;EUR`;
const SPARKASSE = `"Buchungstag";"Valutadatum";"Buchungstext";"Verwendungszweck";"Beguenstigter/Zahlungspflichtiger";"Betrag";"Waehrung";"Info"
"02.11.26";"02.11.26";"K";"Strom ""Öko""
Abschlag";"Stadtwerke";"-80,00";"EUR";"Umsatz gebucht"`;
const DKB = `Buchungsdatum;Wertstellung;Status;Zahlungspflichtige*r;Zahlungsempfänger*in;Verwendungszweck;Betrag (€)
02.11.26;02.11.26;Gebucht;I;REWE;E;-45,1
03.11.26;03.11.26;Gebucht;ACME GmbH;Kontoinhaber;Gehalt;2.500`;
const PAYPAL = `"Datum","Name","Status","Währung","Brutto","Gebühr","Netto"
"02.11.2026","Kaeufer","Abgeschlossen","EUR","100,00","-2,50","97,50"
"03.11.2026","Kaeufer","Abgeschlossen","EUR","-100,00","2,50","-97,50"`;
const REVOLUT = `Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance
CARD_PAYMENT,Current,2026-10-31 23:10:00,2026-11-02 09:00:00,Spotify,-10.99,0.00,EUR,COMPLETED,100.00
CARD_PAYMENT,Current,2026-11-02 10:00:00,2026-11-03 09:00:00,Zabka,-200.00,0.00,PLN,COMPLETED,300.00
CARD_PAYMENT,Current,2026-11-02 10:00:00,2026-11-03 09:00:00,Diner,-12.00,0.00,USD,COMPLETED,300.00
EXCHANGE,Current,2026-11-03 10:00:00,2026-11-03 10:00:00,Exchanged to PLN,-50.00,0.50,EUR,COMPLETED,49.00`;

test("Fingerabdruck bleibt fuer immer gleich", () => {
  // Diese Werte stehen in den Datenbanken der Installationen. Wer sie aendern
  // muss, damit der Test besteht, laesst alle alten Umsaetze doppelt importieren.
  const refs = (csv: string) => leseAuszug(csv).zeilen.map((z) => z.ref);
  assert.deepEqual(refs(COMMERZBANK), ["51635bde4d5be21ec3e4e805", "614e242546d60b9d0ebc2945"]);
  assert.deepEqual(refs(SPARKASSE), ["ec0de985cfd5506142958b24"]);
  assert.deepEqual(refs(DKB), ["1b6290eb1cdac7ce12267e64", "3576cf7eb032cc0df967934e"]);
  assert.deepEqual(refs(PAYPAL), ["ab05abb3d736da1f6b8d3091", "1b24cbe9200aa56c00d2a282"]);
  assert.deepEqual(refs(REVOLUT), ["3a550a4909d5ca3c30edf68f", "3469988a2f35aab4f859a5f3"]);
  // Mit Gebuehr rechnete 0.4.1 anders. Der alte Wert wird mitgeliefert.
  assert.deepEqual(leseAuszug(PAYPAL).zeilen.map((z) => z.refFrueher), ["a563d309123428c4bd0f4c6f", "f9530b00f47b64f3e5f2be00"]);
});

test("Fremdwaehrung wird gezaehlt, nicht als Euro gelesen", () => {
  const a = leseAuszug(REVOLUT);
  assert.deepEqual(a.zeilen.map((z) => z.betrag), [10.99, 50.5]);
  assert.deepEqual(a.fremdwaehrung, { anzahl: 2, waehrungen: ["PLN", "USD"] });
  assert.throws(() => leseAuszug("Datum;Name;Betrag;Währung\n02.11.2026;Zabka;-5,00;PLN"), /PLN.*Euro/);
  // Der Euro steht im Spaltennamen, die Waehrung meint den Betrag im Ausland.
  assert.deepEqual(kurz("Datum;Name;Betrag (EUR);Währung\n02.11.2026;Zabka;-5,00;PLN"), [["2026-11-02", -5, "Zabka"]]);
});

test("ING: Vorspann, Spalte „Buchung“ und zwei Waehrungsspalten", () => {
  assert.deepEqual(kurz(`Umsatzanzeige;Datei erstellt am: 24.11.2026 10:50

IBAN;DE00
Zeitraum;01.11.2026 - 24.11.2026
Saldo;1.234,56;EUR

Buchung;Wertstellungsdatum;Auftraggeber/Empfänger;Buchungstext;Verwendungszweck;Saldo;Währung;Betrag;Währung
02.11.2026;02.11.2026;REWE;Lastschrift;Einkauf;1.000,00;EUR;-45,10;EUR`), [["2026-11-02", -45.1, "REWE"]]);
});

test("Soll und Haben: eigene Spalte, ohne Namen, am Betrag, getrennt", () => {
  const erwartet = [["2026-11-02", -45.1, "REWE"], ["2026-11-03", 2500, "ACME"]];
  assert.deepEqual(kurz("Buchungstag;Empfänger;Umsatz;Soll/Haben\n02.11.2026;REWE;45,10;S\n03.11.2026;ACME;2.500,00;H"), erwartet);
  assert.deepEqual(kurz('Buchungstag;Empfänger;Umsatz;" "\n02.11.2026;REWE;45,10;S\n03.11.2026;ACME;2.500,00;H'), erwartet);
  assert.deepEqual(kurz("Buchungstag;Empfänger;Umsatz\n02.11.2026;REWE;45,10 S\n03.11.2026;ACME;2.500,00 H"), erwartet);
  assert.deepEqual(kurz("Buchungstag;Empfänger;Soll;Haben\n02.11.2026;REWE;-45,10;\n03.11.2026;ACME;;2.500,00"), erwartet);
  // Deutsche Bank: Die Spalte „Betrag“ gibt es, sie ist aber leer.
  assert.deepEqual(kurz("Buchungstag;Empfänger;Betrag;Soll;Haben\n02.11.2026;REWE;;-45,10;\n03.11.2026;ACME;;;2.500,00"), erwartet);
});

test("ein einzelnes Anfuehrungszeichen verschluckt keine Zeilen", () => {
  const datei = (text: string) => `Buchungstag;Buchungstext;Betrag
02.11.2026;REWE;-45,10
03.11.2026;${text};-199,00
04.11.2026;Stadtwerke;-80,00
05.11.2026;Miete;-700,00`;
  for (const text of ['Monitor 27" LED', '"Monitor 27', 'Monitor "27', '27"'])
    assert.deepEqual(leseAuszug(datei(text)).zeilen.map((z) => z.betrag), [45.1, 199, 80, 700], text);
  // Echte Anfuehrungszeichen halten weiter Trenner und Zeilenumbrueche zusammen.
  assert.deepEqual(kurz('Datum;Name;Betrag\n02.11.2026;"Cafe; ""Zum\nEck""";-3,50'), [["2026-11-02", -3.5, 'Cafe; "Zum Eck"']]);
});

test("PayPal: gebucht wird das Netto, auch bei Erstattung und mit „Entgelt“", () => {
  assert.deepEqual(kurz(PAYPAL).map((z) => z[1]), [97.5, -97.5]);
  assert.deepEqual(kurz('"Datum","Name","Währung","Brutto","Entgelt","Netto"\n"02.11.2026","Kaeufer","EUR","100,00","-2,50","97,50"').map((z) => z[1]), [97.5]);
});

test("DKB: beim Eingang steht der Zahler da, nicht man selbst", () => {
  assert.deepEqual(kurz(DKB).map((z) => z[2]), ["REWE", "ACME GmbH"]);
});

test("betrag: Vorzeichen und Schreibweisen", () => {
  const faelle: [string, number][] = [
    ["-1.234,56", -1234.56], ["1234,56-", -1234.56], ["1,234.56", 1234.56], ["1.234", 1234], ["12.5", 12.5], ["0.123", 0.123],
    ["−12,50", -12.5], ["12,50 S", -12.5], ["12,50 H", 12.5], ["+12,50 EUR", 12.5],
  ];
  for (const [text, zahl] of faelle) assert.equal(betrag(text), zahl, text);
  for (const text of ["", "abc", "1'234.50", "S"]) assert.ok(Number.isNaN(betrag(text)), text);
});
