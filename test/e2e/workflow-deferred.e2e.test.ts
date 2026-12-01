/**
 * workflow-deferred.e2e.test.ts — `workflowToolExposure: "deferred"` against
 * pi's real `tool_search`.
 *
 * The unit tests pin what this extension hands pi (`exposure: "deferred"`, the
 * hidden re-registration). Only a real session proves pi does the rest: leaves
 * SubagentWorkflow out of the first request, lets `tool_search` find it, and
 * declares it for the next call, which can then run a script.
 *
 * Faux on purpose: the assertions rest on a scripted `tool_search` call and a
 * scripted workflow call. Whether a real model thinks to search is untested.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxText, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { createToolSearchExtension } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { runPrintMode } from "../helpers/print-mode-runner.js";

function deferredProject(toolDescriptionMode: "full" | "progressive"): string {
  const dir = mkdtempSync(join(tmpdir(), "subagents-wf-deferred-e2e-"));
  mkdirSync(join(dir, ".pi"), { recursive: true });
  writeFileSync(
    join(dir, ".pi", "subagents.json"),
    JSON.stringify({ workflowsEnabled: true, workflowToolExposure: "deferred", toolDescriptionMode }),
  );
  return dir;
}

const asText = (context: { messages?: unknown[] }) => JSON.stringify(context.messages ?? []);
const launched = (context: { messages?: unknown[] }) => asText(context).includes("Task ID: wf_");

describe("SubagentWorkflow with deferred exposure", () => {
  it.each(["full", "progressive"] as const)("is loaded by tool_search and runs a script in %s mode", async (mode) => {
    const script = 'export const meta = { name: "deferred-e2e", description: "literal" };\nreturn "DEFERRED-RESULT";';
    const declared: ReturnType<typeof getCurrentTools>[] = [];

    const run = await runPrintMode({
      prompt: "use a workflow",
      cwd: deferredProject(mode),
      extensionFactories: [createToolSearchExtension()],
      defaultTools: ["+tool_search"],
      maxModelCalls: 12,
      live: false, // scripted on purpose: the search and the workflow call are emitted by hand
      respond: context => {
        const tools = getCurrentTools(context.messages);
        declared.push(tools);
        if (launched(context)) return fauxText("workflow launched");
        if (tools.some(tool => tool.name === "SubagentWorkflow")) {
          return fauxToolCall("SubagentWorkflow", { script }, { id: "wf-call-1" });
        }
        return fauxToolCall("tool_search", { query: "workflow orchestrate subagents script" }, { id: "search-1" });
      },
    });

    try {
      const initialNames = declared[0].map(tool => tool.name);
      expect(initialNames).toContain("tool_search");
      expect(initialNames).toContain("Agent");
      expect(initialNames).not.toContain("SubagentWorkflow");
      if (mode === "progressive") {
        expect(declared[0].find(tool => tool.name === "Agent")?.description)
          .toBe("Read the skill 'subagents' before calling this tool.");
      }
      const loaded = declared[1].find(tool => tool.name === "SubagentWorkflow");
      expect(loaded?.description).toContain("Do not load the `workflow-authoring` skill: its full text follows.");
      expect(asText(run.parentSession as unknown as { messages?: unknown[] })).toContain("Task ID: wf_");
    } finally {
      await run.dispose?.();
    }
  }, 60_000);
});
