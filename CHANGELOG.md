# Changelog

## [Unreleased]

- Define a subagent in `agents/<dir>/agent.md` and optionally bundle private skills in `agents/<dir>/skills/`. These skills load alongside Pi's usual skills without new frontmatter and are not forwarded to grandchildren.
- When definitions in the same directory share a `name`, a folder beats a flat file. Within the same format, the first entry in code-unit order wins, and each collision produces a deduplicated `[pi-subagent]` warning. Previously, the last flat file in locale order won silently. Across scopes, trusted project definitions still beat user definitions.

## [4.0.0]

- **Breaking:** Pi 1.0.0 is the minimum supported host. If you still run pre-1.0 Pi (0.87.1 or later), stay on pi-subagent 3.1.0. See the [installation instructions](README.md#install) for the versioned install command.
- Existing named sessions keep their storage, IDs, and history. No migration is needed.
