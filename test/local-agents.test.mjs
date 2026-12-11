import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  agentIdentity, discoverAgents, discoverEffectiveAgentsWithStarter, resolveOwnerSubagents,
} from "../agents.ts";

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "local-agents-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = path.join(dir, "config");
  const agents = path.join(process.env.PI_CODING_AGENT_DIR, "agents");
  fs.mkdirSync(agents, { recursive: true });
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { dir, agents };
}

function write(file, name, body = name) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `---\nname: ${name}\ndescription: Test ${name}\n---\n${body}\n`);
}

function context(dir) {
  return { version: 1, source: "user", name: "lead", filePath: path.join(dir, "agent.md"), agentsDir: path.join(dir, "agents") };
}

test("inline subagents are ignored without skipping the agent and warn once per file", t => {
  const { dir, agents } = setup(t);
  const file = path.join(agents, "lead.md");
  fs.writeFileSync(file, `---
name: lead
description: Lead agent
subagents:
  helper:
    description: Inline helper
    systemPrompt: Help the lead.
---
Delegate tasks.
`);
  const warn = t.mock.method(console, "warn", () => {});
  for (let i = 0; i < 2; i++) {
    const catalog = discoverAgents(dir, "user", false).agents;
    assert.deepEqual(catalog.map(agent => agent.name), ["lead"]);
    assert.equal(catalog[0].systemPrompt, "Delegate tasks.");
    assert.equal(catalog[0].subagents, undefined);
    assert.equal(catalog[0].agentsDir, undefined);
    assert.equal(warn.mock.callCount(), 1);
  }
  const [message] = warn.mock.calls[0].arguments;
  assert.match(message, /^\[pi-subagent\].*subagents:.*no longer supported/);
  assert.ok(message.includes(file));
  assert.match(message, /<dir>\/agents\/ beside agent\.md/);
});

test("precedence and directory collisions apply independently inside the owner's agents/", t => {
  const { dir, agents } = setup(t);
  const owner = context(path.join(agents, "lead"));
  write(owner.filePath, "lead");
  write(path.join(agents, "helper.md"), "helper", "User helper");
  write(path.join(dir, ".pi/agents/helper.md"), "helper", "Project helper");
  for (const file of ["A.md", "Z/agent.md", "a/agent.md"]) write(path.join(owner.agentsDir, file), "helper", file);
  const warn = t.mock.method(console, "warn", () => {});
  const helper = (trust, locator) => discoverEffectiveAgentsWithStarter(dir, trust, locator).discovery.agents.find(a => a.name === "helper");
  assert.equal(helper(false).systemPrompt, "User helper");
  assert.equal(helper(true).systemPrompt, "Project helper");
  assert.equal(warn.mock.callCount(), 0, "owner discovery does not inspect the local directory");
  for (const trust of [true, false]) {
    const local = helper(trust, JSON.stringify(owner));
    assert.equal(local.systemPrompt, "Z/agent.md");
    assert.deepEqual(local.localOwner, { name: owner.name, filePath: owner.filePath });
    assert.equal(local.source, "user");
  }
  assert.equal(warn.mock.callCount(), 2);
  for (const file of ["A.md", "a/agent.md"]) assert.ok(warn.mock.calls.some(({ arguments: [message] }) =>
    message.startsWith("[pi-subagent]") && message.includes(`"${path.join(owner.agentsDir, "Z/agent.md")}" wins`) && message.includes(path.join(owner.agentsDir, file))));
});

test("equal short names at different nesting levels have distinct owner-qualified identities", t => {
  const { agents } = setup(t);
  const lead = context(path.join(agents, "lead"));
  const child = { ...context(path.join(lead.agentsDir, "helper")), name: "helper" };
  write(lead.filePath, "lead");
  write(child.filePath, "helper");
  write(path.join(child.agentsDir, "helper.md"), "helper");
  const [one] = resolveOwnerSubagents(JSON.stringify(lead));
  const [two] = resolveOwnerSubagents(JSON.stringify(child));
  assert.equal(one.agentsDir, child.agentsDir);
  assert.equal(two.agentsDir, undefined);
  assert.notEqual(agentIdentity(one), agentIdentity(two));
  assert.equal(agentIdentity(two), JSON.stringify(["pi-subagent/local/v1", child.filePath, "helper", "helper"]));
});

test("malformed or missing local context never falls back to a same-named global", t => {
  const { dir, agents } = setup(t);
  const owner = context(path.join(agents, "lead"));
  write(path.join(agents, "helper.md"), "helper");
  write(owner.filePath, "lead");
  fs.mkdirSync(owner.agentsDir);
  assert.deepEqual(resolveOwnerSubagents(undefined), []);
  const invalid = raw => assert.throws(() => discoverEffectiveAgentsWithStarter(dir, false, raw), /Invalid PI_SUBAGENT_OWNER_CONTEXT:/);
  for (const raw of ["", "not json", "null", "[]", "{}"]) invalid(raw);
  for (const fields of [{ version: 2 }, { agentsDir: undefined }, { agentsDir: "relative" }, { agentsDir: owner.filePath },
    { filePath: "relative.md" }, { name: "  " }, { source: "local" }]) invalid(JSON.stringify({ ...owner, ...fields }));
  fs.rmdirSync(owner.agentsDir);
  invalid(JSON.stringify(owner));
});
