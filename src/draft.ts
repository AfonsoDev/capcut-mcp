import { readdir, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { DRAFTS_DIR } from "./drafts.js";
import { atomicWrite, BACKUPS_DIR, backupFiles, hasLockFile, isCapCutRunning } from "./safety.js";

export interface TimeRange {
  start: number;
  duration: number;
}
export interface Segment {
  id: string;
  material_id: string;
  source_timerange: TimeRange;
  target_timerange: TimeRange;
  speed?: number;
  volume?: number;
  extra_material_refs?: string[];
  [k: string]: unknown;
}
export interface Track {
  id?: string;
  type: string;
  segments: Segment[];
  [k: string]: unknown;
}
export interface DraftInfo {
  duration: number;
  tracks: Track[];
  materials: Record<string, unknown>;
  [k: string]: unknown;
}

export interface LoadedDraft {
  dir: string;
  info: DraftInfo;
  /** Cópias em Timelines/<id>/draft_info.json que estavam idênticas à raiz: são gravadas junto. */
  mirrorPaths: string[];
}

/** Resolve a pasta do projeto, impedindo nomes como "../algo" que saiam da pasta de drafts. */
export function projectDir(name: string): string {
  const dir = resolve(DRAFTS_DIR, name);
  if (!dir.startsWith(resolve(DRAFTS_DIR) + sep) || name.startsWith(".")) {
    throw new Error(`Nome de projeto inválido: ${name}`);
  }
  return dir;
}

export async function loadDraft(name: string): Promise<LoadedDraft> {
  const dir = projectDir(name);
  const rootRaw = await readFile(join(dir, "draft_info.json"), "utf8").catch(() => {
    throw new Error(`Projeto "${name}" não encontrado (sem draft_info.json).`);
  });
  const info = JSON.parse(rootRaw) as DraftInfo;
  validate(info);

  const mirrorPaths: string[] = [];
  const timelinesDir = join(dir, "Timelines");
  const ids = await readdir(timelinesDir, { withFileTypes: true }).catch(() => []);
  let otherCopies = 0;
  for (const e of ids) {
    if (!e.isDirectory()) continue;
    const p = join(timelinesDir, e.name, "draft_info.json");
    const raw = await readFile(p, "utf8").catch(() => null);
    if (raw === null) continue;
    if (raw === rootRaw) mirrorPaths.push(p);
    else otherCopies++;
  }
  if (otherCopies > 0 && mirrorPaths.length === 0) {
    throw new Error(
      "As cópias em Timelines/ estão diferentes da timeline principal. Abra e feche o projeto no CapCut para sincronizar, depois tente de novo.",
    );
  }
  return { dir, info, mirrorPaths };
}

/** Checagem mínima de estrutura antes de ler ou gravar. */
export function validate(info: DraftInfo): void {
  if (!Array.isArray(info.tracks) || typeof info.materials !== "object" || info.materials === null) {
    throw new Error("draft_info.json com estrutura inesperada (sem tracks/materials).");
  }
  for (const t of info.tracks) {
    for (const s of t.segments ?? []) {
      // Legendas e textos não têm trecho de arquivo: source_timerange é null.
      const ranges = s.source_timerange === null ? [s.target_timerange] : [s.source_timerange, s.target_timerange];
      for (const r of ranges) {
        if (!r || !Number.isFinite(r.start) || !Number.isFinite(r.duration) || r.start < 0 || r.duration <= 0) {
          throw new Error(`Clipe ${s.id} com tempo inválido.`);
        }
      }
    }
  }
}

/** Fim do último clipe de todas as faixas. */
export function computeDuration(info: DraftInfo): number {
  let end = 0;
  for (const t of info.tracks)
    for (const s of t.segments) end = Math.max(end, s.target_timerange.start + s.target_timerange.duration);
  return end;
}

/**
 * Salva com segurança: recusa se o CapCut estiver aberto ou houver .locked, faz backup,
 * atualiza as durações e grava raiz + cópias em Timelines/ + draft_meta_info.json.
 */
export async function saveDraft(d: LoadedDraft): Promise<{ backup: string }> {
  if (await isCapCutRunning()) {
    throw new Error("O CapCut está aberto. Feche com Cmd+Q antes de editar (o salvamento automático dele sobrescreveria a edição).");
  }
  if (await hasLockFile(d.dir)) throw new Error("O projeto tem um arquivo .locked: o CapCut pode estar usando ele.");

  d.info.duration = computeDuration(d.info);
  validate(d.info);

  const rootPath = join(d.dir, "draft_info.json");
  const metaPath = join(d.dir, "draft_meta_info.json");
  const backup = await backupFiles(d.dir, [rootPath, metaPath, ...d.mirrorPaths]);

  const meta = JSON.parse(await readFile(metaPath, "utf8")) as Record<string, unknown>;
  meta.tm_duration = d.info.duration;
  meta.tm_draft_modified = Date.now() * 1000; // microssegundos, como o CapCut grava

  const json = JSON.stringify(d.info);
  await atomicWrite(rootPath, json);
  for (const p of d.mirrorPaths) await atomicWrite(p, json);
  await atomicWrite(metaPath, JSON.stringify(meta));
  return { backup };
}

// ---------- backups ----------

async function backupRoot(name: string): Promise<string> {
  projectDir(name); // valida o nome
  return join(BACKUPS_DIR, name);
}

/** Backups de um projeto, do mais recente para o mais antigo. */
export async function listBackups(name: string): Promise<string[]> {
  const dirs = await readdir(await backupRoot(name)).catch(() => [] as string[]);
  return dirs.filter((d) => !d.startsWith(".")).sort().reverse();
}

/** Lista recursiva de arquivos dentro de uma pasta de backup (caminhos relativos). */
async function filesIn(dir: string, prefix = ""): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(dir, prefix), { withFileTypes: true })) {
    const rel = join(prefix, e.name);
    if (e.isDirectory()) out.push(...(await filesIn(dir, rel)));
    else out.push(rel);
  }
  return out;
}

/**
 * Restaura um backup (o mais recente se `stamp` não for informado).
 * Antes, faz backup do estado atual, para que a restauração também possa ser desfeita.
 */
export async function restoreBackup(name: string, stamp?: string): Promise<{ restaurado: string; backup_do_estado_atual: string }> {
  if (await isCapCutRunning()) throw new Error("O CapCut está aberto. Feche com Cmd+Q antes de restaurar.");
  const dir = projectDir(name);
  const all = await listBackups(name);
  const chosen = stamp ?? all[0];
  if (!chosen || !all.includes(chosen)) throw new Error(`Backup não encontrado. Disponíveis: ${all.join(", ") || "nenhum"}`);

  const src = join(BACKUPS_DIR, name, chosen);
  const rel = await filesIn(src);
  const current = await backupFiles(dir, rel.map((r) => join(dir, r)));
  for (const r of rel) await atomicWrite(join(dir, r), await readFile(join(src, r), "utf8"));
  return { restaurado: chosen, backup_do_estado_atual: current.split("/").pop()! };
}
