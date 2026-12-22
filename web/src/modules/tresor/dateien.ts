import { fehlerText, NichtAngemeldet, sitzungIstZuEnde } from "../../core/api";

/**
 * Dateien gehen als rohe Bytes ueber die Leitung und damit an `api()` vorbei.
 *
 * Was dort um jede Anfrage herum geschieht, muss hier genauso gelten: Ist die
 * Sitzung zu Ende, faellt die Tuer zu, und eine Ablehnung kommt mit dem Satz,
 * den der Server dazu sagt.
 */
export async function dateiAnfrage(pfad: string, ersatz: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(`/api${pfad}`, init);
  if (res.status === 401) {
    sitzungIstZuEnde();
    throw new NichtAngemeldet();
  }
  if (!res.ok) throw new Error(await fehlerText(res, ersatz));
  return res;
}
