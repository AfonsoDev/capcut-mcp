#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { type DraftInfo, listBackups, loadDraft, restoreBackup, saveDraft } from "./draft.js";
import { DRAFTS_DIR, listProjects } from "./drafts.js";
import { moveClip, removeClip, splitClip, summarize, trimClip } from "./edit.js";
import { applyMargin, describe, detectSilences, removeSilences } from "./silence.js";
import { describeTakes, findRepeatedTakes, removeRepeatedTakes } from "./takes.js";
import { addMedia } from "./media.js";
import { addMusic, duck, setVolume } from "./audio.js";
import { installedVersion, TESTED_VERSION, warningsFor } from "./version.js";
import { adjustCaptionTiming, describeCaptions, fixCaption, styleCaptions } from "./captions.js";

const server = new McpServer({ name: "capcut", version: "0.1.0" });

const text = (value: unknown) => ({
  content: [{ type: "text" as const, text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

/**
 * Toda ferramenta passa por aqui: se o CapCut instalado (ou o que salvou o projeto) não for a versão testada,
 * o resultado ganha um aviso no fim. Assim o aviso aparece em qualquer ferramenta, sem repetir código.
 */
const register = server.registerTool.bind(server);
type Cb = (...a: unknown[]) => Promise<{ content: unknown[] }>;
server.registerTool = ((name: string, config: { inputSchema?: unknown }, cb: Cb) =>
  register(name, config as never, (async (...a: unknown[]) => {
    const result = await cb(...a);
    // sem inputSchema o SDK passa só o "extra"; com inputSchema, os argumentos vêm primeiro
    const args = (config.inputSchema ? a[0] : undefined) as { projeto?: string } | undefined;
    const avisos = await warningsFor(args?.projeto);
    if (avisos.length) result.content.push({ type: "text", text: "⚠️ " + avisos.join("\n⚠️ ") });
    return result;
  }) as never)) as typeof server.registerTool;

server.registerTool(
  "ping",
  { description: "Testa se o MCP do CapCut está conectado. Retorna a pasta de projetos e a versão do CapCut." },
  async () => text(`pong — pasta de projetos: ${DRAFTS_DIR}\nCapCut instalado: ${(await installedVersion()) ?? "não encontrado"} (testado na ${TESTED_VERSION})`),
);

server.registerTool(
  "listar_projetos",
  { description: "Lista os projetos do CapCut desktop (nome, duração em segundos, última modificação). Somente leitura." },
  async () => text(await listProjects()),
);

server.registerTool(
  "ler_timeline",
  {
    description:
      "Mostra a timeline de um projeto do CapCut: faixas e clipes (numerados a partir de 1), com início, fim e duração em segundos. Somente leitura.",
    inputSchema: { projeto: z.string().describe("Nome do projeto, como aparece em listar_projetos") },
  },
  async ({ projeto }) => exclusive(async () => text(summarize((await loadDraft(projeto)).info))),
);

server.registerTool(
  "cortar_clipe",
  {
    description:
      "Encurta um clipe removendo segundos do início e/ou do final. Os clipes seguintes da faixa andam para fechar o buraco. " +
      "Faz backup antes de salvar e recusa se o CapCut estiver aberto.",
    inputSchema: {
      projeto: z.string(),
      faixa: z.number().int().min(1).default(1).describe("Número da faixa (1 = principal)"),
      clipe: z.number().int().min(1).describe("Número do clipe na faixa, a partir de 1"),
      cortar_inicio_s: z.number().min(0).default(0).describe("Segundos a remover do início do clipe"),
      cortar_fim_s: z.number().min(0).default(0).describe("Segundos a remover do final do clipe"),
    },
  },
  async ({ projeto, faixa, clipe, cortar_inicio_s, cortar_fim_s }) => {
    const draft = await loadDraft(projeto);
    const result = trimClip(draft.info, faixa, clipe, cortar_inicio_s, cortar_fim_s);
    const { backup } = await saveDraft(draft);
    return text({ ...result, backup, timeline: summarize(draft.info) });
  },
);

/**
 * Fila única: o Claude pode chamar várias ferramentas ao mesmo tempo. Duas edições simultâneas leriam o
 * mesmo estado e uma apagaria a outra, e uma leitura poderia ver o estado de antes de uma edição pedida
 * antes dela. Aqui tudo que toca um projeto roda uma coisa de cada vez, na ordem dos pedidos.
 */
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(fn: () => Promise<T>): Promise<T> {
  const result = queue.then(fn, fn);
  queue = result.catch(() => undefined);
  return result;
}

/** Abre o projeto, aplica a edição, salva com backup e devolve o resultado + a timeline nova. */
function edit(projeto: string, op: (info: DraftInfo) => object | Promise<object>) {
  return exclusive(async () => {
  const draft = await loadDraft(projeto);
  const result = await op(draft.info);
  const { backup } = await saveDraft(draft);
  return text({ ...result, backup: backup.split("/").pop(), timeline: summarize(draft.info) });
  });
}

const SAVE_NOTE = " Faz backup antes de salvar e recusa se o CapCut estiver aberto.";

server.registerTool(
  "dividir_clipe",
  {
    description: "Divide um clipe em dois num ponto da timeline (em segundos, posição absoluta na timeline)." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      faixa: z.number().int().min(1).default(1),
      clipe: z.number().int().min(1),
      no_tempo_s: z.number().min(0).describe("Posição na timeline onde dividir, em segundos"),
    },
  },
  async ({ projeto, faixa, clipe, no_tempo_s }) => edit(projeto, (info) => splitClip(info, faixa, clipe, no_tempo_s)),
);

server.registerTool(
  "remover_clipe",
  {
    description: "Apaga um clipe da timeline. Por padrão os clipes seguintes andam para fechar o buraco." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      faixa: z.number().int().min(1).default(1),
      clipe: z.number().int().min(1),
      fechar_buraco: z.boolean().default(true),
    },
  },
  async ({ projeto, faixa, clipe, fechar_buraco }) => edit(projeto, (info) => removeClip(info, faixa, clipe, fechar_buraco)),
);

server.registerTool(
  "mover_clipe",
  {
    description:
      "Muda a ordem de um clipe na faixa (ex.: clipe 3 para a posição 1). Os clipes são reencadeados sem buracos." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      faixa: z.number().int().min(1).default(1),
      clipe: z.number().int().min(1),
      para_posicao: z.number().int().min(1),
    },
  },
  async ({ projeto, faixa, clipe, para_posicao }) => edit(projeto, (info) => moveClip(info, faixa, clipe, para_posicao)),
);

server.registerTool(
  "listar_backups",
  { description: "Lista os backups de um projeto, do mais recente para o mais antigo.", inputSchema: { projeto: z.string() } },
  async ({ projeto }) => exclusive(async () => text(await listBackups(projeto))),
);

server.registerTool(
  "restaurar_backup",
  {
    description:
      "Desfaz edições restaurando um backup (o mais recente, se não for informado). O estado atual também vira backup antes.",
    inputSchema: { projeto: z.string(), backup: z.string().optional().describe("Nome do backup, de listar_backups") },
  },
  async ({ projeto, backup }) => text(await exclusive(() => restoreBackup(projeto, backup))),
);

const silenceParams = {
  projeto: z.string(),
  faixa: z.number().int().min(1).default(1),
  limiar_db: z.number().max(0).default(-35).describe("Abaixo deste volume conta como silêncio. Mais negativo = mais exigente"),
  min_silencio_s: z.number().min(0.1).default(0.5).describe("Ignora pausas mais curtas que isto"),
  margem_s: z.number().min(0).default(0.15).describe("Respiro mantido antes e depois de cada fala"),
};

server.registerTool(
  "detectar_silencios",
  {
    description: "Acha as pausas (silêncios) no áudio dos clipes de uma faixa, com ffmpeg. Mostra o que seria cortado. Somente leitura.",
    inputSchema: silenceParams,
  },
  async ({ projeto, faixa, limiar_db, min_silencio_s, margem_s }) => exclusive(async () => {
    const { info } = await loadDraft(projeto);
    const found = await detectSilences(info, faixa, { limiarDb: limiar_db, minSilencioS: min_silencio_s });
    const cuts = applyMargin(found, margem_s);
    const total = cuts.reduce((t, c) => t + c.end - c.start, 0) / 1_000_000;
    return text({
      silencios_encontrados: describe(found),
      cortes_propostos_com_margem: describe(cuts),
      removeria_s: Math.round(total * 1000) / 1000,
      duracao_atual_s: summarize(info).duracao_s,
    });
  }),
);

server.registerTool(
  "remover_silencios",
  {
    description:
      "Corta as pausas da faixa e fecha os buracos, mantendo uma margem de respiro em volta das falas. " +
      "Use detectar_silencios antes para revisar." + SAVE_NOTE,
    inputSchema: silenceParams,
  },
  async ({ projeto, faixa, limiar_db, min_silencio_s, margem_s }) =>
    edit(projeto, async (info) => {
      const found = await detectSilences(info, faixa, { limiarDb: limiar_db, minSilencioS: min_silencio_s });
      const cuts = applyMargin(found, margem_s);
      if (cuts.length === 0) throw new Error("Nenhuma pausa para cortar com esses parâmetros (nada foi alterado).");
      return { ...removeSilences(info, faixa, cuts), trechos_cortados: describe(cuts) };
    }),
);

server.registerTool(
  "ler_legendas",
  { description: "Lista as legendas/textos do projeto, numeradas em ordem de tempo, com início, fim e texto. Somente leitura.", inputSchema: { projeto: z.string() } },
  async ({ projeto }) => exclusive(async () => text(describeCaptions((await loadDraft(projeto)).info))),
);

server.registerTool(
  "corrigir_legenda",
  {
    description: "Troca o texto de uma legenda (ex.: corrigir uma palavra errada da transcrição). Mantém o estilo." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      legenda: z.number().int().min(1).describe("Número da legenda, de ler_legendas"),
      texto: z.string().describe("Texto novo completo da legenda"),
    },
  },
  async ({ projeto, legenda, texto }) => edit(projeto, (info) => fixCaption(info, legenda, texto)),
);

server.registerTool(
  "estilizar_legendas",
  {
    description:
      "Muda o estilo das legendas: cor do texto, cor de fundo (ou sem fundo), tamanho e posição. " +
      "Sem `legendas`, aplica a todas. Campos omitidos não mudam." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      legendas: z.array(z.number().int().min(1)).optional().describe("Números das legendas (de ler_legendas). Vazio = todas"),
      cor_texto: z.string().optional().describe("#RRGGBB, ex.: #FFFFFF"),
      cor_fundo: z.string().nullable().optional().describe("#RRGGBB para fundo colorido, null para tirar o fundo"),
      escala: z.number().optional().describe("Tamanho: 1 = padrão, 1.5 = 50% maior"),
      posicao_x: z.number().optional().describe("-1 esquerda, 0 centro, 1 direita"),
      posicao_y: z.number().optional().describe("-1 rodapé, 0 centro, 1 topo. Padrão da legenda: -0.73"),
    },
  },
  async ({ projeto, legendas, ...style }) => edit(projeto, (info) => styleCaptions(info, style, legendas)),
);

server.registerTool(
  "ajustar_tempo_legendas",
  {
    description:
      "Deixa as legendas mais tempo na tela: estende o fim (e opcionalmente adianta o início) sem encostar na legenda vizinha " +
      "nem passar do fim do vídeo. Use quando a legenda some antes de a fala acabar. Sem `legendas`, ajusta todas." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      estender_fim_s: z.number().min(0).max(2).default(0.3).describe("Segundos a mais no fim de cada legenda"),
      adiantar_inicio_s: z.number().min(0).max(2).default(0).describe("Segundos a menos no início de cada legenda"),
      legendas: z.array(z.number().int().min(1)).optional(),
    },
  },
  async ({ projeto, estender_fim_s, adiantar_inicio_s, legendas }) =>
    edit(projeto, (info) => adjustCaptionTiming(info, estender_fim_s, adiantar_inicio_s, legendas)),
);

server.registerTool(
  "adicionar_musica",
  {
    description:
      "Coloca um arquivo de áudio (mp3, wav, m4a…) numa faixa de áudio nova. Por padrão a música é cortada no fim do vídeo." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      arquivo: z.string().describe("Caminho absoluto do arquivo de áudio"),
      inicio_s: z.number().min(0).default(0).describe("Onde a música começa na timeline (s)"),
      volume_db: z.number().min(-60).max(20).default(0).describe("0 = original; -10 = bem mais baixo"),
      cortar_no_fim_do_video: z.boolean().default(true),
    },
  },
  async ({ projeto, arquivo, inicio_s, volume_db, cortar_no_fim_do_video }) =>
    edit(projeto, (info) => addMusic(info, arquivo, { inicioS: inicio_s, volumeDb: volume_db, cortarNoFimDoVideo: cortar_no_fim_do_video })),
);

server.registerTool(
  "ajustar_volume",
  {
    description:
      "Define o volume fixo (dB) de clipes de vídeo ou áudio. Sem `clipes`, vale para a faixa toda. " +
      "Remove keyframes de volume (ducking) desses clipes." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      faixa: z.number().int().min(1),
      volume_db: z.number().min(-60).max(20).describe("0 = original; -10 = mais baixo; -60 ≈ mudo"),
      clipes: z.array(z.number().int().min(1)).optional(),
    },
  },
  async ({ projeto, faixa, volume_db, clipes }) => edit(projeto, (info) => setVolume(info, faixa, clipes, volume_db)),
);

server.registerTool(
  "ducking",
  {
    description:
      "Abaixa a música automaticamente enquanto alguém fala e sobe de volta nas pausas (keyframes de volume). " +
      "A fala é detectada com ffmpeg na faixa de voz." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      faixa_musica: z.number().int().min(1),
      faixa_voz: z.number().int().min(1).default(1),
      volume_fala_db: z.number().min(-60).max(0).default(-15).describe("Volume da música durante a fala"),
      volume_normal_db: z.number().min(-60).max(20).default(0).describe("Volume da música nas pausas"),
      rampa_s: z.number().min(0.05).max(2).default(0.3).describe("Duração da subida/descida"),
      limiar_db: z.number().default(-35),
      min_silencio_s: z.number().min(0.1).default(0.5),
    },
  },
  async ({ projeto, faixa_musica, faixa_voz, volume_fala_db, volume_normal_db, rampa_s, limiar_db, min_silencio_s }) =>
    edit(projeto, (info) =>
      duck(info, {
        faixaMusica: faixa_musica, faixaVoz: faixa_voz, volumeFalaDb: volume_fala_db, volumeNormalDb: volume_normal_db,
        rampaS: rampa_s, limiarDb: limiar_db, minSilencioS: min_silencio_s,
      }),
    ),
);

const takeParams = {
  projeto: z.string(),
  limiar: z.number().min(0.5).max(1).default(0.7).describe("Quanto da frase precisa se repetir (0,7 = 70% das palavras)"),
};

server.registerTool(
  "detectar_takes_repetidos",
  {
    description:
      "Acha frases regravadas usando as legendas automáticas do CapCut: quando uma legenda é parecida com a seguinte, " +
      "a anterior é um take descartado. Mostra o que seria cortado. Somente leitura. Precisa das legendas geradas.",
    inputSchema: takeParams,
  },
  async ({ projeto, limiar }) => exclusive(async () => text(describeTakes(findRepeatedTakes((await loadDraft(projeto)).info, limiar)))),
);

server.registerTool(
  "remover_takes_repetidos",
  {
    description:
      "Corta os takes descartados (do início da frase até o início da regravação), mantendo a última tentativa. " +
      "As legendas desses takes saem junto. Use detectar_takes_repetidos antes para revisar." + SAVE_NOTE,
    inputSchema: { ...takeParams, faixa: z.number().int().min(1).default(1).describe("Faixa do vídeo") },
  },
  async ({ projeto, limiar, faixa }) =>
    edit(projeto, (info) => {
      const takes = findRepeatedTakes(info, limiar);
      if (takes.length === 0) throw new Error("Nenhum take repetido encontrado (nada foi alterado).");
      return { ...removeRepeatedTakes(info, faixa, takes), takes: describeTakes(takes) };
    }),
);

server.registerTool(
  "adicionar_midia",
  {
    description:
      "Coloca um arquivo de vídeo no fim da faixa de vídeo (como importar e arrastar no CapCut). " +
      "Em projeto vazio, cria a faixa. Para música/áudio, use adicionar_musica." + SAVE_NOTE,
    inputSchema: {
      projeto: z.string(),
      arquivo: z.string().describe("Caminho absoluto do vídeo (mp4, mov…)"),
      faixa: z.number().int().min(1).optional().describe("Faixa de vídeo; padrão: a primeira"),
    },
  },
  async ({ projeto, arquivo, faixa }) => edit(projeto, (info) => addMedia(info, arquivo, faixa)),
);

await server.connect(new StdioServerTransport());
