import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import { promisify } from "node:util";
import type { DraftInfo, Segment, Track } from "./draft.js";
import { toSeconds, US_PER_SECOND } from "./drafts.js";
import { getSegment } from "./edit.js";
import { detectSilences } from "./silence.js";

const run = promisify(execFile);
const FFPROBE =
  process.env.CAPCUT_FFPROBE ??
  ["/opt/homebrew/bin/ffprobe", "/usr/local/bin/ffprobe"].find((p) => existsSync(p)) ??
  "ffprobe";

const newId = () => randomUUID().toUpperCase();
const toUs = (s: number) => Math.round(s * US_PER_SECOND);
/** O CapCut guarda o volume como fator linear: 0 dB = 1.0, -10 dB ≈ 0.316. */
export const dbToLinear = (db: number) => Math.pow(10, db / 20);

const list = (info: DraftInfo, key: string) => ((info.materials[key] ??= []) as Record<string, unknown>[]);

async function probeDurationUs(path: string): Promise<number> {
  const { stdout } = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]);
  const s = parseFloat(stdout.trim());
  if (!Number.isFinite(s) || s <= 0) throw new Error(`Não consegui ler a duração de ${path} (é um arquivo de áudio?).`);
  return toUs(s);
}

/** Fim dos clipes de vídeo (a música não deve esticar o projeto). */
function videoEnd(info: DraftInfo): number {
  let end = 0;
  for (const t of info.tracks)
    if (t.type === "video") for (const s of t.segments) end = Math.max(end, s.target_timerange.start + s.target_timerange.duration);
  return end;
}

/** Materiais auxiliares que o CapCut 10 cria para cada clipe de áudio (diff fixtures/14 → 15). */
function auxMaterials(info: DraftInfo): string[] {
  const speed = { id: newId(), type: "speed", mode: 0, speed: 1.0, curve_speed: null };
  const placeholder = { id: newId(), type: "placeholder_info", meta_type: "none", res_path: "", res_text: "", error_path: "", error_text: "" };
  const beats = {
    id: newId(), type: "beats", enable_ai_beats: false, gear: 404, gear_count: 0, mode: 404, user_beats: [], user_delete_ai_beats: null,
    ai_beats: { melody_url: "", melody_path: "", beats_url: "", beats_path: "", melody_percents: [0.0], beat_speed_infos: [] },
  };
  const channel = { id: newId(), type: "none", audio_channel_mapping: 0, is_config_open: false };
  const vocal = { id: newId(), type: "vocal_separation", choice: 0, removed_sounds: [], time_range: null, production_path: "", final_algorithm: "", enter_from: "" };
  list(info, "speeds").push(speed);
  list(info, "placeholder_infos").push(placeholder);
  list(info, "beats").push(beats);
  list(info, "sound_channel_mappings").push(channel);
  list(info, "vocal_separations").push(vocal);
  return [speed.id, placeholder.id, beats.id, channel.id, vocal.id];
}

export interface AddMusicOptions {
  inicioS: number;
  volumeDb: number;
  /** Corta a música no fim do vídeo (padrão). */
  cortarNoFimDoVideo: boolean;
}

export async function addMusic(info: DraftInfo, arquivo: string, opt: AddMusicOptions) {
  const path = resolve(arquivo);
  if (!existsSync(path)) throw new Error(`Arquivo não encontrado: ${path}`);
  const fileDur = await probeDurationUs(path);
  const start = toUs(opt.inicioS);
  let dur = fileDur;
  if (opt.cortarNoFimDoVideo) {
    const end = videoEnd(info);
    if (end > 0) {
      if (start >= end) throw new Error(`O início (${opt.inicioS} s) fica depois do fim do vídeo (${toSeconds(end)} s).`);
      dur = Math.min(fileDur, end - start);
    }
  }
  const material = {
    id: newId(), unique_id: "", type: "extract_music", name: basename(path), duration: fileDur, path,
    category_name: "local", wave_points: [], music_id: randomUUID(), app_id: 0, text_id: "", check_flag: 1,
    local_material_id: randomUUID(), source_platform: 0, copyright_limit_type: "none", is_ugc: false,
  };
  list(info, "audios").push(material);
  const volume = dbToLinear(opt.volumeDb);
  const segment: Segment = {
    id: newId(),
    source_timerange: { start: 0, duration: dur },
    target_timerange: { start, duration: dur },
    render_timerange: { start: 0, duration: 0 },
    desc: "", state: 0, speed: 1.0, is_loop: false, is_tone_modify: false, reverse: false, intensifies_audio: false, cartoon: false,
    volume, last_nonzero_volume: volume > 0 ? volume : 1.0,
    clip: null, uniform_scale: null,
    material_id: material.id,
    extra_material_refs: auxMaterials(info),
    render_index: 0, keyframe_refs: [], visible: true, group_id: "", track_attribute: 0, is_placeholder: false,
    template_id: "", template_scene: "default", common_keyframes: [], caption_info: null, raw_segment_id: "",
    source: "segmentsourcenormal",
  };
  const track: Track = { id: newId(), type: "audio", segments: [segment], flag: 0, attribute: 0, name: "", is_default_name: true, track_color_tag: "" };
  info.tracks.push(track);
  return {
    faixa: info.tracks.length,
    arquivo: basename(path),
    inicio_s: toSeconds(start),
    fim_s: toSeconds(start + dur),
    duracao_do_arquivo_s: toSeconds(fileDur),
    cortada: dur < fileDur,
    volume_db: opt.volumeDb,
  };
}

function assertAudible(seg: Segment) {
  if (!seg.source_timerange) throw new Error("Este clipe é um texto/legenda: não tem volume.");
}

/** Remove os keyframes de volume do clipe (o volume fixo volta a valer). Devolve quantos havia. */
function dropVolumeKeyframes(seg: Segment): number {
  const kfs = (seg.common_keyframes ?? []) as { property_type: string; keyframe_list: unknown[] }[];
  const vol = kfs.filter((k) => k.property_type === "KFTypeVolume");
  seg.common_keyframes = kfs.filter((k) => k.property_type !== "KFTypeVolume");
  return vol.reduce((n, k) => n + k.keyframe_list.length, 0);
}

export function setVolume(info: DraftInfo, faixa: number, clipes: number[] | undefined, volumeDb: number) {
  const track = info.tracks[faixa - 1];
  if (!track) throw new Error(`Faixa ${faixa} não existe (o projeto tem ${info.tracks.length}).`);
  const which = clipes ?? track.segments.map((_, i) => i + 1);
  const v = dbToLinear(volumeDb);
  let removidos = 0;
  for (const c of which) {
    const seg = getSegment(info, faixa, c);
    assertAudible(seg);
    seg.volume = v;
    if (v > 0) seg.last_nonzero_volume = v;
    removidos += dropVolumeKeyframes(seg);
  }
  return { faixa, clipes: which, volume_db: volumeDb, keyframes_de_volume_removidos: removidos };
}

export interface DuckingOptions {
  faixaMusica: number;
  faixaVoz: number;
  /** Volume da música enquanto há fala. */
  volumeFalaDb: number;
  /** Volume da música nas pausas. */
  volumeNormalDb: number;
  /** Tempo da transição (s). */
  rampaS: number;
  limiarDb: number;
  minSilencioS: number;
}

/** Trechos com fala na timeline = clipes da faixa de voz menos os silêncios. */
async function speechRanges(info: DraftInfo, opt: DuckingOptions): Promise<[number, number][]> {
  const silences = await detectSilences(info, opt.faixaVoz, { limiarDb: opt.limiarDb, minSilencioS: opt.minSilencioS });
  const out: [number, number][] = [];
  for (const [i, seg] of info.tracks[opt.faixaVoz - 1].segments.entries()) {
    if (!seg.source_timerange) continue;
    let cur = seg.target_timerange.start;
    const end = cur + seg.target_timerange.duration;
    for (const s of silences.filter((x) => x.clipe === i + 1).sort((a, b) => a.start - b.start)) {
      if (s.start > cur) out.push([cur, s.start]);
      cur = Math.max(cur, s.end);
    }
    if (end > cur) out.push([cur, end]);
  }
  // junta trechos encostados (fala que continua no clipe seguinte)
  out.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of out) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

/** Monta os pontos (tempo na timeline → volume) com rampas antes e depois de cada fala. */
export function duckPoints(speech: [number, number][], rampaUs: number, low: number, normal: number): [number, number][] {
  // a rampa termina no início da fala e começa no fim dela; falas próximas viram um trecho só
  const zones: [number, number][] = [];
  for (const [a, b] of speech) {
    const last = zones.at(-1);
    if (last && a - rampaUs <= last[1] + rampaUs) last[1] = Math.max(last[1], b);
    else zones.push([a, b]);
  }
  const pts: [number, number][] = [];
  for (const [a, b] of zones) {
    // fala que começa no 0 já começa baixa (sem rampa antes)
    if (a > 0) pts.push([Math.max(0, a - rampaUs), normal]);
    pts.push([a, low], [b, low], [b + rampaUs, normal]);
  }
  return pts;
}

export async function duck(info: DraftInfo, opt: DuckingOptions) {
  const music = info.tracks[opt.faixaMusica - 1];
  if (!music) throw new Error(`Faixa ${opt.faixaMusica} não existe (o projeto tem ${info.tracks.length}).`);
  if (music.type !== "audio") throw new Error(`A faixa ${opt.faixaMusica} é de ${music.type}, não de áudio (use a faixa da música).`);
  if (!info.tracks[opt.faixaVoz - 1]) throw new Error(`Faixa de voz ${opt.faixaVoz} não existe.`);
  if (opt.faixaVoz === opt.faixaMusica) throw new Error("A faixa de voz e a da música precisam ser diferentes.");

  const speech = await speechRanges(info, opt);
  if (speech.length === 0) throw new Error("Não achei fala na faixa de voz (nada foi alterado).");
  const low = dbToLinear(opt.volumeFalaDb);
  const normal = dbToLinear(opt.volumeNormalDb);
  const points = duckPoints(speech, toUs(opt.rampaS), low, normal);

  let total = 0;
  for (const seg of music.segments) {
    const s0 = seg.target_timerange.start;
    const s1 = s0 + seg.target_timerange.duration;
    const valueAt = (t: number) => {
      // interpolação linear entre os pontos; fora deles, volume normal
      if (t <= points[0][0]) return points[0][1];
      if (t >= points.at(-1)![0]) return points.at(-1)![1];
      for (let i = 1; i < points.length; i++) {
        const [ta, va] = points[i - 1];
        const [tb, vb] = points[i];
        if (t <= tb) return tb === ta ? vb : va + ((vb - va) * (t - ta)) / (tb - ta);
      }
      return normal;
    };
    const inside = points.filter(([t]) => t > s0 && t < s1);
    const all: [number, number][] = [[s0, valueAt(s0)], ...inside, [s1, valueAt(s1)]];
    // remove pontos repetidos no mesmo instante
    const uniq = all.filter((p, i) => i === all.length - 1 || p[0] !== all[i + 1][0]); // no mesmo instante, vale o último
    dropVolumeKeyframes(seg);
    (seg.common_keyframes as unknown[]).push({
      id: newId(),
      material_id: "",
      property_type: "KFTypeVolume",
      keyframe_list: uniq.map(([t, v]) => ({
        id: newId(), curveType: "Line", time_offset: t - s0,
        left_control: { x: 0.0, y: 0.0 }, right_control: { x: 0.0, y: 0.0 },
        values: [v], string_value: "", graphID: "",
      })),
    });
    seg.volume = normal;
    seg.last_nonzero_volume = normal > 0 ? normal : 1.0;
    total += uniq.length;
  }
  return {
    trechos_com_fala: speech.map(([a, b]) => ({ inicio_s: toSeconds(a), fim_s: toSeconds(b) })),
    keyframes_criados: total,
    volume_na_fala_db: opt.volumeFalaDb,
    volume_nas_pausas_db: opt.volumeNormalDb,
  };
}
