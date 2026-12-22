import fs from "node:fs";

/*
 * Kleine Helfer rund um Dateien, die an ihrem Platz bleiben muessen: Sicherung,
 * Spiegelung und Zurueckspielen brauchen alle dasselbe.
 */

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = (fehler: unknown) => (fehler as NodeJS.ErrnoException | null)?.code ?? "";

/**
 * Unter Windows haelt ein Virenscanner oder die Dateivorschau eine Datei gern
 * fuer einen Augenblick fest. Dann hilft Warten; bei allem anderen nicht.
 */
async function mitGeduld(tu: () => void): Promise<void> {
  for (let versuch = 0; ; versuch++) {
    try {
      return tu();
    } catch (fehler) {
      if (versuch >= 5 || !["EBUSY", "EPERM", "EACCES", "ENOTEMPTY"].includes(code(fehler))) throw fehler;
      await pause(100);
    }
  }
}

export const verschiebe = (von: string, nach: string) => mitGeduld(() => fs.renameSync(von, nach));

/** Loescht Datei oder Ordner. Was nicht da ist, ist kein Fehler. */
export const entferne = (pfad: string) => mitGeduld(() => fs.rmSync(pfad, { recursive: true, force: true }));

/** Erst zurueckkehren, wenn die Datei wirklich auf der Platte steht. */
export function aufDiePlatte(datei: string): void {
  const griff = fs.openSync(datei, "r+");
  try { fs.fsyncSync(griff); } finally { fs.closeSync(griff); }
}

/** Warum es nicht ging, als Satz fuer Menschen. Pfade und Interna bleiben im Protokoll. */
export function grund(fehler: unknown): string {
  switch (code(fehler)) {
    case "ENOSPC": return "Auf dem Laufwerk ist kein Platz mehr.";
    case "EACCES":
    case "EROFS": return "Dort darf CTRL·DECK nicht schreiben.";
    case "EPERM":
    case "EBUSY": return "Eine Datei ist gesperrt oder in einem anderen Programm geöffnet.";
    case "ENOENT": return "Eine Datei oder ein Ordner fehlt.";
    case "ENOTDIR":
    case "EEXIST": return "Unter diesem Namen liegt eine Datei, kein Ordner.";
    case "EIO":
    case "ENXIO":
    case "ENODEV": return "Das Laufwerk antwortet nicht mehr.";
    default: return "Der genaue Grund steht im Fenster des Servers.";
  }
}
