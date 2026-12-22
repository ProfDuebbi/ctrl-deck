import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { fenster, verbinde } from "./webseite.js";
import { lies } from "./minidom.js";
import { sitzungIstZuEnde } from "../../web/src/core/api.js";
import { alsHtml, zerlegeMitQuelle } from "../../web/src/modules/notizen/markdown.js";
import { merkeHerkunft, nachMarkdown } from "../../web/src/modules/notizen/nachMarkdown.js";
import { leererEntwurf, nz, zumBearbeiten, zumSenden, type Entwurf } from "../../web/src/modules/notizen/api.js";
import { aendere, beginne, gesichert, liesArbeit, ungespeichert, verwirf } from "../../web/src/modules/notizen/entwurf.js";
import { neuerDatenschluessel } from "../../web/src/modules/tresor/crypto.js";
import { entsperren, holeSchluessel, sperren } from "../../web/src/modules/tresor/vault.js";
import { neueInstanz, type Instanz } from "./instanz.js";

let i: Instanz;
let key: CryptoKey;
before(async () => { i = await neueInstanz(); verbinde(() => i); key = await neuerDatenschluessel(); });
after(async () => { sperren(); await i.raeumeAuf(); });

const notiz = (mehr: Partial<Entwurf> = {}): Entwurf => ({ ...leererEntwurf(), titel: "T", inhalt: "alt", ...mehr });
/** Entschluesselt wird nebenher; kurz warten, bis der Text wieder da ist. */
const bisOffen = async () => { for (let n = 0; n < 200 && !liesArbeit()?.text; n++) await new Promise((r) => setTimeout(r, 5)); };

// --- Entwurf --------------------------------------------------------------

test("Entwurf: ein vertraulicher Text ist nach dem Sperren nicht lesbar und kommt danach wieder", async () => {
  for (const [vorher, nachher] of [[true, true], [true, false], [false, true]]) {
    entsperren(key);
    beginne(7, "s", notiz({ verschluesselt: vorher }));
    aendere({ inhalt: "streng geheim", verschluesselt: nachher });
    sperren();
    assert.equal(liesArbeit()?.text, null);
    assert.doesNotMatch(JSON.stringify(liesArbeit()), /geheim/);
    assert.equal(ungespeichert(), true);
    entsperren(key);
    await bisOffen();
    assert.equal(liesArbeit()?.text?.arbeit.inhalt, "streng geheim");
    assert.equal(liesArbeit()?.id, 7);
    verwirf(); sperren();
  }
});

test("Entwurf: ohne Aenderung verschwindet Vertrauliches beim Sperren ganz", () => {
  entsperren(key);
  beginne(7, "s", notiz({ verschluesselt: true }));
  sperren();
  assert.equal(liesArbeit(), null);
});

test("Entwurf: Ende der Sitzung sperrt den Tresor, ein offener Text bleibt", () => {
  entsperren(key);
  beginne(null, null, notiz());
  aendere({ inhalt: "Einkaufszettel" });
  sitzungIstZuEnde();
  assert.equal(holeSchluessel(), null);
  assert.equal(liesArbeit()?.text?.arbeit.inhalt, "Einkaufszettel");
  verwirf();
});

test("Entwurf: mit einem fremden Schluessel wird er aufgegeben, nicht angezeigt", async () => {
  entsperren(key);
  beginne(7, "s", notiz({ verschluesselt: true }));
  aendere({ inhalt: "geheim" });
  sperren();
  entsperren(await neuerDatenschluessel());
  for (let n = 0; n < 200 && liesArbeit(); n++) await new Promise((r) => setTimeout(r, 5));
  assert.equal(liesArbeit(), null);
  sperren();
});

test("Entwurf: was waehrend des Speicherns getippt wird, bleibt ungespeichert liegen", () => {
  beginne(3, "s1", notiz());
  aendere({ inhalt: "eins" });
  const { fassung, text } = liesArbeit()!;
  aendere({ inhalt: "eins zwei" });
  assert.equal(gesichert(fassung, 3, "s2", text!.arbeit), false);
  assert.equal(liesArbeit()?.stand, "s2");
  assert.equal(liesArbeit()?.text?.arbeit.inhalt, "eins zwei");
  assert.equal(ungespeichert(), true);
  const zweite = liesArbeit()!;
  assert.equal(gesichert(zweite.fassung, 3, "s3", zweite.text!.arbeit), true);
  assert.equal(liesArbeit(), null);
});

test("Entwurf: Neuladen fragt nur nach, wenn etwas verloren ginge", () => {
  const laedtNeu = () => fenster.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  beginne(3, "s", notiz());
  assert.equal(laedtNeu(), true);
  aendere({ inhalt: "neu" });
  assert.equal(laedtNeu(), false);
  verwirf();
  assert.equal(laedtNeu(), true);
});

// --- Server ---------------------------------------------------------------

test("Speichern ueberschreibt keine fremde Aenderung", async () => {
  const { id, updated_at } = await nz.anlegenRoh({ titel: "a", inhalt: "alt" });
  const fremd = await nz.aendernRoh(id, { inhalt: "aus Fenster zwei", bisher: updated_at });
  assert.notEqual(fremd.updated_at, updated_at);
  await assert.rejects(nz.aendernRoh(id, { inhalt: "aus Fenster eins", bisher: updated_at }), /an anderer Stelle/);
  assert.equal((await nz.eine(id)).inhalt, "aus Fenster zwei");
  // Ohne Angabe wie bisher, und Anheften gilt nicht als Aenderung.
  await nz.aendernRoh(id, { angeheftet: 1 });
  assert.equal((await nz.eine(id)).updated_at, fremd.updated_at);
  await nz.aendernRoh(id, { inhalt: "eins", bisher: fremd.updated_at });
  assert.equal((await nz.eine(id)).inhalt, "eins");
});

test("Eine lange Notiz laesst sich verschluesseln und wieder oeffnen", async () => {
  const lang = notiz({ inhalt: "ä".repeat(200_000), verschluesselt: true });
  const { id } = await nz.anlegenRoh(await zumSenden(lang, key));
  assert.equal((await zumBearbeiten(await nz.eine(id), key)).inhalt, lang.inhalt);
  await assert.rejects(zumSenden(notiz({ inhalt: "x".repeat(200_001), verschluesselt: true }), key), /200\.000/);
  assert.equal((await i.sende("/notizen", { inhalt: "x".repeat(200_001) })).status, 400);
});

test("Wiedervorlage: Unfug wird abgelehnt", async () => {
  for (const wiedervorlage of ["0026-05-01", "2026-02-31"]) {
    const r = await i.sende("/notizen", { titel: "x", wiedervorlage });
    assert.equal(r.status, 400);
    assert.match(r.inhalt.error, /Wiedervorlage/);
  }
  assert.equal((await i.sende("/notizen", { titel: "x", wiedervorlage: null })).status, 200);
});

// --- Markdown hin und zurueck ---------------------------------------------

/** Oeffnen und das Feld unberuehrt zurueckuebersetzen. */
const oeffnen = (md: string) => { const feld = lies(alsHtml(md)); return { feld, herkunft: merkeHerkunft(md, feld) }; };
/** Nur der Uebersetzer, ohne die Erinnerung an den Quelltext. */
const neuGesetzt = (md: string) => nachMarkdown(lies(alsHtml(md)));
/** Etwas im Feld aendern, wie es beim Tippen geschieht: Woertlich ersetzen im HTML. */
const aendern = (md: string, alt: string, neu: string) => {
  const html = alsHtml(md);
  assert.equal(html.split(alt).length, 2, `„${alt}" kommt nicht genau einmal vor`);
  return nachMarkdown(lies(html.replace(alt, neu)), oeffnen(md).herkunft);
};

const EIGENWILLIG = `
Vorweg eine Leerzeile, danach drei.



24. Dezember Familie
26. Dezember Freunde

3) drei
4) vier

* Stern
+ Plus
- Strich
  - eingerueckt
    1. tiefer

__stark__ und _kursiv_, foto_2024_urlaub.jpg und __init__.py

***
___
#### Vierte Ebene
###### Sechste
> Zitat eins
> Zitat zwei
>
> nach der Luecke
\`\`\`js
eins


  zwei
\`\`\`
\`\`\`\`
\`\`\`
innen
\`\`\`
\`\`\`\`
[k](javascript:alert(1)) und [Berlin](https://example.org/wiki/Berlin_(Stadt)) <b>kein HTML</b>
- [x] erledigt
- [ ] offen

Ende mit Leerzeichen  

`;

test("Oeffnen und Schliessen aendert kein Zeichen", () => {
  for (const md of [EIGENWILLIG, EIGENWILLIG.trim(), "", "\n\n", "a", "a\n", "```\noffen geblieben", "- ", "# ", ">", "```\n```", "1. a\n1. b"]) {
    const { feld, herkunft } = oeffnen(md);
    if (md.trim()) assert.ok(herkunft, `keine Herkunft: ${JSON.stringify(md)}`);
    if (herkunft) assert.equal(nachMarkdown(feld, herkunft), md);
    const { stuecke, danach } = zerlegeMitQuelle(md);
    if (stuecke.length) assert.equal(stuecke.map((s) => s.davor + s.quelle).join("") + danach, md);
  }
});

test("Eine Aenderung laesst alle anderen Bloecke, wie sie waren", () => {
  // Nur der Abstand unmittelbar neben dem geaenderten Block wird zu einer Leerzeile.
  assert.equal(
    aendern(EIGENWILLIG, "Vorweg eine", "Vorweg keine"),
    EIGENWILLIG.trimStart().replace("Vorweg eine", "Vorweg keine").replace("drei.\n\n\n\n", "drei.\n\n")
  );
  assert.equal(aendern(EIGENWILLIG, "Ende mit", "Schluss mit").trimEnd(), EIGENWILLIG.replace("Ende mit", "Schluss mit").trimEnd());
  // Ein Block dazwischen geloescht, einer eingefuegt.
  assert.equal(aendern("* a\n\n\n***\n\n__b__", "<hr>", ""), "* a\n\n__b__");
  assert.equal(aendern("* a\n\n\n***\n\n__b__", "<hr>", "<hr><p>neu</p>"), "* a\n\n\n***\n\nneu\n\n__b__");
  // Gleiche Bloecke mehrfach.
  assert.equal(aendern("a\n\n***\n\nb\n\n***\n\nc", "<p>b</p>", "<p>B</p>"), "a\n\n***\n\nB\n\n***\n\nc");
});

test("Codeblock: Zeilenumbrueche bleiben, auch als <br> und in eigenen Zeilen", () => {
  for (const html of [
    "<pre>eins<br>  zwei<br>drei</pre>", "<pre>eins\n  zwei\ndrei</pre>", "<pre>eins<br>  zwei<br>drei<br></pre>",
    "<pre>eins<div>  zwei</div><div>drei</div></pre>",
  ]) assert.equal(nachMarkdown(lies(html)), "```\neins\n  zwei\ndrei\n```", html);
  assert.equal(nachMarkdown(lies("<pre>eins<br><br><br>zwei</pre>")), "```\neins\n\n\nzwei\n```");
  for (const md of ["```\n\nLeerzeile zuerst\n```", "```sql\nselect 1\n```", "````\n```\ninnen\n```\n````"]) assert.equal(neuGesetzt(md), md);
  assert.equal(nachMarkdown(lies("<p><code>a<br>b</code> und <strong>c<br>d</strong></p>")), "`a`\n`b` und **c**\n**d**");
});

test("Nummern bleiben, wie sie dastehen", () => {
  for (const md of ["24. Dezember Familie", "24. Dezember Familie\n26. Dezember Freunde", "24. a\n24. b", "1. a\n2. b\n3. c", "0. null\n1. eins"])
    assert.equal(neuGesetzt(md), md);
  assert.match(alsHtml("24. Dezember Familie"), /<li value="24">/);
  assert.doesNotMatch(alsHtml("1. a\n1. b\n1. c"), /value/);
  // Ein neuer Punkt dahinter zaehlt weiter.
  assert.equal(aendern("24. a\n26. b", "b</li>", "b</li><li>c</li>"), "24. a\n26. b\n27. c");
});

test("Unterstriche mitten im Wort sind keine Auszeichnung", () => {
  for (const wort of ["foto_2024_urlaub.jpg", "snake_case_name", "a__b__c", "über_groß_ä"]) {
    assert.equal(alsHtml(wort), `<p>${wort}</p>`);
    assert.equal(neuGesetzt(wort), wort);
  }
  assert.equal(alsHtml("_so_ und (__so__)"), "<p><em>so</em> und (<strong>so</strong>)</p>");
});

test("Links: nichts verschwindet, nichts wird zu HTML", () => {
  assert.equal(neuGesetzt("[k](javascript:alert(1))"), "[k](javascript:alert(1))");
  assert.doesNotMatch(alsHtml("[k](javascript:alert(1))"), /<a/);
  assert.equal(neuGesetzt("[Berlin](https://example.org/Berlin_(Stadt))"), "[Berlin](https://example.org/Berlin_(Stadt))");
  assert.equal(nachMarkdown(lies('<p><a href="https://example.org/a_(b)">https://example.org/a_(b)</a></p>')),
    "[https://example.org/a_(b)](https://example.org/a_(b))");
});

test("Beim Bearbeiten: Zitatzeilen, Ueberschriftenebenen und Einzug bleiben", () => {
  for (const md of ["> a\n> b", "> a\n>\n> b", "#### vier", "##### fuenf", "- a\n  - b\n    - c", "- [x] a\n  - [ ] b"]) assert.equal(neuGesetzt(md), md);
});
