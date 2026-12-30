# Pi Subagent

Let specialists research a codebase, review a diff, or audit a user flow in parallel. Each runs in an isolated Pi process, so your main conversation gets the findings, not the search history. Give each specialist its own model, reasoning level, tools, private skills, and nested agents. When a job spans turns, keep its history in a named session.

```bash
pi install npm:@mjakl/pi-subagent
```

Requires **Pi 1.x (1.0 or later)**. See [Install](#install) for Git, manual installation, and older hosts.

```text
~/.pi/agent/agents/
├── review.md                          # a specialist in one file
├── ux/
│   ├── agent.md                       # same format as review.md
│   └── skills/design-review/SKILL.md  # a playbook for ux
└── lead/
    ├── agent.md
    ├── skills/review-plan/SKILL.md
    └── agents/                        # helpers only lead can call by these definitions
        ├── analyst.md
        └── researcher/
            ├── agent.md
            ├── skills/source-check/SKILL.md
            └── agents/verifier.md

my-project/.pi/agents/
└── review.md                          # overrides the user reviewer in a trusted project
```

No agents yet? On first run, the extension creates a read-only `explore.md` starter in your user agents directory without overwriting existing files.

## Why Pi Subagent

- **Keep the main context clean.** File searches, diffs, and web lookups (with a suitable tool) stay in separate headless Pi processes. Only a summary of each assignment comes back to the main agent.
- **Match the specialist to the job.** Pin `model`, `thinking`, and `tools` or `noTools` for a fast read-only explorer or a high-thinking reviewer. Override the model, reasoning, working directory (`cwd`), or timeouts for one call without changing the definition.
- **Fan out and watch progress.** Send 1–8 assignments in one tool invocation, up to four running at once. The TUI streams progress; expand the result to inspect each call’s tools, output, token usage, cost, and session details.
- **Pick up where you left off.** Give the reviewer a `session` handle like `checkout-review` to resume its investigation. History is scoped to the persisted parent session, agent, and `cwd`; cross-process locks keep two calls from writing to the same session at once.
- **Use one folder convention at every level.** Put private playbooks in `skills/` and helpers in `agents/` beside `agent.md`. Skills load on demand; only the owner gets these additions to its catalogs, not its children or unrelated agents.
- **Delegate with safeguards.** Project definitions require explicit trust. Depth and cycle guards bound delegation; `PI_SUBAGENT_DENY_AGENTS` blocks names throughout the tree. Set [`inactivityTimeout`](docs/reference.md#liveness-timeouts) to limit silence on the child’s RPC stream, including while a background job runs.

## See it in action

### Start with a question, then fan out

With no setup beyond installation, ask: “Have `explore` find where checkout handles a failed payment. Give me the file and function.”

Once you’ve defined `review` and `ux`, ask for two independent checks in the same turn:

> Have `review` check the checkout diff for retry regressions and `ux` check keyboard focus on the error path. Run them in parallel. Keep the review in a session called `checkout-review`.

The main agent gets a result like this:

```text
2/2 succeeded

[1: review session=checkout-review] completed:
A second click during retry can submit the same order twice. Add a double-click test.

[2: ux] completed:
Focus stays on the disabled submit button instead of moving to the error.
```

After the fix, ask: “Have `review` continue `checkout-review`. Check the retry fix against your earlier finding.” The reviewer resumes its own history; `ux` doesn’t need to run again.

### A flat specialist in 10 lines

Save as `~/.pi/agent/agents/review.md`:

```markdown
---
name: review
description: Review a diff for correctness and missing test coverage.
thinking: high
tools: read,bash,grep,find,ls
sessionPreference: either
sessionHint: Use a named session to recheck findings after a fix.
---
Inspect the diff and trace changed behavior to tests. Report concrete risks
first, citing files and lines. Distinguish confirmed problems from suggestions.
```

### A self-contained folder specialist

```text
lead/
├── agent.md
├── skills/review-plan/SKILL.md
└── agents/
    ├── analyst.md
    └── researcher/
        ├── agent.md
        ├── skills/source-check/SKILL.md
        └── agents/verifier.md
```

`lead/agent.md`:

```markdown
---
name: lead
description: Coordinate an evidence-backed review across specialists.
tools: read,subagent
---
Read the review-plan skill. Ask analyst to trace the changed behavior and
researcher to check the supporting evidence. Return findings with citations.
```

Neither directory needs extra agent frontmatter. `review-plan` joins the skills Pi already discovers; Pi lists it in the catalog and the agent reads `SKILL.md` when needed. `lead` can call its direct children `analyst` and `researcher`, but not the local `verifier` inside `researcher/`.

The same layout works at any depth, subject to depth and cycle guards. `researcher` gets its own `source-check` skill and `verifier`, not `lead`’s playbook or private `analyst`. This is catalog visibility, not a filesystem sandbox.

## Configuring agents

Use a flat Markdown file or a folder with a lowercase `agent.md`. The frontmatter `name`, not the filename, is the call name. Pi appends the Markdown body to its system prompt and rereads the definition at delegation time, including on named continuations.

- **User:** `~/.pi/agent/agents/`, or `$PI_CODING_AGENT_DIR/agents/` when configured.
- **Project:** the nearest `.pi/agents/` walking up from `cwd`. These repository-controlled definitions execute like user agents. Pi requires explicit project trust in its trust store or via `--approve`; implicit or session-only trust is insufficient.
- **Local:** `<owner>/agents/` beside the selected folder agent’s `agent.md`.

| If valid definitions share a name | Winner |
| --- | --- |
| Across scopes | Local (for its owner only) > trusted project > user. |
| Within one directory | Folder beats flat file. |
| Same directory and format | First entry name in code-unit order. |

Each directory resolves collisions before scopes merge. A within-directory collision warns once per pair of paths; invalid definitions don’t compete.

### Frontmatter fields

| Field | Default | What it controls |
| --- | --- | --- |
| `name` | Required | Non-blank identifier used in tool calls. |
| `description` | Required | Tells the calling agent when to use this specialist. |
| `model` | Parent’s current model | Default model; accepts provider-qualified IDs. |
| `thinking` | Startup `--thinking`, then child default/session setting | Reasoning level, not the parent’s live thinking level. |
| `tools` | Parent/default Pi tools | Explicit list (comma-separated or array) replaces the parent selection and can add tools. Empty inherits the startup selection, including `--no-tools` with `--tools +name`. Explicit `--exclude-tools` still applies. |
| `noTools` | `false` | `true` disables all built-in, extension, and custom tools; wins over `tools`. |
| `inactivityTimeout` | Disabled | Integer seconds (1–2,147,483) without child RPC stdout activity before process-tree termination. |
| `sessionPreference` | None | Advisory: `ephemeral`, `persistent`, or `either`. Does not create or require a session. |
| `sessionHint` | None | Independent, free-form advice on when to pass `session`; does not set a handle or preference. |

**Built-in tools:** Pi enables `read`, `bash`, `edit`, and `write` by default; `grep`, `find`, and `ls` are optional. For a read-only specialist use `tools: read,grep,find,ls`.

**Per call:** Override `model`, `thinking`, or `inactivityTimeout`, select a `cwd`, or set an absolute `timeout`. `initialContext: "empty"` (default) starts without parent history; `"parent"` copies the parent branch for a new conversation only. See the [tool API](docs/reference.md#tool-api).

**Packaged example:** [`agents/oracle.md`](agents/oracle.md) is a product advisor that weighs alternative approaches using `openai/gpt-5.2`, high thinking, a tool allowlist, and a ten-minute inactivity timeout. It isn’t activated automatically. Copy it into your user agents directory and adjust or remove `model` if unavailable.

## Install

Pi Subagent 5.x requires **Pi 1.x, starting at 1.0.0**. Its peer ranges let Pi supply its own packages; they don’t imply support for older hosts. See the [changelog](CHANGELOG.md).

- **npm (recommended):** `pi install npm:@mjakl/pi-subagent`
- **Git:** `pi install git:github.com/mjakl/pi-subagent`

**Manual clone** into the active Pi extensions directory:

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

For Pi 0.87.1 through the end of 0.x, pin the last compatible release:

```bash
pi install npm:@mjakl/pi-subagent@3.1.0
```

</details>

### Upgrade existing installations

Upgrade Pi to at least 1.0.0 before loading Pi Subagent 4.x or later. Existing named sessions need no migration.

<details>
<summary>Upgrading from before 3.1.0? Coordinate the named-session lock change.</summary>

Finish or cancel affected delegations and wait for their children to exit. While idle, reload or restart **all** affected parent Pi runtimes (terminal, RPC, and SDK) before delegating again. Upgrading Pi alone does not replace already-loaded extension code; never let old and new versions access the same persistent child session concurrently.

Session files, IDs, names, and history stay in place. Stale locks aren’t removed automatically; remove a reported stale lock only after confirming its child is no longer running.

</details>

## Technical Reference

- **Execution:** [Runtime](docs/reference.md#how-subagents-run) · [Skill directories](docs/reference.md#agent-skill-directories) · [Folder-local subagents](docs/reference.md#folder-local-subagents) · [Tool API](docs/reference.md#tool-api)
- **Sessions:** [Named sessions](docs/reference.md#named-session-semantics) · [Storage](docs/reference.md#session-storage) · [Delegation metadata for UIs like `web-pi`](docs/reference.md#delegation-metadata) · [Initial context](docs/reference.md#initial-context)
- **Operations:** [Timeouts](docs/reference.md#liveness-timeouts) · [Result format](docs/reference.md#result-format) · [Deny list](docs/reference.md#denying-agent-names) · [Guards](docs/reference.md#delegation-guards) · [Environment variables & CLI flags](docs/reference.md#environment-variables--cli-flags) · [Package verification](docs/reference.md#verify-the-packed-extension-on-pi-1x)

## Attribution

Inspired by [vaayne/agent-kit](https://github.com/vaayne/agent-kit) and [mariozechner’s Pi](https://github.com/earendil-works/pi).

## License

[MIT](LICENSE)
