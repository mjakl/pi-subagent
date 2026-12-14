# Changelog

## [Unreleased]

- Mark every RPC child as one-shot for Pi Processes, including named sessions. Prefer explicit completion when available. Automatic resumption with a job report requires a compatible Pi Processes version. Silent holds still count toward `inactivityTimeout`.

## [5.0.0]

- Define a subagent in `agents/<dir>/agent.md` and optionally bundle private skills in `agents/<dir>/skills/`. These skills load alongside Pi's usual skills without new frontmatter and are not forwarded to grandchildren.
- **Breaking:** Bundle direct subagents in `<dir>/agents/` alongside `skills/`, replacing the experimental inline `subagents:` map. Each child can have its own folder, skills, and local agents. Only the direct owner sees these overrides; it rereads the directory on each lookup without inheriting ancestor catalogs.
- When definitions in the same directory share a `name`, a folder beats a flat file. Within the same format, the first entry in code-unit order wins, and each collision produces a deduplicated `[pi-subagent]` warning. Previously, the last flat file in locale order won silently. Across scopes, trusted project definitions still beat user definitions.
- Omit the subagent catalog from the system prompt when the `subagent` tool is inactive.
- Shorten the delegation instructions and place the catalog in Pi's `systemPromptOptions.sections.subagents`, with a plain-text fallback for hosts without prompt sections.
- Report the resolved launch model and thinking level starting with the first subagent progress update.

## [4.0.0]

- **Breaking:** Pi 1.0.0 is the minimum supported host. If you still run pre-1.0 Pi (0.87.1 or later), stay on pi-subagent 3.1.0. See the [installation instructions](README.md#install) for the versioned install command.
- Existing named sessions keep their storage, IDs, and history. No migration is needed.
