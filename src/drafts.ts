import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

/** Pasta onde o CapCut desktop (macOS) guarda os projetos. Pode ser trocada pela env CAPCUT_DRAFTS_DIR. */
export const DRAFTS_DIR =
  process.env.CAPCUT_DRAFTS_DIR ??
  join(homedir(), "Movies", "CapCut", "User Data", "Projects", "com.lveditor.draft");

/** O CapCut guarda tempos em microssegundos. */
export const US_PER_SECOND = 1_000_000;
export const toSeconds = (us: number) => Math.round((us / US_PER_SECOND) * 1000) / 1000;

export interface ProjectSummary {
  nome: string;
  duracao_s: number;
  modificado_em: string;
}

/** Lista os projetos (pastas com draft_info.json), ignorando a lixeira e arquivos soltos. */
export async function listProjects(): Promise<ProjectSummary[]> {
  const entries = await readdir(DRAFTS_DIR, { withFileTypes: true });
  const projects: ProjectSummary[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith(".")) continue;
    const infoPath = join(DRAFTS_DIR, e.name, "draft_info.json");
    try {
      const [raw, st] = await Promise.all([readFile(infoPath, "utf8"), stat(infoPath)]);
      const info = JSON.parse(raw) as { duration?: number };
      projects.push({
        nome: e.name,
        duracao_s: toSeconds(info.duration ?? 0),
        modificado_em: st.mtime.toISOString(),
      });
    } catch {
      // pasta sem draft_info.json válido: não é um projeto
    }
  }
  return projects.sort((a, b) => b.modificado_em.localeCompare(a.modificado_em));
}
