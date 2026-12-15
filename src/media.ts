import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";
import type { DraftInfo, Segment, Track } from "./draft.js";
import { toSeconds, US_PER_SECOND } from "./drafts.js";

const run = promisify(execFile);
const FFPROBE =
  process.env.CAPCUT_FFPROBE ??
  ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"].find((p) => existsSync(p)) ??
  "ffprobe";

/** Modelo tirado de um vídeo que o próprio CapCut 10 importou (templates/video.json). */
interface VideoTemplate {
  material: Record<string, unknown>;
  segmento: Segment;
  auxiliares: { lista: string; material: Record<string, unknown> }[];
}
const TEMPLATE: VideoTemplate = JSON.parse(readFileSync(new URL("../templates/video.json", import.meta.url), "utf8"));

const newId = () => randomUUID().toUpperCase();

export interface MediaInfo {
  durationUs: number;
  width: number;
  height: number;
  hasAudio: boolean;
}

export async function probeVideo(path: string): Promise<MediaInfo> {
  let out: { streams?: { codec_type: string; width?: number; height?: number; tags?: { rotate?: string }; side_data_list?: { rotation?: number }[] }[]; format?: { duration?: string } };
  try {
    const { stdout } = await run(FFPROBE, ["-v", "error", "-show_streams", "-show_format", "-of", "json", path]);
    out = JSON.parse(stdout);
  } catch {
    throw new Error(`Não consegui ler ${basename(path)} (é um arquivo de vídeo?).`);
  }
  const video = out.streams?.find((s) => s.codec_type === "video");
  if (!video?.width || !video.height) {
    const audio = out.streams?.some((s) => s.codec_type === "audio");
    throw new Error(audio ? `${basename(path)} é só áudio: use adicionar_musica.` : `${basename(path)} não tem vídeo.`);
  }
  const seconds = parseFloat(out.format?.duration ?? "");
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error(`Não consegui ler a duração de ${basename(path)}.`);
  // vídeo de celular em pé vem com rotação de 90°: largura e altura trocam
  const rot = Math.abs(Number(video.tags?.rotate ?? video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0));
  const turned = rot === 90 || rot === 270;
  return {
    durationUs: Math.round(seconds * US_PER_SECOND),
    width: turned ? video.height : video.width,
    height: turned ? video.width : video.height,
    hasAudio: out.streams?.some((s) => s.codec_type === "audio") ?? false,
  };
}

/** Coloca um vídeo no fim de uma faixa de vídeo (ou numa nova, se o projeto não tiver). */
export async function addMedia(info: DraftInfo, arquivo: string, faixa?: number) {
  const path = resolve(arquivo);
  if (!existsSync(path)) throw new Error(`Arquivo não encontrado: ${path}`);
  const media = await probeVideo(path);

  let track: Track | undefined;
  if (faixa !== undefined) {
    track = info.tracks[faixa - 1];
    if (!track) throw new Error(`Faixa ${faixa} não existe (o projeto tem ${info.tracks.length}).`);
    if (track.type !== "video") throw new Error(`A faixa ${faixa} é de ${track.type}; escolha uma faixa de vídeo.`);
  } else {
    track = info.tracks.find((t) => t.type === "video");
  }
  const created = !track;
  if (!track) {
    track = { id: newId(), type: "video", segments: [], flag: 0, attribute: 0, name: "", is_default_name: true, track_color_tag: "" };
    info.tracks.unshift(track); // a faixa principal fica em cima
  }

  const material = structuredClone(TEMPLATE.material);
  Object.assign(material, {
    id: newId(),
    unique_id: randomUUID().replaceAll("-", ""),
    path,
    material_name: basename(path),
    local_material_id: randomUUID(),
    duration: media.durationUs,
    width: media.width,
    height: media.height,
    has_audio: media.hasAudio,
  });
  ((info.materials.videos ??= []) as unknown[]).push(material);

  const refs = TEMPLATE.auxiliares.map(({ lista, material: m }) => {
    const copy = { ...structuredClone(m), id: newId() };
    ((info.materials[lista] ??= []) as unknown[]).push(copy);
    return copy.id;
  });

  const start = track.segments.reduce((end, s) => Math.max(end, s.target_timerange.start + s.target_timerange.duration), 0);
  const segment: Segment = {
    ...structuredClone(TEMPLATE.segmento),
    id: newId(),
    material_id: material.id as string,
    extra_material_refs: refs,
    source_timerange: { start: 0, duration: media.durationUs },
    target_timerange: { start, duration: media.durationUs },
  };
  track.segments.push(segment);

  return {
    faixa: info.tracks.indexOf(track) + 1,
    faixa_nova: created,
    clipe: track.segments.length,
    arquivo: basename(path),
    inicio_s: toSeconds(start),
    fim_s: toSeconds(start + media.durationUs),
    resolucao: `${media.width}x${media.height}`,
    tem_audio: media.hasAudio,
  };
}
