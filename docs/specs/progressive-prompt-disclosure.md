## Problem Statement

The extension works, but its model-facing prompt surface (~2-2.5k tokens: the rich Agent tool description with the rendered type list, four tool snippets, seven guideline bullets, and full parameter descriptions) is resident in every request of every session — including sessions that never spawn a subagent, and the long implementation phase of sessions that only delegate during review. For a noise-averse user this is permanent context pollution: the model attends to instructions it cannot use. Deferring the extension load until first use is worse: the system prompt changes mid-session and the entire prefix cache invalidates at exactly the moment the context is deepest.

## Solution

Add a `toolDescriptionMode: "progressive"` mode. In it, all four tools present only an identical pointer sentence ("Read the skill 'subagents' before calling this tool."), parameter descriptions are blank (structure only), snippets are gone, and a single routing guideline remains. The full documentation moves — sentence-for-sentence unchanged — into a `subagents` skill: a small SKILL.md entry point plus per-tool reference files, where the Agent reference is rendered per session by the same template machinery as the full-mode description (type list included). The model enters through the guideline or the skill listing, reads what it needs as a tool result (conversation append), and the request prefix never changes: zero cache invalidation, on every provider. Resident cost drops to ~400-450 tokens; nothing the model could read before is lost.

## User Stories

1. As a pi user, I want sessions that never use subagents to carry only a few hundred tokens of subagents prompt surface, so that my context stays clean for the actual work.
2. As a pi user who delegates only in a late review phase, I want the full subagents documentation to enter the context only when delegation actually happens, so that the preceding implementation phase is not polluted.
3. As a pi user on a provider with prefix caching, I want disclosure to happen without any change to the request prefix, so that my cache never invalidates mid-session.
4. As a pi user, I want the guideline and skill description to carry the same delegation propensity as today's guidance (when to delegate, context protection, direct tools when the target is known), so that the model neither over- nor under-delegates after the change.
5. As a pi user, I want the pointer phrased as MUST, so that the model treats reading the skill as required, not optional.
6. As a pi user, I want all four tools to present identical opaque pointers, so that the model cannot act on half-remembered semantics it no longer has.
7. As a pi user, I want SKILL.md to restore the boundary guidance (direct tools when the target is known, no duplicating running subagents' work, no excessive delegation, Workflow vs Agent choice), so that routing quality survives the trim.
8. As a pi user with custom agents in my agents directories, I want the type list inside the Agent reference to be rendered from my current agents, so that type selection stays accurate.
9. As a pi user who disabled default agents or enabled only some, I want the rendered type list to respect enabled flags, so that the model is not steered toward unavailable types.
10. As a pi user, I want the per-tool reference files to contain the complete original descriptions and parameter semantics, so that a careful model can reconstruct everything it could read before the change.
11. As a pi user, I want the Agent reference to be byte-identical to the current full-mode tool description, so that nothing about how agents are described changes at all.
12. As a pi user resuming or forking a session, I want the materialized skill to remain readable, so that the model can re-enter the manual at any point.
13. As a pi user whose session compacts mid-review, I want the pointer sentences to stay resident in the prefix, so that the model can re-read the skill after compaction evicts earlier content.
14. As a pi user, I want to force-load the manual myself via `/skill:subagents`, so that I can prime the model when I already know delegation is coming.
15. As a pi user on any provider (OpenAI-compatible, Gemini, Anthropic), I want the mode to depend on no provider-specific capability, so that it behaves identically everywhere.
16. As a pi user on a machine with a read-only home or agent directory, I want progressive mode to degrade with a warning instead of failing, so that sessions still work.
17. As a pi user, I want the previous modes (full, compact, custom) byte-identical after the change, so that switching to progressive is the only difference I opt into.
18. As a pi user who never opts in, I want zero behavior change, so that upgrading the extension is risk-free.
19. As a pi user on small or local models, I want an alternative to compact mode that loses no information, so that I don't trade prompt size for capability.
20. As the fork maintainer, I want the change additive (new setting value, new tests, docs), so that an upstream PR is reviewable and revertable.
21. As an upstream reviewer, I want a test that proves sentence-level content equivalence between the old surfaces and the new resident-plus-references union, so that "nothing was rewritten" is verified, not claimed.
22. As an upstream reviewer, I want a size guard on the resident declarations, so that future edits cannot silently reintroduce bloat.
23. As an extension developer, I want the progressive descriptions, the materializer, and the full-mode description to share one template source, so that the two can never drift apart.
24. As an extension developer, I want the reference files named exactly after the tool names, so that the mapping from tool to manual is mechanical and testable.

## Implementation Decisions

- `toolDescriptionMode` gains a fourth value `"progressive"` (`full | compact | custom | progressive`). Default stays `"full"`. In progressive mode the setting governs the whole disclosure surface: tool descriptions, prompt snippets (removed), prompt guidelines (replaced by one bullet), parameter descriptions (blank), and skill contribution. The other three values keep byte-identical behavior; `custom` files and `compact` text are untouched.
- All four tool descriptions become the same single sentence: "Read the skill 'subagents' before calling this tool." No tool is special-cased at the resident level.
- All parameter schemas keep names, types, and required flags only. The `subagent_type` name list in its parameter description is deleted; the rendered type list lives exclusively in the Agent reference file.
- The routing guideline (verbatim copy decided in design):

  > Delegate self-contained multi-step work to subagents — parallel independent queries, broad codebase exploration or research, or work whose large results would flood your context. You MUST read the skill 'subagents' before calling any subagent tool.

- The skill is named `subagents` and is contributed only in progressive mode through the extension's resources-discovery handler (`skillPaths`). It is never copied into user skill directories.
- The skill directory is materialized per session into a writable cache location under the pi agent directory: static SKILL.md and three static reference files copied from package templates, plus a generated Agent reference rendered by the same template machinery that produces the full-mode description (single source of truth; identity by construction).
- Reference files are named byte-identically to the tool names: `Agent.md`, `steer_subagent.md`, `get_subagent_result.md`, `SubagentWorkflow.md`.
- Content invariant: the union of the resident declarations and the reference files equals the previous model-visible content at sentence level — same sentences, order may differ, none rewritten. The Agent reference is the complete full-mode description verbatim, including its intro sentence and the type list in its original position.
- SKILL.md contract (kept under ~400 tokens): one line per tool saying what it is; the routing-propensity guidance (specialized agents, parallel queries, direct tools when the target is known, Workflow vs Agent choice); a closing mandatory section directing to the per-tool reference files before calling. Call-discipline guidance (background default with no polling, trust-but-verify, pipeline preference) lives in the reference of the tool it governs rather than in SKILL.md — it is needed only once a tool is about to be called, which is exactly when that reference is read; placement is a cost decision, not a content one.
- Skill frontmatter description (verbatim copy decided in design):

  > Spawn, steer, and collect results from autonomous subagents (Agent, steer_subagent, get_subagent_result, SubagentWorkflow). Read this before calling any of these tools — required. Covers when to delegate and full parameter semantics.

- The type list remains a session-start snapshot (rendered during activation), matching the existing registration-time freeze semantics of the description builders. Mid-session custom-agent changes are reflected next session, as today.
- Materialization is idempotent per session and fails soft: on an unwritable cache directory, warn once and skip skill contribution rather than failing activation.
- Unchanged: tool execute paths, schema validation, sub-agent prompt building, FleetView UI, mention routing, RPC/events, skill preloading for sub-agents, and all behavior of full/compact/custom modes.
- Documentation updates in the same change: README settings table and feature section, the matching guide, and a CHANGELOG entry under Unreleased. A future-work note records the deferred `tool_search` route.

## Testing Decisions

- A good test asserts what the model or the filesystem sees — registered declarations, system-prompt sections, materialized files — never internals like which builder ran.
- Existing seams, no new ones:
  - The registration seam (real extension instantiated against a mock pi, settings file on disk in a temp cwd; assert registered tool descriptions, schemas, snippet/guideline fields, and the resources-discovery contribution) — the established pattern for `toolDescriptionMode`.
  - The end-to-end print-mode seam (real extension, faux backend, no network): assert the model-visible surfaces — tool declarations as sent, the guidelines section of the system prompt, and the skills section listing `subagents` in progressive mode and its absence otherwise. Highest available seam; the evidence is exactly what the model sees.
- Content-invariant unit tests over the exported template functions and the materializer output: the Agent reference equals the rendered full-mode description (identity assertion); the other three references match the original descriptions plus parameter descriptions by sentence-set equality.
- A perf-suite-style guard asserting an upper bound on the total resident declaration characters in progressive mode (operation/size guard, in the existing perf-test style).
- The documented-defaults pattern covers the new value: default remains `"full"` after fresh module import, and the README documents all four values.
- Failure-path test: unwritable cache directory yields a warning and no skill contribution, and tool registration still succeeds.
- Mutation discipline for the new assertions: break the template, the guideline copy, or the materializer, confirm each test goes red, restore.

## Out of Scope

- The `tool_search` / deferred-exposure route (deferred tools, zero resident declarations, signpost-only listing) — recorded as future work with its cache economics; not implemented now.
- Mid-session refresh of the type list or the skill files.
- Any change to sub-agent prompt construction or tool execution behavior.
- Enforcement machinery that gates tool calls on evidence the skill was read.
- Making progressive the default, in the fork or upstream.
- Touching full/compact/custom mode content.

## Further Notes

- ADR 0001 (`docs/adr/0001-progressive-prompt-disclosure.md`) records the decision, the rejected alternatives and their cache economics, and the accepted failure modes.
- `GLOSSARY.md` defines the load-bearing terms: routing layer, manual layer, type list, progressive mode.
- Resident budget arithmetic (measured against current defaults): four pointer sentences (~13 tokens each), pure-structure schemas (~250), one guideline (~55), one skill listing (~45) — roughly 400-450 tokens versus ~2-2.5k today.
- The design was stress-tested through a structured grilling session; every open question (snippet deletion, guideline copy, skill granularity, setting shape, type-list placement, dynamic injection) was resolved and is reflected above as decided, not open.
