import test from "node:test";
import assert from "node:assert/strict";
import {
  CALL_FIELDS,
  formatAvailableSubagentsPrompt,
  formatSubagentToolDescription,
} from "../contract.ts";

const root = { currentDepth: 0, maxDepth: 3, preventCycles: true, ancestorAgentStack: [] };
const review = { name: "review", description: "Review code changes", source: "user", inactivityTimeout: 45 };

test("tool description covers delegation choices without duplicating the schema or recovery manual", () => {
  const text = formatSubagentToolDescription();
  assert.ok(text.length <= 400);
  assert.match(text, /`calls`.*isolated Pi processes.*parallel/);
  assert.match(text, /`prompt` is sent verbatim/);
  assert.match(text, /concurrent calls.*same resolved `session`.*handle \+ agent \+ cwd/);
  assert.match(text, /initialContext: "empty".*pass context explicitly.*"parent".*history and authority/);
  assert.doesNotMatch(text, /Fields:|Example:|lock directory|--no-session|confirmProjectAgents/);
  for (const fieldDoc of Object.values(CALL_FIELDS)) assert.ok(!text.includes(fieldDoc));
});

test("call fields distinguish session history from a silent running child", () => {
  assert.match(CALL_FIELDS.session, /Only history persists between calls/);
  assert.match(CALL_FIELDS.inactivityTimeout, /without child RPC stdout.*silent settlement holds/);
});

test("root user catalog contains only routing descriptions, preferences and explicit hints", () => {
  const agents = [review, ...["ephemeral", "persistent", "either"].map(preference => ({
    ...review, name: preference, sessionPreference: preference,
  })), { ...review, name: "hint-only", sessionHint: "Use a named session\nfor follow-up reviews." }];
  const text = formatAvailableSubagentsPrompt(agents, root);
  assert.equal(text, [
    "- **review**: Review code changes",
    "- **ephemeral** (ephemeral): Review code changes",
    "- **persistent** (persistent): Review code changes",
    "- **either** (either): Review code changes",
    "- **hint-only**: Review code changes",
    "  Session hint: Use a named session for follow-up reviews.",
  ].join("\n"));
});

test("source tags and override notes describe only sources visible in the catalog", () => {
  const project = { ...review, source: "project" };
  const local = { ...project, name: "helper", localOwner: { name: "review" } };
  const render = (...agents) => formatAvailableSubagentsPrompt(agents, root);
  assert.match(render(project), /\*\*review\*\* \(project\): Review code changes\nProject agents override/);
  assert.doesNotMatch(render(project), /local/i);
  assert.match(render(local), /\*\*helper\*\* \(local to review\): Review code changes\nLocal subagents override/);
  assert.doesNotMatch(render(local), /project/i);
  assert.match(render(project, local), /Project agents override.*Local subagents override/);
});

test("nested catalog adds one guard line with depth, cycle setting and stack", () => {
  for (const preventCycles of [true, false]) {
    const text = formatAvailableSubagentsPrompt([review], {
      ...root, currentDepth: 2, preventCycles, ancestorAgentStack: ["explore", "review"],
    });
    assert.deepEqual(text.split("\n").slice(1), [
      `Delegation depth 2/3; cycle prevention ${preventCycles ? "on" : "off"}; stack: explore -> review.`,
    ]);
  }
});
