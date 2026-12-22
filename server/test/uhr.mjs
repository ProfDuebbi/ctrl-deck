// Stellt die Uhr des Testservers: FAKE_UHR="2026-12-23T00:30:00" (Ortszeit).
// Danach laeuft sie normal weiter.
if (process.env.FAKE_UHR) {
  const Echt = Date;
  const versatz = new Echt(process.env.FAKE_UHR).getTime() - Echt.now();
  globalThis.Date = class extends Echt {
    constructor(...w) { if (w.length) super(...w); else super(Echt.now() + versatz); }
    static now() { return Echt.now() + versatz; }
  };
}
