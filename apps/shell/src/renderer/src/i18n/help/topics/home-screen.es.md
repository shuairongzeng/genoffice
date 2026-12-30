# La pantalla de inicio: dónde están sus archivos

Inicio es la página de arranque de GenOffice: el escritorio con sus iconos y el dock en el borde inferior, listas de archivos y tarjetas de creación rápida en el centro.

![La pantalla de inicio](img/home-screen.png)

## El dock

El dock del borde inferior de la ventana es el lanzador al estilo macOS: los iconos se agrandan bajo el puntero, un punto marca la vista activa y puede arrastrar los iconos para reordenarlos dentro de su grupo o hacer clic derecho para ver su menú. Ajustes → Dock desactiva la ampliación, cambia el tamaño y la intensidad de los iconos u oculta el dock hasta que pase el cursor por el borde inferior.

- **Escritorio, Recientes, Destacados**: cambie entre las vistas. Haga doble clic en cualquier archivo para abrirlo.
- **Genspark Projects** (tras iniciar sesión en su cuenta de Genspark): muestra los proyectos que creó con Genspark AI en la web; haga clic en uno para seguir editando en el navegador. Admite búsqueda, ordenación por fecha, actualización y cargar más.
- **Ajustes, Plantillas, Complementos**: los lanzadores de la ventana de ajustes, la galería de plantillas y el panel de complementos.
- **Ask AI**: abre el panel de base de conocimiento — pregunte y reciba respuestas citadas desde sus archivos destacados (ver abajo).

El propio escritorio contiene sus iconos: accesos de aplicaciones, archivos abiertos recientemente, raíces de carpetas y la tarjeta de captura rápida de tareas (arrástrela por su asa; la posición se recuerda). Haga clic derecho en el escritorio vacío para **Nuevo**, opciones de orden y vista, actualizar, **Añadir carpeta al escritorio…**, fondo de pantalla y propiedades; el clic derecho sobre el icono de una raíz la quita del escritorio (la carpeta en el disco nunca se toca). Las carpetas se abren como vista propia: navegar, crear subcarpetas, renombrar y mover se hace desde allí. Arrastrar archivos desde el explorador los fija como alias.

Aquí no hay ninguna entrada Papelera. Los archivos borrados van a la papelera del sistema, y restaurarlos es asunto del sistema operativo.

## La lista de archivos

Cada fila muestra un icono, el nombre del archivo, la fecha de modificación y más. El **menú ⋯** de la fila ofrece:

- **Abrir**, y **Mostrar en la carpeta** para localizar el archivo en el explorador de archivos.
- **Copiar ruta**.
- **Mover a carpeta…**: abre un selector de carpeta y mueve realmente el archivo; si el destino ya tiene un archivo con ese nombre, puede omitir, sobrescribir o renombrar.
- **Cambiar nombre**: en el sitio, la extensión se conserva automáticamente.
- **Destacar / Quitar de destacados** — los destacados persisten entre reinicios y siguen al archivo cuando lo renombra.
- **Duplicar**: crea una copia en la misma carpeta.
- **Eliminar**: mueve el archivo a la papelera del sistema; no es una eliminación definitiva.
- **Quitar de la lista**, en la vista **Recientes** de primer nivel, para quitar una entrada sin tocar el archivo.

### Varios archivos a la vez

Marque la casilla de una fila, o haga ⌘/ctrl-clic, para ir formando una selección; la casilla de la cabecera selecciona todo lo que aparece en ese momento, y una barra sobre la lista indica (**{n} seleccionados**) cuántos están seleccionados y ofrece **Mover a carpeta…** y **Eliminar archivos** para todo el conjunto. También puede arrastrar una selección múltiple sobre una fila de carpeta de la vista de carpetas.

## Búsqueda

El cuadro de búsqueda de arriba cubre dos cosas a la vez:

- **Nombres de archivo**: filtrado rápido por nombre.
- **Contenido de los archivos**: GenOffice indexa sus archivos en segundo plano (el texto de los .docx/xlsx/pptx/pdf/md/html), así que buscar en el cuerpo del texto también encuentra archivos. El ámbito y los interruptores se ajustan en los ajustes de búsqueda.

## Tarjetas de inicio rápido

Las tarjetas que están encima de las listas crean un documento en un solo paso. Al hacer clic en una tarjeta se crea un archivo de ese tipo y se abre su editor: puede escribir de inmediato o dejar que la IA lo redacte (cada editor tiene un **botón de IA** en la cinta de opciones y **Pedir a la IA** en el menú contextual de la selección).

El archivo nuevo va a la vista de carpetas en la que esté; fuera de toda carpeta, va a la carpeta predeterminada.

Qué hace cada tarjeta:

- **AI Docs** (.docx): un documento de texto en blanco en el editor Docs. El archivo se escribe en el disco solo al **guardar por primera vez**; los documentos nuevos se abren con el panel de IA desplegado (se desactiva en Configuración → «Abrir el panel de IA en documentos nuevos»).
- **AI Sheets** (.xlsx): una hoja de cálculo en blanco en el editor Sheets. Hasta que no guarde, no existe ningún archivo en el disco; el nombre queda reservado para el primer guardado. Tras la primera generación con IA, el archivo también se puede renombrar automáticamente según su contenido.
- **AI Slides** (.pptx): una presentación en blanco en el editor Slides.
- **AI Markdown** (.md): un documento Markdown en blanco en el editor Markdown.
- **AI HTML** (.html): una página web en blanco en el editor HTML.
- **AI PDF** (.pdf): distinto de los demás: **crea de inmediato** un PDF real en blanco de una sola página en la carpeta de destino y lo abre como un archivo normal (el editor PDF trabaja con archivos reales). Útil para anotar, censurar o añadir texto; el archivo se puede renombrar automáticamente según su contenido al guardarlo por primera vez.
- **Abrir archivo local**: un selector de archivos del sistema para Word (.docx/.doc), Excel (.xlsx/.xlsm/.xls/.csv/.tsv), PowerPoint (.pptx/.ppt), PDF, Markdown (.md/.markdown) y páginas web (.html/.htm). Permite seleccionar varios; cada archivo recibe su propia pestaña. Los archivos de texto (.txt, .json) también se abren aquí — aterrizan en la vista de código del editor Markdown.

> Sugerencia: Archivo ▸ Nuevo en la barra de menús crea los mismos tipos de documento (⌘N/Ctrl+N crea un documento de texto de forma predeterminada); arrastrar un archivo a la ventana lo abre.

## Pregunta a tu base de conocimiento

- Destaca primero archivos (cualquier tipo que la app lea); la cabecera del panel cuenta el corpus, y una base vacía te invita a destacar algo.
- Las respuestas citan los archivos de origen; haz clic en una cita para abrir el archivo en su editor.
- Requiere iniciar sesión en Genspark. La conversación vive solo en memoria — cerrar la app la termina.
- La búsqueda usa el índice local de archivos, como la de Inicio; los archivos desaparecidos se salen del corpus sin ruido.
- Los grupos solo organizan la lista Destacados — la base de conocimiento siempre abarca todos los archivos destacados.

## Proyectos en la nube (Genspark Projects)

- El primer uso requiere iniciar sesión en su cuenta de Genspark (flujo por código de dispositivo: GenOffice muestra un código y usted completa el inicio de sesión en el navegador).
- La lista de proyectos se sincroniza con la web; Abrir en el navegador lleva allí para continuar.
- No iniciar sesión no afecta a ninguna función local.
