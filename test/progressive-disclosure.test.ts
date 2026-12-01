// End-to-end test for `toolDescriptionMode: "progressive"` — progressive prompt
// disclosure (#spec: docs/specs/progressive-prompt-disclosure.md). Same pattern
// as tool-description-mode.test.ts: instantiate the real extension with a mock
// pi inside a temp cwd + hermetic agent dir, then inspect what was registered
// and what the resources_discover handler materialized.
//
// The invariant under test (ADR 0001): in progressive mode the resident surface
// is four pointer sentences + one routing guideline, the parameter schemas keep
// their structure but lose every description, and NOTHING is lost — the full
// documentation moves into a per-session materialized `subagents` skill whose
// reference files are built from the same sources the full-mode surface uses.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import subagentsExtension from "../src/index.js";

const POINTER = "Read the skill 'subagents' before calling this tool.";
const ROUTING_GUIDELINE =
  "Delegate self-contained multi-step work to subagents — parallel independent queries, broad codebase exploration or research, or work whose large results would flood your context. You MUST read the skill 'subagents' before calling any subagent tool.";

function makePi() {
  const tools = new Map<string, any>();
  const handlers = new Map<string, any>();

  return {
    pi: {
      registerMessageRenderer: vi.fn(),
      registerTool: vi.fn((tool: any) => {
        tools.set(tool.name, tool);
      }),
      registerCommand: vi.fn(),
      registerEntryRenderer: vi.fn(),
      registerFlag: vi.fn(),
      getFlag: vi.fn(),
      getAllTools: vi.fn(() => [...tools.values()]),
      on: vi.fn((event: string, handler: any) => {
        handlers.set(event, handler);
      }),
      events: {
        emit: vi.fn(),
        on: vi.fn(() => vi.fn()),
      },
      appendEntry: vi.fn(),
      sendMessage: vi.fn(),
    } as any,
    tools,
    handlers,
  };
}

describe("progressive prompt disclosure", () => {
  let tmpDir: string;
  let hermeticAgentDir: string;
  let prevCwd: string;
  let prevAgentDir: string | undefined;
  let prevHome: string | undefined;
  let shutdown: (() => Promise<void>) | undefined;

  function setup(settings?: Record<string, unknown>, beforeInstantiate?: () => void) {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-progressive-"));
    hermeticAgentDir = mkdtempSync(join(tmpdir(), "pi-progressive-agentdir-"));
    prevAgentDir = process.env.PI_CODING_AGENT_DIR;
    prevHome = process.env.HOME;
    process.env.PI_CODING_AGENT_DIR = hermeticAgentDir;
    process.env.HOME = hermeticAgentDir;
    prevCwd = process.cwd();
    mkdirSync(join(tmpDir, ".pi"), { recursive: true });
    if (settings) {
      writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify(settings));
    }
    beforeInstantiate?.();
    process.chdir(tmpDir);

    const { pi, tools, handlers } = makePi();
    subagentsExtension(pi);
    shutdown = async () => {
      await handlers.get("session_shutdown")?.({}, { hasUI: false, ui: {} } as any);
    };
    return { pi, tools, handlers };
  }

  afterEach(async () => {
    await shutdown?.();
    shutdown = undefined;
    process.chdir(prevCwd);
    if (prevAgentDir == null) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = prevAgentDir;
    if (prevHome == null) delete process.env.HOME;
    else process.env.HOME = prevHome;
    rmSync(tmpDir, { recursive: true, force: true });
    rmSync(hermeticAgentDir, { recursive: true, force: true });
  });

  const TOOL_NAMES = ["Agent", "SubagentWorkflow", "get_subagent_result", "steer_subagent"];

  describe("resident surface", () => {
    it("every tool's description is exactly the pointer sentence", () => {
      const { tools } = setup({ toolDescriptionMode: "progressive" });
      for (const name of TOOL_NAMES) {
        expect(tools.get(name)?.description).toBe(POINTER);
      }
    });

    it("parameter schemas keep structure but drop every description", () => {
      const { tools } = setup({ toolDescriptionMode: "progressive" });
      for (const name of TOOL_NAMES) {
        const props = tools.get(name)?.parameters?.properties ?? {};
        const names = Object.keys(props);
        expect(names.length).toBeGreaterThan(0);
        for (const prop of names) {
          expect(props[prop].description, `${name}.${prop}`).toBeUndefined();
        }
      }
      // Structure survives: required fields and types are untouched.
      const agentRequired = tools.get("Agent")?.parameters?.required ?? [];
      expect(agentRequired).toEqual(expect.arrayContaining(["prompt", "description", "subagent_type"]));
      expect(tools.get("Agent").parameters.properties.subagent_type.type).toBe("string");
    });

    it("the Agent schema in progressive mode has the same property names as full mode", () => {
      const progressive = setup({ toolDescriptionMode: "progressive" }).tools;
      const full = setup().tools;
      expect(
        Object.keys(progressive.get("Agent").parameters.properties).sort(),
      ).toEqual(Object.keys(full.get("Agent").parameters.properties).sort());
      expect(
        Object.keys(progressive.get("SubagentWorkflow").parameters.properties).sort(),
      ).toEqual(Object.keys(full.get("SubagentWorkflow").parameters.properties).sort());
    });

    it("schedule and isolation params stay gated by their settings", () => {
      const props = (r: { tools: Map<string, any> }) =>
        Object.keys(r.tools.get("Agent").parameters?.properties ?? {});
      expect(props(setup({ toolDescriptionMode: "progressive" }))).toContain("schedule");
      expect(props(setup({ toolDescriptionMode: "progressive" }))).toContain("isolation");
      expect(
        props(setup({ toolDescriptionMode: "progressive", schedulingEnabled: false })),
      ).not.toContain("schedule");
      expect(
        props(setup({ toolDescriptionMode: "progressive", worktreeIsolation: false })),
      ).not.toContain("isolation");
    });

    it("no tool carries a promptSnippet; Agent alone carries the routing guideline", () => {
      const { tools } = setup({ toolDescriptionMode: "progressive" });
      for (const name of TOOL_NAMES) {
        expect(tools.get(name)?.promptSnippet, name).toBeUndefined();
      }
      expect(tools.get("Agent")?.promptGuidelines).toEqual([ROUTING_GUIDELINE]);
      expect(tools.get("SubagentWorkflow")?.promptGuidelines).toBeUndefined();
      expect(tools.get("get_subagent_result")?.promptGuidelines).toBeUndefined();
      expect(tools.get("steer_subagent")?.promptGuidelines).toBeUndefined();
    });
  });

  describe("skill contribution", () => {
    function discover(r: { handlers: Map<string, any> }, reason: "startup" | "reload" = "startup") {
      return r.handlers.get("resources_discover")?.(
        { type: "resources_discover", cwd: tmpDir, reason },
        { hasUI: false, ui: {} } as any,
      );
    }

    it("progressive mode materializes the skill and returns its directory", () => {
      const r = setup({ toolDescriptionMode: "progressive" });
      const result = discover(r);
      const skillDir: string = result?.skillPaths?.[0];
      expect(skillDir).toBeDefined();
      expect(skillDir).toBe(join(hermeticAgentDir, "cache", "pi-subagents-skill", "subagents"));
      for (const rel of ["SKILL.md", "references/Agent.md", "references/SubagentWorkflow.md", "references/get_subagent_result.md", "references/steer_subagent.md"]) {
        expect(readFileSync(join(skillDir, rel), "utf-8").length, rel).toBeGreaterThan(0);
      }
    });

    it("skill exposure moves the workflow-authoring pointer into the manual", () => {
      const r = setup({ toolDescriptionMode: "progressive", workflowToolExposure: "skill" });
      const skillDir = discover(r)?.skillPaths?.[0];
      const wfRef = readFileSync(join(skillDir, "references/SubagentWorkflow.md"), "utf-8");
      expect(r.tools.get("SubagentWorkflow").description).toBe(POINTER);
      expect(wfRef).toContain("Before writing a script, load the `workflow-authoring` skill");
      expect(wfRef).not.toContain("its full text follows");
    });

    it("the manual does not describe a same-name workflow tool that won registration", async () => {
      const r = setup({ toolDescriptionMode: "progressive", workflowsEnabled: true, schedulingEnabled: false });
      r.pi.getAllTools.mockReturnValue([{ name: "SubagentWorkflow", description: "Foreign workflow tool" }]);
      const notify = vi.fn();
      await r.handlers.get("session_start")({}, {
        hasUI: true,
        ui: { notify, onTerminalInput: vi.fn(), setWidget: vi.fn(), setStatus: vi.fn() },
      });
      expect(notify).toHaveBeenCalledWith(expect.stringContaining('already registers a "SubagentWorkflow" tool'), "warning");
      const skillDir = discover(r)?.skillPaths?.[0];
      expect(readFileSync(join(skillDir, "SKILL.md"), "utf-8")).not.toContain("SubagentWorkflow");
    });

    it("a fresh activation without the setting does not inherit progressive mode", async () => {
      setup({ toolDescriptionMode: "progressive" });
      writeFileSync(join(tmpDir, ".pi", "subagents.json"), "{}");
      const full = makePi();
      subagentsExtension(full.pi);
      try {
        expect(discover(full)?.skillPaths ?? []).toHaveLength(0);
      } finally {
        await full.handlers.get("session_shutdown")?.({}, { hasUI: false, ui: {} });
      }
    });

    it("Agent.md carries the byte-identical full description plus the parameter reference", async () => {
      const progressive = setup({ toolDescriptionMode: "progressive" });
      const skillDir = discover(progressive)?.skillPaths?.[0];

      // A full-mode instance in the same hermetic cwd renders the same
      // description from the same builders — that string is the invariant's
      // independent source of truth.
      writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ toolDescriptionMode: "full" }));
      const full = makePi();
      subagentsExtension(full.pi);
      try {
        const fullDesc: string = full.tools.get("Agent").description;
        const agentMd = readFileSync(join(skillDir, "references/Agent.md"), "utf-8");
        expect(agentMd.startsWith(fullDesc)).toBe(true);
        expect(agentMd.slice(fullDesc.length)).toContain("## Parameter reference");
        // Every param description the full schema declares survives verbatim.
        for (const [name, prop] of Object.entries<any>(full.tools.get("Agent").parameters.properties)) {
          if (prop.description) expect(agentMd, name).toContain(prop.description);
        }
      } finally {
        await full.handlers.get("session_shutdown")?.({}, { hasUI: false, ui: {} } as any);
      }
    });

    it("documents model overrides only for troubleshooting, without example models", async () => {
      const progressive = setup({ toolDescriptionMode: "progressive" });
      const skillDir = discover(progressive)?.skillPaths?.[0];
      const agentMd = readFileSync(join(skillDir, "references/Agent.md"), "utf-8");
      const usageNotes = agentMd.split("## Usage notes\n")[1]?.split("\n## ")[0];
      const modelReference = agentMd.split("\n").find((line) => line.startsWith("- `model` "));
      const exampleModels = /\b(haiku|sonnet)\b/i;
      const modelPolicy = "Omit model for normal use. Only pass it if you encounter a problem and need a different model.";

      writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ toolDescriptionMode: "full" }));
      const full = makePi();
      subagentsExtension(full.pi);
      try {
        const modelDescription: string = full.tools.get("Agent").parameters.properties.model.description;
        expect.soft(modelDescription).toContain(modelPolicy);
        expect.soft(modelDescription).not.toMatch(exampleModels);
        expect.soft(usageNotes).toContain(`- ${modelPolicy}`);
        expect.soft(usageNotes).not.toMatch(exampleModels);
        expect.soft(modelReference).toContain(modelPolicy);
        expect.soft(modelReference).not.toMatch(exampleModels);
      } finally {
        await full.handlers.get("session_shutdown")?.({}, { hasUI: false, ui: {} });
      }
    });

    it("the other references carry their tool's full description and params", async () => {
      const progressive = setup({ toolDescriptionMode: "progressive" });
      const skillDir = discover(progressive)?.skillPaths?.[0];

      writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ toolDescriptionMode: "full" }));
      const full = makePi();
      subagentsExtension(full.pi);
      try {
        for (const name of ["steer_subagent", "get_subagent_result"] as const) {
          const ref = readFileSync(join(skillDir, "references", `${name}.md`), "utf-8");
          const tool = full.tools.get(name);
          expect(ref.startsWith(tool.description), name).toBe(true);
          for (const [pname, prop] of Object.entries<any>(tool.parameters.properties)) {
            expect(ref, `${name}.${pname}`).toContain(prop.description);
          }
        }
        const wfRef = readFileSync(join(skillDir, "references/SubagentWorkflow.md"), "utf-8");
        expect(wfRef.startsWith(full.tools.get("SubagentWorkflow").description)).toBe(true);
        expect(wfRef).toContain("resumeFromRunId");
      } finally {
        await full.handlers.get("session_shutdown")?.({}, { hasUI: false, ui: {} } as any);
      }
    });

    it("every guideline sentence survives, split by where it is needed", async () => {
      const progressive = setup({ toolDescriptionMode: "progressive" });
      const skillDir = discover(progressive)?.skillPaths?.[0];
      const skillMd = readFileSync(join(skillDir, "SKILL.md"), "utf-8");

      // The manual's entry point must stay an entry point: ~1,800 chars ≈ the
      // 400-token ceiling the design set for it. Tool semantics and call
      // discipline live in the references, not here.
      expect(skillMd.length).toBeLessThan(2000);

      // The four promptSnippet one-liners, restored as tool descriptions.
      for (const line of [
        "Launch autonomous sub-agents for complex multi-step tasks",
        "Run a deterministic script that orchestrates many subagents",
        "Check status and retrieve results from a background agent",
        "Send a steering message to redirect a running background agent",
      ]) {
        expect(skillMd).toContain(line);
      }

      // Routing propensity lives in the entry point (needed before picking a
      // tool); call discipline lives in the reference of the tool it governs
      // (read at the moment of calling). Nothing is lost either way — the
      // split is a placement decision, not a content one (ADR 0001).
      writeFileSync(join(tmpDir, ".pi", "subagents.json"), JSON.stringify({ toolDescriptionMode: "full" }));
      const full = makePi();
      subagentsExtension(full.pi);
      try {
        const agentGuidelines: string[] = full.tools.get("Agent").promptGuidelines;
        const workflowGuidelines: string[] = full.tools.get("SubagentWorkflow").promptGuidelines;
        // Agent routing stays in the entry point; the workflow opt-in rule
        // lives in its own description, not a separate routing guideline.
        expect(skillMd).toContain(agentGuidelines[0]);
        expect(skillMd).toContain(agentGuidelines[1]);
        // Discipline: the rest, inside their tool's reference.
        const agentMd = readFileSync(join(skillDir, "references/Agent.md"), "utf-8");
        for (const g of agentGuidelines.slice(2)) expect(agentMd).toContain(g);
        const wfMd = readFileSync(join(skillDir, "references/SubagentWorkflow.md"), "utf-8");
        for (const g of workflowGuidelines) expect(wfMd).toContain(g);
      } finally {
        await full.handlers.get("session_shutdown")?.({}, { hasUI: false, ui: {} } as any);
      }
    });

    it("custom agents appear in the materialized type list", () => {
      const r = setup({ toolDescriptionMode: "progressive" }, () => {
        mkdirSync(join(tmpDir, ".pi", "agents"), { recursive: true });
        writeFileSync(
          join(tmpDir, ".pi", "agents", "auditor.md"),
          "---\ndescription: Audits things thoroughly.\n---\n\nBody.\n",
        );
      });
      const skillDir = discover(r)?.skillPaths?.[0];
      const agentMd = readFileSync(join(skillDir, "references/Agent.md"), "utf-8");
      expect(agentMd).toContain("- auditor: Audits things thoroughly.");
    });

    it("an unwritable cache location fails soft: no skill, one warning, tools intact", () => {
      // A FILE where the cache directory would go makes every write fail —
      // deterministic, unlike chmod. Prepared via beforeInstantiate so it lands
      // in the hermetic agent dir setup() just created.
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const r = setup({ toolDescriptionMode: "progressive" }, () => {
          mkdirSync(join(hermeticAgentDir, "cache"), { recursive: true });
          writeFileSync(join(hermeticAgentDir, "cache", "pi-subagents-skill"), "not a dir");
        });
        expect(discover(r)?.skillPaths ?? []).toHaveLength(0);
        // Idempotent sessions: reload does not re-warn.
        discover(r, "reload");
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("progressive"));
        // Registration was never at risk.
        expect(r.tools.get("Agent")?.description).toBe(POINTER);
      } finally {
        warn.mockRestore();
      }
    });
  });
});
