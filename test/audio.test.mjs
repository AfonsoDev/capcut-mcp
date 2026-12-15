// Testes de áudio (Fase 6) sobre o fixture 14-tempo-ajustado (vídeo + legendas, sem música).
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "capcut-mcp-audio-"));
process.env.CAPCUT_DRAFTS_DIR = join(work, "drafts");
process.env.CAPCUT_MCP_BACKUPS_DIR = join(work, "backups");
process.env.CAPCUT_MCP_SKIP_RUNNING_CHECK = "1";

const { loadDraft, saveDraft, computeDuration } = await import("../dist/draft.js");
const { summarize, splitClip, trimClip } = await import("../dist/edit.js");
const { addMusic, setVolume, duck, duckPoints, dbToLinear } = await import("../dist/audio.js");

const media = (f) => new URL(`../fixtures/media/${f}`, import.meta.url).pathname;
const MUSIC = media("musica-teste.mp3");
const skip = existsSync(MUSIC) && existsSync(media("fala-com-pausas.mp4")) ? false : "faltam as mídias de teste";
let n = 0;
async function project() {
  const name = `p${++n}`;
  cpSync(new URL("../fixtures/14-tempo-ajustado", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, name), { recursive: true });
  return name;
}
const volumeKfs = (seg) => seg.common_keyframes.find((k) => k.property_type === "KFTypeVolume")?.keyframe_list ?? [];

test("adicionar_musica: faixa de áudio nova, cortada no fim do vídeo, salva e relida", { skip }, async () => {
  const name = await project();
  const d = await loadDraft(name);
  const r = await addMusic(d.info, MUSIC, { inicioS: 0, volumeDb: -6, cortarNoFimDoVideo: true });
  assert.equal(r.faixa, 3);
  assert.equal(r.cortada, true);
  assert.equal(computeDuration(d.info), 9_200_000);
  await saveDraft(d);
  const again = await loadDraft(name);
  const t = again.info.tracks[2];
  assert.equal(t.type, "audio");
  const seg = t.segments[0];
  assert.ok(Math.abs(seg.volume - dbToLinear(-6)) < 1e-9);
  // todos os materiais referenciados existem
  const ids = new Set(Object.values(again.info.materials).flatMap((l) => (Array.isArray(l) ? l.map((m) => m.id) : [])));
  for (const id of [seg.material_id, ...seg.extra_material_refs]) assert.ok(ids.has(id), `material ${id} faltando`);
  assert.equal(summarize(again.info).faixas[2].clipes[0].volume_db, -6);
});

test("adicionar_musica sem cortar estica o projeto até o fim da música", { skip }, async () => {
  const d = await loadDraft(await project());
  await addMusic(d.info, MUSIC, { inicioS: 1, volumeDb: 0, cortarNoFimDoVideo: false });
  assert.ok(computeDuration(d.info) > 15_000_000);
});

test("ajustar_volume: lê o fixture do CapCut (-20 dB com keyframes) e troca por volume fixo", async () => {
  cpSync(new URL("../fixtures/16-volume", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, "vol"), { recursive: true });
  const d = await loadDraft("vol");
  const before = summarize(d.info).faixas[2].clipes[0];
  assert.equal(before.volume_db, -20.5);
  assert.equal(before.volume_automatico, true);
  const r = setVolume(d.info, 3, undefined, -10);
  assert.equal(r.keyframes_de_volume_removidos, 3);
  assert.equal(summarize(d.info).faixas[2].clipes[0].volume_db, -10);
  assert.equal(summarize(d.info).faixas[2].clipes[0].volume_automatico, undefined);
  assert.throws(() => setVolume(d.info, 2, [1], -10), /legenda/);
});

test("duckPoints: rampas em volta de cada fala; falas próximas viram um trecho só", () => {
  const p = duckPoints([[1_000_000, 2_000_000], [2_200_000, 3_000_000], [6_000_000, 7_000_000]], 300_000, 0.2, 1);
  assert.deepEqual(p, [
    [700_000, 1], [1_000_000, 0.2], [3_000_000, 0.2], [3_300_000, 1],
    [5_700_000, 1], [6_000_000, 0.2], [7_000_000, 0.2], [7_300_000, 1],
  ]);
});

test("ducking: música abaixa nas falas do vídeo de teste e volta nas pausas", { skip }, async () => {
  const name = await project();
  const d = await loadDraft(name);
  await addMusic(d.info, MUSIC, { inicioS: 0, volumeDb: 0, cortarNoFimDoVideo: true });
  // no 1215 as pausas já foram encurtadas (~0,3 s), por isso o mínimo menor
  const r = await duck(d.info, { faixaMusica: 3, faixaVoz: 1, volumeFalaDb: -15, volumeNormalDb: 0, rampaS: 0.1, limiarDb: -35, minSilencioS: 0.2 });
  assert.ok(r.trechos_com_fala.length >= 2, JSON.stringify(r.trechos_com_fala));
  const kfs = volumeKfs(d.info.tracks[2].segments[0]);
  assert.equal(kfs.length, r.keyframes_criados);
  const low = dbToLinear(-15);
  assert.ok(kfs.some((k) => Math.abs(k.values[0] - low) < 1e-9), "tem ponto baixo");
  assert.ok(kfs.some((k) => k.values[0] === 1), "tem ponto normal");
  for (let i = 1; i < kfs.length; i++) assert.ok(kfs[i].time_offset > kfs[i - 1].time_offset, "tempos crescentes");
  assert.ok(kfs.at(-1).time_offset <= d.info.tracks[2].segments[0].target_timerange.duration);
  await assert.rejects(duck(d.info, { faixaMusica: 2, faixaVoz: 1, volumeFalaDb: -15, volumeNormalDb: 0, rampaS: 0.3, limiarDb: -35, minSilencioS: 0.5 }), /não de áudio/);
});

test("cortar/dividir a música mantém os keyframes no lugar certo", async () => {
  cpSync(new URL("../fixtures/16-volume", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, "kf"), { recursive: true });
  const d = await loadDraft("kf");
  // keyframes do CapCut: 1,3 s, 6,033 s, 9,567 s
  splitClip(d.info, 3, 1, 5);
  const [a, b] = d.info.tracks[2].segments;
  assert.deepEqual(volumeKfs(a).map((k) => k.time_offset), [1_300_000]);
  assert.deepEqual(volumeKfs(b).map((k) => k.time_offset), [1_033_333, 4_566_666]);
  trimClip(d.info, 3, 2, 2, 0);
  assert.deepEqual(volumeKfs(d.info.tracks[2].segments[1]).map((k) => k.time_offset), [2_566_666]);
});

test("cortar a música não mexe nas legendas (só o vídeo leva as legendas junto)", async () => {
  cpSync(new URL("../fixtures/16-volume", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, "leg"), { recursive: true });
  const d = await loadDraft("leg");
  const before = JSON.stringify(d.info.tracks[1]);
  trimClip(d.info, 3, 1, 1, 0);
  assert.equal(JSON.stringify(d.info.tracks[1]), before);
});

test("remover o único clipe da música apaga a faixa e os materiais dela", async () => {
  cpSync(new URL("../fixtures/16-volume", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, "rm"), { recursive: true });
  const { removeClip } = await import("../dist/edit.js");
  const d = await loadDraft("rm");
  const r = removeClip(d.info, 3, 1, true);
  assert.equal(r.faixa_removida, 3);
  assert.deepEqual(d.info.tracks.map((t) => t.type), ["video", "text"]);
  assert.equal(d.info.materials.audios.length, 0);
  assert.equal(d.info.materials.beats.length, 0);
});

test("duckPoints: fala que começa no 0 já começa com a música baixa", () => {
  assert.deepEqual(duckPoints([[0, 1_000_000]], 300_000, 0.2, 1), [[0, 0.2], [1_000_000, 0.2], [1_300_000, 1]]);
});

test("ducking com fala desde o 0: o primeiro keyframe é baixo", { skip }, async () => {
  const d = await loadDraft(await project());
  await addMusic(d.info, MUSIC, { inicioS: 0, volumeDb: 0, cortarNoFimDoVideo: true });
  await duck(d.info, { faixaMusica: 3, faixaVoz: 1, volumeFalaDb: -15, volumeNormalDb: 0, rampaS: 0.3, limiarDb: -35, minSilencioS: 0.2 });
  const kfs = volumeKfs(d.info.tracks[2].segments[0]);
  assert.equal(kfs[0].time_offset, 0);
  assert.ok(Math.abs(kfs[0].values[0] - dbToLinear(-15)) < 1e-9);
});
