# Formato do draft do CapCut (engenharia reversa)

Ambiente analisado: CapCut 10.0.0 (macOS, arm64). O draft tem `new_version` 197.0.0 e `version` 360000.

## Onde ficam os projetos
`~/Movies/CapCut/User Data/Projects/com.lveditor.draft/<nome-do-projeto>/`

- `root_meta_info.json` (na pasta-pai): índice de todos os projetos
- `.recycle_bin/`: lixeira do CapCut

## Arquivos de um projeto
| Arquivo | Papel (hipótese → confirmar) |
|---|---|
| `draft_info.json` | **Timeline**: tracks, segments, materials. Texto puro, **sem criptografia** |
| `draft_info.json.bak` | Backup que o próprio CapCut faz |
| `draft_meta_info.json` | Metadados: nome, id, datas, duração (`tm_duration`), materiais importados |
| `template.tmp`, `template-2.tmp` | Temporários (o `template-2.tmp` tem o mesmo tamanho do draft_info) |
| `draft_cover.jpg` | Capa/miniatura |
| `timeline_layout.json`, `draft_settings`, `attachment_editing.json`... | A investigar |
| `Resources/` | Recursos internos |

## Unidade de tempo
**Microssegundos** (5133333 = 5,13 s).

## Estrutura de `draft_info.json`
- `duration`: duração total da timeline
- `fps`: 30
- `canvas_config`: `{ width, height, ratio }`
- `materials`: dicionário de listas (`videos`, `audios`, `texts`, `speeds`, `canvases`, `sound_channel_mappings`, `vocal_separations`, `material_colors`, `placeholder_infos`, ...)
- `tracks[]`: `{ type: "video" | "audio" | "text" ..., segments[] }`

### Segment (clipe na timeline)
- `material_id`: aponta para o `id` em `materials.videos` (ou audios/texts)
- `target_timerange`: `{ start, duration }`, a **posição na timeline**
- `source_timerange`: `{ start, duration }`, o **trecho usado do arquivo original** (trim)
- `speed`, `volume`
- Um vídeo simples já cria materiais auxiliares: `speeds`, `canvases`, `sound_channel_mappings`, `vocal_separations`, `material_colors`, `placeholder_infos`. Provavelmente ficam ligados ao segment via `extra_material_refs` (confirmar)

### Material de vídeo
- `type`, `duration`, `width`, `height`, `path` (caminho absoluto do arquivo de mídia)

## ⚠️ Timeline duplicada (descoberto no diff 01-trim)
Na primeira edição, o CapCut 10 criou `Timelines/<timelineId>/draft_info.json`, **idêntico** ao `draft_info.json` da raiz.
- `timeline_layout.json` → `dockItems[].timelineIds`: diz qual é o id da timeline ("Timeline 01")
- `Timelines/project.json`: índice das timelines (a investigar)
- **Regra para o MCP:** gravar a timeline nos DOIS lugares (raiz + `Timelines/<id>/`). Falta testar qual deles o CapCut lê.

## Diff 01-trim (corte de ~0,1 s no INÍCIO do clipe)
- `segments[0].source_timerange`: `start 0 → 99999`, `duration 5133333 → 5033334`
- `segments[0].target_timerange.duration`: `5133333 → 5033333` (o `start` na timeline continua 0)
- `duration` (raiz): acompanha o fim do último clipe
- `draft_meta_info.json`: `tm_duration` e `tm_draft_modified` também mudam → **o MCP precisa atualizar**
- Ruído que dá para ignorar: `last_modified_platform`, `material_animations` vazio, `unique_id` do vídeo, `sound_channel_mappings.type`
- **Conclusão:** um trim muda `source_timerange` (o trecho do arquivo usado) + `target_timerange.duration` + as durações totais.

## Diff 02-split (dividir em ~1,83 s)
- Segment 1: `source {start 100000, dur 1733333}`, `target {start 0, dur 1733333}`
- Segment 2 (NOVO): `source {start 1833333, dur 3300000}`, `target {start 1733333, dur 3300000}`
  - `source.start` do 2º = fim do source do 1º; `target.start` do 2º = fim do target do 1º
- **Cada segment tem o seu próprio material**: o split cria um NOVO `materials.videos[]` (UUID novo, mesmo `path` e `unique_id`) e uma cópia NOVA de cada um dos 7 materiais auxiliares (UUIDs novos):
  `speeds, placeholder_infos, canvases, material_animations, sound_channel_mappings, material_colors, vocal_separations`
- `extra_material_refs` do segment = os ids desses 7 auxiliares (a ordem muda entre os segments; parece não importar)
- IDs: UUID v4 em MAIÚSCULAS
- `duration` total não muda; `Timelines/<id>/draft_info.json` continua idêntico à raiz
- Ajuste fino: o CapCut arredondou o `source.start` do 1º de 99999 → 100000

**Receita do split para o MCP:** clonar o segment, o material de vídeo e os 7 auxiliares com UUIDs novos, depois recalcular os timeranges dos dois pedaços.

## Diff 03-delete (apagado o 2º pedaço, o da direita)
- O segment some, e **o material de vídeo e os 7 auxiliares dele também são apagados** (limpeza completa, sem órfãos)
- `duration` e `tm_duration` = fim do último clipe restante (1733333)
- O ripple (fechar o buraco) **não foi testado**, porque o pedaço apagado era o último. Testar apagando um clipe do meio/início.

## A confirmar (Fase 1, diffs)
- [x] trim (ver acima)
- [x] split (ver acima)
- [ ] mover
- [ ] texto
- [ ] música
- [ ] volume
- [ ] O CapCut regrava `draft_meta_info.json`/`tm_duration` sozinho ou precisamos atualizar?
- [ ] O que acontece com um JSON inválido?

## Legendas automáticas (diff 10-silencio → 11-legendas)
O CapCut 10 gera as legendas sem pedir Pro (idioma pt-BR). O áudio é processado nos servidores da CapCut.
- Cria **uma faixa `type: "text"`** (`flag: 1`) com **um segment por frase**
- Segment de texto: **`source_timerange: null`** (não tem arquivo de origem), `target_timerange` normal, `render_index` ~14000
  - Posição/escala ficam no segment: `clip.transform {x, y}` (padrão da legenda: `y: -0.73`, perto do rodapé), `clip.scale {x, y}`
  - `extra_material_refs`: só 1 (um `material_animations` vazio)
- Material em **`materials.texts[]`** com `type: "subtitle"`:
  - **`content`**: STRING contendo JSON → `{"styles":[{fill, font, range:[ini,fim], size}], "text": "..."}`
    - cor: `styles[].fill.content.solid.color` = `[r, g, b]` de 0 a 1
    - tamanho: `styles[].size` (padrão 7.0); fonte: `styles[].font.path`
    - `range` = posições de caracteres do texto (comprimento JS: "olá este é 1 vídeo de teste" → [0,27])
  - Campos que espelham o estilo: `text_color "#FFFFFF"`, `font_size 7`, `font_path`, `border_width 0.08`, `alignment 1`, `line_max_width 0.82`
  - `recognize_text`: texto reconhecido; `base_content`: cópia do content original
  - **`words`**: `{start_time[], end_time[], text[]}` em **milissegundos relativos ao início da legenda**, incluindo os espaços como itens
  - `language "pt-BR"`, `group_id "pt-BR_<timestamp>"` (agrupa as legendas de uma mesma geração)
- O reconhecimento escreve números: "um vídeo" virou **"1 vídeo"** (por isso a ferramenta de correção é útil)
- Arquivos extras: `draft.extra` (raiz e Timelines) e `attachment_id_mapping.json`

**⚠️ Sincronia:** as legendas ficam numa faixa separada. Cortar ou remover silêncios do vídeo DEPOIS de gerar as legendas não move as legendas → elas ficam fora de sincronia. Fluxo certo: cortar primeiro, legendar depois (ou o MCP mover as legendas junto, a implementar).

## Estilo de legenda (diff 12-corrigida → 13-estilo)
O CapCut aplicou a mudança **a todas as legendas** da geração automática (não só à 1ª). O usuário escolheu **texto preto com fundo amarelo**.
| O quê | Onde | Antes → depois |
|---|---|---|
| Cor do texto | `content.styles[].fill.content.solid.color` ([r,g,b] 0–1) **e** `text_color` (hex) | branco → preto; também `styles[].useLetterColor: true` |
| Fundo | `background_color` (hex), `background_style` (0 = sem, 1 = com), `background_round_radius`, `background_width/height` | `""` → `#ffdc00`, 0 → 1, 0 → 0.4, 0.14 → 0.28 |
| Flag | `check_flag` | 7 → 23 (bit 16 ligado = fundo ativo) |
| Tamanho | **`segment.clip.scale {x,y}`** (o `font_size`/`styles.size` NÃO mudam) | 1 → 1.35 |
| Posição | **`segment.clip.transform {x,y}`**: coordenadas de -1 a 1, centro = 0, y negativo = para baixo | y −0.73 → −0.29 (mais para cima) |

## Arredondamento para quadros
Ao abrir e salvar de novo um projeto editado pelo MCP, o CapCut **arredonda os limites dos clipes para quadros** (30 fps → múltiplos de 33333 µs): 2,482 s virou 2,5 s, e 9,186 s virou 9,2 s. Não causa problema, mas os tempos lidos depois de abrir no CapCut podem diferir alguns milissegundos dos que o MCP gravou.

## Sincronia das legendas (implementado no MCP)
Ao cortar, remover ou cortar silêncio na faixa de vídeo, as faixas de texto acompanham: a legenda depois do corte anda, a que cruza o corte encolhe, e a que fica inteira dentro do corte é apagada (junto com os materiais dela). Ao mover um clipe, as legendas cujo meio está sobre ele vão junto.
Limitação: os tempos por palavra (`words`) da legenda que encolhe não são ajustados (só afetam efeitos de destaque palavra a palavra).

## Áudio (Fase 6 — fixtures 14 → 15 → 16)

- Música = faixa `type:"audio"`; material em `materials.audios[]` (`type:"extract_music"`, `path`, `duration` em µs).
- Cada clipe de áudio referencia 5 materiais auxiliares: speeds, placeholder_infos, beats, sound_channel_mappings, vocal_separations.
- Volume no segmento: `volume` (fator linear: dB = 20·log10(v); 0 dB = 1.0, -10 dB ≈ 0.316) e `last_nonzero_volume`.
- Keyframes de volume: `segment.common_keyframes[]` com `property_type:"KFTypeVolume"` e `keyframe_list[]`
  (`time_offset` em µs relativo ao início do clipe, `values:[fator linear]`, `curveType:"Line"`). O `volume` do segmento fica igual ao último keyframe.
- O CapCut também registra a música na biblioteca de mídia (`draft_meta_info.json`, `key_value.json`, `draft_virtual_store.json`),
  mas abre normalmente com a música só no `draft_info.json` (validado com `adicionar_musica` no 1215).
- Música mais longa que o vídeo estica a duração do projeto; `adicionar_musica` corta no fim do vídeo por padrão.

## Vídeo importado (modelo em templates/video.json)

- Material em `materials.videos[]` (`type:"video"`, `path`, `duration`, `width`, `height`, `has_audio`, `material_name`), 69 campos.
- O clipe referencia 6 auxiliares: speeds, placeholder_infos, canvases, sound_channel_mappings, material_colors, vocal_separations.
- Projeto vazio do CapCut: `tracks: []`, já tem a cópia em Timelines/. O CapCut abre normalmente com a mídia só no `draft_info.json`.
- Projetos novos recebem o nome da data (ex.: "1215 (1)", "1215 (2)").
