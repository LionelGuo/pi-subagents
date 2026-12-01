# Progressive prompt disclosure via a per-session materialized skill

The extension's model-facing documentation (~2-2.5k tokens: rich Agent tool description,
four snippets, seven guideline bullets, full parameter descriptions) is resident in every
request of every session, even when subagents are never used, and deferring the extension
load to first use destroys the whole prompt cache. We decided to add a
`toolDescriptionMode: "progressive"` mode that reduces the resident surface to four
identical pointer sentences, one routing guideline, and a skill listing (~400-450 tokens
total), with the full documentation moved — sentence-for-sentence unchanged — into a
`subagents` skill that the model reads on demand. Disclosure happens by conversation
append (a tool result), so the request prefix never changes mid-session and no provider
caching is disturbed.

## Considered Options

- **`tool_search` / deferred tool exposure**: zero resident cost, but declaring tools
  mid-session rewrites the tools block of the request — a one-time full-prefix cache
  miss exactly at deep context — unless the model supports mid-conversation tool
  additions (`supportsMidConvoToolChanges` inline-tools beta, or Kimi-style anchored
  additions), which most providers do not. Deferred to future work; viable when those
  compat flags become mainstream.
- **`prepareLoadout` description swap after first use**: same prefix-rewrite cache cost.
- **Loading the extension late**: full cache miss on the entire context.
- **Static skill files only**: cannot carry the type list, which is rendered per session
  from the agents directories and enabled flags — a static file would be wrong for some
  sessions.
- **Hard enforcement** (tool errors until the skill is read): needs transcript inspection
  and session state; rejected in favor of MUST-phrased pointers.

## Consequences

- `references/Agent.md` in the materialized skill must be rendered by the same template
  machinery as the full-mode description, making the content invariant
  (`resident ∪ references ≡ previous model-visible content`, sentence-level) true by
  construction and testable as an identity assertion.
- The type list remains a session-start snapshot — identical staleness semantics to the
  current registration-time description freeze; no regression, no new machinery for
  mid-session refresh.
- Materialization writes into a writable cache directory under the pi agent dir and
  fails soft (warn once, skip skill contribution) when the filesystem is read-only.
- Failure modes accepted by design: a model that skips the skill and calls anyway gets
  schema-level validation but no semantic guidance; compaction can evict read skill
  content while the pointer sentences stay resident for re-reading.

## Upstream integration

Upstream later added `workflowToolExposure` for `SubagentWorkflow` only. With
progressive mode and the default `"inline"` exposure, the upstream description and
bundled authoring guide live in `references/SubagentWorkflow.md`; `"skill"`
keeps upstream's pointer to the bundled guide there instead. With `"deferred"`,
pi's `tool_search` loads the normal workflow tool and its full inline reference,
so the generated `subagents` skill does not include it. Only reading the manual,
not loading a deferred tool, leaves the tool declarations unchanged.

This decision applies to the main session's orchestration guidelines and tool
declarations, not pi's base system prompt, project instructions, or nested-agent
tool descriptions.
