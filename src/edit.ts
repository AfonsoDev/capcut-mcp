import { randomUUID } from "node:crypto";
import { computeDuration, type DraftInfo, type Segment } from "./draft.js";
import { toSeconds, US_PER_SECOND } from "./drafts.js";

/** Clipe mais curto que aceitamos deixar na timeline. */
const MIN_CLIP_US = 100_000; // 0,1 s

const toUs = (seconds: number) => Math.round(seconds * US_PER_SECOND);

/** Resumo legível da timeline (faixas e clipes numerados a partir de 1, tempos em segundos). */
export function summarize(info: DraftInfo) {
  const videos = (info.materials.videos ?? []) as { id: string; path?: string }[];
  const audios = (info.materials.audios ?? []) as { id: string; path?: string; name?: string }[];
  const fileOf = (materialId: string) => {
    const m = [...videos, ...audios].find((x) => x.id === materialId);
    return m?.path ? m.path.split("/").pop() : undefined;
  };
  return {
    duracao_s: toSeconds(computeDuration(info)),
    faixas: info.tracks.map((t, i) => ({
      faixa: i + 1,
      tipo: t.type,
      clipes: t.segments.map((s, j) => ({
        clipe: j + 1,
        inicio_s: toSeconds(s.target_timerange.start),
        fim_s: toSeconds(s.target_timerange.start + s.target_timerange.duration),
        duracao_s: toSeconds(s.target_timerange.duration),
        trecho_do_arquivo_s: s.source_timerange
          ? [toSeconds(s.source_timerange.start), toSeconds(s.source_timerange.start + s.source_timerange.duration)]
          : undefined,
        arquivo: fileOf(s.material_id),
        velocidade: s.speed ?? 1,
        ...(s.source_timerange && t.type !== "text" ? volumeOf(s) : {}),
      })),
    })),
  };
}

/** Volume em dB (o CapCut guarda fator linear) e se há keyframes de volume. */
function volumeOf(s: Segment) {
  const v = s.volume ?? 1;
  const auto = ((s.common_keyframes ?? []) as { property_type: string }[]).some((k) => k.property_type === "KFTypeVolume");
  return { volume_db: v <= 0 ? "mudo" : Math.round(200 * Math.log10(v)) / 10, ...(auto ? { volume_automatico: true } : {}) };
}

/**
 * Keyframes têm tempo relativo ao início do clipe. Ao cortar o começo (ou no 2º pedaço de uma divisão),
 * eles andam para trás `deltaUs`; os que saem de [0, durUs] são descartados.
 */
function shiftKeyframes(seg: Segment, deltaUs: number, durUs: number) {
  for (const group of (seg.common_keyframes ?? []) as { keyframe_list: { id: string; time_offset: number }[] }[]) {
    group.keyframe_list = group.keyframe_list
      .map((k) => ({ ...k, id: newId(), time_offset: k.time_offset - deltaUs }))
      .filter((k) => k.time_offset >= 0 && k.time_offset <= durUs);
  }
  seg.common_keyframes = ((seg.common_keyframes ?? []) as { keyframe_list: unknown[]; id: string }[])
    .filter((g) => g.keyframe_list.length > 0)
    .map((g) => ({ ...g, id: newId() }));
}

/** Cortar/dividir só valem para mídia (vídeo/áudio); legendas têm ferramentas próprias. */
function assertMedia(seg: Segment) {
  if (!seg.source_timerange) throw new Error("Este clipe é um texto/legenda: use as ferramentas de legenda.");
}

export function getSegment(info: DraftInfo, faixa: number, clipe: number): Segment {
  const track = info.tracks[faixa - 1];
  if (!track) throw new Error(`Faixa ${faixa} não existe (o projeto tem ${info.tracks.length}).`);
  const seg = track.segments[clipe - 1];
  if (!seg) throw new Error(`Clipe ${clipe} não existe na faixa ${faixa} (ela tem ${track.segments.length}).`);
  return seg;
}

/**
 * Remove `cortarInicioS` segundos do começo e `cortarFimS` do final de um clipe (tempo da timeline).
 * Os clipes seguintes da mesma faixa andam para a esquerda (fecha o buraco, como a faixa principal do CapCut).
 */
export function trimClip(info: DraftInfo, faixa: number, clipe: number, cortarInicioS: number, cortarFimS: number) {
  if (cortarInicioS < 0 || cortarFimS < 0) throw new Error("Os valores de corte não podem ser negativos (V1 só encurta clipes).");
  const seg = getSegment(info, faixa, clipe);
  assertMedia(seg);
  const speed = seg.speed ?? 1;
  const cutStart = toUs(cortarInicioS);
  const cutEnd = toUs(cortarFimS);
  const removed = cutStart + cutEnd;
  const newDuration = seg.target_timerange.duration - removed;
  if (newDuration < MIN_CLIP_US) {
    throw new Error(
      `O clipe tem ${toSeconds(seg.target_timerange.duration)} s; cortar ${toSeconds(removed)} s deixaria menos de 0,1 s. Para apagar o clipe, use outra ferramenta.`,
    );
  }

  const clipStart = seg.target_timerange.start;
  const oldEnd = clipStart + seg.target_timerange.duration;
  // Na timeline: o clipe fica no mesmo lugar e encurta.
  seg.target_timerange.duration = newDuration;
  // No arquivo de origem: o trecho usado começa depois e termina antes (escalado pela velocidade).
  seg.source_timerange.start += Math.round(cutStart * speed);
  seg.source_timerange.duration = Math.round(newDuration * speed);
  shiftKeyframes(seg, cutStart, newDuration);

  // Fecha o buraco: puxa os clipes seguintes da mesma faixa.
  const track = info.tracks[faixa - 1];
  for (const other of track.segments.slice(clipe)) other.target_timerange.start -= removed;

  // Legendas acompanham: primeiro o trecho do fim (mais tarde no tempo), depois o do início.
  let legendas = 0;
  if (track.type === "video") {
    if (cutEnd > 0) legendas += syncCaptionsRemove(info, oldEnd - cutEnd, oldEnd);
    if (cutStart > 0) legendas += syncCaptionsRemove(info, clipStart, clipStart + cutStart);
  }
  return { removido_s: toSeconds(removed), nova_duracao_s: toSeconds(newDuration), legendas_ajustadas: legendas };
}

// ---------- materiais ----------

/** O CapCut usa UUID v4 em maiúsculas. */
const newId = () => randomUUID().toUpperCase();

type Material = { id: string; [k: string]: unknown };

/** Acha um material pelo id em qualquer lista de `materials` e diz em qual lista está. */
function findMaterial(info: DraftInfo, id: string): { list: Material[]; index: number } | undefined {
  for (const value of Object.values(info.materials)) {
    if (!Array.isArray(value)) continue;
    const index = (value as Material[]).findIndex((m) => m?.id === id);
    if (index >= 0) return { list: value as Material[], index };
  }
  return undefined;
}

/** Clona um material (mesma lista, id novo) e devolve o id novo. Se não existir, devolve o id original. */
function cloneMaterial(info: DraftInfo, id: string): string {
  const found = findMaterial(info, id);
  if (!found) return id;
  const copy = structuredClone(found.list[found.index]);
  copy.id = newId();
  found.list.push(copy);
  return copy.id;
}

/** Todos os ids de material que algum clipe usa. */
function referencedIds(info: DraftInfo): Set<string> {
  const ids = new Set<string>();
  for (const t of info.tracks)
    for (const s of t.segments) {
      ids.add(s.material_id);
      for (const r of s.extra_material_refs ?? []) ids.add(r);
    }
  return ids;
}

/** Remove os materiais do clipe apagado que nenhum outro clipe usa (o CapCut também faz essa limpeza). */
function removeOrphanMaterials(info: DraftInfo, ids: string[]) {
  const stillUsed = referencedIds(info);
  for (const id of ids) {
    if (stillUsed.has(id)) continue;
    const found = findMaterial(info, id);
    if (found) found.list.splice(found.index, 1);
  }
}

// ---------- dividir ----------

/**
 * Divide um clipe no ponto `noTempoS` (posição na TIMELINE, em segundos).
 * Como o CapCut: o novo pedaço ganha cópias próprias do material de vídeo e dos materiais auxiliares.
 */
export function splitClip(info: DraftInfo, faixa: number, clipe: number, noTempoS: number) {
  const seg = getSegment(info, faixa, clipe);
  assertMedia(seg);
  const speed = seg.speed ?? 1;
  const start = seg.target_timerange.start;
  const end = start + seg.target_timerange.duration;
  const at = toUs(noTempoS);
  if (at - start < MIN_CLIP_US || end - at < MIN_CLIP_US) {
    throw new Error(
      `O ponto de divisão precisa ficar dentro do clipe, a pelo menos 0,1 s das pontas (clipe vai de ${toSeconds(start)} s a ${toSeconds(end)} s).`,
    );
  }
  const firstDur = at - start;
  const secondDur = end - at;

  const second = structuredClone(seg);
  second.id = newId();
  second.material_id = cloneMaterial(info, seg.material_id);
  second.extra_material_refs = (seg.extra_material_refs ?? []).map((id) => cloneMaterial(info, id));

  seg.target_timerange.duration = firstDur;
  seg.source_timerange.duration = Math.round(firstDur * speed);

  shiftKeyframes(seg, 0, firstDur);
  shiftKeyframes(second, firstDur, secondDur);
  second.target_timerange = { start: at, duration: secondDur };
  second.source_timerange = {
    start: seg.source_timerange.start + seg.source_timerange.duration,
    duration: Math.round(secondDur * speed),
  };

  info.tracks[faixa - 1].segments.splice(clipe, 0, second);
  return { pedaco_1_s: toSeconds(firstDur), pedaco_2_s: toSeconds(secondDur) };
}

// ---------- remover ----------

/** Apaga um clipe. Com `fecharBuraco`, os clipes seguintes da faixa andam para a esquerda. */
export function removeClip(info: DraftInfo, faixa: number, clipe: number, fecharBuraco: boolean) {
  const seg = getSegment(info, faixa, clipe);
  const track = info.tracks[faixa - 1];
  track.segments.splice(clipe - 1, 1);
  if (fecharBuraco) {
    for (const other of track.segments.slice(clipe - 1)) other.target_timerange.start -= seg.target_timerange.duration;
  }
  removeOrphanMaterials(info, [seg.material_id, ...(seg.extra_material_refs ?? [])]);
  const { start, duration } = seg.target_timerange;
  const legendas = fecharBuraco && track.type === "video" ? syncCaptionsRemove(info, start, start + duration) : 0;
  // Faixa de áudio/texto que ficou vazia some, como no CapCut (a faixa de vídeo principal fica).
  const faixaRemovida = track.segments.length === 0 && track.type !== "video";
  if (faixaRemovida) info.tracks.splice(faixa - 1, 1);
  return { removido_s: toSeconds(duration), legendas_ajustadas: legendas, ...(faixaRemovida ? { faixa_removida: faixa } : {}) };
}

// ---------- mover ----------

/**
 * Muda a ordem de um clipe dentro da faixa e reposiciona os clipes em sequência, sem buracos,
 * a partir do início do primeiro clipe. Pensado para a faixa principal (encadeada).
 */
export function moveClip(info: DraftInfo, faixa: number, clipe: number, paraPosicao: number) {
  getSegment(info, faixa, clipe);
  const track = info.tracks[faixa - 1];
  if (paraPosicao < 1 || paraPosicao > track.segments.length) {
    throw new Error(`Posição ${paraPosicao} inválida: a faixa tem ${track.segments.length} clipes.`);
  }
  // Antes de reordenar: cada legenda fica ligada ao clipe que está embaixo do meio dela.
  const owners = track.type !== "video" ? [] : captionOwners(info, track.segments);
  const oldStart = new Map(track.segments.map((s) => [s, s.target_timerange.start]));
  let cursor = track.segments[0].target_timerange.start;
  const [seg] = track.segments.splice(clipe - 1, 1);
  track.segments.splice(paraPosicao - 1, 0, seg);
  for (const s of track.segments) {
    s.target_timerange.start = cursor;
    cursor += s.target_timerange.duration;
  }
  for (const { caption, owner } of owners) caption.target_timerange.start += owner.target_timerange.start - oldStart.get(owner)!;
  return { de: clipe, para: paraPosicao, legendas_ajustadas: owners.length };
}

// ---------- remover um trecho da timeline ----------

/**
 * Remove o trecho [startUs, endUs) da timeline, dentro de um único clipe, fechando o buraco.
 * Escolhe a operação mais simples: aparar o início, aparar o final, apagar o clipe inteiro, ou dividir 2x e apagar o meio.
 */
export function removeRange(info: DraftInfo, faixa: number, startUs: number, endUs: number) {
  const track = info.tracks[faixa - 1];
  if (!track) throw new Error(`Faixa ${faixa} não existe.`);
  const i = track.segments.findIndex(
    (s) => startUs >= s.target_timerange.start && startUs < s.target_timerange.start + s.target_timerange.duration,
  );
  if (i < 0) throw new Error(`Nenhum clipe na posição ${toSeconds(startUs)} s.`);
  const clipe = i + 1;
  const seg = track.segments[i];
  const clipStart = seg.target_timerange.start;
  const clipEnd = clipStart + seg.target_timerange.duration;
  const end = Math.min(endUs, clipEnd);
  const keepLeft = startUs - clipStart;
  const keepRight = clipEnd - end;
  const s = (us: number) => us / US_PER_SECOND;

  if (keepLeft < MIN_CLIP_US && keepRight < MIN_CLIP_US) return removeClip(info, faixa, clipe, true);
  if (keepLeft < MIN_CLIP_US) return trimClip(info, faixa, clipe, s(end - clipStart), 0);
  if (keepRight < MIN_CLIP_US) return trimClip(info, faixa, clipe, 0, s(clipEnd - startUs));
  splitClip(info, faixa, clipe, s(end));
  splitClip(info, faixa, clipe, s(startUs));
  return removeClip(info, faixa, clipe + 1, true);
}

// ---------- sincronia das legendas ----------

const textSegments = (info: DraftInfo) => info.tracks.filter((t) => t.type === "text");

/**
 * O trecho [a, b) da timeline foi removido e o que vinha depois andou para a esquerda.
 * Ajusta as faixas de texto do mesmo jeito: legenda depois do trecho anda; legenda que cruza encolhe;
 * legenda inteira dentro do trecho é apagada. Devolve quantas legendas mudaram.
 */
export function syncCaptionsRemove(info: DraftInfo, a: number, b: number): number {
  const len = b - a;
  if (len <= 0) return 0;
  let changed = 0;
  const removedIds: string[] = [];
  for (const t of textSegments(info)) {
    t.segments = t.segments.filter((s) => {
      const r = s.target_timerange;
      const start = r.start;
      const end = r.start + r.duration;
      if (end <= a) return true; // antes do corte: não muda
      changed++;
      if (start >= b) {
        r.start -= len; // depois do corte: anda
        return true;
      }
      // cruza o corte: o que estava dentro some
      const newStart = Math.min(start, a);
      const newEnd = end > b ? end - len : a;
      if (newEnd - newStart < MIN_CLIP_US) {
        removedIds.push(s.material_id, ...(s.extra_material_refs ?? []));
        return false;
      }
      r.start = newStart;
      r.duration = newEnd - newStart;
      return true;
    });
  }
  if (removedIds.length) removeOrphanMaterials(info, removedIds);
  return changed;
}

/** Para cada legenda, o clipe da faixa de vídeo que está embaixo do meio dela (se houver). */
function captionOwners(info: DraftInfo, segments: Segment[]) {
  const out: { caption: Segment; owner: Segment }[] = [];
  for (const t of textSegments(info))
    for (const caption of t.segments) {
      const mid = caption.target_timerange.start + caption.target_timerange.duration / 2;
      const owner = segments.find((s) => mid >= s.target_timerange.start && mid < s.target_timerange.start + s.target_timerange.duration);
      if (owner) out.push({ caption, owner });
    }
  return out;
}
