import type { DraftInfo, Segment } from "./draft.js";
import { toSeconds } from "./drafts.js";

/** Material de texto do CapCut. `content` é uma string com JSON dentro: {"styles":[...], "text":"..."}. */
interface TextMaterial {
  id: string;
  type: string;
  content: string;
  recognize_text?: string;
  [k: string]: unknown;
}
interface TextContent {
  text: string;
  styles: { range: [number, number]; [k: string]: unknown }[];
}

export interface CaptionRef {
  legenda: number;
  segment: Segment;
  material: TextMaterial;
}

/** Todas as legendas (textos de faixas "text"), em ordem de tempo, numeradas a partir de 1. */
export function captions(info: DraftInfo): CaptionRef[] {
  const texts = (info.materials.texts ?? []) as TextMaterial[];
  const out: Omit<CaptionRef, "legenda">[] = [];
  for (const t of info.tracks) {
    if (t.type !== "text") continue;
    for (const s of t.segments) {
      const material = texts.find((m) => m.id === s.material_id);
      if (material) out.push({ segment: s, material });
    }
  }
  return out
    .sort((a, b) => a.segment.target_timerange.start - b.segment.target_timerange.start)
    .map((c, i) => ({ legenda: i + 1, ...c }));
}

export function readContent(m: TextMaterial): TextContent {
  return JSON.parse(m.content) as TextContent;
}

export function describeCaptions(info: DraftInfo) {
  return captions(info).map((c) => ({
    legenda: c.legenda,
    inicio_s: toSeconds(c.segment.target_timerange.start),
    fim_s: toSeconds(c.segment.target_timerange.start + c.segment.target_timerange.duration),
    texto: readContent(c.material).text,
    tipo: c.material.type, // "subtitle" = legenda automática; "text" = texto comum
  }));
}

function getCaption(info: DraftInfo, legenda: number): CaptionRef {
  const all = captions(info);
  const c = all.find((x) => x.legenda === legenda);
  if (!c) throw new Error(`Legenda ${legenda} não existe (o projeto tem ${all.length}).`);
  return c;
}

/**
 * Troca o texto de uma legenda. O estilo (cor, fonte, tamanho) do começo do texto vale para o texto novo inteiro.
 */
export function fixCaption(info: DraftInfo, legenda: number, novoTexto: string) {
  const texto = novoTexto.trim();
  if (!texto) throw new Error("O texto novo não pode ser vazio. Para apagar uma legenda, use remover_clipe na faixa de texto.");
  const c = getCaption(info, legenda);
  const content = readContent(c.material);
  const antes = content.text;
  const style = structuredClone(content.styles[0]);
  if (style) style.range = [0, texto.length];
  content.text = texto;
  content.styles = style ? [style] : [];
  c.material.content = JSON.stringify(content);
  if (typeof c.material.recognize_text === "string") c.material.recognize_text = texto;
  return { legenda, antes, depois: texto };
}

// ---------- estilo ----------

export interface CaptionStyle {
  cor_texto?: string; // "#RRGGBB"
  cor_fundo?: string | null; // "#RRGGBB", ou null para tirar o fundo
  escala?: number; // 1 = tamanho padrão
  posicao_x?: number; // -1 (esquerda) a 1 (direita), 0 = centro
  posicao_y?: number; // -1 (rodapé) a 1 (topo); legenda padrão = -0.73
}

const HEX = /^#[0-9a-fA-F]{6}$/;
function hexToRgb(hex: string): [number, number, number] {
  if (!HEX.test(hex)) throw new Error(`Cor inválida "${hex}": use o formato #RRGGBB (ex.: #FFDC00).`);
  return [1, 3, 5].map((i) => Math.round((parseInt(hex.slice(i, i + 2), 16) / 255) * 1000) / 1000) as [number, number, number];
}

const BACKGROUND_FLAG = 16; // bit do check_flag que o CapCut liga junto com o fundo

/** Aplica o estilo às legendas indicadas (todas, se `legendas` estiver vazio). Campos omitidos não mudam. */
export function styleCaptions(info: DraftInfo, style: CaptionStyle, legendas?: number[]) {
  const all = captions(info);
  const targets = legendas?.length ? legendas.map((n) => getCaption(info, n)) : all;
  if (targets.length === 0) throw new Error("O projeto não tem legendas.");
  const rgb = style.cor_texto !== undefined ? hexToRgb(style.cor_texto) : undefined;
  if (style.cor_fundo) hexToRgb(style.cor_fundo); // valida antes de mexer em qualquer legenda
  for (const [k, v] of [["posicao_x", style.posicao_x], ["posicao_y", style.posicao_y]] as const) {
    if (v !== undefined && (v < -1 || v > 1)) throw new Error(`${k} precisa ficar entre -1 e 1.`);
  }
  if (style.escala !== undefined && (style.escala < 0.2 || style.escala > 5)) throw new Error("escala precisa ficar entre 0.2 e 5.");

  for (const c of targets) {
    const m = c.material;
    if (rgb) {
      const content = readContent(m);
      for (const s of content.styles) {
        (s as Record<string, unknown>).fill = { alpha: 1, content: { render_type: "solid", solid: { alpha: 1, color: rgb } } };
        (s as Record<string, unknown>).useLetterColor = true;
      }
      m.content = JSON.stringify(content);
      m.text_color = style.cor_texto!.toUpperCase();
    }
    if (style.cor_fundo !== undefined) {
      const flag = typeof m.check_flag === "number" ? m.check_flag : 7;
      if (style.cor_fundo === null) {
        Object.assign(m, { background_color: "", background_style: 0, check_flag: flag & ~BACKGROUND_FLAG });
      } else {
        Object.assign(m, {
          background_color: style.cor_fundo.toLowerCase(),
          background_style: 1,
          background_alpha: 1,
          check_flag: flag | BACKGROUND_FLAG,
          // valores que o CapCut usou ao ligar o fundo
          background_round_radius: m.background_round_radius || 0.4,
          background_width: Math.max(Number(m.background_width) || 0, 0.28),
          background_height: Math.max(Number(m.background_height) || 0, 0.28),
        });
      }
    }
    const clip = ((c.segment.clip as Record<string, any>) ??= { scale: { x: 1, y: 1 }, transform: { x: 0, y: 0 }, rotation: 0, alpha: 1 });
    if (style.escala !== undefined) clip.scale = { x: style.escala, y: style.escala };
    clip.transform ??= { x: 0, y: 0 };
    if (style.posicao_x !== undefined) clip.transform.x = style.posicao_x;
    if (style.posicao_y !== undefined) clip.transform.y = style.posicao_y;
  }
  return { legendas_alteradas: targets.map((c) => c.legenda) };
}

// ---------- tempo ----------

/** Folga mínima entre o fim de uma legenda e o começo da próxima (1 quadro a 30 fps). */
const GAP_US = 33_333;

/**
 * Estende o fim de cada legenda em `estenderFimS` (e/ou adianta o início em `adiantarInicioS`),
 * sem encostar na legenda vizinha da mesma faixa e sem passar do fim do vídeo.
 * Útil porque o legendador do CapCut costuma tirar a legenda da tela um pouco antes de a voz acabar.
 */
export function adjustCaptionTiming(info: DraftInfo, estenderFimS: number, adiantarInicioS: number, legendas?: number[]) {
  if (estenderFimS < 0 || estenderFimS > 2 || adiantarInicioS < 0 || adiantarInicioS > 2) {
    throw new Error("Os ajustes precisam ficar entre 0 e 2 segundos.");
  }
  const ext = Math.round(estenderFimS * 1_000_000);
  const pre = Math.round(adiantarInicioS * 1_000_000);
  const all = captions(info);
  const targets = new Set((legendas?.length ? legendas.map((n) => getCaption(info, n)) : all).map((c) => c.segment));
  let videoEnd = 0;
  for (const t of info.tracks)
    if (t.type !== "text")
      for (const s of t.segments) videoEnd = Math.max(videoEnd, s.target_timerange.start + s.target_timerange.duration);

  const changes: { legenda: number; inicio_s: number; fim_s: number }[] = [];
  for (const t of info.tracks) {
    if (t.type !== "text") continue;
    const segs = [...t.segments].sort((a, b) => a.target_timerange.start - b.target_timerange.start);
    segs.forEach((s, i) => {
      if (!targets.has(s)) return;
      const r = s.target_timerange;
      const prevEnd = i > 0 ? segs[i - 1].target_timerange.start + segs[i - 1].target_timerange.duration : 0;
      const nextStart = i < segs.length - 1 ? segs[i + 1].target_timerange.start : Infinity;
      const end = r.start + r.duration;
      const newStart = Math.max(r.start - pre, i > 0 ? prevEnd + GAP_US : 0, 0);
      const newEnd = Math.max(end, Math.min(end + ext, nextStart - GAP_US, videoEnd || Infinity));
      const start = Math.min(newStart, r.start); // nunca atrasa o início
      r.start = start;
      r.duration = newEnd - start;
      const n = all.find((c) => c.segment === s)!.legenda;
      changes.push({ legenda: n, inicio_s: toSeconds(start), fim_s: toSeconds(newEnd) });
    });
  }
  return { ajustadas: changes.sort((a, b) => a.legenda - b.legenda) };
}
