/*
 * Gerade genug DOM, um den Weg Markdown -> HTML -> Markdown ohne Browser zu
 * pruefen: liest das HTML, das `alsHtml` schreibt, und kennt nur, was
 * `nachMarkdown` davon abfragt.
 */

export class Knoten {
  static readonly TEXT_NODE = 3;
  nodeType = 1;
  childNodes: Knoten[] = [];
  eltern: Element | null = null;
  constructor(readonly text = "") {}
  get textContent(): string { return this.nodeType === 3 ? this.text : this.childNodes.map((k) => k.textContent).join(""); }
  get nextSibling(): Knoten | null {
    const n = this.eltern?.childNodes ?? [];
    return n[n.indexOf(this) + 1] ?? null;
  }
}

export class Element extends Knoten {
  constructor(readonly tagName: string, readonly merkmale: Record<string, string> = {}) { super(); }
  get children(): Element[] { return this.childNodes.filter((k): k is Element => k instanceof Element); }
  hasAttribute = (n: string) => n in this.merkmale;
  getAttribute = (n: string) => this.merkmale[n] ?? null;
  get dataset(): Record<string, string> {
    return Object.fromEntries(Object.entries(this.merkmale).filter(([n]) => n.startsWith("data-")).map(([n, w]) => [n.slice(5), w]));
  }
  dazu(k: Knoten): void { k.eltern = this; this.childNodes.push(k); }
}

const OHNE_ENDE = new Set(["BR", "HR", "INPUT"]);
const entmaskiere = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&nbsp;/g, "\u00a0").replace(/&amp;/g, "&");

export function lies(html: string): HTMLElement {
  const wurzel = new Element("DIV");
  let hier = wurzel;
  for (const [, zu, tag, rest, text] of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/gi)) {
    if (text !== undefined) {
      // Wie im Browser: ein Umbruch direkt hinter <pre> zaehlt nicht.
      const t = hier.tagName === "PRE" && hier.childNodes.length === 0 ? text.replace(/^\n/, "") : text;
      if (t) { const k = new Knoten(entmaskiere(t)); k.nodeType = 3; hier.dazu(k); }
    } else if (zu) {
      if (hier.tagName !== tag.toUpperCase()) throw new Error(`</${tag}> schliesst <${hier.tagName}>`);
      hier = hier.eltern!;
    } else {
      const merkmale = Object.fromEntries([...rest.matchAll(/([a-z-]+)(?:="([^"]*)")?/g)].map((m) => [m[1], entmaskiere(m[2] ?? "")]));
      const neu = new Element(tag.toUpperCase(), merkmale);
      hier.dazu(neu);
      if (!OHNE_ENDE.has(neu.tagName)) hier = neu;
    }
  }
  if (hier !== wurzel) throw new Error(`<${hier.tagName}> bleibt offen`);
  return wurzel as unknown as HTMLElement;
}

Object.assign(globalThis, { Node: Knoten, HTMLElement: Element });
