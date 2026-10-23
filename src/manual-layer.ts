/**
 * manual-layer.ts — the progressive-disclosure surfaces (ADR 0001).
 *
 * Progressive mode (`toolDescriptionMode: "progressive"`) keeps the routing
 * layer resident — four pointer descriptions, one routing guideline, the skill
 * listing — and moves the full documentation into a per-session materialized
 * `subagents` skill: this repo's "manual layer" (GLOSSARY.md). Disclosure then
 * happens by conversation append (the model reads SKILL.md as a tool result),
 * so the request prefix never changes mid-session and no provider cache
 * invalidates.
 *
 * The content invariant this module exists to uphold: **the union of the
 * resident declarations and the reference files contains every sentence the
 * full-mode surface contains** — same sentences, order may differ, none
 * rewritten. It holds by construction because the reference files are built
 * from the SAME sources the full-mode registration uses: the tool-description
 * builders, the parameter schemas, and the guideline consts below. Nothing is
 * retyped here.
 *
 * This module owns text and file layout only. It never touches pi, registers
 * nothing, and reads nothing from disk — `index.ts` renders and calls
 * {@link materializeSkillManual} from its `resources_discover` handler.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * The one sentence every tool description becomes in progressive mode.
 */
export const PROGRESSIVE_POINTER = "Read the skill 'subagents' before calling this tool.";

/** The skill's name — also its directory name and the name the model is told to read. */
export const PROGRESSIVE_SKILL_NAME = "subagents";

/**
 * The single resident guideline in progressive mode: when to delegate, plus the
 * MUST-read instruction that routes into the manual. It compresses the four
 * bullets below on purpose — those move into SKILL.md, this one stays in every
 * request.
 */
export const PROGRESSIVE_ROUTING_GUIDELINE =
  "Delegate self-contained multi-step work to subagents — parallel independent queries, broad codebase exploration or research, or work whose large results would flood your context. You MUST read the skill 'subagents' before calling any subagent tool.";

/**
 * The Agent tool's prompt guidelines in every other mode — and, in progressive
 * mode, the "When to delegate" / "Call discipline" sections of SKILL.md. One
 * const, two surfaces: the invariant test asserts the same object reaches both.
 */
export const AGENT_TOOL_GUIDELINES: string[] = [
  "Use Agent with specialized agents when the task matches an agent type's description. Subagents are valuable for parallelizing independent queries or for protecting the main context window from excessive results, but should not be used excessively when not needed. Importantly, avoid duplicating work that subagents are already doing — if you delegate research to a subagent, do not also perform the same searches yourself.",
  "For broad codebase exploration or research, spawn Agent with an appropriate subagent_type (e.g. Explore). Otherwise use direct tools (read, grep, find) when the target is already known.",
  "When an agent runs in the background, you will be notified on completion — do not poll or sleep waiting for it. Continue with other work instead.",
  "Trust but verify: an agent's summary describes intent, not outcome. When an agent writes or edits code, check the actual changes before reporting work as done.",
] as const;

/**
 * The SubagentWorkflow tool's prompt guidelines — same dual role as
 * {@link AGENT_TOOL_GUIDELINES}.
 */
export const WORKFLOW_TOOL_GUIDELINES: string[] = [
  "Use SubagentWorkflow when the number of agents depends on something discovered at runtime, when work flows through stages, or when findings should be independently verified. Use Agent for one delegated task or a handful you can name up front.",
  "Prefer `pipeline` over `parallel` — a barrier costs wall-clock whenever the stages are unevenly sized.",
  "A workflow runs in the background and notifies you when it finishes — do not poll or sleep waiting for it.",
] as const;

/** The tool `promptSnippet`s of the other modes, reused as SKILL.md's tool one-liners. */
export const TOOL_SNIPPETS = {
  agent: "Launch autonomous sub-agents for complex multi-step tasks",
  workflow: "Run a deterministic script that orchestrates many subagents",
  getResult: "Check status and retrieve results from a background agent",
  steer: "Send a steering message to redirect a running background agent",
} as const;

/**
 * Strip every `description` from a parameter schema, keeping names, types,
 * required, and inline constraints (maxLength, minimum, …) byte-identical.
 * Shallow-copies the schema and each property — the original stays fully
 * described, because the reference files still read their descriptions out of
 * it (see {@link renderParameterReference}).
 */
export function bareParams<T extends { properties: Record<string, any> }>(schema: T): T {
  const properties: Record<string, any> = {};
  for (const [name, prop] of Object.entries(schema.properties)) {
    const { description: _drop, ...rest } = prop as Record<string, unknown>;
    properties[name] = rest;
  }
  return { ...schema, properties };
}

/**
 * Render a parameter schema as the manual's `## Parameter reference` body: one
 * bullet per property, in schema order, carrying the exact description string
 * the full-mode schema declares. Derived from the schema rather than restyped
 * so the two cannot drift.
 */
export function renderParameterReference(schema: { properties: Record<string, any>; required?: string[] }): string {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties)
    .map(([name, prop]) => {
      const type = (prop as Record<string, unknown>)?.type ?? "any";
      const req = required.has(name) ? "required" : "optional";
      const description = ((prop as Record<string, unknown>)?.description as string) ?? "";
      return `- \`${name}\` (${type}, ${req}): ${description}`;
    })
    .join("\n");
}

/**
 * A tool reference file: the tool's own description, its parameter reference,
 * and — when the caller passes them — the guideline bullets the other modes
 * keep resident. Placement is the cost model: routing propensity (decide
 * WHETHER to delegate) lives in SKILL.md; call discipline (needed only once a
 * tool IS about to be called) lives with the tool's own documentation, which is
 * read at exactly that moment.
 */
export function renderToolReference(
  description: string,
  params: { properties: Record<string, any>; required?: string[] },
  guidelines?: string[],
): string {
  const discipline = guidelines?.length
    ? `\n\n## Call discipline\n\n${guidelines.join("\n\n")}`
    : "";
  return `${description}${discipline}\n\n## Parameter reference\n\n${renderParameterReference(params)}`;
}

/**
 * SKILL.md — the manual's entry point. Frontmatter description is the resident
 * skill listing pi shows; the body carries only what the model needs BEFORE it
 * has picked a tool — routing propensity and the tool one-liners — and ends by
 * pointing at the per-tool references, where tool semantics and call discipline
 * live (see {@link renderToolReference}). The guideline consts are the same
 * objects the full-mode promptGuidelines use, so nothing is retyped.
 * `includeWorkflow` drops the SubagentWorkflow rows when the tool is not
 * offered (workflows off, or withdrawn after a collision) so the manual never
 * documents a tool the model cannot call.
 */
export function renderSkillMd(includeWorkflow: boolean): string {
  return `---
name: ${PROGRESSIVE_SKILL_NAME}
description: Spawn, steer, and collect results from autonomous subagents (Agent, steer_subagent, get_subagent_result, SubagentWorkflow). Read this before calling any of these tools — required. Covers when to delegate and full parameter semantics.
---

Read this file, then the reference file for the tool you are about to call — both are required before a first call.

## The tools

- \`Agent\` — ${TOOL_SNIPPETS.agent}.
${includeWorkflow ? `- \`SubagentWorkflow\` — ${TOOL_SNIPPETS.workflow}. Only on explicit user opt-in.
` : ""}- \`get_subagent_result\` — ${TOOL_SNIPPETS.getResult}.
- \`steer_subagent\` — ${TOOL_SNIPPETS.steer}.

## When to delegate

${AGENT_TOOL_GUIDELINES[0]}

${AGENT_TOOL_GUIDELINES[1]}
${includeWorkflow ? `
${WORKFLOW_TOOL_GUIDELINES[0]}
` : ""}
## References — read first

- \`references/Agent.md\` — agent types, call discipline, full parameter semantics, writing the prompt.
${includeWorkflow ? "- `references/SubagentWorkflow.md` — the scripting model, hooks, patterns, resume.\n" : ""}- \`references/get_subagent_result.md\` — status checks and result retrieval.
- \`references/steer_subagent.md\` — mid-run steering.
`;
}

/**
 * Materialize the manual layer into `dir` as the skill layout pi scans:
 * `SKILL.md` plus one `references/<tool name>.md` per offered tool, byte-named
 * after the tool it documents. `rendered.workflow` is omitted when the
 * SubagentWorkflow tool is not offered, and its file is then omitted too.
 * Returns false — without throwing — when anything cannot be written, so the
 * caller can warn once and skip the skill contribution (fail-soft, ADR 0001).
 * Idempotent: every file is overwritten.
 */
export function materializeSkillManual(
  dir: string,
  rendered: { agent: string; steer: string; getResult: string; workflow?: string },
): boolean {
  const files: Record<string, string> = {
    "SKILL.md": renderSkillMd(rendered.workflow !== undefined),
    "references/Agent.md": rendered.agent,
    "references/steer_subagent.md": rendered.steer,
    "references/get_subagent_result.md": rendered.getResult,
    ...(rendered.workflow !== undefined ? { "references/SubagentWorkflow.md": rendered.workflow } : {}),
  };
  try {
    for (const rel of Object.keys(files)) {
      const target = join(dir, rel);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, files[rel], "utf-8");
    }
    return true;
  } catch {
    return false;
  }
}
