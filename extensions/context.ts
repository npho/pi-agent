import type { ExtensionAPI, ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import { rgbColor, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type Snapshot = {
  tokens: number | null;
  window: number;
  name: string;
  id: string;
  provider: string;
  system: number;
  tools: number;
  reserve: number;
  compactEnabled: boolean;
};

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}m`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

// A rough size estimate, not a tokenizer or provider-reported category count.
function estimate(text: string): number { return Math.ceil(text.length / 4); }

function snapshot(pi: ExtensionAPI, ctx: ExtensionCommandContext): Snapshot {
  const usage = ctx.getContextUsage();
  const model = ctx.model;
  const active = new Set(pi.getActiveTools());
  const tools = pi.getAllTools().filter(tool => active.has(tool.name));
  const compaction = pi.getSettings().compaction;
  return {
    tokens: usage?.tokens ?? null,
    window: usage?.contextWindow ?? model?.contextWindow ?? 0,
    name: model?.name ?? model?.id ?? "No model selected",
    id: model?.id ?? "Unknown model",
    provider: model?.provider ?? "",
    system: estimate(ctx.getSystemPrompt()),
    tools: tools.length ? estimate(JSON.stringify(tools.map(({ name, description, parameters }) => ({ name, description, parameters })))) : 0,
    compactEnabled: compaction?.enabled !== false,
    reserve: Math.max(0, compaction?.reserveTokens ?? 16384),
  };
}

function pct(n: number, total: number): string {
  return total > 0 ? `${(n / total * 100).toFixed(1).replace(/\.0$/, "")}%` : "?";
}

class ContextPanel {
  constructor(private readonly theme: Theme, private readonly data: Snapshot) {}
  invalidate(): void {}
  dispose(): void {}

  render(width: number): string[] {
    const t = this.theme, d = this.data;
    const dark = t.appearance === "dark";
    const colors = {
      system: dark ? rgbColor(75, 190, 255) : rgbColor(0, 70, 200),
      tools: dark ? rgbColor(255, 110, 220) : rgbColor(170, 0, 130),
      other: dark ? rgbColor(255, 205, 55) : rgbColor(160, 80, 0),
      free: dark ? rgbColor(80, 235, 125) : rgbColor(0, 125, 55),
      reserve: dark ? rgbColor(255, 100, 90) : rgbColor(195, 25, 35),
    };
    const symbol = (text: string, color: typeof colors.system) => t.style(text, { fg: color, bold: true });
    const known = d.tokens !== null && d.window > 0;
    const used = known ? Math.max(0, d.tokens!) : 0;
    // Reserve is a threshold, not additional tokens already consumed. When
    // usage overlaps it, represent only the remaining part in the grid.
    const reserve = d.compactEnabled && known ? Math.min(d.reserve, Math.max(0, d.window - used)) : 0;
    const free = known ? Math.max(0, d.window - used - reserve) : 0;
    const usedCells = known ? Math.max(0, Math.min(100, Math.round(100 * used / d.window))) : 0;
    const reserveCells = known ? Math.min(100 - usedCells, Math.round(100 * reserve / d.window)) : 0;
    // Category estimates are approximate; cap their cells at reported usage.
    const systemCells = known ? Math.min(usedCells, Math.round(100 * d.system / d.window)) : 0;
    const toolCells = known ? Math.min(usedCells - systemCells, Math.round(100 * d.tools / d.window)) : 0;
    const grid = Array.from({ length: 100 }, (_, i) => {
      if (i < systemCells) return symbol("⛁", colors.system);
      if (i < systemCells + toolCells) return symbol("⛁", colors.tools);
      if (i < usedCells) return symbol("⛁", colors.other);
      return i >= 100 - reserveCells ? symbol("⛝", colors.reserve) : symbol("⛶", colors.free);
    });
    const info = [
      t.bold(d.name),
      t.fg("dim", [d.provider, d.id].filter(Boolean).join(" / ")),
      known ? `${formatTokens(used)}/${formatTokens(d.window)} tokens (${pct(used, d.window)})` : "Context usage unavailable",
      "",
      t.bold("Approximate breakdown"),
      `${symbol("⛁", colors.system)} System prompt: ~${formatTokens(d.system)}`,
      `${symbol("⛁", colors.tools)} Active tool definitions: ~${formatTokens(d.tools)}`,
      `${symbol("⛁", colors.other)} Other context (not separately measured)`,
      known ? `${symbol("⛶", colors.free)} ${d.compactEnabled ? "Free before compaction" : "Free space"}: ${formatTokens(free)} (${pct(free, d.window)})` : `${symbol("⛶", colors.free)} Free space: unknown`,
      d.compactEnabled ? `${symbol("⛝", colors.reserve)} Compaction reserve: ${formatTokens(d.reserve)} (threshold)` : "  Auto-compaction: disabled",
    ];
    const lines = [t.bold(t.fg("accent", "Context usage")), ""];
    if (width >= 48) {
      for (let row = 0; row < 10; row++) {
        lines.push(`${grid.slice(row * 10, row * 10 + 10).join(" ")}   ${info[row]}`);
      }
    } else {
      for (let row = 0; row < 10; row++) lines.push(grid.slice(row * 10, row * 10 + 10).join(" "));
      lines.push("", ...info);
    }
    lines.push("", t.fg("dim", "Totals use Pi's context estimate; category sizes are rough and may overlap."));
    if (!known) lines.push(t.fg("dim", "The grid is not a usage estimate until context usage is available."));
    if (known && used > d.window) lines.push(t.fg("warning", "Reported usage exceeds the selected model's context window."));
    return lines.map(line => visibleWidth(line) > width ? truncateToWidth(line, width) : line);
  }
}

export default function (pi: ExtensionAPI) {
  pi.registerCommand("context", {
    description: "Show visual context-window usage for the active model",
    handler: async (args, ctx) => {
      if (args.trim()) {
        ctx.ui.notify("Context usage:\n/context — show the context usage report\n/context help — show this help\nCategory sizes are approximate; the report does not enter model context.", "info");
        return;
      }
      const data = snapshot(pi, ctx);
      if (ctx.mode !== "tui") {
        ctx.ui.notify(`Context: ${data.tokens === null ? "unknown" : formatTokens(data.tokens)} / ${data.window ? formatTokens(data.window) : "unknown"}${data.tokens !== null && data.window ? ` (${pct(data.tokens, data.window)})` : ""}`, "info");
        return;
      }
      // Status notifications coalesce with consecutive status output and do not
      // persist in the session or enter model context.
      ctx.ui.notify(new ContextPanel(ctx.ui.theme, data).render(78).join("\n"), "info");
    },
  });
}
