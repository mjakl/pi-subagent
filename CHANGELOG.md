# Changelog

## [5.0.0]

### Upgrading from 4.0.0

- **Breaking:** The experimental `subagents:` map is ignored. Pi Subagent warns once per file and still loads an otherwise valid owner. Until you migrate, a same-named trusted project or user agent may be called instead of the local worker.
- To migrate the v4 `reviewer` example, move `reviewer.md` to `reviewer/agent.md` and remove `subagents:`. Create `reviewer/agents/review-analyst.md` for the `review-analyst` entry. Use the map key as `name`, keep `description` and other settings in frontmatter, and put `systemPrompt` in the Markdown body. Repeat for each worker.
- Flat files without inline workers need no conversion. Keeping the owner's `name` preserves its named sessions, but moving its file changes its workers' session IDs. Migrated workers start fresh even with the same session handle.
- Check for duplicate `name` values in each directory. A folder now beats a flat file. Within the same format, the first entry in code-unit order wins. Previously, the last flat file in locale order won silently. Each collision now produces a deduplicated `[pi-subagent]` warning.

### Other changes

- Define a subagent in `agents/<dir>/agent.md` and optionally bundle skills in `agents/<dir>/skills/`. These skills load alongside Pi's usual skills without new frontmatter and are not forwarded to grandchildren.
- Add folder-local subagents in `<dir>/agents/`. Each child can have its own skills and local agents. Only the direct owner sees these overrides and rereads them on each lookup. Local definitions beat trusted project definitions, which still beat user definitions.
- Warn when an agent's tool settings disable `subagent` for local agents or both `read` and `bash` for bundled skills.
- Omit the subagent catalog from the system prompt when the `subagent` tool is inactive.
- Shorten the delegation instructions and place the catalog in Pi's `systemPromptOptions.sections.subagents`, with a plain-text fallback for hosts without prompt sections.
- Include the launch model and thinking level, when known, in result details from the first progress update.
- Clarify that each child exits at settlement and named sessions preserve only history. Time spent waiting for settlement without child RPC stdout counts toward `inactivityTimeout`.
- Move detailed tool, session, and runtime documentation from the README to the [technical reference](docs/reference.md).

## [4.0.0]

- **Breaking:** Pi 1.0.0 is the minimum supported host. If you still run pre-1.0 Pi (0.87.1 or later), stay on pi-subagent 3.1.0. See the [installation instructions](README.md#install) for the versioned install command.
- Existing named sessions keep their storage, IDs, and history. No migration is needed.
