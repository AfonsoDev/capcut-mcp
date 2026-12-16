# capcut-mcp

Servidor **MCP** (Model Context Protocol) para editar projetos do **CapCut desktop** conversando com o Claude.
Ele lê e grava os arquivos do projeto (o "draft", JSON) direto no disco: cortar clipes, tirar pausas,
corrigir e estilizar legendas, pôr música com ducking, remover takes repetidos e mais.

> Projeto independente, sem ligação com a ByteDance/CapCut. Testado no **CapCut 10.0.0 para macOS (Apple Silicon)**.
> O formato do draft não é documentado e pode mudar em outras versões.

## Como funciona

```
Claude  ──MCP (stdio)──▶  capcut-mcp  ──lê/grava──▶  ~/Movies/CapCut/User Data/Projects/com.lveditor.draft/<projeto>/
```

1. Você fecha o CapCut (**Cmd+Q**).
2. Pede a edição ao Claude ("tira as pausas do projeto 1215").
3. O MCP faz backup, edita o JSON e salva.
4. Você abre o projeto no CapCut e confere.

## Segurança

- **Recusa editar com o CapCut aberto** (ele sobrescreveria a edição) ou com o projeto travado (`.locked`).
- **Backup automático** antes de cada gravação, em `~/Library/Application Support/capcut-mcp/backups/<projeto>/`.
  Use `listar_backups` e `restaurar_backup` para voltar atrás.
- **Escrita atômica** (arquivo temporário + renomear) e **fila única**: chamadas em paralelo não corrompem o projeto.
- Grava todas as cópias que o CapCut mantém (`draft_info.json` da raiz e de `Timelines/<id>/`, mais `draft_meta_info.json`).
- Recusa nomes de projeto que saiam da pasta de drafts (`..`, nomes começando com `.`).
- Não acessa a internet nem conta do CapCut. Só usa arquivos locais e o ffmpeg.

## Requisitos

- macOS com CapCut desktop 10
- [Node.js](https://nodejs.org) 26 ou mais novo
- [ffmpeg](https://ffmpeg.org) (`brew install ffmpeg`), para detectar silêncios, fala e duração das mídias

## Instalação

```bash
git clone https://github.com/AfonsoDev/capcut-mcp.git
cd capcut-mcp
npm install
npm run build
```

### Registrar no Claude Code

Só neste projeto, com um `.mcp.json` na pasta onde você vai usar o Claude:

```json
{
  "mcpServers": {
    "capcut": {
      "command": "node",
      "args": ["/caminho/para/capcut-mcp/dist/server.js"]
    }
  }
}
```

Ou para o seu usuário, em qualquer pasta:

```bash
claude mcp add capcut -s user -- node /caminho/para/capcut-mcp/dist/server.js
```

Abra uma sessão nova do Claude Code e aprove o servidor `capcut`. Para testar, peça: "lista meus projetos do CapCut".

## Ferramentas

Faixas e clipes são numerados a partir de 1, e os tempos são em segundos. Ferramentas marcadas com ✏️ gravam no projeto (com backup).

### Projeto e timeline

| Ferramenta | O que faz |
|---|---|
| `ping` | Verifica se o servidor está no ar |
| `listar_projetos` | Lista os projetos do CapCut |
| `ler_timeline` | Mostra faixas, clipes, tempos, arquivos e volume |
| `adicionar_midia` ✏️ | Põe um vídeo no fim da faixa de vídeo (cria a faixa em projeto vazio) |

### Edição

| Ferramenta | O que faz |
|---|---|
| `cortar_clipe` ✏️ | Encurta o início e/ou o fim de um clipe e fecha o buraco |
| `dividir_clipe` ✏️ | Divide um clipe em dois num ponto |
| `remover_clipe` ✏️ | Apaga um clipe (opcionalmente fechando o buraco) |
| `mover_clipe` ✏️ | Muda a ordem dos clipes na faixa |

As legendas acompanham as edições do vídeo: andam, encolhem ou saem junto com o trecho cortado.

### Pausas e takes

| Ferramenta | O que faz |
|---|---|
| `detectar_silencios` | Mostra as pausas da fala (ffmpeg), sem alterar nada |
| `remover_silencios` ✏️ | Corta as pausas, mantendo uma margem de respiro (padrão: -35 dB, pausa ≥ 0,5 s, margem 0,15 s) |
| `detectar_takes_repetidos` | Acha frases regravadas comparando as legendas, sem alterar nada |
| `remover_takes_repetidos` ✏️ | Corta as tentativas descartadas e mantém a última |

Os takes repetidos dependem das **legendas automáticas do CapCut**: gere-as antes (Texto → Legendas automáticas).

### Legendas

| Ferramenta | O que faz |
|---|---|
| `ler_legendas` | Lista as legendas com tempo e texto |
| `corrigir_legenda` ✏️ | Troca o texto de uma legenda, mantendo o estilo |
| `estilizar_legendas` ✏️ | Cor do texto, fundo, tamanho e posição |
| `ajustar_tempo_legendas` ✏️ | Estende o fim (e/ou adianta o início) sem sobrepor a vizinha |

### Áudio

| Ferramenta | O que faz |
|---|---|
| `adicionar_musica` ✏️ | Põe um áudio numa faixa nova (cortado no fim do vídeo, por padrão) |
| `ajustar_volume` ✏️ | Volume fixo em dB de clipes de vídeo ou áudio |
| `ducking` ✏️ | Abaixa a música durante a fala e sobe nas pausas (keyframes de volume) |

### Backups

| Ferramenta | O que faz |
|---|---|
| `listar_backups` | Lista os backups de um projeto |
| `restaurar_backup` ✏️ | Volta o projeto a um backup (o estado atual também ganha backup) |

## Exemplos de pedidos

- "Tira as pausas do projeto 1215, mas me mostra antes o que vai cortar."
- "Nas legendas, troca '1' por 'um' e deixa o texto branco sem fundo, um pouco maior."
- "As legendas somem antes da fala acabar: estende 0,3 s."
- "Põe a música ~/Music/fundo.mp3 e abaixa ela quando eu estiver falando."
- "Remove as frases que eu regravei."

## Configuração

| Variável | Padrão | Uso |
|---|---|---|
| `CAPCUT_DRAFTS_DIR` | `~/Movies/CapCut/User Data/Projects/com.lveditor.draft` | Pasta dos projetos |
| `CAPCUT_MCP_BACKUPS_DIR` | `~/Library/Application Support/capcut-mcp/backups` | Pasta dos backups |
| `CAPCUT_APP` | `/Applications/CapCut.app` | App usado para ler a versão instalada |
| `CAPCUT_FFMPEG` / `CAPCUT_FFPROBE` | `/opt/homebrew/bin/...`, `/usr/local/bin/...` ou o `PATH` | Caminho do ffmpeg/ffprobe |

## Desenvolvimento

```bash
sh scripts/gerar-video-teste.sh   # gera as mídias de teste em fixtures/media (voz do macOS + ffmpeg)
npm test                          # compila e roda os testes
```

- `src/`: servidor (`server.ts`) e módulos (`draft.ts` leitura/gravação, `edit.ts` edição, `silence.ts`, `captions.ts`, `audio.ts`, `takes.ts`, `media.ts`, `safety.ts`, `version.ts`)
- `test/`: testes com `node --test`, sobre cópias temporárias dos fixtures
- `fixtures/`: projetos reais do CapCut copiados antes e depois de cada operação feita à mão, usados para descobrir o formato
- `templates/video.json`: modelo de clipe de vídeo copiado de uma importação feita pelo CapCut
- [`docs/formato-draft.md`](docs/formato-draft.md): anotações do formato do draft (tempos, materiais, legendas, áudio, keyframes)

## Versão do CapCut

O MCP foi testado no CapCut 10.0.0. O `ping` mostra a versão instalada. Se o CapCut instalado, ou o que salvou o projeto, for de outra versão, toda ferramenta devolve um aviso (⚠️) junto do resultado. A edição continua funcionando, mas confira no CapCut e use `restaurar_backup` se algo abrir errado.

Quando o CapCut atualizar:

1. Rode `npm test`. Os testes usam os fixtures da versão antiga e mostram se o código ainda bate com eles.
2. Num projeto de teste, faça uma edição de cada tipo com o MCP e abra no CapCut novo.
3. Para gravar fixtures da versão nova, copie projetos antes e depois de cada operação feita à mão (zere `device_id` e `mac_address`, sem `draft.extra`) e compare os diffs com [`docs/formato-draft.md`](docs/formato-draft.md).
4. Se tudo bater, atualize `TESTED_VERSION` em `src/version.ts`. O teste `versao.test.mjs` exige que os fixtures sejam dessa versão.

## Limitações

- Testado só no CapCut 10.0.0 para macOS. Windows e outras versões não foram verificados.
- Não gera legendas: usa as do legendador automático do CapCut.
- Takes repetidos são comparados entre legendas. Uma repetição dentro de uma mesma legenda não é detectada.
- Ao encolher uma legenda, o tempo de cada palavra (`words`) não é recalculado.
- `adicionar_midia` aceita vídeo. Imagens ainda não.

## Licença

[MIT](LICENSE)
