import { type ExtensionAPI, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

// Fullscreen-only integration with Pi 1.10's private layout. Do not patch any
// prototypes: the existing compact-user-prompts renderer remains independent.
export default function stickyPrompt(pi: ExtensionAPI) {
  let remove: (() => void) | undefined;

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget("sticky-prompt-bootstrap", (tui, theme) => {
      const ui = tui as any;
      const root = ui.layoutRoot;
      const entries = root?.entries;
      const scroll = entries?.[0]?.component;
      const document = scroll?.child;
      const parts = document?.children;
      // Refuse to touch unknown layouts or the regular terminal renderer.
      if (ui.mode !== "fullscreen" || !Array.isArray(entries) || entries.length !== 2 ||
          !Array.isArray(root.children) || root.children[0] !== scroll ||
          !Array.isArray(parts) || parts.length !== 3 || !Array.isArray(parts[2]?.children) ||
          typeof scroll.scrollTop !== "number" || typeof scroll.getContentWidth !== "function") {
        if (ui.mode === "fullscreen") ctx.ui.notify("Sticky prompt disabled: unsupported Pi viewport layout", "warning");
        return { render: () => [], invalidate() {} };
      }

      const chat = parts[2];
      const header = {
        render(width: number): string[] {
          // Scroll offsets are measured against the entire transcript document,
          // including the startup header and resources above the chat.
          const contentWidth = scroll.getContentWidth(width);
          const top = scroll.scrollTop;
          let position = parts[0].render(contentWidth).length + parts[1].render(contentWidth).length;
          let selected: string | undefined;
          for (const child of chat.children) {
            if (position > top) break;
            if (child instanceof UserMessageComponent) {
              const value = (child as any).text;
              if (typeof value === "string") selected = value;
            }
            position += child.render(contentWidth).length;
          }
          if (!selected) return [""];
          // Never allow prompt-supplied terminal control sequences into the UI.
          const clean = selected.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, " ")
            .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, " ")
            .replace(/[\x00-\x1f\x7f-\x9f]/g, " ").replace(/\s+/g, " ").trim();
          const text = truncateToWidth(theme.fg("accent", "❯ ") + theme.fg("userMessageText", clean), width, "…");
          return [theme.bg("userMessageBg", text + " ".repeat(Math.max(0, width - visibleWidth(text))))];
        },
        invalidate() {},
      };
      const entry = { component: header, basis: 1, grow: 0, shrink: 0, minSize: 1, maxSize: 1 };
      entries.unshift(entry);
      root.children.unshift(header);
      // Scroll-only frames normally reuse component output. Drop only our
      // header from that cache so it is recalculated as the viewport moves.
      const requestViewRender = ui.requestViewRender;
      const onViewRender = (...args: unknown[]) => {
        ui.currentLayout?.renderCache?.delete(header);
        return requestViewRender(...args);
      };
      ui.requestViewRender = onViewRender;
      ui.requestRender();
      remove = () => {
        ui.requestViewRender = requestViewRender;
        const entryIndex = entries.indexOf(entry);
        if (entryIndex >= 0) entries.splice(entryIndex, 1);
        const childIndex = root.children.indexOf(header);
        if (childIndex >= 0) root.children.splice(childIndex, 1);
        ui.requestRender();
      };
      return { render: () => [], invalidate() {} };
    });
  });

  pi.on("session_shutdown", () => { remove?.(); remove = undefined; });
}
