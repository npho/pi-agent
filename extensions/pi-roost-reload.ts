import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

// Roost's host records attachment in this job directory before signalling the worker.
// Keep the marker there too, so reloads and worker restarts do not repeat the workaround.
export default function (pi: ExtensionAPI) {
	const dir = process.env.ROOST_JOB_DIR || process.env.PI_JOB_DIR;
	if (!dir) return;
	const attachedFile = join(dir, "attached.json");
	const marker = join(dir, "first-attach-reload.done");
	let context: ExtensionContext | undefined;
	let pending = false;
	let dispatched = false;
	let timer: NodeJS.Timeout | undefined;
	let signalHandler: (() => void) | undefined;

	const dispatch = () => {
		if (!pending || dispatched || !context?.isIdle()) return;
		dispatched = true;
		pi.sendUserMessage("/roost-first-attach-reload-internal", { expandPromptTemplates: true });
	};
	const check = () => {
		if (existsSync(marker)) return;
		try {
			if (JSON.parse(readFileSync(attachedFile, "utf8")).attached === true) pending = true;
		} catch {
			// The host may not have written the file yet (or may be replacing it).
		}
		dispatch();
	};

	pi.registerCommand("roost-first-attach-reload-internal", {
		description: "Reload once after the first Roost attachment",
		handler: async (_args, ctx) => {
			if (!pending || existsSync(marker)) return;
			if (!ctx.isIdle()) { dispatched = false; return; }
			// Write before reloading: reload tears down this extension and starts it again.
			try {
				writeFileSync(marker, "", { flag: "wx" });
			} catch (error: any) {
				if (error?.code !== "EEXIST") ctx.ui.notify(`Roost auto-reload: ${error}`, "error");
				return;
			}
			try {
				await ctx.reload();
			} catch (error) {
				try { unlinkSync(marker); } catch {}
				ctx.ui.notify(`Roost auto-reload failed: ${error}`, "error");
			}
		},
	});

	pi.on("session_start", (_event, ctx) => {
		if (ctx.mode !== "tui" || existsSync(marker)) return;
		context = ctx;
		signalHandler = check;
		process.on("SIGUSR2", signalHandler);
		// Also cover attachment during startup and hosts that do not send the signal.
		timer = setInterval(check, 250);
		timer.unref();
	});
	pi.on("agent_settled", () => dispatch());
	pi.on("session_shutdown", () => {
		if (signalHandler) process.off("SIGUSR2", signalHandler);
		if (timer) clearInterval(timer);
		context = undefined;
	});
}
