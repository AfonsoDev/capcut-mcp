import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import type { DraftInfo } from "./draft.js";
import { toSeconds, US_PER_SECOND } from "./drafts.js";
import { removeRange } from "./edit.js";

const run = promisify(execFile);

/** O Claude Code pode iniciar o MCP sem o Homebrew no PATH: procura o ffmpeg nos lugares comuns. */
const FFMPEG =
  process.env.CAPCUT_FFMPEG ??
  ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].find((p) => existsSync(p)) ??
  "ffmpeg";

export interface SilenceOptions {
  /** Abaixo deste volume conta como silêncio (dB). -35 funciona bem para voz. */
  limiarDb: number;
  /** Pausas mais curtas que isto são ignoradas (s). */
  minSilencioS: number;
}

export interface Silence {
  clipe: number;
  /** Na timeline, em microssegundos. */
  start: number;
  end: number;
}

/** Roda o silencedetect do ffmpeg no trecho do arquivo que o clipe usa. Tempos relativos ao início do trecho (s). */
async function detectInFile(path: string, fromS: number, durS: number, opt: SilenceOptions): Promise<[number, number][]> {
  const args = [
    "-hide_banner", "-nostats",
    "-ss", String(fromS), "-t", String(durS), "-i", path,
    "-map", "0:a:0",
    "-af", `silencedetect=noise=${opt.limiarDb}dB:d=${opt.minSilencioS}`,
    "-f", "null", "-",
  ];
  let stderr: string;
  try {
    ({ stderr } = await run(FFMPEG, args, { maxBuffer: 32 * 1024 * 1024 }));
  } catch (e) {
    const err = e as { code?: string; stderr?: string };
    if (err.code === "ENOENT") throw new Error("ffmpeg não encontrado. Instale com: brew install ffmpeg");
    if (/matches no streams|does not contain any stream/i.test(err.stderr ?? "")) return []; // clipe sem áudio
    throw new Error(`ffmpeg falhou ao analisar ${path.split("/").pop()}: ${(err.stderr ?? "").split("\n").slice(-3).join(" ")}`);
  }
  const ranges: [number, number][] = [];
  let open: number | null = null;
  for (const line of stderr.split("\n")) {
    const s = line.match(/silence_start: (-?[\d.]+)/);
    const e = line.match(/silence_end: ([\d.]+)/);
    if (s) open = Math.max(0, Number(s[1]));
    if (e && open !== null) {
      ranges.push([open, Number(e[1])]);
      open = null;
    }
  }
  if (open !== null) ranges.push([open, durS]); // silêncio que vai até o fim do clipe
  return ranges;
}

/** Detecta os silêncios de todos os clipes de uma faixa. Devolve os intervalos na timeline. */
export async function detectSilences(info: DraftInfo, faixa: number, opt: SilenceOptions): Promise<Silence[]> {
  const track = info.tracks[faixa - 1];
  if (!track) {
    throw new Error(info.tracks.length === 0 ? "O projeto está vazio (nenhum clipe na timeline)." : `Faixa ${faixa} não existe (o projeto tem ${info.tracks.length}).`);
  }
  const materials = [...((info.materials.videos ?? []) as { id: string; path?: string }[]), ...((info.materials.audios ?? []) as { id: string; path?: string }[])];
  const out: Silence[] = [];
  for (const [i, seg] of track.segments.entries()) {
    const path = materials.find((m) => m.id === seg.material_id)?.path;
    if (!path || !existsSync(path)) continue; // texto, efeito ou mídia fora do lugar
    const speed = seg.speed ?? 1;
    const ranges = await detectInFile(
      path,
      seg.source_timerange.start / US_PER_SECOND,
      seg.source_timerange.duration / US_PER_SECOND,
      opt,
    );
    for (const [a, b] of ranges) {
      const toTimeline = (rel: number) =>
        Math.min(
          seg.target_timerange.start + Math.round((rel * US_PER_SECOND) / speed),
          seg.target_timerange.start + seg.target_timerange.duration,
        );
      out.push({ clipe: i + 1, start: toTimeline(a), end: toTimeline(b) });
    }
  }
  return out;
}

/** Encolhe cada silêncio pela margem (para não cortar o fim/início das palavras) e descarta os que ficam curtos demais. */
export function applyMargin(silences: Silence[], margemS: number, minCutS = 0.1): Silence[] {
  const m = Math.round(margemS * US_PER_SECOND);
  return silences
    .map((s) => ({ ...s, start: s.start + m, end: s.end - m }))
    .filter((s) => s.end - s.start >= minCutS * US_PER_SECOND);
}

/** Remove os trechos da timeline, do último para o primeiro (assim as posições dos anteriores não mudam). */
export function removeSilences(info: DraftInfo, faixa: number, cuts: Silence[]) {
  const sorted = [...cuts].sort((a, b) => b.start - a.start);
  let total = 0;
  for (const c of sorted) {
    removeRange(info, faixa, c.start, c.end);
    total += c.end - c.start;
  }
  return { cortes: cuts.length, removido_s: toSeconds(total) };
}

export const describe = (s: Silence[]) =>
  s.map((x) => ({ clipe: x.clipe, de_s: toSeconds(x.start), ate_s: toSeconds(x.end), duracao_s: toSeconds(x.end - x.start) }));

