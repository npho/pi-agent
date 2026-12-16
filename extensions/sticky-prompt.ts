import { type ExtensionAPI, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";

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
          // The header itself reduces viewportHeight. Include its previously
          // allocated height so showing it does not move the midpoint upward
          // and immediately hide it again on the next status animation frame.
          const headerBox = ui.currentLayout?.root?.children?.[0];
          const headerHeight = headerBox?.component === header ? headerBox.rect.height : 0;
          const midpoint = top + Math.ceil((scroll.viewportHeight + headerHeight) / 2);
          for (const child of chat.children) {
            if (position >= midpoint) break;
            const end = position + child.render(contentWidth).length;
            if (child instanceof UserMessageComponent) {
              const value = (child as any).text;
              if (position <= top && typeof value === "string") selected = value;
              // When scrolling up, keep an existing pin until the start of
              // its inline prompt reaches the top of the transcript. When
              // scrolling down, do not introduce a pin over a partly visible
              // prompt: wait until that prompt has completely scrolled away.
              // This hysteresis avoids a duplicate or jump at the boundary.
              if (end > top && (position >= top || headerHeight === 0)) return [];
            }
            position = end;
          }
          if (!selected) return [];
          // Preserve line breaks, but never pass terminal control sequences through.
          const clean = selected.replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, " ")
            .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, " ")
            .replace(/\r\n?/g, "\n").replace(/\t/g, "    ")
            .replace(/[\x00-\x09\x0b-\x1f\x7f-\x9f]/g, " ");
          const wrapped = wrapTextWithAnsi(`❯ ${clean}`, Math.max(1, width));
          const lines = wrapped.slice(0, 1);
          if (wrapped.length > 1) {
            lines[0] = truncateToWidth(lines[0], Math.max(0, width - 1), "") + "…";
          }
          return lines.map((line, index) => {
            const text = index === 0 && line.startsWith("❯ ")
              ? theme.fg("accent", "❯ ") + theme.fg("userMessageText", line.slice(2))
              : theme.fg("userMessageText", line);
            return theme.bg("userMessageBg", text + " ".repeat(Math.max(0, width - visibleWidth(text))));
          });
        },
        invalidate() {},
      };
      const entry = { component: header, basis: "auto", grow: 0, shrink: 1, minSize: 0 };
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
