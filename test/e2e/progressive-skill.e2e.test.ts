/**
 * progressive-skill.e2e.test.ts — progressive disclosure through the real host.
 *
 * The registration-level suites prove what the extension registers; this one
 * proves the host wiring around it: a real headless pi session boots, the
 * `resources_discover` handler materializes the manual layer, pi scans it as a
 * skill, rebuilds the system prompt, and the FIRST model call actually receives
 * both — the `<skills>` listing for `subagents` and an Agent tool whose
 * description is the pointer sentence. Evidence is what the model saw
 * (`getCurrentSystemPrompt` / `getCurrentTools` from the faux context), not
 * what any layer claims.
 *
 * Faux backend, no network. The live variant is not interesting here: nothing
 * depends on model behavior, only on prompt assembly, which the faux path
 * exercises identically.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxText, getCurrentSystemPrompt, getCurrentTools } from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { runPrintMode } from "../helpers/print-mode-runner.js";

const POINTER = "Read the skill 'subagents' before calling this tool.";

/** A project with the disclosure mode set — on disk before boot, like a real project's settings. */
function project(settings: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "subagents-progressive-e2e-"));
  mkdirSync(join(dir, ".pi"), { recursive: true });
  writeFileSync(join(dir, ".pi", "subagents.json"), JSON.stringify(settings));
  return dir;
}

describe("Progressive disclosure end to end", () => {
  const dirs: string[] = [];
  let run: Awaited<ReturnType<typeof runPrintMode>> | undefined;

  afterEach(async () => {
    await run?.dispose?.();
    run = undefined;
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("the model's first call sees the skill listing and pointer tools", async () => {
    const cwd = project({ toolDescriptionMode: "progressive" });
    dirs.push(cwd);

    let systemPrompt = "";
    let tools: { name: string; description?: string }[] = [];
    run = await runPrintMode({
      cwd,
      prompt: "Say hi.",
      hold: false,
      respond: (context) => {
        if (!systemPrompt) {
          systemPrompt = getCurrentSystemPrompt(context.messages);
          tools = getCurrentTools(context.messages).map((t: any) => ({ name: t.name, description: t.description }));
        }
        return fauxText("done");
      },
    });

    // The manual layer reached the system prompt as a skill pi scanned — this
    // is the whole resources_discover → loadSkills → rebuild chain firing.
    expect(systemPrompt).toContain("<skills>");
    expect(systemPrompt).toContain("<name>subagents</name>");
    expect(systemPrompt).toContain("Read this before calling any of these tools");

    // And the declarations the same call received are pointers.
    const agent = tools.find(t => t.name === "Agent");
    expect(agent?.description).toBe(POINTER);
    const workflow = tools.find(t => t.name === "SubagentWorkflow");
    expect(workflow?.description).toBe(POINTER);
  });

  it("full mode ships no skill and the rich Agent description", async () => {
    const cwd = project({ toolDescriptionMode: "full" });
    dirs.push(cwd);

    let systemPrompt = "";
    let agentDescription = "";
    run = await runPrintMode({
      cwd,
      prompt: "Say hi.",
      hold: false,
      respond: (context) => {
        if (!systemPrompt) {
          systemPrompt = getCurrentSystemPrompt(context.messages);
          agentDescription = getCurrentTools(context.messages).find((t: any) => t.name === "Agent")?.description ?? "";
        }
        return fauxText("done");
      },
    });

    expect(systemPrompt).not.toContain("<name>subagents</name>");
    expect(agentDescription).toContain("## Usage notes");
  });
});
