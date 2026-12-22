import type { ImportAuftrag, ImportZeile } from "./api";

/*
 * Was in der Import-Vorschau vorbelegt ist und was davon beim Server ankommt.
 * Ohne React, damit es sich pruefen laesst: Hier entscheidet sich, ob eine
 * Zahlung doppelt im Haushaltsbuch steht oder gar nicht.
 */

export type Zeile = ImportZeile & {
  /** Als neue Buchung übernehmen. */
  an: boolean;
  /** Zum 1. des Folgemonats statt am Buchungstag der Bank. */
  folge: boolean;
  /** Diese Zahlung ist die vorgeschlagene wiederkehrende Einnahme. */
  alsEinnahme: boolean;
};

/** Ab diesem Tag im Monat darf eine Zahlung in den Folgemonat geschoben werden.
 *  Muss zu FRUEH_AB_TAG in kontoabgleich.ts passen. */
export const FRUEH_AB_TAG = 24;

export function ersterDanach(iso: string): string {
  const [j, m] = iso.split("-").map(Number);
  return m === 12 ? `${j + 1}-01-01` : `${j}-${String(m + 1).padStart(2, "0")}-01`;
}

/**
 * Vorbelegt ist, was wirklich neu ist. Was schon erfasst scheint, bleibt aus,
 * denn doppelt gebucht ist schlimmer als vergessen.
 *
 * Ist die Ähnlichkeit nur vage, kommt es auf die Richtung an. Ein Eingang, der
 * fast so hoch ist wie das schon gebuchte Gehalt, ist meistens das Gehalt: Er
 * bleibt aus. Zwei Ausgaben über denselben Betrag gibt es dagegen ständig: Sie
 * werden gebucht. Der Verdacht steht in beiden Fällen daneben.
 */
const vorgabe = (z: ImportZeile) => ({
  an: z.status === "neu" || (z.status === "erfasst" && !z.treffer?.sicher && z.art === "ausgang"),
  folge: !!z.buchen_am,
  alsEinnahme: !!z.einnahme?.sicher,
});

/**
 * Eine Zeile der Vorschau mit ihrer Vorgabe. `bisher` ist dieselbe Zeile vor
 * einem Wechsel von Zeitraum oder Konto: Davon bleibt nur, was von Hand geändert
 * wurde. Sonst bliebe ein Haken stehen, den die neue Einordnung nie gesetzt hätte.
 */
export function vorbelegt(z: ImportZeile, bisher?: Zeile): Zeile {
  const neu: Zeile = { ...z, ...vorgabe(z) };
  if (!bisher || bisher.status !== z.status || bisher.treffer?.id !== z.treffer?.id) return neu;
  const alt = vorgabe(bisher);
  const gleicheEinnahme = bisher.einnahme?.id === z.einnahme?.id && bisher.einnahme?.periode === z.einnahme?.periode;
  return {
    ...neu,
    an: bisher.an !== alt.an ? bisher.an : neu.an,
    folge: bisher.folge !== alt.folge ? bisher.folge : neu.folge,
    alsEinnahme: gleicheEinnahme && bisher.alsEinnahme !== alt.alsEinnahme ? bisher.alsEinnahme : neu.alsEinnahme,
    empfaenger: bisher.empfaenger,
    kategorie: bisher.kategorie ?? neu.kategorie,
  };
}

/** Der tatsächliche Betrag, wenn die Bank anders gebucht hat als die Regel erwartet. */
export const korrektur = (z: ImportZeile): number | null =>
  z.treffer?.sicher && Math.round(z.treffer.betrag * 100) !== Math.round(z.betrag * 100) ? z.betrag : null;

export function alsAuftrag(zeilen: Zeile[], konto: string, loeschen: number[] = []): ImportAuftrag {
  const regel = (z: Zeile) => ({
    einnahme: z.einnahme && z.alsEinnahme ? { id: z.einnahme.id, periode: z.einnahme.periode } : null,
    ohne_regel: !!z.einnahme && !z.alsEinnahme,
  });
  return {
    konto: konto || null,
    zeilen: zeilen.filter((z) => z.an).map((z) => ({
      ref: z.ref, datum: z.datum, art: z.art, betrag: z.betrag,
      empfaenger: z.empfaenger, notiz: z.notiz, kategorie: z.kategorie,
      buchen_am: z.folge ? ersterDanach(z.datum) : null,
      trotzdem: z.status === "importiert",
      ...regel(z),
    })),
    // Abgewählte Treffer gelten als „hab ich schon“: Die Buchung merkt sich die
    // Auszugszeile und taucht beim nächsten Import nicht wieder auf.
    zuordnen: zeilen.filter((z) => !z.an && z.status === "erfasst" && z.treffer?.sicher).map((z) => ({
      buchung_id: z.treffer!.id, ref: z.ref, bank_datum: z.datum, betrag: korrektur(z) ?? undefined, ...regel(z),
    })),
    loeschen,
  };
}
