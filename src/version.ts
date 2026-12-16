import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { projectDir } from "./draft.js";

/** Versão do CapCut desktop em que o formato foi estudado e os testes foram feitos. */
export const TESTED_VERSION = "10.0.0";

/** Caminho do app. Pode ser trocado pela env CAPCUT_APP. */
export const APP_PATH = process.env.CAPCUT_APP ?? "/Applications/CapCut.app";

let installed: Promise<string | null> | undefined;

/** Versão do CapCut instalado (lida do Info.plist uma vez). null se não achar. */
export function installedVersion(): Promise<string | null> {
  installed ??= promisify(execFile)("plutil", [
    "-extract", "CFBundleShortVersionString", "raw", "-o", "-", join(APP_PATH, "Contents", "Info.plist"),
  ]).then(({ stdout }) => stdout.trim() || null, () => null);
  return installed;
}

/** Versão do CapCut que salvou o projeto pela última vez. */
export function projectVersion(info: Record<string, unknown>): string | null {
  const pick = (k: string) => (info[k] as { app_version?: string } | undefined)?.app_version;
  return pick("last_modified_platform") ?? pick("platform") ?? null;
}

export function versionWarnings(app: string | null, project: string | null): string[] {
  const out: string[] = [];
  if (app && app !== TESTED_VERSION) {
    out.push(`O CapCut instalado é a versão ${app}, mas este MCP foi testado na ${TESTED_VERSION}. O formato pode ter mudado: confira o resultado no CapCut e use restaurar_backup se algo abrir errado.`);
  }
  if (project && project !== TESTED_VERSION && project !== app) {
    out.push(`O projeto foi salvo pelo CapCut ${project}, e este MCP foi testado na ${TESTED_VERSION}. Confira o resultado no CapCut.`);
  }
  return out;
}

/** Avisos para um projeto. Nunca lança: o aviso não pode impedir a ferramenta de funcionar. */
export async function warningsFor(projeto?: string): Promise<string[]> {
  let project: string | null = null;
  if (projeto) {
    try {
      project = projectVersion(JSON.parse(await readFile(join(projectDir(projeto), "draft_info.json"), "utf8")));
    } catch {
      // projeto inválido: a própria ferramenta dá o erro
    }
  }
  return versionWarnings(await installedVersion(), project);
}
