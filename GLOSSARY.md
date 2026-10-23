# pi-subagents

This fork adds progressive prompt disclosure to the pi-subagents extension: the subagents
tools stay fully functional while their documentation moves out of the resident prompt and
into an on-demand skill.

## Language

**Routing layer**:
The prompt surfaces that stay resident in every request: the skill's frontmatter
description, the delegation guideline, the type list, and each tool description's first
sentence. Their only job is to tell the model when to enter and where the manual lives.
_Avoid_: system prompt overhead, static prompt, base prompt

**Manual layer**:
The on-demand documentation the model reads after deciding to use subagents: the entry
SKILL.md plus the reference files it points to. Contains usage guidance, parameter
semantics, and workflow scripting docs.
_Avoid_: skill body, docs

**Type list**:
The runtime-generated inventory of valid `subagent_type` values: enabled built-in
defaults plus every enabled custom agent found in the agents directories. Rendered by
one builder at session start; in progressive mode it is materialized into
`references/Agent.md` instead of living in a tool description.
_Avoid_: agent list, enum, type enum

**Progressive mode**:
The `toolDescriptionMode: "progressive"` setting value: all four tool descriptions
are reduced to a read-the-skill pointer, parameter descriptions are blank, the type
list is materialized into `references/Agent.md` per session, and the manual layer is
exposed through the `subagents` skill.
_Avoid_: skill mode, compact mode (that is the older, lossy `toolDescriptionMode` value)
