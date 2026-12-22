import type { ReactNode } from "react";

/**
 * Markdown, einmal zerlegt und zweimal gesetzt.
 *
 * Gespeichert wird Markdown-Quelltext — er ist auch dann noch lesbar, wenn es
 * dieses Programm nicht mehr gibt. Gesehen bekommt ihn niemand: Die Ansicht
 * zeigt gesetzten Text, und der Editor laesst darin schreiben.
 *
 * Beides braucht dieselbe Grammatik, und genau deshalb steht sie hier EINMAL:
 * `zerlege()` macht aus Text Bloecke, `Markdown` setzt sie als React-Elemente
 * (Ansicht), `alsHtml()` als HTML-Zeichenkette (Startfuellung des Editors).
 * Zwei getrennte Uebersetzer wuerden auseinanderlaufen, und der Unterschied
 * faellt erst auf, wenn eine Notiz beim Bearbeiten anders aussieht als beim
 * Lesen.
 *
 * Warum kein fertiges Paket? Das Frontend haengt an React und einer
 * Schriftart, sonst an nichts. Ein Markdown-Paket brauchte einen Saeuberer
 * dazu, weil es HTML ausspuckt. Hier entsteht entweder ein React-Element
 * (nichts zu saeubern) oder eine Zeichenkette, in der jeder fremde Text
 * maskiert ist — spitze Klammern bleiben spitze Klammern.
 *
 * Bewusst NICHT unterstuetzt: Tabellen, Fussnoten, eingebettetes HTML,
 * Bilder, verschachtelte Listen (sie stehen flach da, ihr Einzug bleibt im
 * Quelltext erhalten). Wer das braucht, schreibt keine Notiz mehr, sondern
 * ein Dokument.
 *
 * Zwei Abweichungen vom Standard, mit Absicht:
 * - Ein einfacher Zeilenumbruch bleibt ein Zeilenumbruch. In echtem Markdown
 *   wuerde er zu einem Leerzeichen — bei einer Einkaufsliste ohne
 *   Aufzaehlungszeichen ist das nur aergerlich.
 * - Eine nummerierte Liste zeigt die Nummern, die dastehen. Echtes Markdown
 *   zaehlt ab der ersten einfach weiter; aus „24. Dezember" und
 *   „26. Dezember" wuerden so der 24. und der 25.
 */

// --- Die Bausteine --------------------------------------------------------

export type Inline =
  | { t: "text"; text: string }
  | { t: "code"; text: string }
  | { t: "stark"; teile: Inline[] }
  | { t: "kursiv"; teile: Inline[] }
  | { t: "durch"; teile: Inline[] }
  | { t: "link"; text: string; ziel: string };

export type Punkt = {
  /** null = gewoehnlicher Punkt, sonst Kaestchen an/aus. */
  haken: boolean | null;
  /** Die Nummer aus dem Quelltext, oder null fuer „einfach weiterzaehlen". */
  nummer: number | null;
  /** Leerzeichen vor dem Punkt — nur aufbewahrt, nicht dargestellt. */
  einzug: number;
  teile: Inline[];
};

export type Block =
  | { t: "ueberschrift"; stufe: 1 | 2 | 3 | 4 | 5; teile: Inline[] }
  | { t: "absatz"; zeilen: Inline[][] }
  | { t: "liste"; nummeriert: boolean; punkte: Punkt[] }
  | { t: "zitat"; zeilen: Inline[][] }
  | { t: "codeblock"; text: string; sprache: string }
  | { t: "trenner" };

// --- Zeichen im Fliesstext -----------------------------------------------

/*
 * Unterstriche zeichnen nur aus, wenn sie an einer Wortgrenze stehen. Mitten
 * im Wort sind sie Teil davon: `foto_2024_urlaub.jpg` ist ein Dateiname.
 *
 * In der Adresse eines Links ist ein Klammerpaar erlaubt, wie es in vielen
 * Lexikon-Adressen vorkommt.
 */
const INLINE =
  /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|((?<![\p{L}\p{N}_])__[^_\n]+__(?![\p{L}\p{N}_]))|(\*[^*\n]+\*)|((?<![\p{L}\p{N}_])_[^_\n]+_(?![\p{L}\p{N}_]))|(~~[^~\n]+~~)|(\[[^\]\n]*\]\((?:[^()\s]|\([^()\s]*\))+\))|(https?:\/\/[^\s<>()]+)/gu;

/** Nur Adressen, die im Browser harmlos sind — `javascript:` gehoert nicht dazu. */
export function sichereAdresse(url: string): string | null {
  return /^(https?:\/\/|mailto:)/i.test(url) ? url : null;
}

function zerlegeZeile(text: string): Inline[] {
  const out: Inline[] = [];
  let letzte = 0;
  const schub = (s: string) => { if (s) out.push({ t: "text", text: s }); };

  for (const treffer of text.matchAll(INLINE)) {
    const i = treffer.index ?? 0;
    if (i > letzte) schub(text.slice(letzte, i));
    const s = treffer[0];
    if (s.startsWith("`")) out.push({ t: "code", text: s.slice(1, -1) });
    else if (s.startsWith("**") || s.startsWith("__")) out.push({ t: "stark", teile: zerlegeZeile(s.slice(2, -2)) });
    else if (s.startsWith("~~")) out.push({ t: "durch", teile: zerlegeZeile(s.slice(2, -2)) });
    else if (s.startsWith("[")) {
      const schnitt = s.indexOf("](");
      const ziel = s.slice(schnitt + 2, -1);
      // Was kein Link werden darf, bleibt stehen, wie es getippt wurde. Nur
      // die Beschriftung zu zeigen hiesse, die Adresse still zu verschlucken.
      if (sichereAdresse(ziel)) out.push({ t: "link", text: s.slice(1, schnitt), ziel });
      else schub(s);
    } else if (s.startsWith("http")) out.push({ t: "link", text: s, ziel: s });
    else out.push({ t: "kursiv", teile: zerlegeZeile(s.slice(1, -1)) });
    letzte = i + s.length;
  }
  if (letzte < text.length) schub(text.slice(letzte));
  return out;
}

// --- Zeilen zu Bloecken ---------------------------------------------------

const UEBERSCHRIFT = /^(#{1,6})\s+(.*)$/;
const TRENNER = /^(-{3,}|\*{3,}|_{3,})\s*$/;
const PUNKT = /^(\s*)[-*+]\s+(.*)$/;
const NUMMER = /^(\s*)(\d{1,9})[.)]\s+(.*)$/;
const KAESTCHEN = /^\[([ xX])\]\s+(.*)$/;
/** Beginn eines Codeblocks: mindestens drei Gravis, dahinter hoechstens die Sprache. */
const ZAUN = /^\s*(`{3,})([^`]*)$/;

const istSonderzeile = (z: string) =>
  UEBERSCHRIFT.test(z) || TRENNER.test(z) || PUNKT.test(z) || NUMMER.test(z) ||
  /^\s*>/.test(z) || ZAUN.test(z);

/** Ein Block mit der Stelle im Quelltext, aus der er kam. */
export interface Stueck {
  block: Block;
  /** Alles zwischen dem vorigen Block und diesem: Umbrueche und Leerzeilen. */
  davor: string;
  quelle: string;
}

export const zerlege = (text: string): Block[] => zerlegeMitQuelle(text).stuecke.map((s) => s.block);

/**
 * Zerlegen und dabei nichts vergessen: `davor` und `quelle` aller Stuecke und
 * `danach` ergeben aneinandergehaengt wieder genau den Text. Damit kann der
 * Editor jeden Block, den niemand angefasst hat, Zeichen fuer Zeichen so
 * zurueckschreiben, wie er war.
 */
export function zerlegeMitQuelle(text: string): { stuecke: Stueck[]; danach: string } {
  const zeilen = text.replace(/\r\n?/g, "\n").split("\n");
  const stuecke: Stueck[] = [];
  let i = 0;
  let ende = 0; // erste Zeile hinter dem vorigen Block

  while (i < zeilen.length) {
    if (!zeilen[i].trim()) { i++; continue; }
    const anfang = i;
    const block = naechster();
    stuecke.push({
      block,
      davor: (stuecke.length > 0 ? "\n" : "") + zeilen.slice(ende, anfang).map((z) => `${z}\n`).join(""),
      quelle: zeilen.slice(anfang, i).join("\n"),
    });
    ende = i;
  }
  return { stuecke, danach: stuecke.length > 0 ? zeilen.slice(ende).map((z) => `\n${z}`).join("") : "" };

  /** Liest ab Zeile `i` einen Block und stellt `i` dahinter. */
  function naechster(): Block {
    const zeile = zeilen[i];

    const zaun = ZAUN.exec(zeile);
    if (zaun) {
      const schluss = new RegExp(`^\\s*\`{${zaun[1].length},}\\s*$`);
      const inhalt: string[] = [];
      i++;
      while (i < zeilen.length && !schluss.test(zeilen[i])) inhalt.push(zeilen[i++]);
      if (i < zeilen.length) i++; // schliessende Zeile
      return { t: "codeblock", text: inhalt.join("\n"), sprache: zaun[2].trim() };
    }

    if (TRENNER.test(zeile)) { i++; return { t: "trenner" }; }

    const u = UEBERSCHRIFT.exec(zeile);
    if (u) {
      i++;
      return { t: "ueberschrift", stufe: Math.min(u[1].length, 5) as 1 | 2 | 3 | 4 | 5, teile: zerlegeZeile(u[2]) };
    }

    // Zitat: alle zusammenhaengenden Zeilen
    if (/^\s*>/.test(zeile)) {
      const zitat: Inline[][] = [];
      while (i < zeilen.length && /^\s*>/.test(zeilen[i]))
        zitat.push(zerlegeZeile(zeilen[i++].replace(/^\s*>\s?/, "")));
      return { t: "zitat", zeilen: zitat };
    }

    // Aufzaehlung
    if (PUNKT.test(zeile) || NUMMER.test(zeile)) {
      const nummeriert = NUMMER.test(zeile);
      const muster = nummeriert ? NUMMER : PUNKT;
      const punkte: Punkt[] = [];
      while (i < zeilen.length && muster.test(zeilen[i])) {
        const treffer = muster.exec(zeilen[i])!;
        const inhalt = treffer[treffer.length - 1];
        const k = KAESTCHEN.exec(inhalt);
        punkte.push({
          haken: k ? k[1].toLowerCase() === "x" : null,
          nummer: nummeriert ? Number(treffer[2]) : null,
          einzug: treffer[1].replace(/\t/g, "    ").length,
          teile: zerlegeZeile(k ? k[2] : inhalt),
        });
        i++;
      }
      // 1, 2, 3 und das bequeme 1, 1, 1 sind gewoehnliche Aufzaehlungen und
      // zaehlen von selbst. Jede andere Folge ist so gemeint, wie sie dasteht.
      if (punkte.every((p, n) => p.nummer === n + 1) || punkte.every((p) => p.nummer === 1))
        for (const p of punkte) p.nummer = null;
      return { t: "liste", nummeriert, punkte };
    }

    // Absatz: alles bis zur naechsten Leerzeile oder zum naechsten Sonderfall
    const absatz: Inline[][] = [];
    while (i < zeilen.length && zeilen[i].trim() && !istSonderzeile(zeilen[i]))
      absatz.push(zerlegeZeile(zeilen[i++]));
    return { t: "absatz", zeilen: absatz };
  }
}

// --- Setzen als React (die Ansicht) --------------------------------------

function reactInline(teile: Inline[], praefix: string): ReactNode[] {
  return teile.map((s, n) => {
    const key = `${praefix}-${n}`;
    switch (s.t) {
      case "text": return <span key={key}>{s.text}</span>;
      case "code": return <code key={key}>{s.text}</code>;
      case "stark": return <strong key={key}>{reactInline(s.teile, key)}</strong>;
      case "kursiv": return <em key={key}>{reactInline(s.teile, key)}</em>;
      case "durch": return <s key={key}>{reactInline(s.teile, key)}</s>;
      case "link": {
        const ziel = sichereAdresse(s.ziel);
        if (!ziel) return <span key={key}>{s.text}</span>;
        return <a key={key} href={ziel} target="_blank" rel="noreferrer noopener">{s.text}</a>;
      }
    }
  });
}

function reactZeilen(zeilen: Inline[][], key: string): ReactNode[] {
  return zeilen.map((z, n) => (
    <span key={n}>
      {n > 0 && <br />}
      {reactInline(z, `${key}-${n}`)}
    </span>
  ));
}

export function Markdown({ text }: { text: string }): ReactNode {
  const bloecke = zerlege(text).map((b, i) => {
    const key = `b${i}`;
    switch (b.t) {
      case "trenner": return <hr key={key} />;
      case "codeblock": return <pre key={key}><code>{b.text}</code></pre>;
      case "ueberschrift": {
        const Tag = `h${b.stufe + 1}` as "h2";
        return <Tag key={key}>{reactInline(b.teile, key)}</Tag>;
      }
      case "zitat":
        return (
          <blockquote key={key}>
            {b.zeilen.map((z, n) => <p key={n}>{reactInline(z, `${key}-${n}`)}</p>)}
          </blockquote>
        );
      case "liste": {
        const punkte = b.punkte.map((p, n) =>
          p.haken === null ? (
            <li key={n} value={p.nummer ?? undefined}>{reactInline(p.teile, `${key}-${n}`)}</li>
          ) : (
            <li key={n} value={p.nummer ?? undefined} className={`nz-haken ${p.haken ? "an" : ""}`}>
              {/* Nur Anzeige: Angehakt wird im Editor, nicht beim Lesen —
                  sonst gaebe es zwei Wahrheiten fuer denselben Satz. */}
              <input type="checkbox" checked={p.haken} readOnly tabIndex={-1} aria-hidden="true" />
              <span>{reactInline(p.teile, `${key}-${n}`)}</span>
            </li>
          )
        );
        return b.nummeriert ? <ol key={key}>{punkte}</ol> : <ul key={key}>{punkte}</ul>;
      }
      case "absatz": return <p key={key}>{reactZeilen(b.zeilen, key)}</p>;
    }
  });
  return <>{bloecke}</>;
}

// --- Setzen als HTML (die Startfuellung des Editors) ---------------------

/**
 * Maskiert JEDEN fremden Text. Diese Zeichenkette landet als `innerHTML` im
 * Editor; alles, was nicht aus diesem Modul stammt, muss vorher entschaerft
 * sein — sonst waere ein `<script>` in einer Notiz genau das, wonach es
 * aussieht.
 */
export function maskiere(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlInline(teile: Inline[]): string {
  return teile.map((s) => {
    switch (s.t) {
      case "text": return maskiere(s.text);
      case "code": return `<code>${maskiere(s.text)}</code>`;
      case "stark": return `<strong>${htmlInline(s.teile)}</strong>`;
      case "kursiv": return `<em>${htmlInline(s.teile)}</em>`;
      case "durch": return `<s>${htmlInline(s.teile)}</s>`;
      case "link": {
        const ziel = sichereAdresse(s.ziel);
        return ziel
          ? `<a href="${maskiere(ziel)}">${maskiere(s.text)}</a>`
          : maskiere(s.text);
      }
    }
  }).join("");
}

/** Ein Kaestchen im Editor. `contenteditable="false"` haelt den Schreibfluss
 *  davon fern; `data-haken` ist das, was beim Speichern gelesen wird. */
function htmlHaken(an: boolean): string {
  return `<input type="checkbox" contenteditable="false"${an ? " checked" : ""}>`;
}

export function alsHtml(text: string): string {
  const bloecke = zerlege(text).map((b) => {
    switch (b.t) {
      case "trenner": return "<hr>";
      // Der HTML-Leser verschluckt einen Umbruch direkt hinter `<pre>`; der
      // zweite rettet eine Leerzeile am Anfang des Codes.
      case "codeblock":
        return `<pre${b.sprache ? ` data-sprache="${maskiere(b.sprache)}"` : ""}>` +
          `${b.text.startsWith("\n") ? "\n" : ""}${maskiere(b.text) || "<br>"}</pre>`;
      case "ueberschrift": return `<h${b.stufe + 1}>${htmlInline(b.teile)}</h${b.stufe + 1}>`;
      case "zitat":
        return `<blockquote>${b.zeilen.map((z) => `<p>${htmlInline(z)}</p>`).join("")}</blockquote>`;
      case "liste": {
        const tag = b.nummeriert ? "ol" : "ul";
        const punkte = b.punkte.map((p) => {
          const merkmale =
            (p.nummer === null ? "" : ` value="${p.nummer}"`) + (p.einzug ? ` data-einzug="${p.einzug}"` : "");
          return p.haken === null
            ? `<li${merkmale}>${htmlInline(p.teile)}</li>`
            : `<li class="nz-haken${p.haken ? " an" : ""}" data-haken="${p.haken ? 1 : 0}"${merkmale}>` +
              `${htmlHaken(p.haken)}<span>${htmlInline(p.teile)}</span></li>`;
        }).join("");
        return `<${tag}>${punkte}</${tag}>`;
      }
      case "absatz": return `<p>${b.zeilen.map(htmlInline).join("<br>")}</p>`;
    }
  }).join("");
  // Ein leeres Feld braucht einen Absatz, sonst schreibt der Browser beim
  // ersten Zeichen nackten Text an die Wurzel.
  return bloecke || "<p><br></p>";
}
