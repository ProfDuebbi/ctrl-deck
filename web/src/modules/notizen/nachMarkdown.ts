import { sichereAdresse, zerlegeMitQuelle, type Stueck } from "./markdown";

/**
 * Der Rueckweg: was im Editor steht, wieder als Markdown.
 *
 * Der Editor ist ein `contenteditable`. Was darin entsteht, bestimmt zum Teil
 * der Browser — Chrome baut gern `<div>` statt `<p>`, `<b>` statt `<strong>`,
 * und beim Einfuegen kaeme ohne Gegenwehr eine ganze fremde Seite mit. Dieser
 * Uebersetzer nimmt deshalb nur, was er kennt, und macht aus allem anderen
 * schlicht Text. Was er nicht versteht, geht als Formatierung verloren — der
 * INHALT geht nie verloren.
 *
 * Uebersetzt wird nur, was sich geaendert hat. Bloecke, die niemand angefasst
 * hat, kommen woertlich aus dem Quelltext zurueck (`Herkunft`, unten) — sonst
 * schriebe ein korrigierter Tippfehler die halbe Notiz in eine andere
 * Schreibweise um.
 *
 * Grenzen, bewusst in Kauf genommen:
 * - Verschachtelte Listen werden eingerueckt geschrieben, beim naechsten
 *   Oeffnen aber flach gesetzt (die Grammatik in `markdown.tsx` kennt keine
 *   Verschachtelung).
 * - Sternchen, die jemand woertlich tippt, werden nicht maskiert. Sie kommen
 *   beim naechsten Oeffnen als Auszeichnung zurueck. Das ist der Preis dafuer,
 *   dass der Quelltext lesbar bleibt und nicht voller Schraegstriche steht.
 */

const BLOCK_TAGS = new Set([
  "P", "DIV", "H1", "H2", "H3", "H4", "H5", "H6",
  "UL", "OL", "BLOCKQUOTE", "PRE", "HR", "TABLE", "SECTION", "ARTICLE",
]);

/** Geschuetzte Leerzeichen sind im Quelltext unsichtbare Stolpersteine. */
const glatt = (s: string) => s.replace(/ /g, " ");

/**
 * Auszeichnung um einen Text legen, Zeile fuer Zeile. Ueber einen Umbruch
 * hinweg kennt die Grammatik keine — die Sternchen staenden sonst als
 * Sternchen im Text.
 */
const umhuelle = (text: string, marke: string): string =>
  text.split("\n").map((z) => (z.trim() ? `${marke}${z}${marke}` : z)).join("\n");

/**
 * Der Text, wie er dasteht, mit seinen Umbruechen. `textContent` taugt dafuer
 * nicht: Es uebergeht `<br>`, und genau das setzt der Browser bei Enter in
 * einem Codeblock — die Zeilen klebten danach aneinander.
 */
function rohtext(n: Node): string {
  let out = "";
  for (const kind of Array.from(n.childNodes)) {
    if (kind.nodeType === Node.TEXT_NODE) out += kind.textContent ?? "";
    if (!(kind instanceof HTMLElement)) continue;
    if (kind.tagName === "BR") { out += "\n"; continue; }
    const eigeneZeile = BLOCK_TAGS.has(kind.tagName);
    if (eigeneZeile && out && !out.endsWith("\n")) out += "\n";
    out += rohtext(kind);
    if (eigeneZeile && kind.nextSibling && !out.endsWith("\n")) out += "\n";
  }
  return out;
}

function inline(n: Node): string {
  if (n.nodeType === Node.TEXT_NODE) return glatt(n.textContent ?? "");
  if (!(n instanceof HTMLElement)) return "";

  const kinder = () => Array.from(n.childNodes).map(inline).join("");

  switch (n.tagName) {
    case "BR": return "\n";
    // Ein Kaestchen wird von der Listenzeile gesetzt, nicht hier.
    case "INPUT": return "";
    case "STRONG": case "B": return umhuelle(kinder(), "**");
    case "EM": case "I": return umhuelle(kinder(), "*");
    case "S": case "STRIKE": case "DEL": return umhuelle(kinder(), "~~");
    case "CODE": return umhuelle(glatt(rohtext(n)), "`");
    case "A": {
      const text = kinder();
      const ziel = sichereAdresse(n.getAttribute("href") ?? "");
      if (!ziel || !text.trim()) return text;
      // Eine nackte Adresse als Text braucht keine Klammern — es sei denn,
      // sie enthaelt selbst welche: Dort hoerte sie beim Lesen sonst auf.
      return text === ziel && !/[()]/.test(ziel) ? text : `[${text}](${ziel})`;
    }
    default: return kinder();
  }
}

/** Eine Liste samt ihrer Kaestchen und (eingerueckt) ihrer Unterlisten. */
function liste(el: HTMLElement, tiefe: number): string {
  const nummeriert = el.tagName === "OL";
  const zeilen: string[] = [];
  let n = 1;

  for (const kind of Array.from(el.children)) {
    if (!(kind instanceof HTMLElement) || kind.tagName !== "LI") continue;
    // `value` traegt ein Punkt nur, wenn seine Nummer so gemeint ist, wie sie
    // dasteht („24. Dezember"). Danach wird von dort weitergezaehlt.
    if (kind.hasAttribute("value")) n = Number(kind.getAttribute("value"));

    const unter = Array.from(kind.children).filter(
      (c): c is HTMLElement => c instanceof HTMLElement && (c.tagName === "UL" || c.tagName === "OL")
    );
    const text = Array.from(kind.childNodes)
      .filter((k) => !unter.includes(k as HTMLElement))
      .map(inline)
      .join("")
      .replace(/\n+/g, " ")
      .trim();

    const marke = nummeriert ? `${n++}. ` : "- ";
    const haken = kind.dataset.haken;
    const kasten = haken === undefined ? "" : haken === "1" ? "[x] " : "[ ] ";
    const einzug = "  ".repeat(tiefe) + " ".repeat(Number(kind.dataset.einzug) || 0);
    zeilen.push(`${einzug}${marke}${kasten}${text}`);

    for (const u of unter) zeilen.push(liste(u, tiefe + 1));
  }
  return zeilen.join("\n");
}

/** Enthaelt dieser Block selbst wieder Bloecke? */
const hatBloecke = (el: HTMLElement): boolean =>
  Array.from(el.children).some((c) => c instanceof HTMLElement && BLOCK_TAGS.has(c.tagName));

const ueberschrift = (el: HTMLElement): string => inline(el).replace(/\n+/g, " ").trim();

/**
 * Ein Zitat. Jede Zeile ist darin ein eigener Absatz (so setzt es `alsHtml`),
 * deshalb steht eine Leerzeile nur, wo wirklich ein leerer Absatz ist.
 */
function zitat(el: HTMLElement): string {
  const zeilen: string[] = [];
  let offen = "";
  const schliessen = () => { if (offen.trim()) zeilen.push(offen.trim()); offen = ""; };
  for (const kind of Array.from(el.childNodes)) {
    if (!(kind instanceof HTMLElement) || !BLOCK_TAGS.has(kind.tagName)) { offen += inline(kind); continue; }
    schliessen();
    const schlicht = (kind.tagName === "P" || kind.tagName === "DIV") && !hatBloecke(kind);
    zeilen.push(...(schlicht ? [inline(kind).trim()] : bloecke([kind])));
  }
  schliessen();
  return zeilen.join("\n").replace(/^\n+|\n+$/g, "").split("\n").map((z) => (z ? `> ${z}` : ">")).join("\n");
}

/**
 * Bloecke einer Ebene. Nebeneinanderstehende Textstuecke ohne eigenen Block
 * werden zu EINEM Absatz gesammelt — sonst zerfiele eine Zeile, in der nur
 * ein Wort fett ist, in drei Absaetze.
 */
function bloecke(knoten: Node[]): string[] {
  const teile: string[] = [];
  let offen: string[] = [];

  const absatzSchliessen = () => {
    const text = offen.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    if (text) teile.push(text);
    offen = [];
  };

  for (const kind of knoten) {
    if (kind instanceof HTMLElement && BLOCK_TAGS.has(kind.tagName)) {
      absatzSchliessen();
      switch (kind.tagName) {
        case "HR": teile.push("---"); break;
        case "H1": case "H2": teile.push(`# ${ueberschrift(kind)}`); break;
        case "H3": teile.push(`## ${ueberschrift(kind)}`); break;
        case "H4": teile.push(`### ${ueberschrift(kind)}`); break;
        case "H5": teile.push(`#### ${ueberschrift(kind)}`); break;
        case "H6": teile.push(`##### ${ueberschrift(kind)}`); break;
        case "UL": case "OL": teile.push(liste(kind, 0)); break;
        case "PRE": {
          const text = glatt(rohtext(kind)).replace(/\n$/, "");
          // Steht im Code selbst ein Zaun, muss dieser hier laenger sein.
          const laengster = Math.max(2, ...(text.match(/`+/g) ?? []).map((z) => z.length));
          const zaun = "`".repeat(laengster + 1);
          teile.push(`${zaun}${kind.dataset.sprache ?? ""}\n${text}\n${zaun}`);
          break;
        }
        case "BLOCKQUOTE": teile.push(zitat(kind)); break;
        default: {
          // P, DIV und Unbekanntes: enthaelt es selbst Bloecke, wird es
          // aufgeklappt; sonst ist es ein Absatz.
          if (hatBloecke(kind)) teile.push(...bloecke(Array.from(kind.childNodes)));
          else {
            const text = inline(kind).replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
            if (text) teile.push(text);
          }
        }
      }
      continue;
    }
    offen.push(inline(kind));
  }
  absatzSchliessen();
  return teile.filter((t) => t !== "");
}

// --- Unveraendertes bleibt, wie es war -----------------------------------

/** Was beim Oeffnen im Feld stand: je Block der Quelltext und seine Uebersetzung. */
export interface Herkunft {
  text: string;
  stuecke: (Stueck & { uebersetzt: string })[];
  danach: string;
}

/**
 * Direkt nach dem Fuellen des Feldes merken, welcher Block woher kam. `alsHtml`
 * setzt fuer jeden Block genau ein Element; passt das nicht zusammen, gibt es
 * keine Herkunft, und es wird ganz normal uebersetzt.
 */
export function merkeHerkunft(text: string, wurzel: HTMLElement): Herkunft | null {
  const { stuecke, danach } = zerlegeMitQuelle(text);
  const elemente = Array.from(wurzel.children);
  if (stuecke.length !== elemente.length) return null;
  return {
    text, danach,
    stuecke: stuecke.map((s, n) => ({ ...s, uebersetzt: bloecke([elemente[n]]).join("\n\n") })),
  };
}

/**
 * Setzt den neuen Text aus den alten Bloecken zusammen, wo es geht.
 *
 * Verglichen werden Uebersetzungen: Uebersetzt ein Block im Feld sich noch
 * genauso wie beim Oeffnen, hat ihn niemand geaendert, und sein Quelltext gilt
 * weiter. Erst vom Anfang her, dann vom Ende, der Rest der Reihe nach.
 */
function zusammensetzen(neu: string[], h: Herkunft): string {
  const alt = h.stuecke;
  const woher: (number | null)[] = neu.map(() => null);
  let vorn = 0;
  while (vorn < neu.length && vorn < alt.length && neu[vorn] === alt[vorn].uebersetzt) woher[vorn] = vorn++;
  let hinten = 0;
  while (
    hinten < neu.length - vorn && hinten < alt.length - vorn &&
    neu[neu.length - 1 - hinten] === alt[alt.length - 1 - hinten].uebersetzt
  ) { woher[neu.length - 1 - hinten] = alt.length - 1 - hinten; hinten++; }

  const stellen = new Map<string, number[]>();
  for (let j = vorn; j < alt.length - hinten; j++)
    stellen.set(alt[j].uebersetzt, [...(stellen.get(alt[j].uebersetzt) ?? []), j]);
  let ab = vorn;
  for (let k = vorn; k < neu.length - hinten; k++) {
    const j = stellen.get(neu[k])?.find((x) => x >= ab);
    if (j !== undefined) { woher[k] = j; ab = j + 1; }
  }

  if (neu.length === alt.length && woher.every((j, k) => j === k)) return h.text;

  let out = "";
  neu.forEach((text, k) => {
    const j = woher[k];
    if (k === 0) out += j === 0 ? alt[0].davor : "";
    // Zwei Nachbarn von frueher behalten auch, was zwischen ihnen stand.
    else out += j !== null && j > 0 && woher[k - 1] === j - 1 ? alt[j].davor : "\n\n";
    out += j === null ? text : alt[j].quelle;
  });
  return woher[neu.length - 1] === alt.length - 1 && alt.length > 0 ? out + h.danach : out;
}

export function nachMarkdown(wurzel: HTMLElement, herkunft: Herkunft | null = null): string {
  const neu = bloecke(Array.from(wurzel.childNodes));
  return herkunft ? zusammensetzen(neu, herkunft) : neu.join("\n\n").trim();
}
