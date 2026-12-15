// Testes de leitura, correção e estilo de legendas, com o fixture de legendas automáticas do CapCut.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "capcut-mcp-leg-"));
process.env.CAPCUT_DRAFTS_DIR = join(work, "drafts");
process.env.CAPCUT_MCP_BACKUPS_DIR = join(work, "backups");
process.env.CAPCUT_MCP_SKIP_RUNNING_CHECK = "1";

const { loadDraft } = await import("../dist/draft.js");
const { captions, describeCaptions, fixCaption, readContent, styleCaptions } = await import("../dist/captions.js");
const { trimClip } = await import("../dist/edit.js");

let n = 0;
async function draft(fixture = "11-legendas") {
  const name = `l${++n}`;
  cpSync(new URL(`../fixtures/${fixture}`, import.meta.url).pathname, join(process.env.CAPCUT_DRAFTS_DIR, name), { recursive: true });
  return (await loadDraft(name)).info;
}

test("lê as 3 legendas automáticas em ordem de tempo", async () => {
  const l = describeCaptions(await draft());
  assert.deepEqual(l.map((x) => x.texto), ["olá este é 1 vídeo de teste", "agora veio 1 pausa curta", "e esta foi 1 pausa longa fim"]);
  assert.deepEqual(l.map((x) => x.inicio_s), [0, 2.7, 4.867]);
});

test("corrigir troca o texto e ajusta o range do estilo", async () => {
  const info = await draft();
  fixCaption(info, 1, "olá este é um vídeo de teste");
  const c = readContent(captions(info)[0].material);
  assert.equal(c.text, "olá este é um vídeo de teste");
  assert.deepEqual(c.styles[0].range, [0, 28]);
  assert.throws(() => fixCaption(info, 9, "x"), /não existe/);
  assert.throws(() => fixCaption(info, 1, "   "), /vazio/);
});

test("estilizar aplica cor, fundo, escala e posição como o CapCut grava", async () => {
  const info = await draft();
  styleCaptions(info, { cor_texto: "#000000", cor_fundo: "#FFDC00", escala: 1.35, posicao_y: -0.29 });
  for (const c of captions(info)) {
    const m = c.material;
    assert.deepEqual(readContent(m).styles[0].fill.content.solid.color, [0, 0, 0]);
    assert.equal(m.text_color, "#000000");
    assert.equal(m.background_color, "#ffdc00");
    assert.equal(m.background_style, 1);
    assert.equal(m.check_flag, 23); // igual ao que o CapCut gravou no diff 13-estilo
    assert.deepEqual(c.segment.clip.scale, { x: 1.35, y: 1.35 });
    assert.equal(c.segment.clip.transform.y, -0.29);
  }
  styleCaptions(info, { cor_fundo: null }, [2]);
  assert.equal(captions(info)[1].material.background_style, 0);
  assert.equal(captions(info)[1].material.check_flag, 7);
  assert.equal(captions(info)[0].material.background_style, 1, "só a legenda 2 mudou");
  assert.throws(() => styleCaptions(info, { cor_texto: "amarelo" }), /Cor inválida/);
  assert.throws(() => styleCaptions(info, { posicao_y: 3 }), /entre -1 e 1/);
});

test("cortar/dividir recusam clipes de legenda", async () => {
  const info = await draft();
  const faixaTexto = info.tracks.findIndex((t) => t.type === "text") + 1;
  assert.throws(() => trimClip(info, faixaTexto, 1, 0.1, 0), /legenda/);
});

// ---------- sincronia: o fixture tem vídeo [0–2.5][2.5–4.833][4.833–9.2] (o CapCut arredondou para quadros)
// e legendas [0–2.267] [2.7–4.6] [4.867–7.467]
const { removeClip, moveClip, removeRange } = await import("../dist/edit.js");
const times = (info) => describeCaptions(info).map((c) => [c.inicio_s, c.fim_s]);

test("remover clipe de vídeo apaga a legenda de dentro e puxa as seguintes", async () => {
  const info = await draft();
  const r = removeClip(info, 1, 2, true); // remove 2.5–4.833 (2,333 s)
  assert.deepEqual(times(info), [[0, 2.267], [2.533, 5.133]]);
  assert.equal(r.legendas_ajustadas, 2);
  assert.equal(info.materials.texts.length, 2, "material da legenda apagada também sai");
});

test("cortar o fim de um clipe encolhe a legenda que cruza e puxa as seguintes", async () => {
  const info = await draft();
  trimClip(info, 1, 1, 0, 0.5); // remove 2.0–2.5
  assert.deepEqual(times(info), [[0, 2], [2.2, 4.1], [4.367, 6.967]]);
});

test("cortar um trecho no meio (como um silêncio) encurta a legenda daquele trecho", async () => {
  const info = await draft();
  removeRange(info, 1, 3_000_000, 3_500_000);
  assert.deepEqual(times(info), [[0, 2.267], [2.7, 4.1], [4.367, 6.967]]);
});

test("mover um clipe leva junto as legendas dele", async () => {
  const info = await draft();
  moveClip(info, 1, 3, 1); // ordem nova: clipe3 (0–4.367), clipe1 (4.367–6.867), clipe2
  assert.deepEqual(times(info), [[0.033, 2.633], [4.367, 6.633], [7.067, 8.967]]);
  assert.deepEqual(describeCaptions(info).map((c) => c.texto.split(" ")[0]), ["e", "olá", "agora"]);
});

test("editar a própria faixa de texto não mexe nas outras legendas", async () => {
  const info = await draft();
  const faixaTexto = info.tracks.findIndex((t) => t.type === "text") + 1;
  removeClip(info, faixaTexto, 1, true);
  assert.equal(describeCaptions(info).length, 2);
});

// ---------- ajuste de tempo (legendas do fixture: [0–2.267] [2.7–4.6] [4.867–7.467], vídeo até 9.2)
const { adjustCaptionTiming } = await import("../dist/captions.js");

test("estender o fim em 0,3 s sem encostar na próxima legenda", async () => {
  const info = await draft();
  adjustCaptionTiming(info, 0.3, 0);
  assert.deepEqual(times(info), [[0, 2.567], [2.7, 4.833], [4.867, 7.767]]);
});

test("extensão grande para 1 quadro antes da próxima e no fim do vídeo", async () => {
  const info = await draft();
  adjustCaptionTiming(info, 2, 0);
  assert.deepEqual(times(info), [[0, 2.667], [2.7, 4.833], [4.867, 9.2]]);
});

test("adiantar o início respeita a legenda anterior e o zero", async () => {
  const info = await draft();
  adjustCaptionTiming(info, 0, 0.5);
  assert.deepEqual(times(info), [[0, 2.267], [2.3, 4.6], [4.633, 7.467]]);
});

test("só as legendas pedidas mudam", async () => {
  const info = await draft();
  adjustCaptionTiming(info, 0.3, 0, [3]);
  assert.deepEqual(times(info), [[0, 2.267], [2.7, 4.6], [4.867, 7.767]]);
  assert.throws(() => adjustCaptionTiming(info, 5, 0), /entre 0 e 2/);
});
