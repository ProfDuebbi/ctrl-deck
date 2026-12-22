# Änderungen

Was sich in CTRL·DECK geändert hat, neueste Fassung zuerst.

Diese Datei ist die einzige Quelle: Das Programm liest sie beim Aufruf von
„Was ist neu" ein und zeigt sie an. Der Aufbau ist deshalb verbindlich —
`## Version — TT.MM.JJJJ`, darunter `### Neu` / `### Geändert` / `### Behoben`
und darunter Punkte mit `-`. Wer eine Zeile ergänzt, ändert damit zugleich das,
was in der Oberfläche steht.

## 0.4.2 — 22.12.2026

### Neu
- **Kontoauszug-Import für einen Zeitraum.** Nach dem Einlesen lässt sich
  wählen, welcher Teil der Datei zählt: frei per **von/bis** oder mit einem
  Klick auf einen Monat. Die übrigen Zeilen helfen trotzdem beim Abgleich.
- **Monatswechsel.** Zahlungen, die die Bank am 24.–31. bucht, die aber zum
  1. des nächsten Monats gehören (Einnahme oder Fixkost zum 1., oder ein
  Empfänger, der sonst immer am Monatsanfang steht), werden zum 1. des
  Folgemonats vorgeschlagen. Der Buchungstag der Bank bleibt gespeichert.
  Handbuchungen am 1. finden ihre Bankzeile auch dann, wenn die bis zu zehn
  Tage vorher abging. Wer den November wählt, sieht das Geld vom 30.10. mit.
- **Nur im Haushaltsbuch.** Mit gewähltem Konto zeigt der Import, welche
  Buchungen im Zeitraum auf dem Auszug fehlen, etwa Doppeleinträge oder
  Tippfehler. Gelöscht wird davon nur, was man ausdrücklich anhakt.
- **Revolut-Export** wird gelesen: Abschlussdatum statt Startdatum, Gebühr
  eingerechnet. Vorgemerkte, abgelehnte und rückgängig gemachte Umsätze
  zählen nicht mit, das gilt auch für die „Info“-Spalte der Sparkasse.
- **Fahrzeug-Einträge bearbeiten.** Tankfüllungen, Werkstatt und Kosten
  lassen sich nachträglich ändern, statt sie zu löschen und neu einzutragen.

### Geändert
- **Sicherungen** entstehen vor dem Start der Module und nach Ortszeit.
  Bringt ein Update einen Umbau der Datenbank mit, wird vorher immer frisch
  gesichert. Auf dem zweiten Laufwerk bleiben die sieben neuesten.
- **Pausierte Einnahmen** laufen ab dem laufenden Monat weiter. Die Monate
  der Pause werden nicht nachgebucht, und Bearbeiten hebt eine Pause nicht
  mehr auf.
- **Beträge und Zahlen** werden überall gleich gelesen: „1.250“ ist
  eintausendzweihundertfünfzig. Was sich nicht lesen lässt, wird gemeldet
  statt geraten. Unmögliche Tage und zweistellige Jahre werden abgelehnt.

### Behoben
- **Kontoauszug:** Wiederkehrende Einnahmen und gebuchte Fixkosten werden
  erkannt und nicht mehr doppelt gebucht. Die Zuordnung steht in der
  Vorschau und lässt sich abwählen. Sieht ein Eingang nur ungefähr so aus wie
  ein schon gebuchter, bleibt er zunächst ohne Haken.
- **Kontoauszug:** Gleiche Umsätze auf zwei Konten gelten nicht mehr als
  derselbe. „Schon importiert“ lässt sich trotzdem von Hand übernehmen.
- **Kontoauszug:** Beträge in fremder Währung wurden als Euro gebucht. Jetzt
  werden sie nur gezählt und genannt.
- **Kontoauszug:** Dateien der ING, Soll- und Haben-Spalten und einzelne
  Anführungszeichen im Text werden richtig gelesen. Eine Datei darf bis zu
  4 MB groß sein.
- **Kontoauszug:** Einkäufe am Monatsende rutschen nicht mehr in den
  Folgemonat.
- Ein zweiter Import derselben Umsätze aus einer **anders aufgebauten
  Datei** legte sie doppelt an. Jetzt erkennt der Import sie an Buchungstag,
  Betrag und Richtung wieder.
- **Haushalt:** „Bleibt übrig“ zählt nur Einnahmen, die gerade laufen.
  Jahresbericht und Jahresvergleich nennen dieselben Summen. Buchungen mit
  unmöglichem Datum stehen unter „Datum prüfen“.
- **Haushalt:** Ein Doppelklick bucht nicht mehr zweimal, und wenn das
  Speichern scheitert, steht es da.
- **Kündigungsfristen, Hauptuntersuchung und Versicherung** verschwinden
  nicht mehr aus den Terminen, sobald sie verstrichen sind.
- **Lärmprotokoll:** Zeiten über Mitternacht werden richtig berechnet, auch
  bei alten Einträgen, in der Statistik und im Bericht.
- **Stechuhr:** Eine geänderte Notiz lässt die Dauer stehen, und eine von
  Hand eingetippte Dauer gilt.
- **Aufgaben:** Monatliches zum 31. bleibt am Monatsende, lange Überfälliges
  springt auf den nächsten offenen Termin, und ein Doppelklick hakt nicht
  zweimal ab.
- **Zähler:** Ein Zählertausch wird erkannt, statt den Verbrauch zu
  verfälschen.
- **Fahrzeug:** Der Verbrauch stimmt auch, wenn ein Kilometerstand fehlt oder
  vertippt ist.
- **GTA VI:** Nach dem Erscheinen zählt der Countdown die Tage seitdem.
- **Sicherungen:** Auf dem zweiten Laufwerk blieben alte Stände stehen, und
  neue wurden weggeräumt. Jetzt ist es umgekehrt. Scheitert eine Sicherung,
  steht der Grund im Fenster.
- **Zurückspielen:** Eine beschädigte Sicherung legt CTRL·DECK nicht mehr
  lahm. Dein Anmeldepasswort bleibt beim Zurückspielen gültig; im Tresor gilt
  das Master-Passwort von damals. Auch eine ältere Sicherung läuft sofort,
  ohne Neustart.
- **Termine:** Abgelaufene Ausweise und Dokumente bleiben sichtbar.
- **Dokumente:** Bricht das Ver- oder Entschlüsseln ab, bleiben alle Dateien
  lesbar, und erneutes Speichern holt den Rest nach. Die Vorschau führt keine
  Skripte aus. Bearbeiten geht auch mit der Tastatur.
- **Notizen:** Angefangener Text bleibt beim Wechsel in ein anderes Modul,
  beim Sperren des Tresors und nach einer neuen Anmeldung erhalten. Vor dem
  Neuladen fragt CTRL·DECK nach.
- **Notizen:** Öffnen und Bearbeiten verändert Codeblöcke, Listennummern und
  Unterstriche nicht mehr. Wurde eine Notiz in einem anderen Fenster geändert,
  kommt vor dem Speichern eine Rückfrage.
- **Tresor:** Er schließt sich am Ende der Sitzung und verlässlich nach
  15 Minuten ohne Bedienung. Ein falscher Wiederherstellungsschlüssel wird
  auch bei leerem Tresor abgewiesen. Vor dem Zurücksetzen steht da, wie viele
  Notizen und Dokumente unlesbar würden.
- **Oberfläche:** Klicks kurz nach einem Seitenwechsel gehen nicht mehr
  verloren.
- **Oberfläche:** Ist der Server nicht erreichbar, steht das deutlich da, und
  CTRL·DECK verbindet sich von selbst wieder. Vorher wirkten Listen leer.
- **Oberfläche:** Ein Fehler in einem Modul legt nicht mehr alles lahm, und
  ein gescheitertes Speichern wird überall gemeldet.
- **Telefon:** Die Seiten rollen in beiden Aussehen nicht mehr seitlich, und
  alle Knöpfe sind erreichbar.
- **Suche und Rückfragen:** Escape schließt immer nur das oberste Fenster.
  Treffer in ausgeblendeten Modulen lassen sich öffnen.
- **Verläufe:** Mehrere Ablesungen in einem Monat stehen nur einmal an der
  Achse, und verglichen wird mit dem Vormonat.
- **Wetter:** Es aktualisiert sich alle 15 Minuten von selbst.
- **Sicherheit:** Andere Programme und Webseiten können CTRL·DECK auf
  demselben Rechner nicht mehr mitlesen oder fernsteuern, und eine fremde
  Seite kann dich nicht mehr aussperren. Gelöschtes bleibt nicht als Rest in
  der Datenbankdatei.
- **Anmeldung:** Nach `npm run passwort-neu` kommst du sofort wieder hinein.
- **Serverbetrieb:** Ein erneuertes Zertifikat gilt ohne Neustart,
  `TRUST_PROXY=true` wird verstanden, und die Anleitung fürs Handy im WLAN
  stimmt.

## 0.4.1 — 30.10.2026

### Neu
- **Übertrag aus dem Vormonat.** Was am Monatsende übrig ist, steht im
  Buchungsblatt des nächsten Monats als **Übertrag** vor den Einnahmen und
  zählt in den Monatsstand mit, auch auf der Übersichtskachel. Er wird
  gerechnet, nicht gebucht: Der Jahresbericht zählt dasselbe Geld deshalb
  nicht zweimal als Einnahme. Ein Klick auf den Übertrag legt fest, ab
  welchem Monat gerechnet wird, damit grob nachgetragene Altmonate den Stand
  nicht verfälschen.
- **Fixkosten jetzt buchen.** Jede aktive Fixkost hat einen Knopf
  **Buchen**. Er legt die Abbuchung mit einem Klick als Ausgabe an, auch vor
  dem Fälligkeitstag. Betrag und Datum lassen sich vorher anpassen, weil die
  echte Abbuchung nicht immer dem Listenpreis entspricht. Was diesen Monat
  schon gebucht ist, zeigt die Liste mit Haken und Datum. Von selbst bucht
  sich weiterhin nichts.
- **Kontoauszug importieren.** Im Buchungsblatt lässt sich der CSV-Export
  aus dem Onlinebanking einlesen (Commerzbank, Sparkasse, ING, DKB, PayPal
  und andere). Die Spalten werden über ihre Namen erkannt. Vor dem
  Übernehmen steht jede Zeile in einer Vorschau. Was es schon gibt, wird
  erkannt: Zeilen aus einem früheren Import sind gesperrt. Was vermutlich
  schon von Hand erfasst wurde (gleicher Betrag, höchstens fünf Tage
  auseinander), ist abgewählt und wird der vorhandenen Buchung zugeordnet.
  Die Kategorie wird aus früheren Buchungen beim selben Empfänger
  vorgeschlagen.
- **Konto wechseln.** Bei einem Bankwechsel stellt **Fixkosten → Von
  welchem Konto → Konto wechseln** alle Fixkosten und wiederkehrenden
  Einnahmen mit einem Schritt vom alten auf das neue Konto um. Vorher steht
  da, wie viele betroffen sind. Bisherige Buchungen bleiben beim alten
  Konto, denn darüber sind sie damals gelaufen.

### Geändert
- **Konto und Kategorie frei eintragen.** Statt einer festen Auswahl sind
  es jetzt Eingabefelder mit Vorschlagsliste: Wer bei einer Bank ist, die
  nicht vorkommt, oder das Konto wechselt, tippt sie einfach ein. Die
  Vorschläge stehen nach dem Alphabet und kommen aus Buchungen, Fixkosten
  und Einnahmen. Ein vorhandener Wert in anderer Schreibung wird an den
  vorhandenen angeglichen, damit dasselbe Konto nicht zweimal auftaucht.

### Behoben
- **Wiederkehrende Einnahmen buchen sich nicht mehr doppelt**, wenn sie im
  Monat schon von Hand gebucht wurden. Eine Buchung mit dem Namen der
  Einnahme als Empfänger und einem Betrag höchstens 10 % daneben gilt als
  die Buchung des Monats und bekommt das Zeichen für wiederkehrend.

## 0.4.0 — 03.10.2026

### Neu
- **Ein zweites Aussehen: „Nexus".** Die Oberfläche kann jetzt zwei Häute
  tragen. Die **Instrumententafel** bleibt die Vorgabe und ändert sich um
  kein Pixel: flache Flächen, Haarlinien, Farbe nur da, wo sie etwas
  bedeutet. Daneben steht **Nexus** — gestapelte Flächen, runde Ecken, eine
  Kopfzeile mit Marke, Suche und Profil, eine Icon-Schiene statt der
  Seitenleiste und Licht im Hintergrund. Umgeschaltet wird unter
  **Einstellungen → Aussehen**; die Wahl gilt für den Browser, in dem du
  gerade sitzt, nicht für das Dashboard. Alle Module ziehen ohne eigenes
  Zutun mit.
- **Nexus baut die Seiten neu auf, statt sie nur umzufärben.** Den Anfang
  machen die Übersicht und die Aufgaben: Der Kopf der Startseite hat keinen Rahmen mehr:
  Das Kopfbild ist der Hintergrund, randlos von der Schiene bis zum Rand, und
  läuft nach unten weich in die Seite aus. Die Begrüßung steht groß darauf,
  die Uhr frei daneben, das Wetter als Glasleiste. Ohne Bild leuchtet dort
  die Akzentfarbe. Die Modulkarten sind Kacheln wie im Nexus-Kit: jedes Modul
  hat einen eigenen Farbton als Schleier, sein Symbol steht groß und blass
  in der Ecke, und die wichtigste Zahl leuchtet in der Kachelfarbe. Die Aufgaben stehen in einer Liste statt
  in einem Kartenstapel, und das Titelfeld steht groß und für sich allein.
  **Inzwischen sind alle Module umgebaut:** Kennzahlen stehen als eigene
  Kacheln, Termine, Verträge, Fahrzeugfristen und die nächsten Geburtstage
  als durchgehende Listen mit rundem Farbbalken, Reiter als eingelassene
  Leiste, Filter als Pillen. Die Stempeluhr ist eine große Bühne, die grün
  leuchtet, solange sie läuft, und der Tresor empfängt mit einem
  leuchtenden Schloss. Bearbeiten und Löschen erscheinen in Tabellen und
  Listen erst, wenn man bei der Zeile ist.
- **Eine Farbe färbt alles.** In der Haut „Nexus" hängt das ganze Bild an
  einer Akzentfarbe: Knöpfe, der aktive Punkt in der Schiene, der Fokusring
  und der Marken-Verlauf. Fünf Vorschläge stehen bereit, jede andere Farbe
  lässt sich frei wählen — Helligkeit und Sättigung werden dabei so
  nachgezogen, dass heller Text auf einem Knopf lesbar bleibt. **Grün,
  Bernstein und Rot ändern sich nicht mit:** sie bedeuten etwas, und was
  „Fehler" heißt, darf keine Geschmacksfrage werden.
- **Inhaltsbreite einstellbar** — Schmal, Mittel, Breit oder Voll, unter
  **Einstellungen → Aussehen** und in beiden Häuten wirksam. Auf einem sehr
  breiten Schirm blieben links und rechts sonst hunderte Pixel leer,
  ausgerechnet auf einer Kachelwand, deren Zweck es ist, viel auf einmal zu
  zeigen. Vorgabe ist „Voll".
- **Die Stechuhr hat eine Projektübersicht.** Bisher ließen sich Projekte nur
  aus einer fertigen Liste auswählen; wer eines anlegen, umbenennen oder
  abschließen wollte, musste erst ein Fenster öffnen. Jetzt stehen sie offen
  auf der Seite: jedes Projekt mit erfasster Zeit, Zeit dieser Woche, Zahl der
  Einträge und letztem Tag. In jeder Zeile lässt sich direkt **einstempeln**
  (läuft schon etwas, heißt der Knopf „Wechseln" und bucht die laufende Zeit
  weg), oben im Feld ein **neues Projekt eröffnen**, und rechts eines
  **beenden**. Beendete Projekte liegen zugeklappt darunter und lassen sich
  jederzeit wieder öffnen.
- **„Beenden" ist nicht „Löschen".** Ein beendetes Projekt verschwindet nur
  aus der Stempelauswahl. Seine Einträge behalten Name und Farbe, zählen
  weiter in jeder Auswertung und tragen dort das Kennzeichen „beendet".
  Läuft die Uhr noch auf dem Projekt, wird sie vorher ausgestempelt, damit die
  Minuten gebucht werden statt ins Leere zu laufen. Nur das **Löschen** löst
  die Zuordnung — es sagt jetzt vorher, wie viele Stunden das betrifft, und
  verweist auf „Beenden".

### Behoben
- **Zwei Menüpunkte gleichzeitig als aktuelle Seite markiert.** Stand man in
  „Was ist neu", zeigte die Seitenleiste zusätzlich „Übersicht" als aktiv an.
- **„Was ist neu" meldet zuverlässig.** Bis jetzt merkte sich das Programm die
  zuletzt gelesene Fassung an ihrem **Namen** — und eine Fassung heißt erst
  „Unveröffentlicht" und trägt beim Release plötzlich eine Nummer. Wer sie
  vorher gelesen hatte, dessen Merkzeichen zeigte danach ins Leere, und
  ausgerechnet die erste Meldung nach einer Veröffentlichung fiel stillschweigend
  aus. Gemerkt wird jetzt zusätzlich, **wie viele** Fassungen es damals gab; das
  übersteht jedes Umbenennen. Bestehende Installationen tragen das beim ersten
  Aufruf von selbst nach.

## 0.3.1 — 28.08.2026

### Neu
- **Modul GTA VI** — ein Countdown bis zum 19. November 2026, sekundengenau,
  mit Fortschritt seit dem ersten Trailer und Marken auf dem Weg („noch ein
  halbes Jahr", „zum letzten Mal dreistellig", „der letzte Monat"). Ist der
  Tag da, treten die Ziffern ab und es steht nur noch „Es ist so weit."
  Das Modul speichert nichts und fragt nichts ab — es rechnet mit der Uhr
  dieses Rechners. **Es ist zugleich die einzige bewusste Ausnahme vom
  Hausstil:** Sonnenuntergang, Neon und Leuchtschrift, begründet in
  `web/src/modules/gta6/gta6.css`.

## 0.3.0 — 27.08.2026

### Neu
- **Modul Notizen** — freier Text mit einer Werkzeugleiste wie in einem
  Textprogramm, Schlagworten, Wiedervorlage und Papierkorb. Gespeichert wird
  trotzdem schlichtes Markdown. Einzelne Notizen lassen sich mit dem
  Tresor-Schlüssel verschlüsseln.
- **Modul Dokumente** — ein Aktenschrank mit Fächern. Die Datei ist optional:
  Ein Eintrag darf auch nur festhalten, wo das Papier liegt. PDF und Bilder
  lassen sich direkt ansehen, ohne sie vorher auszupacken; Ablaufdaten wandern
  in den Terminfaden, und jedes Dokument kann einzeln verschlüsselt werden.
- **Dateien ablegen** — Dateien lassen sich auf ein Fach ziehen oder über einen
  Knopf auswählen; für jede entsteht ein Eintrag, der gleich im richtigen Fach
  liegt.
- **Außenstände mit Verlauf** — zu einem bestehenden Eintrag lassen sich neue
  Schulden hinzufügen. Geliehenes und Zurückgezahltes stehen in einer
  gemeinsamen Zeitleiste, jede Zeile ist einzeln bearbeitbar, und die Summe
  ergibt sich daraus, statt frei eingetippt zu werden.
- **Was ist neu** — dieser Bereich.

### Geändert
- Sicherungen legen die verschlüsselten Anhänge nach Bestand getrennt ab
  (`tresor/`, `dokumente/`). Ältere Sicherungen bleiben einspielbar.
- Das kleine Schloss zum Aufschließen gehört jetzt zum Tresor, statt beim
  Modul zu liegen, das es zuerst gebraucht hat.

### Behoben
- Zwei Scrollbalken am rechten Rand, sobald die Modulwand über eine
  Bildschirmhöhe hinauswuchs.
- Die Suchfelder in Notizen und Dokumenten sahen anders aus als alle anderen
  Eingabefelder.
- Ein Dokument, das nachträglich auf „verschlüsselt" gestellt wurde, ließ seine
  bereits angehängten Dateien im Klartext liegen.
- Dateinamen mit Umlauten ließen sich nicht hochladen.

## 0.2.0 — 17.08.2026

### Neu
- Eine eigene Datenbank lässt sich anschließen (`DB_URL`). Ohne diese
  Einstellung bleibt alles wie bisher bei der lokalen Datei.

## 0.1.0 — 06.08.2026

### Neu
- Erste Fassung mit Übersicht, Terminfaden, Lärmprotokoll, Stechuhr,
  Zählerständen, Aufgaben, Haushalt, Geburtstagen, Fahrzeug und Tresor.
- Profil als Jahresrückblick und eine zweite Übersicht mit Diagrammen.
- Profil, Einstellungen und ein einstellbarer Kopfbereich.
