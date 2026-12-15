// adicionar_midia: coloca vídeo no fim da faixa, usando o modelo templates/video.json.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "capcut-mcp-midia-"));
process.env.CAPCUT_DRAFTS_DIR = join(work, "drafts");
process.env.CAPCUT_MCP_BACKUPS_DIR = join(work, "backups");
process.env.CAPCUT_MCP_SKIP_RUNNING_CHECK = "1";

const { loadDraft, saveDraft, computeDuration } = await import("../dist/draft.js");
const { summarize } = await import("../dist/edit.js");
const { addMedia } = await import("../dist/media.js");

const media = (f) => new URL(`../fixtures/media/${f}`, import.meta.url).pathname;
const VIDEO = media("fala-com-takes.mp4");
const skip = existsSync(VIDEO) && existsSync(media("musica-teste.mp3")) ? false : "faltam as mídias de teste";
let n = 0;
const copy = () => {
  const name = `m${++n}`;
  cpSync(new URL("../fixtures/14-tempo-ajustado", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, name), { recursive: true });
  return name;
};
const allIds = (info) => new Set(Object.values(info.materials).flatMap((l) => (Array.isArray(l) ? l.map((m) => m?.id) : [])));

test("adiciona no fim da faixa de vídeo, salva e relê; legendas não mudam", { skip }, async () => {
  const name = copy();
  const d = await loadDraft(name);
  const caps = JSON.stringify(d.info.tracks[1]);
  const r = await addMedia(d.info, VIDEO);
  assert.deepEqual([r.faixa, r.faixa_nova, r.clipe, r.inicio_s, r.resolucao, r.tem_audio], [1, false, 4, 9.2, "1280x720", true]);
  assert.equal(computeDuration(d.info), 9_200_000 + 19_600_000);
  assert.equal(JSON.stringify(d.info.tracks[1]), caps);
  await saveDraft(d);
  const again = await loadDraft(name);
  const seg = again.info.tracks[0].segments[3];
  const ids = allIds(again.info);
  for (const id of [seg.material_id, ...seg.extra_material_refs]) assert.ok(ids.has(id), `material ${id} faltando`);
  assert.equal(summarize(again.info).faixas[0].clipes[3].arquivo, "fala-com-takes.mp4");
});

test("projeto vazio: cria a faixa de vídeo em cima", { skip }, async () => {
  const d = await loadDraft(copy());
  d.info.tracks = d.info.tracks.filter((t) => t.type !== "video");
  const r = await addMedia(d.info, VIDEO);
  assert.equal(r.faixa_nova, true);
  assert.equal(r.inicio_s, 0);
  assert.deepEqual(d.info.tracks.map((t) => t.type), ["video", "text"]);
});

test("recusa áudio, faixa errada e arquivo inexistente", { skip }, async () => {
  const d = await loadDraft(copy());
  await assert.rejects(addMedia(d.info, media("musica-teste.mp3")), /adicionar_musica/);
  await assert.rejects(addMedia(d.info, VIDEO, 2), /faixa de vídeo/);
  await assert.rejects(addMedia(d.info, "/nao/existe.mp4"), /não encontrado/);
});

test("projeto vazio de verdade (fixture 30-vazio, criado no CapCut 10)", { skip }, async () => {
  cpSync(new URL("../fixtures/30-vazio", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, "vazio"), { recursive: true });
  const d = await loadDraft("vazio");
  assert.equal(d.info.tracks.length, 0);
  await addMedia(d.info, VIDEO);
  await saveDraft(d);
  const again = await loadDraft("vazio");
  assert.equal(again.mirrorPaths.length, 1);
  assert.equal(computeDuration(again.info), 19_600_000);
});
