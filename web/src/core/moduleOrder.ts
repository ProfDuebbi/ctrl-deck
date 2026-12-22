import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, NichtAngemeldet } from "./api";
import { Sammler } from "./sammler";
import { useVerbindung } from "./verbindung";

/**
 * Selbst gewaehlte Reihenfolge der Module.
 *
 * Sie liegt im Backend (settings-Tabelle), nicht im localStorage: Sie gehoert
 * zum Dashboard, nicht zum Browser — nach einem Profilwechsel oder auf einem
 * zweiten Fenster soll dieselbe Anordnung stehen.
 *
 * Eine leere Liste bedeutet „wie im Code deklariert". Deshalb ist
 * Zuruecksetzen einfach das Speichern einer leeren Liste.
 */

/**
 * Sortiert nach gespeicherter Reihenfolge. Module, die noch nicht darin
 * vorkommen (weil sie spaeter dazugebaut wurden), haengen hinten an, statt zu
 * verschwinden — sonst waere ein neues Modul nach dem ersten Umsortieren
 * unsichtbar.
 */
export function sortiereModule<T extends { id: string }>(module: T[], reihenfolge: string[]): T[] {
  if (reihenfolge.length === 0) return module;
  const rang = new Map(reihenfolge.map((id, i) => [id, i]));
  return module
    .map((m, i) => ({ m, r: rang.get(m.id) ?? reihenfolge.length + i }))
    .sort((a, b) => a.r - b.r)
    .map((x) => x.m);
}

/** Verschiebt `was` an die Stelle von `wohin`. Gibt bei Nicht-Aenderung dieselbe Liste zurueck. */
export function verschiebe(ids: string[], was: string, wohin: string): string[] {
  const von = ids.indexOf(was);
  const nach = ids.indexOf(wohin);
  if (von < 0 || nach < 0 || von === nach) return ids;
  const neu = [...ids];
  neu.splice(von, 1);
  neu.splice(nach, 0, was);
  return neu;
}

/** Blendet ein Modul ein, wenn es ausgeblendet ist, und umgekehrt. */
export function umgeschaltet(versteckt: string[], id: string): string[] {
  return versteckt.includes(id) ? versteckt.filter((x) => x !== id) : [...versteckt, id];
}

/**
 * Eine Liste von Modul-Kennungen in den Einstellungen des Servers.
 *
 * Geaendert wird erst, wenn die gespeicherte Liste wirklich gelesen ist. Sonst
 * laege nach einem verpatzten Abruf eine leere Liste zugrunde, und ein Klick
 * auf „ausblenden" holte alle anderen ausgeblendeten Module zurueck.
 */
function useListe(pfad: string, feld: string) {
  const [liste, setListe] = useState<string[]>([]);
  const { rueckkehr } = useVerbindung();
  const geladen = useRef(false);
  const [sammler] = useState(() => new Sammler<{ ids: string[] }>(
    { ids: [] },
    async ({ ids }) => {
      const neu = await api<Record<string, string[]>>(pfad, { method: "PUT", body: JSON.stringify({ [feld]: ids }) });
      return { ids: neu[feld] };
    },
    (stand) => setListe(stand.ids),
    0
  ));

  useEffect(() => {
    if (geladen.current) return;
    api<Record<string, string[]>>(pfad)
      .then((r) => { geladen.current = true; sammler.vomServer({ ids: r[feld] }); })
      .catch(() => { /* bis dahin gilt die Vorgabe; nach einem Ausfall folgt der naechste Versuch */ });
  }, [pfad, feld, sammler, rueckkehr]);

  /** Sofort anzeigen, im Hintergrund sichern — das Ziehen soll nicht ruckeln. */
  const aendern = useCallback(async (neu: (bisher: string[]) => string[]) => {
    if (!geladen.current)
      throw new Error("Deine Anordnung ist noch nicht geladen. Bitte versuch es gleich noch einmal.");
    await sammler.aendern({ ids: neu(sammler.stand.ids) });
  }, [sammler]);

  return { liste, aendern };
}

export function useModuleOrder<T extends { id: string }>(alle: T[]) {
  const { liste: reihenfolge, aendern: ordnen } = useListe("/module-order", "order");
  const { liste: versteckt, aendern: verstecken } = useListe("/module-hidden", "hidden");
  const [fehler, setFehler] = useState<string | null>(null);

  const versuchen = useCallback((arbeit: Promise<void>) => {
    arbeit
      .then(() => setFehler(null))
      .catch((e) => { if (!(e instanceof NichtAngemeldet)) setFehler(`Nicht gespeichert: ${e.message}`); });
  }, []);

  const speichern = useCallback((ids: string[]) => versuchen(ordnen(() => ids)), [versuchen, ordnen]);

  /** Ein Modul ein- oder ausblenden. Daten bleiben, nur die Anzeige aendert sich. */
  const umschalten = useCallback(
    (id: string) => versuchen(verstecken((bisher) => umgeschaltet(bisher, id))),
    [versuchen, verstecken]
  );

  const alleSortiert = useMemo(() => sortiereModule(alle, reihenfolge), [alle, reihenfolge]);
  // `module` ist das, was Kachelwand und Seitenleiste zeigen. `alleSortiert`
  // braucht der Verwaltungsdialog — dort muessen auch die ausgeblendeten
  // stehen, sonst kaeme man nie wieder an sie heran.
  const module = useMemo(
    () => alleSortiert.filter((m) => !versteckt.includes(m.id)),
    [alleSortiert, versteckt]
  );

  return {
    module,
    alleSortiert,
    versteckt,
    umschalten,
    speichern,
    zuruecksetzen: useCallback(() => speichern([]), [speichern]),
    angepasst: reihenfolge.length > 0,
    /** Warum die letzte Aenderung nicht gespeichert ist. */
    fehler,
    fehlerGelesen: useCallback(() => setFehler(null), []),
  };
}
