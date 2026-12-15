import { captions, readContent } from "./captions.js";
import type { DraftInfo } from "./draft.js";
import { toSeconds } from "./drafts.js";
import { removeRange } from "./edit.js";

/** Palavras normalizadas: minúsculas, sem acento e sem pontuação. */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

/** Tamanho da maior subsequência comum (em palavras). */
function lcs(a: string[], b: string[]): number {
  const dp = new Array(b.length + 1).fill(0);
  for (const x of a) {
    let prev = 0;
    for (let j = 1; j <= b.length; j++) {
      const tmp = dp[j];
      dp[j] = x === b[j - 1] ? prev + 1 : Math.max(dp[j], dp[j - 1]);
      prev = tmp;
    }
  }
  return dp[b.length];
}

/**
 * Quanto do take `a` reaparece no take seguinte `b` (0–1). Exige que comecem pela mesma palavra:
 * quem regrava costuma recomeçar a frase do início.
 */
export function similarity(a: string[], b: string[]): number {
  if (a.length < 2 || b.length === 0 || a[0] !== b[0]) return 0;
  return lcs(a, b) / a.length;
}

export interface RepeatedTake {
  /** Legendas que formam o take descartado. */
  legendas: number[];
  texto: string;
  /** Primeira legenda da regravação. */
  repetida_em: number;
  texto_mantido: string;
  semelhanca: number;
  /** Trecho a remover na timeline (µs): do início do take até o início da regravação. */
  start: number;
  end: number;
}

/** Uma frase pode ocupar várias legendas (o CapCut quebra na vírgula): juntamos até 3. */
const MAX_LEGENDAS = 3;

/**
 * Procura frases regravadas: o take (legendas i..k) é parecido com o que vem logo depois (legendas k+1..)?
 * Se for, o take é descartado. Em sequência (3 tentativas), só a última fica.
 */
export function findRepeatedTakes(info: DraftInfo, limiar: number): RepeatedTake[] {
  const all = captions(info).map((c) => ({
    legenda: c.legenda,
    texto: readContent(c.material).text,
    palavras: words(readContent(c.material).text),
    start: c.segment.target_timerange.start,
  }));
  const join = (from: number, to: number) => all.slice(from, to + 1);
  const out: RepeatedTake[] = [];
  let i = 0;
  while (i < all.length - 1) {
    let found: RepeatedTake | undefined;
    for (let k = i; k < Math.min(all.length - 1, i + MAX_LEGENDAS); k++) {
      const take = join(i, k);
      const retake = join(k + 1, k + MAX_LEGENDAS);
      const sim = similarity(take.flatMap((c) => c.palavras), retake.flatMap((c) => c.palavras));
      if (sim >= limiar) {
        found = {
          legendas: take.map((c) => c.legenda),
          texto: take.map((c) => c.texto).join(" "),
          repetida_em: all[k + 1].legenda,
          texto_mantido: retake.map((c) => c.texto).join(" "),
          semelhanca: Math.round(sim * 100) / 100,
          start: take[0].start,
          end: all[k + 1].start,
        };
        break;
      }
    }
    if (found) {
      out.push(found);
      i = found.repetida_em - 1; // a regravação pode ser, ela mesma, um take descartado
    } else i++;
  }
  return out;
}

/** Remove [a, b) de uma faixa, mesmo atravessando vários clipes (do último para o primeiro, sem deslocar os anteriores). */
function removeSpan(info: DraftInfo, faixa: number, a: number, b: number) {
  const track = info.tracks[faixa - 1];
  const pieces = track.segments
    .map((s) => [Math.max(a, s.target_timerange.start), Math.min(b, s.target_timerange.start + s.target_timerange.duration)] as const)
    .filter(([x, y]) => y > x);
  for (const [x, y] of pieces.reverse()) removeRange(info, faixa, x, y);
}

export function removeRepeatedTakes(info: DraftInfo, faixa: number, takes: RepeatedTake[]) {
  const track = info.tracks[faixa - 1];
  if (!track) throw new Error(`Faixa ${faixa} não existe (o projeto tem ${info.tracks.length}).`);
  if (track.type !== "video") throw new Error(`A faixa ${faixa} é de ${track.type}; use a faixa do vídeo.`);
  // do fim para o começo: cortar um trecho não muda a posição dos anteriores
  for (const t of [...takes].sort((x, y) => y.start - x.start)) removeSpan(info, faixa, t.start, t.end);
  const total = takes.reduce((s, t) => s + t.end - t.start, 0);
  return { takes_removidos: takes.length, removido_s: toSeconds(total) };
}

export const describeTakes = (takes: RepeatedTake[]) =>
  takes.map(({ start, end, ...t }) => ({ ...t, corta_de_s: toSeconds(start), corta_ate_s: toSeconds(end) }));
