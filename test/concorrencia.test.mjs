// Regressão: o Claude pode chamar várias ferramentas de edição ao mesmo tempo.
// Antes da fila de edições, 3 correções simultâneas deixavam o projeto inconsistente (só 1 aplicada,
// e a raiz diferente da cópia em Timelines/). Aqui as 3 vão juntas para o servidor real.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";

test("3 edições simultâneas são todas aplicadas e as cópias ficam iguais", async () => {
  const work = mkdtempSync(join(tmpdir(), "capcut-mcp-conc-"));
  const drafts = join(work, "drafts");
  const dir = join(drafts, "leg");
  cpSync(new URL("../fixtures/11-legendas", import.meta.url).pathname, dir, { recursive: true });

  const server = spawn("node", [new URL("../dist/server.js", import.meta.url).pathname], {
    env: { ...process.env, CAPCUT_DRAFTS_DIR: drafts, CAPCUT_MCP_BACKUPS_DIR: join(work, "backups"), CAPCUT_MCP_SKIP_RUNNING_CHECK: "1" },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const replies = new Map();
  const done = new Promise((resolve) => {
    createInterface({ input: server.stdout }).on("line", (line) => {
      const m = JSON.parse(line);
      if (m.id > 0) replies.set(m.id, m.result);
      if (replies.size === 3) resolve();
    });
  });
  const send = (o) => server.stdin.write(JSON.stringify(o) + "\n");
  send({ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } });
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const novos = ["olá este é um vídeo de teste", "agora veio uma pausa curta", "e esta foi uma pausa longa fim"];
  novos.forEach((texto, i) =>
    send({ jsonrpc: "2.0", id: i + 1, method: "tools/call", params: { name: "corrigir_legenda", arguments: { projeto: "leg", legenda: i + 1, texto } } }),
  );
  await done;
  server.kill();

  for (const [id, r] of replies) assert.ok(!r.isError, `edição ${id} falhou: ${r.content[0].text}`);
  const root = readFileSync(join(dir, "draft_info.json"), "utf8");
  const tl = readdirSync(join(dir, "Timelines"), { withFileTypes: true }).find((e) => e.isDirectory()).name;
  assert.equal(readFileSync(join(dir, "Timelines", tl, "draft_info.json"), "utf8"), root, "raiz e Timelines/ iguais");
  const textos = JSON.parse(root).materials.texts.map((t) => JSON.parse(t.content).text).sort();
  assert.deepEqual(textos, [...novos].sort());
  assert.ok(!readdirSync(dir).some((f) => f.includes("mcp-tmp")), "nenhum temporário sobrando");
});
