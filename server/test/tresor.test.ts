import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import { stoere, verbinde } from "./webseite.js";
import {
  anhangHochladen, anhangHolen, eintraegeLaden, eintragAnlegen, mitSchluesselOeffnen, passwortAendern,
  schluesselPruefen, tr, tresorEinrichten, tresorOeffnen, verschluesseltesAnderswo,
  type EintragEingabe, type TresorMeta,
} from "../../web/src/modules/tresor/api.js";
import { neuerDatenschluessel, verschluesseln, wiederherstellungsSchluessel } from "../../web/src/modules/tresor/crypto.js";
import { machFach } from "../../web/src/modules/tresor/entwurfsfach.js";
import { angefasst, entsperren, holeSchluessel, sperren } from "../../web/src/modules/tresor/vault.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
before(async () => { i = await neueInstanz(); verbinde(() => i); });
afterEach(async () => { sperren(); await tr.zuruecksetzen(); });
after(async () => { await i.raeumeAuf(); });

const PASSWORT = "ein erfundenes Master-Passwort";
const eintrag = (mehr: Partial<EintragEingabe> = {}): EintragEingabe => ({
  titel: "Testausweis", wert: "X000", notiz: "", kategorie: "ausweis" as EintragEingabe["kategorie"],
  vorlage: "frei", ablauf: null, vorwarn_tage: 60, ...mehr,
});
const meta = async () => (await tr.meta()).meta!;
/** Ein Tresor, wie ihn aeltere Fassungen angelegt haben: ohne Probe. */
async function vonFrueher(): Promise<CryptoKey> {
  const { dek, meta: neu } = await tresorEinrichten(PASSWORT);
  await tr.zuruecksetzen();
  const { probe: _probe, ...ohne } = neu;
  await i.sende("/tresor/init", { meta: ohne });
  assert.equal((await meta()).probe, undefined);
  return dek;
}
const bis = async (fertig: () => Promise<boolean> | boolean) => {
  for (let n = 0; n < 200; n++) { if (await fertig()) return; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail("nicht eingetreten");
};

// --- Wiederherstellungsschluessel -----------------------------------------

test("Schluessel: der falsche oeffnet auch einen leeren Tresor nicht", async () => {
  const { dek } = await tresorEinrichten(PASSWORT);
  const falsch = await wiederherstellungsSchluessel(await neuerDatenschluessel());
  await assert.rejects(mitSchluesselOeffnen(falsch), /gehört nicht zu diesem Tresor/);
  await mitSchluesselOeffnen(await wiederherstellungsSchluessel(dek));
  await assert.rejects(mitSchluesselOeffnen("ABCDE-!!!"), /Zeichen/);
});

test("Schluessel: leerer Tresor von frueher sagt ehrlich, dass er nicht pruefen kann", async () => {
  const dek = await vonFrueher();
  const vorher = await meta();
  await assert.rejects(mitSchluesselOeffnen(await wiederherstellungsSchluessel(dek)), /nicht prüfen/);
  assert.deepEqual(await meta(), vorher);
});

test("Schluessel: ohne Eintraege entscheiden Notizen und Dokumente, auch aus dem Papierkorb", async () => {
  for (const pfad of ["/notizen", "/dokumente"]) {
    const dek = await vonFrueher();
    const { inhalt } = await i.sende(pfad, { titel: await verschluesseln(dek, "T"), verschluesselt: true });
    await i.frage("DELETE", `${pfad}/${inhalt.id}`);
    const m = await meta();
    assert.equal(await schluesselPruefen(dek, m), "passt", pfad);
    assert.equal(await schluesselPruefen(await neuerDatenschluessel(), m), "passt-nicht", pfad);
    await i.frage("DELETE", `${pfad}/papierkorb`);
    await tr.zuruecksetzen();
  }
});

test("Probe: wird beim Oeffnen mit dem Passwort nachgetragen und ueberlebt den Wechsel", async () => {
  await vonFrueher();
  await assert.rejects(tresorOeffnen("falsches Passwort"), /Passwort stimmt nicht/);
  assert.equal((await meta()).probe, undefined);
  const dek = await tresorOeffnen(PASSWORT);
  await bis(async () => !!(await meta()).probe);
  const { probe } = await meta();
  await passwortAendern(dek, "noch ein erfundenes Passwort", await meta());
  assert.equal((await meta()).probe, probe);
  await tresorOeffnen("noch ein erfundenes Passwort");
  assert.equal((await i.frage("PUT", "/tresor/probe", { probe: "v1:a:b", bisher: (await meta()).salt })).inhalt.ok, false);
  assert.equal((await meta()).probe, probe);
});

test("Probe: ein altes Browserfenster wechselt das Passwort und die Probe bleibt", async () => {
  await tresorEinrichten(PASSWORT);
  const alt = await meta();
  const { probe, ...ohne } = alt as TresorMeta;
  const r = await i.frage("PUT", "/tresor/passwort", { meta: ohne, bisher: alt.salt });
  assert.equal(r.status, 200);
  assert.equal((await meta()).probe, probe);
});

test("Passwortwechsel mit einem fremden Schluessel wird verweigert", async () => {
  await tresorEinrichten(PASSWORT);
  const vorher = await meta();
  await assert.rejects(passwortAendern(await neuerDatenschluessel(), "ganz neues Passwort", vorher), /nicht geändert/);
  assert.deepEqual(await meta(), vorher);
});

// --- Zuruecksetzen --------------------------------------------------------

test("Zuruecksetzen: gezaehlt wird, was mit unlesbar wird", async () => {
  const { dek } = await tresorEinrichten(PASSWORT);
  const titel = await verschluesseln(dek, "T");
  await i.sende("/notizen", { titel, verschluesselt: true });
  const weg = await i.sende("/notizen", { titel, verschluesselt: true });
  await i.frage("DELETE", `/notizen/${weg.inhalt.id}`);
  await i.sende("/notizen", { titel: "offen" });
  await i.sende("/dokumente", { titel, verschluesselt: true });
  const { notizen, dokumente } = await verschluesseltesAnderswo();
  assert.deepEqual([notizen.length, dokumente.length], [2, 1]);
});

// --- Schloss --------------------------------------------------------------

test("Leerlauf: der erste Tastendruck nach der Frist oeffnet nicht weiter, er schliesst", async (t) => {
  const key = await neuerDatenschluessel();
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  entsperren(key);
  t.mock.timers.tick(14 * 60_000);
  angefasst();
  t.mock.timers.tick(14 * 60_000);
  assert.equal(holeSchluessel(), key);
  t.mock.timers.tick(2 * 60_000);
  assert.equal(holeSchluessel(), null);
  entsperren(key);
  t.mock.timers.tick(16 * 60_000);
  angefasst();
  assert.equal(holeSchluessel(), null);
});

test("Entwurf: die angefangene Eingabe ist gesperrt nicht lesbar und danach wieder da", async () => {
  const fach = machFach<{ wert: string }>(() => "verschliessen");
  const key = await neuerDatenschluessel();
  entsperren(key);
  fach.lege({ wert: "halb getippt" });
  sperren();
  assert.deepEqual(fach.lies(), { inhalt: null, verschlossen: true });
  entsperren(key);
  await bis(() => fach.lies().inhalt !== null);
  assert.equal(fach.lies().inhalt?.wert, "halb getippt");
});

// --- Anhaenge und Daten ---------------------------------------------------

test("Anhang: Fehler kommen als Satz, der Blob traegt keinen ausfuehrbaren Typ", async () => {
  const { dek } = await tresorEinrichten(PASSWORT);
  const id = await eintragAnlegen(dek, eintrag());
  await anhangHochladen(dek, id, new File(["<script>1</script>"], "seite.html", { type: "text/html" }));
  const [anhang] = (await eintraegeLaden(dek))[0].dateien;
  const blob = await anhangHolen(dek, anhang);
  assert.equal(blob.type, "application/octet-stream");
  assert.equal(await blob.text(), "<script>1</script>");
  await assert.rejects(anhangHolen(await neuerDatenschluessel(), anhang), /beschädigt/);
  stoere(() => new Response(JSON.stringify({ error: "Datei fehlt auf der Platte" }), { status: 404 }));
  try {
    await assert.rejects(anhangHolen(dek, anhang), /fehlt auf der Platte/);
  } finally { stoere(null); }
});

test("Ablaufdatum: Unfug wird abgelehnt", async () => {
  for (const ablauf of ["2026-02-31", "0026-01-01", "morgen"]) {
    const r = await i.sende("/tresor", { titel: "v1:a:b", wert: "v1:a:b", ablauf });
    assert.equal(r.status, 400);
    assert.match(r.inhalt.error, /Gültig bis/);
  }
});

test("Terminfaden: ein laengst abgelaufener Eintrag bleibt stehen", async () => {
  await i.sende("/tresor", { titel: "v1:a:b", wert: "v1:a:b", ablauf: "2020-01-01", kategorie: "ausweis" });
  assert.match(JSON.stringify((await i.hole("/termine?tage=30")).inhalt.termine), /tresor:ablauf:/);
});
