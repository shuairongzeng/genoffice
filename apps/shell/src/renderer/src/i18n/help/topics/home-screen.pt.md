# O ecrã Início: onde ficam os seus arquivos

O ecrã Início é a página inicial do GenOffice: a área de trabalho com os seus ícones e a dock na borda inferior, listas de arquivos e cartões de criação rápida ao centro.

![O ecrã Início](img/home-screen.png)

## A dock

A dock na borda inferior da janela é o lançador ao estilo macOS: os ícones ampliam sob o cursor, um ponto marca a vista ativa e você pode arrastar os ícones para reordená-los dentro do grupo ou clicar com o botão direito para abrir o menu. Definições → Dock desliga a ampliação, altera o tamanho e a força dos ícones ou esconde a dock até passar o cursor na borda inferior.

- **Área de trabalho, Recentes, Favoritos**: alterne entre as superfícies. Clique duas vezes em qualquer arquivo para abri-lo.
- **Genspark Projects** (após entrar na sua conta Genspark): mostra os projetos que você criou com o Genspark AI na web; clique em um deles para continuar editando no navegador. Há pesquisa, ordenação por data, atualização e carregar mais.
- **Definições, Modelos, Plugins**: os lançadores da janela de definições, da galeria de modelos e do painel de plugins.
- **Ask AI**: abre o painel de base de conhecimento — pergunte e receba respostas citadas dos seus arquivos favoritados (veja abaixo).

A própria área de trabalho exibe os seus ícones: blocos de aplicativos, arquivos abertos recentemente, raízes de pastas e o cartão de apontamentos rápidos (arraste-o pela pega; a posição fica guardada). Clique com o botão direito na área de trabalho vazia para **Novo**, opções de ordenação e visualização, atualizar, **Adicionar pasta à área de trabalho…**, papel de parede e propriedades; o clique direito no ícone de uma raiz retira-a da área de trabalho (a pasta no disco nunca é tocada). As pastas abrem como vista própria: navegar, criar subpastas, renomear e mover faz-se aí. Arrastar ficheiros do gestor fixa-os como alias.

Não há aqui nenhuma entrada Lixeira. Os arquivos excluídos vão para a lixeira do sistema, e restaurá-los é assunto do sistema operacional.

## A lista de arquivos

Cada linha mostra um ícone, o nome do arquivo, a data de modificação e mais. O **menu ⋯** da linha oferece:

- **Abrir**, e **Mostrar na pasta** para localizar o ficheiro no seu gestor de ficheiros.
- **Copiar caminho**.
- **Mover para pasta…**: abre um seletor de pastas e move mesmo o ficheiro; se o destino já tiver um ficheiro com esse nome, pode ignorar, substituir ou renomear.
- **Renomear**: no próprio local, com a extensão preservada automaticamente.
- **Adicionar aos favoritos / Remover dos favoritos** — os favoritos sobrevivem aos reinícios e acompanham o ficheiro quando o renomeia.
- **Duplicar**: cria uma cópia na mesma pasta.
- **Excluir**: move o ficheiro para a lixeira do sistema — não é uma exclusão definitiva.
- **Remover da lista**, na vista **Recentes** de nível superior, para eliminar uma entrada sem tocar no ficheiro.

### Vários ficheiros ao mesmo tempo

Marque a caixa de uma linha, ou faça ⌘/ctrl-clique, para construir uma seleção; a caixa do cabeçalho seleciona tudo o que está listado de momento, e uma barra acima da lista indica (**{n} selecionados**) quantos estão selecionados e oferece **Mover para pasta…** e **Excluir arquivos** para todo o conjunto. Também pode arrastar uma seleção múltipla para uma linha de pasta da vista de pastas.

## Pesquisa

A caixa de pesquisa no topo corresponde a duas coisas ao mesmo tempo:

- **Nomes de arquivos**: filtragem rápida por nome.
- **Conteúdo dos arquivos**: o GenOffice indexa seus arquivos em segundo plano (texto dentro de docx/xlsx/pptx/pdf/md/html), pelo que pesquisar no corpo do texto também encontra arquivos. O âmbito e as opções ficam nas configurações de pesquisa.

## Cartões de início rápido

Os cartões acima das listas criam um documento novo num só passo. Clicar num cartão cria um arquivo desse tipo e abre o respetivo editor — comece a escrever de imediato, ou deixe o AI fazer o rascunho por si (todos os editores têm um **botão de IA** no friso e **Perguntar à IA** no menu de contexto da seleção).

O arquivo novo vai parar à vista de pastas em que está; fora de qualquer pasta, vai para a predefinida.

O que faz cada cartão:

- **AI Docs** (.docx): um documento de texto em branco no editor Docs. O arquivo só é gravado no disco no **primeiro salvamento**; e os documentos novos abrem com o painel de IA expandido (desligue em Configurações → "Abrir o painel de IA em novos documentos").
- **AI Sheets** (.xlsx): uma folha de cálculo em branco no editor Sheets. Até você salvar, não existe arquivo no disco — o nome fica reservado para o primeiro salvamento; após a primeira geração pela IA, o arquivo também pode ser renomeado automaticamente a partir do seu conteúdo.
- **AI Slides** (.pptx): uma apresentação em branco no editor Slides.
- **AI Markdown** (.md): um documento Markdown em branco no editor Markdown.
- **AI HTML** (.html): uma página web em branco no editor HTML.
- **AI PDF** (.pdf): diferente dos restantes — cria **imediatamente** um PDF em branco verdadeiro de uma página na pasta de destino e abre-o como um ficheiro normal (o editor de PDF trabalha sobre ficheiros reais). Bom para anotar, ocultar partes do documento ou acrescentar texto; o arquivo pode ser renomeado automaticamente a partir do conteúdo no primeiro salvamento.
- **Abrir arquivo local**: um seletor de arquivos do sistema para Word (.docx/.doc), Excel (.xlsx/.xlsm/.xls/.csv/.tsv), PowerPoint (.pptx/.ppt), PDF, Markdown (.md/.markdown) e páginas web (.html/.htm). É possível selecionar vários; cada arquivo recebe a sua própria guia. Arquivos de texto (.txt, .json) também abrem aqui — entram na visão de código do editor Markdown.

> Dica: Arquivo ▸ Novo na barra de menus cria os mesmos tipos de documento (⌘N/Ctrl+N usa por omissão um documento de texto); arrastar um arquivo para a janela abre-o.

## Pergunte à sua base de conhecimento

- Favorite arquivos primeiro (qualquer tipo que o app leia); o cabeçalho do painel conta o conjunto, e uma base vazia pede que você favorite algo.
- As respostas citam os arquivos de origem; clique numa citação para abrir o arquivo no editor dele.
- Existe entrar com a conta Genspark. A conversa vive só na memória — fechar o app a encerra.
- A busca roda no índice local de arquivos, como a do Início; arquivos desaparecidos saem do conjunto em silêncio.
- Grupos organizam só a lista de Favoritos — a base de conhecimento sempre abrange todos os arquivos favoritados.

## Projetos na nuvem (Genspark Projects)

- O primeiro uso exige entrar na sua conta Genspark (fluxo de código de dispositivo: o GenOffice mostra um código e você conclui o início de sessão no navegador).
- A lista de projetos fica sincronizada com a web; Abrir no navegador leva lá para continuar.
- Não entrar não afeta nenhuma das funcionalidades locais.
