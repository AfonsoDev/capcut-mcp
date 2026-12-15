// Takes repetidos (T5.6): usa as legendas para achar frases regravadas.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "capcut-mcp-takes-"));
process.env.CAPCUT_DRAFTS_DIR = join(work, "drafts");
process.env.CAPCUT_MCP_BACKUPS_DIR = join(work, "backups");
process.env.CAPCUT_MCP_SKIP_RUNNING_CHECK = "1";

const { loadDraft, computeDuration } = await import("../dist/draft.js");
const { describeCaptions, fixCaption } = await import("../dist/captions.js");
const { words, similarity, findRepeatedTakes, removeRepeatedTakes } = await import("../dist/takes.js");

let n = 0;
async function draft() {
  const name = `t${++n}`;
  cpSync(new URL("../fixtures/14-tempo-ajustado", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, name), { recursive: true });
  return (await loadDraft(name)).info;
}

test("words/similarity: ignora acento e pontuação; exige mesma primeira palavra", () => {
  assert.deepEqual(words("Olá, este É um vídeo!"), ["ola", "este", "e", "um", "video"]);
  assert.equal(similarity(words("olá este é um"), words("olá, este é um vídeo de teste")), 1);
  assert.equal(similarity(words("este é um"), words("olá este é um")), 0);
  assert.equal(similarity(words("olá"), words("olá tudo bem")), 0, "take de 1 palavra não conta");
  assert.ok(similarity(words("olá esse é um vídeo"), words("olá este é um vídeo de teste")) >= 0.7);
});

test("sem frases parecidas, nada é encontrado (legendas reais do 1215)", async () => {
  assert.deepEqual(findRepeatedTakes(await draft(), 0.7), []);
});

test("remove o take descartado (do início dele até a regravação), legenda sai junto", async () => {
  const info = await draft();
  // legenda 1 (0,033–2,933) vira um começo abandonado da legenda 2 (que começa em 4,367)
  fixCaption(info, 1, "Olá, este é um");
  const takes = findRepeatedTakes(info, 0.7);
  assert.equal(takes.length, 1);
  assert.deepEqual(takes[0].legendas, [1]);
  assert.equal(takes[0].repetida_em, 2);
  removeRepeatedTakes(info, 1, takes);
  assert.equal(computeDuration(info), 4_833_334);
  const caps = describeCaptions(info);
  assert.deepEqual(caps.map((c) => c.texto), ["olá este é um vídeo de teste", "agora veio uma pausa curta"]);
  assert.equal(caps[0].inicio_s, 0);
});

test("três tentativas seguidas: só a última fica", async () => {
  const info = await draft();
  fixCaption(info, 1, "agora veio");
  fixCaption(info, 2, "agora veio uma");
  const takes = findRepeatedTakes(info, 0.7);
  assert.deepEqual(takes.map((t) => t.legendas), [[1], [2]]);
  removeRepeatedTakes(info, 1, takes);
  assert.deepEqual(describeCaptions(info).map((c) => c.texto), ["agora veio uma pausa curta"]);
  assert.throws(() => removeRepeatedTakes(info, 2, takes), /faixa do vídeo/);
});

test("CapCut real (fixture 20-takes): frase quebrada em 2 legendas é reconhecida como take", async () => {
  cpSync(new URL("../fixtures/20-takes", import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, "real"), { recursive: true });
  const { info } = await loadDraft("real");
  const takes = findRepeatedTakes(info, 0.7);
  assert.deepEqual(takes.map((t) => [t.legendas, t.repetida_em]), [[[1, 2], 3], [[5], 6]]);
  removeRepeatedTakes(info, 1, takes);
  assert.deepEqual(describeCaptions(info).map((c) => c.texto), [
    "bom dia", "hoje vamos falar sobre edição de vídeo", "o primeiro passo é cortar as pausas", "obrigado por assistir",
  ]);
  assert.equal(describeCaptions(info)[0].inicio_s, 0.1);
});
