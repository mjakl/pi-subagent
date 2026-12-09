# Pi Subagent

Turn Pi into a team. Give specialists their own models, tools, private skills, and memory. Ask one question and let them investigate in parallel, each in its own Pi process.

```bash
pi install npm:@mjakl/pi-subagent
```

Requires **Pi 1.x (1.0 or later)**. Start Pi and ask it to explore your codebase. If you have no agents yet, the extension creates a read-only `explore` agent on first run. No configuration or tool-call syntax needed.

```text
~/.pi/agent/agents/
├── explore.md                  # starter
├── review.md                   # flat specialist
└── ux/
    ├── agent.md                # same Markdown format
    └── skills/                 # only ux sees these in its skill catalog
        └── design-review/SKILL.md

my-project/.pi/agents/
└── review.md                   # trusted project overrides user review
```

## What you get

| Capability | Outcome |
| --- | --- |
| **[Folder agents with private skills](#a-folder-agent-with-private-skills)** | Bundle a specialist's playbooks beside its prompt; load them on demand without extra frontmatter. |
| **[Parallel fan-out](#parallel-fan-out-and-follow-up)** | Send 1–8 assignments in one call, each in an isolated process, up to four running at once. |
| **[Named sessions](#named-session-semantics)** | Pick up a specialist's investigation later; cross-process locks protect its history. |
| **[Parent-local workers](#parent-local-workers-experimental)** (experimental) | Give a lead agent private helpers without adding names to everyone else's catalog. |
| **[Models, thinking, and tools](#frontmatter-fields)** | Set a tool allowlist per agent; choose model and thinking defaults or override either per call. |
| **[Inactivity watchdog](#liveness-timeouts)** | Stop a silent child's process tree without cutting short an active investigation. |
| **[Delegation guards](#delegation-guards)** | Require project trust, bound depth, prevent cycles, and deny specific agent names. |
| **[Streaming TUI](#result-format)** | Watch live progress; expand a call for usage, tool calls, output, and session details. |
| **[Delegation metadata](#delegation-metadata)** | Let external UIs such as `web-pi` trace a named session to its parent using a versioned record. |

## See it in action

### A specialist in 10 lines

Save this as `review.md` in your agents directory. Pi uses the description to choose the reviewer; the Markdown body tells the reviewer what to do.

```markdown
---
name: review
description: Review a diff for correctness and missing test coverage.
thinking: high
tools: read,grep,find,ls
sessionPreference: either
sessionHint: Use a named session to recheck findings after a fix.
---
Trace each changed behavior to a test. Report concrete risks first,
cite files and lines, and distinguish confirmed problems from suggestions.
```

### A folder agent with private skills

```text
ux/
├── agent.md
└── skills/
    └── design-review/SKILL.md
```

`ux/agent.md`:

```markdown
---
name: ux
description: Review user flows for accessibility and interaction gaps.
tools: read,grep,find,ls
---
Use the design-review skill when reviewing a changed interaction.
```

- **No new frontmatter.** Put a normal Pi skill under `skills/`; only `ux` gets that directory in its catalog. This is workflow visibility, not an OS security boundary.
- **Additive.** `ux` keeps the skills Pi already discovers. Bundling a skill does not replace global or project skills.
- **On demand.** Pi lists the name, description, and location in `<available_skills>`. The model reads `SKILL.md` when relevant; the instructions don't occupy prompt space before then.

### Parallel fan-out and follow-up

> Have `review` check the checkout diff for regressions and `ux` check the new flow. Work in parallel. Keep the review thread as `checkout-review`.

```text
2/2 succeeded

[1: review session=checkout-review] completed:
The retry path can submit the same order twice; add a double-click test.

[2: ux] completed:
Focus stays on the disabled submit button instead of moving to the error.
```

After a fix: “Continue `checkout-review` with `review` and check the retry path again.” The reviewer sees its earlier findings in the same named session.

### Parent-local workers (Experimental)

```markdown
---
name: lead
description: Coordinate a review and weigh the findings.
tools: read,subagent
subagents:
  analyst:
    description: Trace one correctness question.
    tools: read,grep,find,ls
    systemPrompt: Return evidence with paths and line numbers.
---
Delegate bounded questions to analyst, then assess the evidence yourself.
```

Only `lead` sees this `analyst`; other agents keep their usual catalogs. Workers don't implicitly copy their owner's settings or skills; see the [full inline worker contract](#parent-local-inline-workers).

## User Guide

### Defining agents

Use a flat `<file>.md` or a folder `<dir>/agent.md` with an optional `<dir>/skills/`. Both formats use the same frontmatter. The required `name`, not the filename or folder name, is the call name.

- **User agents:** `~/.pi/agent/agents/`, or `$PI_CODING_AGENT_DIR/agents/` when configured.
- **Project agents:** the nearest `.pi/agents/` walking up from the working directory. These definitions are repository-controlled and execute like user agents. **Explicit project trust is required**, either recorded in Pi's trust store or supplied with `--approve`. Implicit or session-only trust does not enable them.

| If valid definitions have the same `name`… | Which one runs? |
| --- | --- |
| In a trusted project and the user directory | Project wins, regardless of format. |
| In one directory, folder vs. flat | Folder wins; a warning identifies both paths. |
| In one directory, both flat or both folders | First entry name in code-unit order wins; a warning identifies both paths. |

Collisions are resolved within each directory first. Invalid definitions don't compete; repeated discovery doesn't repeat a collision warning.

**Starter agent.** If discovery finds no agents, Pi Subagent creates `explore.md` in the active user agents directory, without overwriting existing files. It uses `read`, `grep`, `find`, and `ls` and recommends topic-specific sessions for follow-up exploration. A lone folder agent is enough to suppress starter creation.

### Frontmatter Fields

| Field | Required | Default | Description |
| --- | --- | --- | --- |
| `name` | Yes | — | Agent identifier used in tool calls. |
| `description` | Yes | — | What the agent does; shown to the main agent. |
| `model` | No | Parent's current Pi model | Sets the default model for this agent. A per-call `model` overrides it. Supports provider-prefixed values such as `anthropic/claude-sonnet-4`. |
| `thinking` | No | Startup `--thinking` or child Pi default/session setting | Sets the agent's default thinking level. A per-call `thinking` overrides it. |
| `inactivityTimeout` | No | No inactivity timeout | Positive integer seconds, up to 2,147,483, that a child may produce no RPC stdout activity before its process tree is terminated. A per-call value overrides this default. |
| `tools` | No | Parent/default Pi tools | Comma-separated list or array of tool names to enable for this agent. Omitted or empty values inherit the parent configuration. |
| `noTools` | No | `false` | Set to `true` to disable all built-in, extension, and custom tools for this agent. |
| `sessionPreference` | No | — | Advisory machine-readable hint for the main agent. One of `ephemeral`, `persistent`, or `either`. |
| `sessionHint` | No | — | Advisory free-form guidance shown to the main agent when choosing whether to pass `session`. |
| `subagents` | No | — | Map of direct parent-local workers. See the [inline schema](#parent-local-inline-workers). |

The body is appended to Pi's default system prompt. Agent files are reread at delegation time, including named continuations. `noTools: true` takes precedence over `tools`; an allowlist may include extension tools. Session preferences and hints never create, require, or name a session. `sessionHint` works alone; it does not imply a `sessionPreference`.

**Built-in tools:** Pi enables `read`, `bash`, `edit`, and `write` by default. Optional built-ins include `grep` (search contents), `find` (glob paths), and `ls` (list directories). Try `tools: read,find,ls,grep` for a read-only agent, or `noTools: true` for no tools at all.

### Packaged example: oracle

[`agents/oracle.md`](agents/oracle.md) is a product advisor with a provider-qualified model, high thinking, a tool allowlist, a ten-minute inactivity watchdog, and session guidance. It ships in the repository and npm package but is **not activated automatically**. Review it and adjust or remove `model` if unavailable in your Pi configuration. To copy it from a checkout:

```bash
agents_dir="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/agents"
mkdir -p "$agents_dir"
cp agents/oracle.md "$agents_dir/oracle.md"
```

## Install

Pi Subagent 4.x supports Pi 1.x starting at **1.0.0**. Its peer ranges let Pi supply its own packages; they do not declare support for older hosts. See the [changelog](CHANGELOG.md).

- **npm** (recommended): `pi install npm:@mjakl/pi-subagent`
- **Git:** `pi install git:github.com/mjakl/pi-subagent`

**Manual:** clone into the active Pi extensions directory and install dependencies:

```bash
extensions="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}/extensions"
mkdir -p "$extensions"
cd "$extensions"
git clone https://github.com/mjakl/pi-subagent.git
cd pi-subagent
npm install
```

<details>
<summary>Still on Pi 0.x?</summary>

For Pi 0.87.1 through the end of the 0.x series, pin the last compatible release:

```bash
pi install npm:@mjakl/pi-subagent@3.1.0
```

</details>

### Upgrade existing installations

Upgrade Pi to at least 1.0.0 before loading Pi Subagent 4.x.

<details>
<summary>Upgrading from before 3.1.0? Coordinate the named-session lock change.</summary>

1. Finish or cancel affected delegations and wait for their child processes to exit.
2. While idle, restart or reload all affected parent Pi runtimes, including terminal, RPC, and SDK hosts, so they load the new extension before any new delegations.
3. Do not let old and new extension versions access the same persistent child session concurrently. Upgrading Pi alone does not replace extension code already loaded in a running process.

No session migration is needed. Existing session files, IDs, names, and history stay in place. The extension does not automatically delete stale locks; remove a reported stale lock only after confirming its child is no longer running.

</details>

---

## Technical Reference

For agents, extension authors, and maintainers. Everyday use needs none of this.

- **Runtime:** [How subagents run](#how-subagents-run) · [Skill directories](#agent-skill-directories) · [Inline workers](#parent-local-inline-workers) · [Tool API](#tool-api)
- **Sessions:** [Identity and locking](#named-session-semantics) · [Storage](#session-storage) · [Delegation metadata](#delegation-metadata) · [Initial context](#initial-context)
- **Operations:** [Timeouts](#liveness-timeouts) · [Result format](#result-format) · [Deny list](#denying-agent-names) · [Guards](#delegation-guards) · [Environment and flags](#environment-variables--cli-flags) · [Verify the package](#verify-the-packed-extension-on-pi-1x)

### How Subagents Run

Each subagent runs in a separate `pi` process:

- No shared memory/state with the parent process.
- No visibility into sibling subagents.
- Its own model/tool/runtime loop.
- Uses Pi's headless RPC mode so prompts are transported verbatim and completion follows Pi's settlement events.
- Interactive UI requests from inherited extensions are cancelled because subagent processes have no interactive user; non-interactive extension hooks continue normally.
- Started with `PI_OFFLINE=1` to skip startup network operations and reduce latency.
- Inherits relevant parent configuration such as extensions, theme/skill flags, startup `--thinking` fallback (not live parent reasoning), tool defaults, and custom session storage when applicable. When neither the call nor agent file sets a model, the child receives the parent session's current effective provider/model at delegation time. Temporary `--approve` trust is inherited only when the child uses the same working directory; `--no-approve` is always preserved. A per-call `model` overrides the agent file's default model.

An inherited `--system-prompt` that names an existing readable file is resolved against the parent's startup cwd before forwarding. The child reads that file at startup, even when its cwd differs; literal prompt text is forwarded unchanged. File contents are not cached or snapshotted.

The main agent receives a concise text summary for each subagent call. Tool calls, usage, generated session IDs, and creation metadata are available to the TUI and tool result details; the text summary includes only the logical `session` handle in the call header when one was provided.

### Agent Skill Directories

Discovery inspects only direct entries in an `agents/` directory: regular `*.md` files and directories containing a file named exactly `agent.md` (lowercase). Both formats may be symlinked, as may the definition file and `skills/` inside a folder. Broken links and directories without `agent.md` are ignored. Discovery does not recurse into nested agent definitions.

Discovery and starter creation use Pi's interpretation of the config directory, including supported `~` expansion. Older misplaced files under a project-local literal `~/` are neither imported nor migrated.

Only a folder definition can attach its adjacent `skills/`. A flat agent never attaches `agents/skills/`, and inline `subagents:` workers do not inherit their owner's bundle. At launch the runner adds `--skill <absolute-path>` after inherited resource flags if the directory still exists. It does **not** disable normal discovery: Pi loads discovered global/project skills first, so a same-named bundled skill does not shadow them. A parent's explicit `--no-skills` remains in effect for discovery; Pi still loads explicit `--skill` paths, including the bundle.

For nested delegation, `PI_SUBAGENT_AGENT_SKILLS_DIR` is internal, per-launch transport. The runner strips one matching bundled `--skill` from the owner's arguments before forwarding flags. User-supplied skill flags remain inherited, even if the user separately supplied the same path. Each new process gets its own attachment and marker, or neither. Thus `ux` can read its bundled playbook without adding it to a grandchild's skill catalog.

Pi omits skills from the prompt without `read` or `bash`. A folder agent with bundled skills and `noTools: true`, or a non-empty allowlist lacking both tools, produces a deduplicated warning. Catalog visibility is a workflow convenience, **not confidentiality or an OS security boundary**: files remain accessible to processes with filesystem access.

**Migrating a flat definition:** moving `foo.md` to `foo/agent.md` does not change ordinary sessions, which use the agent name. If `foo` owns inline workers, the owner's real path changes, giving those workers new session identities. The `ownerContext` digest covers `agent.md` only, not the contents of `skills/`.

### Parent-local inline workers

**EXPERIMENTAL:** The configuration and runtime contract for parent-local inline
workers may evolve.

For the declaration syntax, see the [lead and analyst example](#parent-local-workers-experimental). Owners can define one direct tier of workers.

The Markdown body remains the owner's system prompt. Each map key is the worker's
call name; it must be non-blank without surrounding whitespace. Each value must be
a settings map with non-blank string `description` and `systemPrompt` fields.
Optional fields are `model`, `thinking`, `tools`, `noTools`, `inactivityTimeout`,
`sessionPreference`, and `sessionHint`, with the same defaults and precedence as
ordinary agents. Workers do **not** implicitly copy all owner settings. For example,
an omitted model uses the delegator's current model, while tools and startup thinking
follow the existing CLI fallback rules. Set explicit worker settings when needed.

Inline settings are validated rather than silently ignored: `model` and `sessionHint`
must be non-blank strings; `thinking` must be `off`, `minimal`, `low`, `medium`, `high`,
`xhigh`, or `max`; `noTools` must be boolean; `inactivityTimeout` must be an integer
between 1 and 2,147,483; and `sessionPreference` must be `ephemeral`, `persistent`, or
`either` (case-insensitive). `tools` accepts a comma-separated string or an array of
non-blank strings; empty lists inherit the normal tool configuration. Unknown fields,
including `name` and nested `subagents`, are rejected. An invalid inline definition
causes the containing agent file to be skipped with a diagnostic. Existing top-level
agents without `subagents` keep their previous parsing behavior.

Only the exact selected owner sees these workers in its effective catalog. Local
workers override same-named ordinary agents for that owner only. Root sessions and
unrelated agents cannot resolve a private worker by its short name; if an ordinary
global agent has that name, they still resolve the global one. An inline worker does
not inherit its owner's private catalog. Each descendant launch clears that context
or replaces it with the newly selected ordinary agent's own direct workers.

The runner transports an absolute locator for the selected owner, including its
name, user/project source, and content digest. It does not resolve the definition
relative to the temporary prompt file or the child's cwd. Thus an owner selected
from a trusted project remains the same owner even when launched in another cwd;
this does not approve that other project's configuration. Missing, changed, or
malformed launch context disables delegation rather than selecting a replacement.
Relaunch the owner to use an edited definition. Normal named owner continuations
load the current definition and transport a fresh locator.

Local workers support both ephemeral calls and named continuation under the existing
persisted-parent contract. Their session IDs, locks, and cycle identities include the
owner's canonical file path and name, so equal short names under different owners
remain separate. Moving or renaming an owner creates a different local session
identity; editing its settings does not. Ordinary global session identities are
unchanged. Depth, cycle, trust, and `PI_SUBAGENT_DENY_AGENTS` controls still apply;
the deny list matches the worker's short call name, including continuations and batches.

This is workflow-local visibility, **not confidentiality or an OS security boundary**.
A shell-capable process can read agent files or bypass the launcher. A read-only tool
allowlist reduces accidental edits and delegation; it is not a general access policy.

### Tool API

`subagent` takes one `calls` array of 1–8 items (up to four concurrent processes). Use the same shape for a single call or a batch.

| Field | Required | Default | Description |
| --- | --- | --- | --- |
| `agent` | Yes | — | Exact name of an available subagent. |
| `prompt` | Yes | — | Non-empty prompt sent verbatim to the subagent. |
| `model` | No | Agent or current parent Pi model | Model to use for this call. Overrides the agent file's default model. |
| `thinking` | No | Agent, startup `--thinking`, or child Pi default/session setting | Thinking level for this call: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`. Overrides agent frontmatter. |
| `cwd` | No | Parent cwd | Working directory for this subagent process. |
| `initialContext` | No | `"empty"` | How to start a new conversation: `"empty"` or `"parent"`. See [Initial Context](#initial-context) before cloning parent history. |
| `session` | No | — | Logical handle of at most 120 characters for a persistent child Pi session. Use this for multi-turn specialist work. Requires a persisted parent Pi session. |
| `inactivityTimeout` | No | Agent default or disabled | Positive integer seconds without child RPC stdout activity before termination (maximum 2,147,483). Overrides the agent frontmatter default. Stderr and parent progress updates do not reset it. |
| `timeout` | No | Unlimited | Exceptional positive integer absolute wall-clock deadline in seconds (maximum 2,147,483), independent of `inactivityTimeout`. Omit it for ordinary stuck-run protection. |

**One ephemeral call**

```json
{"calls": [{"agent": "explore", "prompt": "Find the checkout entry point."}]}
```

**Override model and thinking for one call**

```json
{"calls": [{"agent": "review", "prompt": "Review the checkout diff.", "model": "anthropic/claude-sonnet-4", "thinking": "high"}]}
```

If the call omits `model`, the agent file's default is used when configured; otherwise the child uses the parent session's current effective provider/model at delegation time. This applies to continued named sessions too, so a parent model change affects their next call.

Call and agent model overrides containing `/` are forwarded unchanged without the parent's startup `--provider` restriction. Pi decides whether the value is provider-qualified or a raw slash-containing model ID. Use full qualification to resolve ambiguity, for example `openrouter/anthropic/claude-sonnet-4` or `openrouter/openrouter/free`. Bare names and patterns retain the parent's startup provider fallback. Inherited effective-parent models are always fully qualified, even when their IDs contain slashes.

Precedence, including continued named sessions: call `thinking`, agent frontmatter, startup `--thinking`, then child Pi's default/session setting. The parent's live thinking level is not inherited. Pi may clamp the level to the child's model capabilities.

**Parallel calls**

```json
{
  "calls": [
    {"agent": "review", "prompt": "Check the retry path for regressions."},
    {"agent": "ux", "prompt": "Check keyboard navigation on the error path."}
  ]
}
```

**Start or continue a named session**

```json
{"calls": [{"agent": "review", "session": "checkout-review", "prompt": "Check the retry fix against your earlier findings."}]}
```

Reuse the same handle for follow-ups. For exceptional parent-seeded sessions, see [Initial Context](#initial-context).

### Named Session Semantics

A `session` value is a logical handle, not a Pi display name and not a raw Pi session ID.

The extension derives an opaque Pi session ID from:

```text
pi-subagent/v1 + parentSessionId + effectiveCwd + agentName + sessionHandle
```

The generated Pi session ID looks like:

```text
subagent.<hash>
```

The human-readable Pi display name is:

```text
subagent: <agent> · <handle>
```

Important rules:

- Same `session` handle + same parent session + same effective cwd + same agent continues the same child session.
- A new top-level Pi parent session creates a new subagent session namespace, even in the same repository.
- Same `session` handle with different agents resolves to different child sessions.
- Same `session` handle with different effective cwd resolves to different child sessions.
- A persistent child session can be used by only one running call at a time. The extension uses a session lock in the Pi session directory to guard this across parent processes. If a process is killed, a later call may report a stale lock and ask you to remove the lock directory manually after confirming no subagent is still running.
- If two calls in the same tool invocation resolve to the same persistent session, the whole request is rejected before any child process starts.
- Named child sessions require a persisted parent Pi session. If the parent is running with `--no-session`, omit `session` for ephemeral delegation.
- Named child sessions are also unavailable from temporary parent-seeded subagent sessions. Use a named parent subagent session first if nested durable delegation is needed.
- To start a fresh durable conversation, choose a new `session` handle.

#### Session storage

Each named call resolves one absolute storage directory for session lookup, locking, and child startup. The precedence is:

1. The parent's explicit CLI `--session-dir`, already resolved against its startup cwd.
2. A custom directory forwarded from the parent runtime's session manager.
3. Inherited `PI_CODING_AGENT_SESSION_DIR`.
4. The target project's `sessionDir` setting, then the global setting.
5. Pi's default session directory for the target cwd.

Except for the rebased CLI path, relative storage paths and relative configuration roots retain the child's cwd interpretation. Pi reads `sessionDir` before project trust is resolved; this does not grant trust to other project resources.

Existing sessions, including valid header-only interrupted sessions, ignore `initialContext` and are not forked or renamed. New sessions use the directory the child would normally select. Changing storage configuration does not search other directories, copy files, repair sessions, migrate history, or merge conversations. See the [upgrade steps](#upgrade-existing-installations) before switching extension versions.

### Delegation metadata

New named child sessions record their origin in the child's existing Pi session JSONL. This is a versioned cross-repo contract for consumers such as web-pi; consumers can ship independently of this producer. The entry is written by the child through Pi's `appendEntry` API, not by a parent editing the child's file. It does not enter model context.

The entry has `type: "custom"`, `customType: "pi-subagent:delegation"`, and this exact data schema:

```typescript
{
  version: 1;
  childSessionId: string;
  parentSessionId: string;
  agent: string;
  handle: string;
}
```

- `childSessionId` is the containing child session header's `id`.
- `parentSessionId` is the immediate actual delegator's session ID, captured before creating a temporary parent snapshot. Nested children point to their delegating child, not the top-level ancestor.
- `agent` and `handle` are the trimmed values used to derive the named session identity. Internal whitespace is preserved; the display name is not an identity source.

Representative entry (Pi supplies the entry ID, tree parent, and timestamp):

```json
{"type":"custom","id":"a1b2c3d4","parentId":null,"timestamp":"2026-09-21T12:00:00.000Z","customType":"pi-subagent:delegation","data":{"version":1,"childSessionId":"subagent.0123456789abcdef","parentSessionId":"parent-session-id","agent":"explore","handle":"auth-investigation"}}
```

Consumer rules:

- Read **all entries**, not just the active branch, to find session origin.
- Accept only supported, well-formed metadata whose `childSessionId` equals the containing session header's `id`. Forks and parent-seeded sessions may copy other sessions' entries; those entries do not assign ownership to the new session.
- Do not infer delegation from display names, `subagent.*` IDs, or the header's `parentSession` path. In parent-seeded calls that path points to a temporary snapshot, not the durable delegator.
- Metadata describes origin, not authorization, process status, or liveness. Consumers must enforce their own access and inspect-only UI rules.

Continuation preserves the original entry without rewriting it. Existing unmarked child sessions are not backfilled. Ephemeral calls receive no new origin entry and create no durable metadata; parent-seeded temporary sessions may contain copied history, which is removed with the snapshot as before.

A small packaged helper extension is loaded explicitly in named children, independently of extension discovery and delegation-depth limits. Its per-launch `PI_SUBAGENT_DELEGATION` environment payload is provided only for new named sessions and cleared for continuations and ephemeral calls. Reloads and session switches do not reapply it. This environment variable is internal transport, not the persisted consumer contract.

Pi controls flushing: a fresh empty session and its metadata may remain in memory until the first assistant message. The helper does not force a file or placeholder message. A failed launch that leaves an existing unmarked session is not backfilled on continuation. No sidecar, registry, status, run, or PID data is written.

### Initial Context

`initialContext` controls only how a newly-created child conversation starts:

- `"empty"` — start without parent conversation history. This is the default and recommended mode.
- `"parent"` — exceptionally copy the current parent session branch into the new child conversation before sending the prompt. Cloning can be expensive and carries the parent conversation's accumulated authority and instructions; pass relevant context deliberately in the prompt instead whenever practical.

Either mode is ephemeral without `session` and persistent with it. Existing named sessions always continue their own history and ignore `initialContext`.

When multiple calls need `initialContext: "parent"`, they all receive the same parent snapshot captured at the start of the tool invocation.

### Liveness Timeouts

`inactivityTimeout` and `timeout` are independent:

- `inactivityTimeout` is the normal stuck-run guard. Its countdown starts with the child run and resets only when bytes arrive on the child's RPC stdout. Stderr output and parent synthetic progress updates do not reset it.
- `timeout` is an exceptional absolute wall-clock deadline. Activity never extends it. Omit it for ordinary stuck-run protection.
- Either expiry preserves captured partial output and reports a distinct error. On Unix, the child process group receives SIGTERM followed by SIGKILL when needed; on Windows, the existing `taskkill /T /F` process-tree termination path is used.

A per-call `inactivityTimeout` overrides the selected agent's frontmatter value. If neither is configured, there is no inactivity watchdog.

### Result Format

The main agent receives a uniform wrapper for one or many calls:

```text
2/2 succeeded

[1: review session=api-review] completed:
...

[2: testing-audit] completed:
...
```

If any call fails, the tool result is marked as an error while still returning every call's output:

```text
1/2 succeeded

[1: review session=api-review] completed:
...

[2: testing-audit] failed:
Unknown agent: "testing-audit".
```

Model-facing output is limited to 50KB or 2000 lines. When a captured result exceeds either limit, every call's status remains visible, captured details remain available in the expanded TUI, and the complete captured summary is written to a mode-`0600` temporary file for the lifetime of the parent Pi session.

Process capture is separately bounded to prevent a long-running child from consuming unbounded memory. The runner retains a rolling 5MB window of assistant messages. Earlier messages and oversized tool-only messages may be omitted; oversized final text is retained in truncated form with an explicit marker. The temporary summary artifact contains the complete captured summary, not an unbounded raw event transcript.

Full session metadata, including generated session ID, effective cwd, creation status, and applied initial context, is available in the tool result details and TUI expanded view.

### Denying Agent Names

Set `PI_SUBAGENT_DENY_AGENTS` to a JSON array of exact agent names when launching Pi:

```bash
PI_SUBAGENT_DENY_AGENTS='["coder-junior","coder-senior"]' pi
```

These names are illustrative; any agent name can be denied. Matching is case-sensitive, with no wildcard expansion or trimming of configured names. Values must be non-blank strings. Duplicate names are harmless. An unset variable or `[]` preserves unrestricted behavior.

Denied names are omitted from the model-visible available-agent catalog and rejected by the `subagent` tool even if the caller already knows the name. Denial applies after user/project definition precedence, so a project override with the same name remains denied. A batch containing a denied call is rejected before any child starts or session locks are acquired. This also applies to named-session continuation; allowed agents and their continuations remain usable.

The extension reads the policy when it loads. Invalid explicit values (including an empty string, malformed JSON, a non-array value, or entries that are not non-blank strings) report an error to stderr and, when available, the UI. No agent catalog is injected, and every `subagent` call fails without child or session setup. Pi itself can continue running. Correct the configuration and reload the extension, or relaunch Pi with a valid value.

Every extension-launched child receives the effective policy, including fresh and continued named sessions, parent-seeded calls, and deeper descendants. The policy is independent of the depth and cycle guards below; disabling cycle prevention does not disable denial. Native Pi launches and resumes must receive the variable from their launcher, for example by applying the same environment assignment to `pi --resume`. Session files do not store authorization: resuming under a different launch environment uses that environment's policy. There is no agent-frontmatter or CLI counterpart for this setting.

This is workflow control, **not an OS security sandbox**. A process with shell access can launch another process or alter its environment. The extension does not prevent that or impose irreversible authorization on saved sessions.

### Delegation Guards

By default, this extension enforces two runtime guards:

1. **Depth guard** (`--subagent-max-depth`, default `3`)
   - Main agent starts at depth `0`.
   - Delegation is allowed while `currentDepth < maxDepth`.
   - With default depth `3`: depth `0`, `1`, and `2` can delegate; depth `3` cannot.
2. **Cycle guard** (`--subagent-prevent-cycles`, default `true`)
   - Blocks delegating to any agent identity already present in the current delegation stack.
   - Prevents self-recursion and loops.

Configure depth with either:

- CLI flag: `--subagent-max-depth <n>`
- Environment variable: `PI_SUBAGENT_MAX_DEPTH=<n>`

Configure cycle prevention with either:

- CLI flag: `--subagent-prevent-cycles` / `--no-subagent-prevent-cycles`
- Environment variable: `PI_SUBAGENT_PREVENT_CYCLES=true|false`

Internal env vars managed by the extension and propagated to child processes:

- `PI_SUBAGENT_DEPTH`
- `PI_SUBAGENT_MAX_DEPTH`
- `PI_SUBAGENT_STACK` (JSON array of ancestor identities: ordinary agent names or owner-qualified local identities)
- `PI_SUBAGENT_PREVENT_CYCLES`

Recommended integration note: if another extension needs to detect whether it is running inside a delegated subagent process, check `PI_SUBAGENT_DEPTH`. Treat `PI_SUBAGENT_DEPTH > 0` as "this pi process is a subagent".

### Environment Variables & CLI Flags

| Setting | Effect |
| --- | --- |
| `PI_CODING_AGENT_DIR` | Pi configuration root; user agent definitions live under `agents/`. |
| `--approve` / `--no-approve` | Explicit project trust override. Approval is forwarded only for the same cwd. |
| `--skill`, `--no-skills` | Explicit skill paths and default discovery policy; only the launcher's own bundle is stripped on the next hop. |
| `--model`, `--provider`, `--thinking`, `--tools`, `--no-tools` | Startup model/provider, reasoning, and tool configuration; see [Tool API](#tool-api) for overrides. |
| `--session-dir`, `PI_CODING_AGENT_SESSION_DIR` | Control child session lookup, storage, and lock location; see [precedence](#session-storage). |
| `PI_SUBAGENT_DENY_AGENTS` | JSON array of exact call names denied throughout the delegation tree. |
| `--subagent-max-depth`, `PI_SUBAGENT_MAX_DEPTH` | Set the maximum delegation depth (default `3`). |
| `--[no-]subagent-prevent-cycles`, `PI_SUBAGENT_PREVENT_CYCLES` | Control the ancestor cycle check (on by default). |
| `PI_SUBAGENT_DEPTH`, `PI_SUBAGENT_STACK` | Current depth and ancestor identities, maintained by the runner. |
| `PI_SUBAGENT_AGENT_SKILLS_DIR`, `PI_SUBAGENT_OWNER_CONTEXT`, `PI_SUBAGENT_DELEGATION`, `PI_SUBAGENT_TEMP_PARENT_SESSION` | Internal launch state, not user configuration or persisted authorization. |
| `PI_OFFLINE` | Set to `1` for launched children. |

### Verify the packed extension on Pi 1.x

`npm ci` installs the exact Pi 1.0.0 development host used by `npm test`. When changing host compatibility or packaging, also run the package integration test against the actual tarball. For example, from the repository root on a POSIX shell:

```bash
scratch=$(mktemp -d)
tarball=$(npm pack --silent --pack-destination "$scratch")
tar -xzf "$scratch/$tarball" -C "$scratch"
PI_SUBAGENT_TEST_PACKAGE_DIR="$scratch/package" \
  node --test --test-name-pattern='real Pi loads the package manifest' test/delegation-integration.test.mjs
```

Repeat with `PI_SUBAGENT_TEST_PI_CLI` set to the absolute path of the `pi` JavaScript bin from a separate, locked install of the current stable Pi 1.x. The test uses temporary homes and sessions and a deterministic in-process provider. It checks that a parent loads the package, launches a separate child, and resumes the same child history and ownership after a parent restart. It does not need provider credentials.

## Attribution

Inspired by implementations from [vaayne/agent-kit](https://github.com/vaayne/agent-kit) and [mariozechner/pi-mono](https://github.com/badlogic/pi-mono).

## License

MIT
