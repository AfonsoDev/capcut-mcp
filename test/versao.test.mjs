import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { projectVersion, TESTED_VERSION, versionWarnings } from "../dist/version.js";

test("sem aviso quando app e projeto são a versão testada", () => {
  assert.deepEqual(versionWarnings(TESTED_VERSION, TESTED_VERSION), []);
  assert.deepEqual(versionWarnings(null, null), []);
});

test("avisa quando o app instalado é outra versão", () => {
  const w = versionWarnings("11.0.0", "11.0.0");
  assert.equal(w.length, 1);
  assert.match(w[0], /11\.0\.0.*testado na 10\.0\.0/);
});

test("avisa quando o projeto foi salvo por outra versão", () => {
  const w = versionWarnings(TESTED_VERSION, "9.8.0");
  assert.equal(w.length, 1);
  assert.match(w[0], /projeto foi salvo pelo CapCut 9\.8\.0/);
});

test("todas as fixtures são da versão testada (atualize ao gravar fixtures numa versão nova)", async () => {
  for (const f of await readdir("fixtures")) {
    const info = JSON.parse(await readFile(`fixtures/${f}/draft_info.json`, "utf8").catch(() => "null"));
    if (info) assert.equal(projectVersion(info), TESTED_VERSION, f);
  }
});
