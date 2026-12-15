// Testes das ferramentas de edição contra cópias dos fixtures (nunca no CapCut real).
// Rodar: npm test
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "capcut-mcp-test-"));
process.env.CAPCUT_DRAFTS_DIR = join(work, "drafts");
process.env.CAPCUT_MCP_BACKUPS_DIR = join(work, "backups");
process.env.CAPCUT_MCP_SKIP_RUNNING_CHECK = "1"; // os testes não dependem do CapCut estar fechado

const { loadDraft, saveDraft, listBackups, restoreBackup } = await import("../dist/draft.js");
const { splitClip, removeClip, moveClip, trimClip, summarize } = await import("../dist/edit.js");

const FIXTURE = new URL("../fixtures/01-trim", import.meta.url).pathname; // 1 clipe de 5,033 s
let n = 0;
function freshProject() {
  const name = `p${++n}`;
  cpSync(FIXTURE, join(process.env.CAPCUT_DRAFTS_DIR, name), { recursive: true });
  return name;
}
const clips = (info) => summarize(info).faixas[0].clipes.map((c) => [c.inicio_s, c.fim_s, ...c.trecho_do_arquivo_s]);
const AUX = ["speeds", "placeholder_infos", "canvases", "material_animations", "sound_channel_mappings", "material_colors", "vocal_separations"];

/** Cada clipe tem material e auxiliares próprios, existentes, e nada sobra órfão. */
function assertMaterialsConsistent(info) {
  const segs = info.tracks[0].segments;
  const used = segs.flatMap((s) => [s.material_id, ...s.extra_material_refs]);
  assert.equal(new Set(used).size, used.length, "ids de material repetidos entre clipes");
  assert.equal(info.materials.videos.length, segs.length, "um material de vídeo por clipe");
  for (const k of AUX) assert.equal(info.materials[k].length, segs.length, `${k}: um por clipe`);
  const allIds = new Set(Object.values(info.materials).filter(Array.isArray).flat().map((m) => m.id));
  for (const id of used) assert.ok(allIds.has(id), `material ${id} referenciado mas inexistente`);
}

test("dividir duas vezes gera 3 clipes encadeados com materiais próprios", async () => {
  const p = freshProject();
  const d = await loadDraft(p);
  splitClip(d.info, 1, 1, 2);
  splitClip(d.info, 1, 2, 3.5);
  assert.deepEqual(clips(d.info), [
    [0, 2, 0.1, 2.1],
    [2, 3.5, 2.1, 3.6],
    [3.5, 5.033, 3.6, 5.133],
  ]);
  assertMaterialsConsistent(d.info);
  await saveDraft(d);
  const disk = await loadDraft(p);
  assert.equal(disk.info.tracks[0].segments.length, 3);
  assert.equal(disk.mirrorPaths.length, 1, "cópia em Timelines/ continua espelhada");
});

test("mover o último clipe para o começo reencadeia sem buracos", async () => {
  const d = await loadDraft(freshProject());
  splitClip(d.info, 1, 1, 2);
  splitClip(d.info, 1, 2, 3.5);
  moveClip(d.info, 1, 3, 1);
  assert.deepEqual(clips(d.info), [
    [0, 1.533, 3.6, 5.133],
    [1.533, 3.533, 0.1, 2.1],
    [3.533, 5.033, 2.1, 3.6],
  ]);
});

test("remover o clipe do meio fecha o buraco e limpa os materiais", async () => {
  const d = await loadDraft(freshProject());
  splitClip(d.info, 1, 1, 2);
  splitClip(d.info, 1, 2, 3.5);
  removeClip(d.info, 1, 2, true);
  assert.deepEqual(clips(d.info), [
    [0, 2, 0.1, 2.1],
    [2, 3.533, 3.6, 5.133],
  ]);
  assertMaterialsConsistent(d.info);
});

test("remover sem fechar o buraco mantém a posição dos seguintes", async () => {
  const d = await loadDraft(freshProject());
  splitClip(d.info, 1, 1, 2);
  removeClip(d.info, 1, 1, false);
  assert.deepEqual(clips(d.info), [[2, 5.033, 2.1, 5.133]]);
});

test("salvar atualiza duração na raiz, em Timelines/ e nos metadados", async () => {
  const p = freshProject();
  const d = await loadDraft(p);
  trimClip(d.info, 1, 1, 0, 1);
  await saveDraft(d);
  const dir = join(process.env.CAPCUT_DRAFTS_DIR, p);
  const root = readFileSync(join(dir, "draft_info.json"), "utf8");
  const meta = JSON.parse(readFileSync(join(dir, "draft_meta_info.json"), "utf8"));
  assert.equal(JSON.parse(root).duration, 4033333);
  assert.equal(meta.tm_duration, 4033333);
  assert.equal(readFileSync(d.mirrorPaths[0], "utf8"), root);
});

test("restaurar backup desfaz a última edição", async () => {
  const p = freshProject();
  const d = await loadDraft(p);
  splitClip(d.info, 1, 1, 2);
  await saveDraft(d);
  assert.equal((await loadDraft(p)).info.tracks[0].segments.length, 2);
  await restoreBackup(p);
  const back = await loadDraft(p);
  assert.equal(back.info.tracks[0].segments.length, 1);
  assert.equal(back.mirrorPaths.length, 1);
  assert.equal((await listBackups(p)).length, 2, "o estado antes de restaurar também vira backup");
});

test("erros: pontos inválidos e projeto fora da pasta", async () => {
  const d = await loadDraft(freshProject());
  assert.throws(() => splitClip(d.info, 1, 1, 0.05), /dentro do clipe/);
  assert.throws(() => splitClip(d.info, 1, 1, 99), /dentro do clipe/);
  assert.throws(() => moveClip(d.info, 1, 1, 5), /inválida/);
  assert.throws(() => removeClip(d.info, 1, 3, true), /não existe/);
  await assert.rejects(() => loadDraft("../fora"), /inválido/);
});
