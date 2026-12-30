# La schermata Home: dove si trovano i tuoi file

Home è la pagina iniziale di GenOffice: il desktop con le tue icone e il dock sul bordo inferiore, elenchi di file e schede di creazione rapada al centro.

![La schermata Home](img/home-screen.png)

## Il dock

Il dock lungo il bordo inferiore della finestra è il launcher in stile macOS: le icone si ingrandiscono al passaggio del puntatore, un punto indica la vista attiva e puoi trascinare le icone per riordinarle nel loro gruppo o fare clic destro per aprire il menu. Impostazioni → Dock disattiva l’ingrandimento, modifica dimensione e intensità delle icone o nasconde il dock fino al passaggio sul bordo inferiore.

- **Desktop, Recenti, Preferiti**: passa da una vista all’altra. Fai doppio clic su un file ovunque per aprirlo.
- **Genspark Projects** (dopo l’accesso al tuo account Genspark): mostra i progetti che hai creato sul web con Genspark AI; fai clic su uno per continuare a modificarlo nel browser. Sono disponibili ricerca, ordinamento per data, aggiornamento e caricamento di altri elementi.
- **Impostazioni, Modelli, Plugin**: i launcher della finestra impostazioni, della galleria modelli e del pannello plugin.
- **Ask AI**: apre il pannello della base di conoscenza — poni domande e ottieni risposte citate dai tuoi file preferiti (vedi sotto).

Il desktop mostra le tue icone: riquadri delle app, file aperti di recente, radici delle cartelle e la scheda delle note rapide (spostala per la sua maniglia; la posizione resta salvata). Fai clic destro sul desktop vuoto per **Nuovo**, opzioni di ordinamento e vista, aggiorna, **Aggiungi cartella al desktop…**, sfondo e proprietà; il clic destro sull’icona di una radice la toglie dal desktop (la cartella su disco non viene mai toccata). Le cartelle si aprono come vista a sé: sfogliare, creare sottocartelle, rinominare e spostare si fa da lì. Trascinare file dal gestore di file li fissa come alias.

Qui non c’è alcuna voce Cestino. I file eliminati finiscono nel cestino di sistema, e recuperarli è compito del sistema operativo.

## L'elenco dei file

Ogni riga mostra un'icona, il nome del file, la data di modifica e altro. Il **⋯ menu** della riga offre:

- **Apri** e **Mostra nella cartella** per individuare il file nel gestore di file.
- **Copia percorso**.
- **Sposta nella cartella…**: apre un selettore di cartelle e sposta davvero il file; se la destinazione contiene già un file con lo stesso nome, puoi saltare, sovrascrivere o rinominare.
- **Rinomina**: rinomina direttamente lì, con l'estensione conservata automaticamente.
- **Aggiungi ai preferiti / Rimuovi dai preferiti** — i preferiti sopravvivono al riavvio e seguono il file quando lo rinomini.
- **Duplica**: crea una copia nella stessa cartella.
- **Elimina**: sposta il file nel cestino di sistema — non è un'eliminazione definitiva.
- **Rimuovi dall'elenco**, nella vista **Recenti** di primo livello, per far sparire una voce senza toccare il file.

### Più file insieme

Spunta la casella di una riga, o fai ⌘/ctrl-clic, per comporre una selezione; la casella dell'intestazione seleziona tutto ciò che è attualmente elencato, e una barra sopra l'elenco indica (**{n} selezionati**) quanti sono selezionati e offre **Sposta nella cartella…** ed **Elimina file** per tutto l'insieme. Puoi anche trascinare una selezione multipla su una riga cartella della vista cartelle.

## Ricerca

La casella di ricerca in alto filtra contemporaneamente due cose:

- **Nomi dei file**: filtro rapido per nome.
- **Contenuto dei file**: GenOffice indicizza i tuoi file in background (il testo dentro docx/xlsx/pptx/pdf/md/html), così cercando nel corpo del testo trovi file. L'ambito e le opzioni si impostano nelle impostazioni di ricerca.

## Schede di avvio rapido

Le schede sopra gli elenchi creano un nuovo documento in un solo passaggio. Facendo clic su una scheda viene creato un file di quel tipo e aperto il relativo editor — puoi metterti a scrivere subito oppure lasciare che sia l'IA a preparare una bozza per te (ogni editor ha un **pulsante AI** nella barra multifunzione e **Chiedi all'IA** nel menu contestuale della selezione).

Il nuovo file viene creato nella vista cartelle in cui ti trovi; fuori da ogni cartella, va in quella predefinita.

Cosa fa ogni scheda:

- **AI Docs** (.docx): un documento di testo vuoto nell'editor Docs. Il file viene scritto su disco solo al **primo salvataggio**; i nuovi documenti si aprono con il pannello IA espanso (puoi disattivarlo in Impostazioni → «Apri il pannello IA nei nuovi documenti»).
- **AI Sheets** (.xlsx): un foglio di calcolo vuoto nell'editor Sheets. Finché non salvi, su disco non esiste alcun file — il nome è prenotato per il primo salvataggio; dopo la prima generazione con l'IA il file può anche essere rinominato automaticamente in base al suo contenuto.
- **AI Slides** (.pptx): una presentazione vuota nell'editor Slides.
- **AI Markdown** (.md): un documento Markdown vuoto nell'editor Markdown.
- **AI HTML** (.html): una pagina web vuota nell'editor HTML.
- **AI PDF** (.pdf): diverso dagli altri — crea **immediatamente** un vero PDF vuoto di una sola pagina nella cartella di destinazione e lo apre come file normale (l'editor PDF lavora su file reali). Utile per annotare, oscurare o aggiungere testo; al primo salvataggio il file può essere rinominato automaticamente in base al suo contenuto.
- **Apri file locale**: un selettore di file di sistema per Word (.docx/.doc), Excel (.xlsx/.xlsm/.xls/.csv/.tsv), PowerPoint (.pptx/.ppt), PDF, Markdown (.md/.markdown) e pagine web (.html/.htm). È possibile selezionare più file; ogni file ottiene la propria scheda. Anche i file di testo (.txt, .json) si aprono da qui — atterrano nella vista sorgente dell'editor Markdown.

> Suggerimento: File ▸ Nuovo nella barra dei menu crea gli stessi tipi di documento (⌘N/Ctrl+N crea per impostazione predefinita un documento di testo); trascinando un file nella finestra lo si apre.

## Chiedi alla tua base di conoscenza

- Preferisci prima dei file (qualsiasi tipo che l'app legga); l'intestazione del pannello conta il corpus, e una base vuota ti invita a preferire qualcosa.
- Le risposte citano i file di provenienza; clicca una citazione per aprire il file nel suo editor.
- Richiede l'accesso a Genspark. La conversazione vive solo in memoria — chiudere l'app la termina.
- La ricerca gira sull'indice locale dei file, come quella della Home; i file spariti escono dal corpus in silenzio.
- I gruppi ordinano solo l'elenco Preferiti — la base di conoscenza abbraccia sempre tutti i file preferiti.

## Progetti cloud (Genspark Projects)

- Il primo utilizzo richiede l'accesso al tuo account Genspark (flusso con codice dispositivo: GenOffice mostra un codice e tu completi l'accesso nel browser).
- L'elenco dei progetti si sincronizza con il web; Apri nel browser porta a quella pagina per continuare.
- Non effettuare l'accesso non compromette nessuna delle funzioni locali.
