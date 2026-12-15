import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const BACKUPS_DIR =
  process.env.CAPCUT_MCP_BACKUPS_DIR ?? join(homedir(), "Library", "Application Support", "capcut-mcp", "backups");

/** true se o app CapCut está rodando (o salvamento automático dele sobrescreveria nossa edição). */
export async function isCapCutRunning(): Promise<boolean> {
  if (process.env.CAPCUT_MCP_SKIP_RUNNING_CHECK === "1") return false; // só para testes
  try {
    await run("pgrep", ["-x", "CapCut"]);
    return true;
  } catch {
    return false; // pgrep sai com código 1 quando não encontra o processo
  }
}

/** true se existe algum arquivo *.locked na pasta do projeto. */
export async function hasLockFile(projectDir: string): Promise<boolean> {
  const files = await readdir(projectDir);
  return files.some((f) => f.endsWith(".locked"));
}

/** Copia os arquivos que vamos alterar para backups/<projeto>/<timestamp>/ e retorna a pasta do backup. */
export async function backupFiles(projectDir: string, files: string[]): Promise<string> {
  // Data primeiro (ordena por tempo) + sufixo aleatório (dois backups no mesmo milissegundo não se misturam).
  const stamp = `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 4)}`;
  const dest = join(BACKUPS_DIR, basename(projectDir), stamp);
  for (const file of files) {
    const target = join(dest, relative(projectDir, file));
    await mkdir(dirname(target), { recursive: true });
    await copyFile(file, target);
  }
  return dest;
}

/** Escreve num arquivo temporário e renomeia: o arquivo nunca fica pela metade. */
export async function atomicWrite(path: string, content: string): Promise<void> {
  const tmp = `${path}.mcp-tmp-${process.pid}-${randomUUID()}`; // nome único: duas gravações nunca dividem o mesmo temporário
  await writeFile(tmp, content, "utf8");
  await rename(tmp, path);
}
