/**
 * Parent-facing subagent tool contract.
 *
 * This module owns the static API contract in the tool schema and description,
 * and the dynamic agent catalog and guards in the injected system prompt.
 */

import type { AgentConfig } from "./agents.ts";

export interface DelegationGuardSummary {
  currentDepth: number;
  maxDepth: number;
  preventCycles: boolean;
  ancestorAgentStack: string[];
}

export const CALLS_SCHEMA_DESCRIPTION = "Subagent calls to run in parallel.";

export const CALL_FIELDS = {
  agent: "Exact name from the available subagent catalog.",
  prompt: "Task and context for the subagent.",
  model: "Override the model for this call.",
  thinking: "Override the thinking level for this call.",
  cwd: "Working directory for the child process (defaults to the parent's cwd).",
  initialContext: "Start fresh or copy parent history; existing named sessions ignore this setting.",
  session: "Named session scoped to the persisted parent session, agent and cwd. Only history persists between calls; omit for ephemeral calls.",
  inactivityTimeout: "Seconds without child RPC stdout before termination, including silent settlement holds. Overrides the agent default.",
  timeout: "Absolute wall-clock limit in seconds, regardless of activity.",
};

export function formatSubagentUsageErrorExample(): string {
  return `Use the current API shape:\n{\n  "calls": [\n    { "agent": "agent-name", "prompt": "Prompt sent verbatim to the subagent" }\n  ]\n}`;
}

export function formatAgentForPrompt(agent: AgentConfig): string {
  const source = agent.localOwner ? ` (local to ${agent.localOwner.name})` : agent.source === "project" ? " (project)" : "";
  const preference = agent.sessionPreference ? ` (${agent.sessionPreference})` : "";
  const hint = agent.sessionHint ? `\n  Session hint: ${agent.sessionHint.replace(/\s+/g, " ").trim()}` : "";
  return `- **${agent.name}**${source}${preference}: ${agent.description}${hint}`;
}

export function formatAvailableSubagentsPrompt(
  agents: AgentConfig[],
  guards: DelegationGuardSummary,
): string {
  const lines = agents.map(formatAgentForPrompt);
  const notes = [];
  if (agents.some((agent) => agent.source === "project" && !agent.localOwner)) {
    notes.push("Project agents override same-named user agents.");
  }
  if (agents.some((agent) => agent.localOwner)) {
    notes.push("Local subagents override same-named agents only for their owner.");
  }
  if (notes.length) lines.push(notes.join(" "));
  if (guards.currentDepth > 0 || guards.ancestorAgentStack.length > 0) {
    const stack = guards.ancestorAgentStack.join(" -> ") || "(none)";
    lines.push(`Delegation depth ${guards.currentDepth}/${guards.maxDepth}; cycle prevention ${guards.preventCycles ? "on" : "off"}; stack: ${stack}.`);
  }
  return lines.join("\n");
}

export function formatSubagentToolDescription(): string {
  return [
    "Delegate one or more `calls` to subagents in isolated Pi processes; calls may run in parallel.",
    "Each `prompt` is sent verbatim. Never run concurrent calls on the same resolved `session` (handle + agent + cwd).",
    'Prefer `initialContext: "empty"` and pass context explicitly; "parent" clones parent history and authority.',
  ].join(" ");
}
