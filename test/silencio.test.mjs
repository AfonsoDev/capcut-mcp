// Testes da detecção/remoção de silêncio com o vídeo gerado por scripts/gerar-video-teste.sh
// (fala com pausas conhecidas de ~1,7 s e ~2,2 s). Rodar: npm test
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "capcut-mcp-silence-"));
process.env.CAPCUT_DRAFTS_DIR = join(work, "drafts");
process.env.CAPCUT_MCP_BACKUPS_DIR = join(work, "backups");
process.env.CAPCUT_MCP_SKIP_RUNNING_CHECK = "1";

const { loadDraft } = await import("../dist/draft.js");
const { summarize } = await import("../dist/edit.js");
const { applyMargin, detectSilences, removeSilences } = await import("../dist/silence.js");

const VIDEO = new URL("../fixtures/media/fala-com-pausas.mp4", import.meta.url).pathname;
const VIDEO_US = 12_466_667;
const skip = existsSync(VIDEO) ? false : "rode antes: sh scripts/gerar-video-teste.sh";

/** Projeto de 1 clipe apontando para o vídeo de teste (feito a partir do fixture 01-trim). */
function project() {
  const dir = join(process.env.CAPCUT_DRAFTS_DIR, "fala");
  cpSync(new URL("../fixtures/01-trim", import.meta.url).pathname, dir, { recursive: true });
  const info = JSON.parse(readFileSync(join(dir, "draft_info.json"), "utf8"));
  Object.assign(info.materials.videos[0], { path: VIDEO, duration: VIDEO_US, width: 1280, height: 720 });
  const seg = info.tracks[0].segments[0];
  seg.source_timerange = { start: 0, duration: VIDEO_US };
  seg.target_timerange = { start: 0, duration: VIDEO_US };
  info.duration = VIDEO_US;
  const json = JSON.stringify(info);
  writeFileSync(join(dir, "draft_info.json"), json);
  for (const t of ["Timelines/3A9F6B71-C78A-4B88-B370-625420739597/draft_info.json"]) writeFileSync(join(dir, t), json);
  return "fala";
}
const OPT = { limiarDb: -35, minSilencioS: 0.5 };
const near = (a, b, tol = 0.05) => assert.ok(Math.abs(a - b) <= tol, `${a} ≉ ${b}`);

test("detecta as duas pausas do vídeo de teste", { skip }, async () => {
  const { info } = await loadDraft(project());
  const s = await detectSilences(info, 1, OPT);
  assert.equal(s.length, 2);
  near(s[0].start / 1e6, 2.33);
  near(s[0].end / 1e6, 4.02);
  near(s[1].start / 1e6, 6.07);
  near(s[1].end / 1e6, 8.26);
});

test("remove as pausas com margem: 3 clipes encadeados, falas preservadas", { skip }, async () => {
  const { info } = await loadDraft(project());
  const cuts = applyMargin(await detectSilences(info, 1, OPT), 0.15);
  const r = removeSilences(info, 1, cuts);
  near(r.removido_s, 3.28, 0.08);
  const clips = summarize(info).faixas[0].clipes;
  assert.equal(clips.length, 3);
  near(summarize(info).duracao_s, 12.467 - r.removido_s, 0.01);
  for (let i = 1; i < clips.length; i++) assert.equal(clips[i].inicio_s, clips[i - 1].fim_s, "sem buracos");
  // cada pedaço começa no arquivo onde a fala volta (fim do silêncio − margem)
  near(clips[1].trecho_do_arquivo_s[0], 4.02 - 0.15);
  near(clips[2].trecho_do_arquivo_s[0], 8.26 - 0.15);
  // e o pedaço anterior termina onde a pausa começou (+ margem)
  near(clips[0].trecho_do_arquivo_s[1], 2.33 + 0.15);
  near(clips[1].trecho_do_arquivo_s[1], 6.07 + 0.15);
});

test("pausas mais curtas que o mínimo são ignoradas", { skip }, async () => {
  const { info } = await loadDraft(project());
  const s = await detectSilences(info, 1, { limiarDb: -35, minSilencioS: 3 });
  assert.equal(s.length, 0);
});
