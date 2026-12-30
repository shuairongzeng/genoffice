# Der Startbildschirm: wo Ihre Dateien liegen

Die Startseite ist GenOffices Startseite: der Desktop mit Ihren Symbolen und das Dock am unteren Fensterrand, Dateilisten und Schnellerstellungskarten in der Mitte.

![Der Startbildschirm](img/home-screen.png)

## Das Dock

Das Dock am unteren Fensterrand ist der Starter im macOS-Stil: Symbole vergrößern sich unter dem Zeiger, ein Punkt markiert die aktuelle Ansicht, und Sie können Symbole innerhalb ihrer Gruppe per Ziehen neu anordnen oder per Rechtsklick ihr Menü öffnen. Einstellungen → Dock schaltet die Vergrößerung aus, ändert Symbolgröße und -stärke oder blendet das Dock aus, bis Sie an den unteren Rand fahren.

- **Desktop, Zuletzt verwendet, Favoriten**: Wechseln Sie zwischen den Oberflächen. Ein Doppelklick öffnet eine Datei überall.
- **Genspark Projects** (nach der Anmeldung an Ihrem Genspark-Konto): zeigt die im Web mit Genspark AI erstellten Projekte an; klicken Sie auf eines, um die Bearbeitung im Browser fortzusetzen. Suche, Sortierung nach Zeit, Aktualisierung und Nachladen werden unterstützt.
- **Einstellungen, Vorlagen, Plugins**: die Starter für Einstellungsfenster, Vorlagengalerie und Plugin-Bereich.
- **Ask AI**: öffnet das Wissensbasis-Panel — stellen Sie Fragen und erhalten Sie Antworten mit Quellen aus Ihren markierten Dateien (siehe unten).

Der Desktop selbst trägt Ihre Symbole: App-Kacheln, zuletzt geöffnete Dateien, Ordner-Wurzeln und die Schnellaufgaben-Karte (am Griff verschieben; die Position bleibt erhalten). Klicken Sie mit der rechten Maustaste auf den leeren Desktop für **Neu**, Sortier- und Ansichtsoptionen, Aktualisieren, **Ordner zum Desktop hinzufügen…**, Hintergrundbild und Eigenschaften; ein Rechtsklick auf eine Ordner-Wurzel entfernt sie vom Desktop (der Ordner auf der Festplatte wird nie angetastet). Ordner öffnen sich als eigene Ansicht — durchsuchen, Unterordner anlegen, umbenennen und verschieben geht von dort. Aus dem Dateimanager hineingezogene Dateien werden als Aliase angeheftet.

Hier gibt es keinen Eintrag für den Papierkorb. Gelöschte Dateien landen im Papierkorb des Systems, und sie wiederherzustellen ist Sache des Betriebssystems.

## Die Dateiliste

Jede Zeile zeigt ein Symbol, den Dateinamen, die Änderungszeit und mehr. Das **⋯-Menü** der Zeile bietet:

- **Öffnen** und **Im Ordner anzeigen**, um die Datei im Dateimanager zu finden.
- **Pfad kopieren**.
- **In Ordner verschieben…**: öffnet eine Ordnerauswahl und verschiebt die Datei tatsächlich; ist am Ziel schon eine Datei gleichen Namens, können Sie überspringen, überschreiben oder umbenennen.
- **Umbenennen**: direkt an Ort und Stelle, die Dateiendung bleibt automatisch erhalten.
- **Zu Favoriten hinzufügen / Aus Favoriten entfernen** — Sterne bleiben über Neustarts hinweg erhalten und wandern mit der Datei mit, wenn Sie sie umbenennen.
- **Duplizieren**: erstellt eine Kopie im selben Ordner.
- **Löschen**: verschiebt die Datei in den Papierkorb des Systems — kein endgültiges Löschen.
- **Aus Liste entfernen**, in der Ansicht „Zuletzt verwendet“, um einen Eintrag zu streichen, ohne die Datei anzufassen.

### Mehrere Dateien auf einmal

Haken Sie das Kontrollkästchen einer Zeile an oder klicken Sie mit ⌘/Strg, um eine Auswahl zusammenzustellen; das Kontrollkästchen in der Kopfzeile wählt alles aus, was gerade aufgeführt ist, und eine Leiste über der Liste meldet (**{n} ausgewählt**), wie viele ausgewählt sind, und bietet **In Ordner verschieben…** sowie **Dateien löschen** für die ganze Auswahl. Sie können eine Mehrfachauswahl auch auf eine Ordnerzeile der Ordneransicht ziehen.

## Suche

Das Suchfeld oben erfasst gleichzeitig zwei Dinge:

- **Dateinamen**: schnelles Filtern nach Namen.
- **Dateinhalte**: GenOffice indexiert Ihre Dateien im Hintergrund (Text in docx/xlsx/pptx/pdf/md/html), sodass die Volltextsuche auch Dateien findet. Umfang und Schalter stehen in den Sucheinstellungen.

## Schnellstart-Karten

Die Karten über den Listen erzeugen in einem Schritt ein neues Dokument. Ein Klick auf eine Karte erzeugt eine Datei dieses Typs und öffnet den passenden Editor — Sie legen sofort los oder lassen die KI einen Entwurf schreiben (jeder Editor hat eine **KI-Schaltfläche** im Menüband und **KI fragen** im Kontextmenü der Auswahl).

Die neue Datei landet in der Ordneransicht, in der Sie sich befinden; außerhalb jedes Ordners geht sie in den Standardordner.

Was die einzelnen Karten tun:

- **AI Docs** (.docx): ein leeres Textdokument im Docs-Editor. Die Datei wird erst beim **ersten Speichern** auf den Datenträger geschrieben; neue Dokumente öffnen mit ausgeklapptem KI-Bereich (abschaltbar unter Einstellungen → „KI-Panel in neuen Dokumenten öffnen“).
- **AI Sheets** (.xlsx): eine leere Tabelle im Sheets-Editor. Bis zum Speichern existiert keine Datei auf dem Datenträger — der Name ist für das erste Speichern reserviert; nach der ersten KI-Generierung kann die Datei außerdem automatisch aus ihrem Inhalt benannt werden.
- **AI Slides** (.pptx): eine leere Präsentation im Slides-Editor.
- **AI Markdown** (.md): ein leeres Markdown-Dokument im Markdown-Editor.
- **AI HTML** (.html): eine leere Webseite im HTML-Editor.
- **AI PDF** (.pdf): anders als die übrigen — es erzeugt **sofort** eine echte leere einseitige PDF im Zielordner und öffnet sie als gewöhnliche Datei (der PDF-Editor arbeitet mit echten Dateien). Praktisch zum Kommentieren, Schwärzen oder Hinzufügen von Text; die Datei kann beim ersten Speichern automatisch aus ihrem Inhalt benannt werden.
- **Lokale Datei öffnen**: eine Systemdateiauswahl für Word (.docx/.doc), Excel (.xlsx/.xlsm/.xls/.csv/.tsv), PowerPoint (.pptx/.ppt), PDF, Markdown (.md/.markdown) und Webseiten (.html/.htm). Mehrfachauswahl ist möglich; jede Datei bekommt ihren eigenen Tab. Textdateien (.txt, .json) lassen sich hier ebenfalls öffnen — sie landen in der Quelltextansicht des Markdown-Editors.

> Tipp: Datei ▸ Neu in der Menüleiste erzeugt dieselben Dokumenttypen (⌘N/Ctrl+N erzeugt standardmäßig ein Textdokument); eine ins Fenster gezogene Datei wird direkt geöffnet.

## Fragen Sie Ihre Wissensbasis

- Markieren Sie zuerst Dateien (jeden Typ, den die App liest); die Kopfzeile des Panels zählt den Bestand, und eine leere Wissensbasis bittet Sie, erst etwas zu markieren.
- Antworten nennen die Herkunftsdateien; ein Klick auf eine Quelle öffnet die Datei in ihrem Editor.
- Erfordert die Anmeldung bei Genspark. Die Unterhaltung lebt nur im Speicher — das Schließen der App beendet sie.
- Die Suche läuft über den lokalen Dateiindex wie die Start-Suche; verschwundene Dateien fallen still aus dem Bestand.
- Gruppen ordnen nur die Markierungsliste — die Wissensbasis umfasst immer alle markierten Dateien.

## Cloud-Projekte (Genspark Projects)

- Für die erste Nutzung ist eine Anmeldung an Ihrem Genspark-Konto nötig (Gerätecode-Verfahren: GenOffice zeigt einen Code, Sie schließen die Anmeldung im Browser ab).
- Die Projektliste wird mit dem Web synchronisiert; „In Browser öffnen“ führt dorthin, um weiterzuarbeiten.
- Ohne Anmeldung ist keine der lokalen Funktionen beeinträchtigt.
