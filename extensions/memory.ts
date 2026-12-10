import { readFile, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { getAgentDir, type ExtensionAPI, type ExtensionCommandContext } from "@earendil-works/pi-coding-agent";

type MemoryFile = { path: string; label: string };

function scope(path: string, cwd: string, agentDir: string): string {
  if (dirname(path) === resolve(agentDir)) return "User instructions";
  if (dirname(path) === resolve(cwd)) return "Project instructions";
  return "Parent or additional instructions";
}

async function memoryFiles(ctx: ExtensionCommandContext): Promise<MemoryFile[]> {
  const options = ctx.getSystemPromptOptions();
  const agentDir = resolve(getAgentDir());
  const cwd = resolve(ctx.cwd);
  const files: MemoryFile[] = [];
  const seen = new Set<string>();
  for (const file of options.contextFiles ?? []) {
    const path = resolve(file.path);
    if (seen.has(path)) continue;
    seen.add(path);
    files.push({ path, label: `${scope(path, cwd, agentDir)} · ${path}` });
  }
  // Prompt inputs expose content, but not its originating path. Match the
  // documented candidate files and label matches as possible rather than certain.
  for (const name of ["SYSTEM.md", "APPEND_SYSTEM.md"]) {
    const configured = name === "SYSTEM.md" ? options.customPrompt : options.appendSystemPrompt;
    if (!configured) continue;
    const candidates = [join(agentDir, name)];
    if (ctx.isProjectTrusted()) candidates.unshift(join(cwd, ".pi", name));
    for (const path of candidates) {
      if (seen.has(path)) continue;
      try {
        const content = await readFile(path, "utf8");
        if (!content.trim()) continue;
        const matches = name === "SYSTEM.md" ? configured.trim() === content.trim() : configured.includes(content.trim());
        if (matches) {
          seen.add(path);
          const where = dirname(path) === agentDir ? "User" : "Project";
          files.push({ path, label: `${where} ${basename(path)} · possible active source · ${path}` });
        }
      } catch { /* Missing or inaccessible candidates are not listed. */ }
    }
  }
  return files;
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("memory", {
    description: "View or edit the instruction files loaded for this session",
    handler: async (args, ctx) => {
      if (args.trim()) {
        ctx.ui.notify("Memory:\n/memory — view or edit loaded instruction files\n/memory help — show this help\nAfter saving, run /reload to apply changes.", "info");
        return;
      }
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/memory requires interactive mode.", "info");
        return;
      }
      const files = await memoryFiles(ctx);
      if (!files.length) {
        ctx.ui.notify("No loaded instruction files found. Pi does not provide a built-in auto-memory folder.", "info");
        return;
      }
      const labels = files.map(file => file.label);
      const selected = await ctx.ui.select("Memory · loaded instructions (select a file)", labels);
      if (!selected) return;
      const file = files[labels.indexOf(selected)];
      if (!file) return;
      try {
        const original = await readFile(file.path, "utf8");
        const edited = await ctx.ui.editor(`Memory: ${relative(ctx.cwd, file.path) || file.path}`, original);
        if (edited === undefined || edited === original) return;
        const save = await ctx.ui.confirm("Save instruction file?", `Write changes to ${file.path}? Run /reload afterwards to apply them.`);
        if (!save) return;
        if (await readFile(file.path, "utf8") !== original) {
          ctx.ui.notify("File changed on disk while editing; no changes were saved. Reopen it to try again.", "warning");
          return;
        }
        await writeFile(file.path, edited, "utf8");
        ctx.ui.notify(`Saved ${file.path}. Run /reload to apply the changes.`, "info");
      } catch (error) {
        ctx.ui.notify(`Unable to open or save ${file.path}: ${error instanceof Error ? error.message : String(error)}`, "error");
      }
    },
  });
}
