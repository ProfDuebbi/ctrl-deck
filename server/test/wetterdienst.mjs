// Ersetzt im Testserver den Wetterdienst. Kein Test fragt einen echten Dienst.
// Welche Antwort kommt, entscheidet der gesuchte Name bzw. der Breitengrad.
// Die Zeitgrenze laeuft hundertmal so schnell, damit der Test nicht acht
// Sekunden wartet.
const zeitgrenze = AbortSignal.timeout.bind(AbortSignal);
AbortSignal.timeout = (ms) => zeitgrenze(ms / 100);

globalThis.fetch = (adresse, opt = {}) => {
  const p = new URL(adresse).searchParams;
  const fall = p.get("name") ?? p.get("latitude");
  if (fall === "Stille" || fall === "1")
    return new Promise((_, nein) => opt.signal?.addEventListener("abort", () => nein(opt.signal.reason)));
  if (fall === "Fehler" || fall === "2") return Promise.resolve(new Response("{}", { status: 500 }));
  if (fall === "Unsinn") return Promise.resolve(new Response("<html>", { status: 200 }));
  return Promise.resolve(Response.json({ results: [{ name: "Berlin", country_code: "DE", latitude: 52.5, longitude: 13.4 }] }));
};
