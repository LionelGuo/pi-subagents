/**
 * progressive-resident-surface.perf.test.ts — a size guard, not a timing.
 *
 * The point of `toolDescriptionMode: "progressive"` (ADR 0001) is the resident
 * prompt footprint: four pointer descriptions, bare parameter schemas, one
 * routing guideline. Nothing about that is structurally self-enforcing — an
 * edit that puts one rich sentence back into a description, or a description
 * back onto a parameter, silently re-grows every request. This guard turns
 * that into a red test by budgeting the total characters of exactly the
 * strings the provider receives per request.
 *
 * The budget is an upper bound, never an equality: making any surface smaller
 * must not go red. It is measured, then given ~25% headroom, so it catches a
 * regrown sentence (hundreds of characters) without nitpicking a word.
 *
 * Not counted: the `<available_skills>` listing (pi-owned preamble plus the
 * SKILL.md frontmatter description — a few dozen tokens, fixed by the manual
 * layer's own tests) and the system-prompt scaffolding around the guideline.
 * Both are constant w.r.t. this extension's code.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import subagentsExtension from "../../src/index.js";

function makePi() {
  const tools = new Map<string, any>();
  const handlers = new Map<string, any>();
  return {
    pi: {
      registerMessageRenderer: vi.fn(),
      registerTool: vi.fn((tool: any) => tools.set(tool.name, tool)),
      registerCommand: vi.fn(),
      registerEntryRenderer: vi.fn(),
      registerFlag: vi.fn(),
      getFlag: vi.fn(),
      on: vi.fn((event: string, handler: any) => handlers.set(event, handler)),
      events: { emit: vi.fn(), on: vi.fn(() => vi.fn()) },
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    } as any,
    tools,
    handlers,
  };
}

describe("progressive mode resident surface budget", () => {
  let tmpDir: string;
  let hermeticAgentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;

  function setup() {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-progressive-perf-"));
    hermeticAgentDir = mkdtempSync(join(tmpdir(), "pi-progressive-perf-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = hermeticAgentDir;
    process.env.HOME = hermeticAgentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ toolDescriptionMode: "progressive" }));
    process.chdir(tmpDir);
    const { pi, tools, handlers } = makePi();
    subagentsExtension(pi);
    return { tools, handlers };
  }

  afterEach(async () => {
    await handlers0?.get("session_shutdown")?.({}, { hasUI: false, ui: {} } as any);
    handlers0 = undefined;
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(hermeticAgentDir, { recursive: true, force: true });
  });

  let handlers0: Map<string, any> | undefined;

  it("the four declarations plus the routing guideline stay under budget", () => {
    const { tools, handlers } = setup();
    handlers0 = handlers;

    let chars = 0;
    for (const name of ["Agent", "SubagentWorkflow", "get_subagent_result", "steer_subagent"]) {
      const tool = tools.get(name);
      chars += (tool.description ?? "").length;
      chars += JSON.stringify(tool.parameters ?? {}).length;
      chars += (tool.promptGuidelines ?? []).join("\n").length;
    }

    // Measured 2026-10: 1542 chars (≈350 tokens) with every param offered
    // (schedule + isolation on). Budget = measured + ~30% headroom — enough to
    // absorb a renamed param, not a sentence finding its way back home.
    expect(chars).toBeLessThan(2000);
  });
});
