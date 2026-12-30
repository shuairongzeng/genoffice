# Het startscherm: waar je bestanden staan

Start is de beginpagina van GenOffice: het bureaublad met uw pictogrammen en het dock onderaan het venster, bestandslijsten en snelmakenkaarten in het midden.

![Het startscherm](img/home-screen.png)

## Het dock

Het dock langs de onderrand van het venster is de starter in macOS-stijl: pictogrammen vergroten onder de aanwijzer, een stip markeert de actuele weergave en je kunt pictogrammen binnen hun groep verslepen of rechtsklikken voor het menu. Instellingen → Dock zet de vergroting uit, wijzigt de grootte en sterkte van de pictogrammen of verbergt het dock tot je over de onderrand beweegt.

- **Bureaublad, Recent, Favorieten**: schakel tussen de weergaven. Dubbelklik ergens op een bestand om het te openen.
- **Genspark Projects** (na het aanmelden bij je Genspark-account): toont de projecten die je op het web met Genspark AI hebt gemaakt; klik er een aan om in de browser verder te bewerken. Zoeken, sorteren op tijd, vernieuwen en meer laden worden ondersteund.
- **Instellingen, Sjablonen, Plug-ins**: de starters voor het instellingenvenster, de sjablonengalerij en het plug-inpaneel.
- **Ask AI**: opent het kennisbankpaneel — stel vragen en krijg antwoorden met citaten uit uw bestanden met ster (zie beneden).

Het bureaublad zelf toont je pictogrammen: apptegels, recent geopende bestanden, maproots en het sneltaakkaartje (verschuif het aan het handvat; de plek blijft bewaard). Klik met rechts op het lege bureaublad voor **Nieuw**, sorteer- en weergaveopties, vernieuwen, **Map toevoegen aan bureaublad…**, achtergrond en eigenschappen; rechtsklikken op een maproot haalt hem van het bureaublad (de map op schijf wordt nooit aangeraakt). Mappen openen als eigen weergave — bladeren, submappen maken, hernoemen en verplaatsen gebeurt daar. Bestanden die je uit de verkenner sleept, worden als alias vastgezet.

Er is hier geen Prullenbak-item. Verwijderde bestanden belanden in de prullenbak van het systeem, en ze herstellen is zaak van het besturingssysteem.

## De bestandslijst

Elke rij toont een pictogram, de bestandsnaam, de wijzigingstijd en meer. Het **⋯-menu** in de rij biedt:

- **Openen**, en **Tonen in map** om het bestand in je bestandsverkenner te vinden.
- **Pad kopiëren**.
- **Verplaatsen naar map…**: opent een mapkiezer en verplaatst het bestand echt; staat er op de bestemming al een bestand met dezelfde naam, dan kunt u overslaan, overschrijven of hernoemen.
- **Naam wijzigen**: ter plekke hernoemen, de extensie blijft automatisch behouden.
- **Aan favorieten toevoegen / Uit favorieten verwijderen** — favorieten blijven over een herstart heen staan en volgen het bestand als je het hernoemt.
- **Dupliceren**: maakt een kopie in dezelfde map.
- **Verwijderen**: verplaatst het bestand naar de prullenbak van het systeem — dit is geen definitieve verwijdering.
- **Uit lijst verwijderen**, in het bovenste **Recent**-overzicht, om een item te laten verdwijnen zonder het bestand aan te raken.

### Meerdere bestanden tegelijk

Vink het vakje bij een rij aan, of ⌘/ctrl-klik, om een selectie op te bouwen; het vakje in de kop selecteert alles wat er op dit moment staat, en een balk boven de lijst meldt (**{n} geselecteerd**) hoeveel er geselecteerd zijn en biedt **Verplaatsen naar map…** en **Bestanden verwijderen** voor de hele set. Je kunt een meervoudige selectie ook naar een maprij in de mapweergave slepen.

## Zoeken

Het zoekvak bovenaan filtert op twee dingen tegelijk:

- **Bestandsnamen**: snel filteren op naam.
- **Bestandsinhoud**: GenOffice indexeert je bestanden op de achtergrond (de tekst in docx/xlsx/pptx/pdf/md/html), dus zoeken naar hoofdtekst vindt ook bestanden. Het bereik en de schakelaars staan in de zoekinstellingen.

## Snelstartkaarten

De kaarten boven de lijsten maken met één stap een nieuw document. Klikken op een kaart maakt een bestand van dat type en opent de bijbehorende editor — je kunt meteen gaan typen of de AI een eerste opzet laten maken (elke editor heeft een **AI-knop** op het lint en **Vraag AI** in het contextmenu van de selectie).

Het nieuwe bestand komt in de mapweergave waar je je bevindt; buiten een map gaat het naar de standaardmap.

Wat elke kaart doet:

- **AI Docs** (.docx): een leeg tekstdocument in de Docs-editor. Het bestand wordt pas bij de **eerste keer opslaan** naar schijf geschreven; nieuwe documenten openen met het AI-paneel uitgeklapt (zet dat uit in Instellingen → "AI-paneel openen in nieuwe documenten").
- **AI Sheets** (.xlsx): een leeg spreadsheet in de Sheets-editor. Zolang je niet opslaat bestaat er geen bestand op schijf — de naam is gereserveerd voor de eerste keer opslaan; na de eerste AI-generatie kan het bestand ook automatisch op basis van de inhoud worden hernoemd.
- **AI Slides** (.pptx): een lege presentatie in de Slides-editor.
- **AI Markdown** (.md): een leeg Markdown-document in de Markdown-editor.
- **AI HTML** (.html): een lege webpagina in de HTML-editor.
- **AI PDF** (.pdf): anders dan de rest — maakt **onmiddellijk** een echt leeg pdf-bestand van één pagina in de doelmap en opent het als gewoon bestand (de pdf-editor werkt met echte bestanden). Handig om aantekeningen te maken, gebieden zwart te maken of tekst toe te voegen; bij de eerste keer opslaan kan het bestand automatisch op basis van de inhoud worden hernoemd.
- **Lokaal bestand openen**: een systeemkiezer voor Word (.docx/.doc), Excel (.xlsx/.xlsm/.xls/.csv/.tsv), PowerPoint (.pptx/.ppt), pdf, Markdown (.md/.markdown) en webpagina's (.html/.htm). Je kunt meerdere bestanden selecteren; elk bestand krijgt een eigen tabblad. Tekstbestanden (.txt, .json) openen hier ook — ze landen in de bronweergave van de Markdown-editor.

> Tip: Bestand ▸ Nieuw in de menubalk maakt dezelfde soort documenten (⌘N/Ctrl+N maakt standaard een tekstdocument); een bestand naar het venster slepen opent het.

## Vraag het uw kennisbank

- Zet eerst een ster bij bestanden (elk type dat de app leest); de kop van het paneel telt het corpus, en een lege kennisbank vraagt u eerst een ster te zetten.
- Antwoorden citeren de bronbestanden; klik op een citaat om het bestand in zijn editor te openen.
- Vereist aanmelding bij Genspark. Het gesprek leeft alleen in het geheugen — de app sluiten beëindigt het.
- Zoeken draait op de lokale bestandsindex, zoals bij Start; verdwenen bestanden vallen geruisloos uit het corpus.
- Groepen organiseren alleen de Sterren-lijst — de kennisbank beslaat altijd alle bestanden met ster.

## Cloudprojecten (Genspark Projects)

- Voor het eerste gebruik moet je je aanmelden bij je Genspark-account (flow met apparaatcode: GenOffice toont een code en jij rondt het aanmelden in de browser af).
- De projectlijst synchroniseert met het web; Openen in browser springt daarheen om verder te gaan.
- Niet aanmelden heeft geen invloed op een enkele lokale functie.
