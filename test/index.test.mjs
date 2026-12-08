import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { ProjectTrustStore, SessionManager } from "@earendil-works/pi-coding-agent";

import registerSubagentExtension, {
  getProjectTrustOverrideFromArgv,
  resolveCallCwd,
  normalizeCalls,
} from "../index.ts";
import { parseDeniedAgentNames } from "../agents.ts";

function createPiHarness(activeTools = ["subagent"]) {
  const handlers = new Map();
  const tools = new Map();
  const flags = new Map();

  const pi = {
    registerFlag(name, definition) {
      flags.set(name, definition);
    },
    getFlag() {
      return undefined;
    },
    on(event, handler) {
      const eventHandlers = handlers.get(event) ?? [];
      eventHandlers.push(handler);
      handlers.set(event, eventHandlers);
    },
    getActiveTools() {
      return [...activeTools];
    },
    registerTool(tool) {
      tools.set(tool.name, tool);
    },
  };

  registerSubagentExtension(pi);
  return { handlers, tools, flags };
}

function setEnv(t, key, value) {
  const previous = process.env[key];
  process.env[key] = value;
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
}

function writeAgent(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${name}.md`),
    `---\nname: ${name}\ndescription: ${name} description\n---\n\nYou are ${name}.\n`,
  );
}

function createContext(cwd, trusted) {
  return {
    cwd,
    hasUI: false,
    isProjectTrusted: () => trusted,
    ui: { notify() {} },
    sessionManager: {
      getHeader: () => ({ type: "session", version: 3, id: "parent", cwd }),
      getBranch: () => [],
      getSessionId: () => "parent-session",
      getSessionDir: () => path.join(cwd, ".sessions"),
      getSessionFile: () => undefined,
    },
  };
}

test("an unavailable owner is reported only on turns with the subagent tool active", async (t) => {
  const previous = process.env.PI_SUBAGENT_OWNER_CONTEXT;
  process.env.PI_SUBAGENT_OWNER_CONTEXT = "{}";
  t.after(() => {
    if (previous === undefined) delete process.env.PI_SUBAGENT_OWNER_CONTEXT;
    else process.env.PI_SUBAGENT_OWNER_CONTEXT = previous;
  });

  const activeTools = ["read", "bash"];
  const harness = createPiHarness(activeTools);
  const beforeStart = harness.handlers.get("before_agent_start")[0];
  const event = { systemPrompt: "base" };
  const ctx = createContext(process.cwd(), false);
  assert.equal(await beforeStart(event, ctx), undefined);
  activeTools.push("subagent");
  assert.match((await beforeStart(event, ctx)).systemPrompt, /Subagent delegation unavailable:/);
  const sections = {};
  assert.equal(await beforeStart({ ...event, systemPromptOptions: { sections } }, ctx), undefined);
  assert.match(sections.subagents, /^Subagent delegation unavailable:/);
});

test("deny policy parses exact names without normalization or wildcard matching", () => {
  for (const raw of [undefined, "[]", "  []  "]) {
    const policy = parseDeniedAgentNames(raw);
    assert.equal(policy.error, undefined);
    assert.deepEqual([...policy.names], []);
  }
  const policy = parseDeniedAgentNames('["worker","Worker"," worker ","worker*","worker"]');
  assert.equal(policy.error, undefined);
  assert.deepEqual([...policy.names], ["worker", "Worker", " worker ", "worker*"]);
  assert.equal(policy.names.has("worker-extra"), false);

  for (const raw of ["", " ", "worker", "[", "null", "{}", '"worker"', '["worker",null]', '["worker",1]', '[true]', '[""]', '["  "]']) {
    assert.match(parseDeniedAgentNames(raw).error, /Invalid PI_SUBAGENT_DENY_AGENTS.*JSON array.*delegation is disabled/);
  }
});

for (const raw of [undefined, "[]", '["worker"]', '[" worker ","worker*"]', '["worker","Worker","worker-extra"]']) {
  test(`deny policy filters the resolved catalog: ${raw ?? "unset"}`, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-deny-catalog-"));
    const previous = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PI_SUBAGENT_DENY_AGENTS: process.env.PI_SUBAGENT_DENY_AGENTS };
    process.env.PI_CODING_AGENT_DIR = path.join(dir, "config");
    if (raw === undefined) delete process.env.PI_SUBAGENT_DENY_AGENTS;
    else process.env.PI_SUBAGENT_DENY_AGENTS = raw;
    try {
      const userAgents = path.join(process.env.PI_CODING_AGENT_DIR, "agents");
      for (const name of ["worker", "worker-extra"]) writeAgent(userAgents, name);
      fs.writeFileSync(path.join(userAgents, "case-variant.md"), "---\nname: Worker\ndescription: Case-sensitive name\n---\nYou are Worker.\n");
      writeAgent(path.join(dir, ".pi", "agents"), "worker");
      new ProjectTrustStore(process.env.PI_CODING_AGENT_DIR).set(dir, true);
      const harness = createPiHarness();
      const ctx = createContext(dir, true);
      await harness.handlers.get("session_start")[0]({}, ctx);
      const patch = await harness.handlers.get("before_agent_start")[0]({ systemPrompt: "base" }, ctx);
      if (raw === '["worker","Worker","worker-extra"]') {
        assert.equal(patch, undefined, "no catalog when every resolved name is denied");
        assert.deepEqual(fs.readdirSync(userAgents).sort(), ["case-variant.md", "worker-extra.md", "worker.md"], "no fallback agent created for policy-filtered discovery");
        return;
      }
      assert.match(patch.systemPrompt, /\*\*Worker\*\*:/);
      assert.match(patch.systemPrompt, /\*\*worker-extra\*\*:/);
      if (raw === '["worker"]') {
        assert.doesNotMatch(patch.systemPrompt, /\*\*worker\*\*/);
        process.env.PI_SUBAGENT_DENY_AGENTS = "[]";
        ctx.sessionManager.getSessionId = () => { throw new Error("Denied calls must not inspect sessions"); };
        for (const calls of [
          [{ agent: "worker", prompt: "denied" }],
          [{ agent: "Worker", prompt: "allowed", session: "fresh" }, { agent: " worker ", prompt: "denied", session: "existing" }],
          [{ agent: "worker", prompt: "denied", session: "existing", initialContext: "parent" }, { agent: "worker-extra", prompt: "allowed" }],
        ]) {
          const result = await harness.tools.get("subagent").execute("denied", { calls }, undefined, undefined, ctx);
          assert.equal(result.details.failed, true);
          assert.deepEqual(result.details.results, []);
          assert.match(result.content[0].text, /Blocked by PI_SUBAGENT_DENY_AGENTS.*worker.*No calls were started/);
        }
        assert.equal(fs.existsSync(path.join(dir, ".sessions")), false);
      } else {
        assert.match(patch.systemPrompt, /\*\*worker\*\* \(project\)/);
      }
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}

test("invalid deny configuration disables delegation without discovery or session artifacts", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-invalid-deny-"));
  const previous = { PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR, PI_SUBAGENT_DENY_AGENTS: process.env.PI_SUBAGENT_DENY_AGENTS };
  process.env.PI_CODING_AGENT_DIR = path.join(dir, "config");
  process.env.PI_SUBAGENT_DENY_AGENTS = '["worker",false]';
  const stderr = [];
  const originalError = console.error;
  console.error = (message) => stderr.push(message);
  try {
    const harness = createPiHarness();
    const ctx = createContext(dir, false);
    const notifications = [];
    ctx.hasUI = true;
    ctx.ui.notify = (message, level) => notifications.push({ message, level });
    ctx.sessionManager.getSessionId = () => { throw new Error("No session access expected"); };
    await harness.handlers.get("session_start")[0]({}, ctx);
    assert.equal(await harness.handlers.get("before_agent_start")[0]({ systemPrompt: "base" }, ctx), undefined);
    // Correcting the ambient environment does not silently replace the loaded policy.
    process.env.PI_SUBAGENT_DENY_AGENTS = "[]";
    const result = await harness.tools.get("subagent").execute("invalid", { calls: [{ agent: "worker", prompt: "hello", session: "work" }] }, undefined, undefined, ctx);
    assert.equal(result.details.failed, true);
    assert.deepEqual(result.details.results, []);
    assert.match(result.content[0].text, /Invalid PI_SUBAGENT_DENY_AGENTS/);
    assert.equal(stderr.length, 1);
    assert.match(stderr[0], /Invalid PI_SUBAGENT_DENY_AGENTS/);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].level, "error");
    assert.deepEqual(fs.readdirSync(dir), []);
  } finally {
    console.error = originalError;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("canonicalizes symlinked per-call working directories", {
  skip: process.platform === "win32",
}, () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-cwd-"));
  const physical = path.join(tmpDir, "physical");
  const alias = path.join(tmpDir, "alias");
  fs.mkdirSync(physical);
  fs.symlinkSync(physical, alias, "dir");
  try {
    assert.equal(resolveCallCwd(tmpDir, "alias"), fs.realpathSync(physical));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("subagent schema uses a Google-compatible initialContext enum", () => {
  const harness = createPiHarness();
  const schema = harness.tools.get("subagent").parameters;
  assert.equal(schema.properties.calls.minItems, 1);
  assert.equal(schema.properties.calls.maxItems, 8);
  assert.equal(schema.properties.calls.items.properties.agent.minLength, 1);
  assert.equal(schema.properties.calls.items.properties.prompt.minLength, 1);
  assert.equal(schema.properties.calls.items.properties.session.minLength, 1);
  assert.equal(schema.properties.calls.items.properties.session.maxLength, 120);

  const initialContext = schema.properties.calls.items.properties.initialContext;

  assert.equal(initialContext.type, "string");
  assert.deepEqual(initialContext.enum, ["empty", "parent"]);
  assert.equal(initialContext.default, "empty");
  assert.equal(initialContext.anyOf, undefined);
  assert.equal(initialContext.oneOf, undefined);

  const inactivityTimeout = schema.properties.calls.items.properties.inactivityTimeout;
  assert.equal(inactivityTimeout.type, "integer");
  assert.equal(inactivityTimeout.minimum, 1);
  assert.equal(inactivityTimeout.maximum > 1, true);

  const timeout = schema.properties.calls.items.properties.timeout;
  assert.equal(timeout.type, "integer");
  assert.equal(timeout.minimum, 1);
  assert.equal(timeout.maximum > 1, true);
});

test("per-call model is optional and can be omitted for inheritance", () => {
  const schema = createPiHarness().tools.get("subagent").parameters.properties.calls.items;
  assert.equal(schema.properties.model.type, "string");
  assert.equal(schema.required.includes("model"), false);

  const result = normalizeCalls([{ agent: "review", prompt: "Review" }], process.cwd());
  assert.equal(result.error, undefined);
  assert.equal(result.calls[0].model, undefined);
});

test("thinking schema and normalization accept exactly the supported per-call levels", () => {
  const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
  const schema = createPiHarness().tools.get("subagent").parameters.properties.calls.items;
  const thinking = schema.properties.thinking;
  assert.equal(thinking.type, "string");
  assert.deepEqual(thinking.enum, levels);
  assert.equal(thinking.anyOf, undefined);
  assert.equal(thinking.oneOf, undefined);
  assert.equal(thinking.default, undefined);
  assert.equal(schema.required.includes("thinking"), false);

  const calls = levels.map((thinking) => ({ agent: "review", prompt: "Review", thinking }));
  calls.push({ agent: "review", prompt: "Review" });
  const result = normalizeCalls(calls, process.cwd());
  assert.equal(result.error, undefined);
  assert.deepEqual(result.calls.map((call) => call.thinking), [...levels, undefined]);
});

test("thinking normalization rejects invalid values before executing a batch", () => {
  for (const thinking of ["", "HIGH", " high ", "invalid", null, false, 0, [], {}]) {
    const result = normalizeCalls([
      { agent: "review", prompt: "Valid", thinking: "off" },
      { agent: "review", prompt: "Invalid", thinking },
    ], process.cwd());
    assert.match(result.error, /calls\[1\]\.thinking must be one of: off, minimal, low, medium, high, xhigh, max/);
    assert.equal(result.calls, undefined);
  }
});

test("recognizes only parsed project approval flags", () => {
  assert.equal(getProjectTrustOverrideFromArgv(["node", "pi", "--approve"]), true);
  assert.equal(getProjectTrustOverrideFromArgv(["node", "pi", "--no-approve"]), false);
  assert.equal(getProjectTrustOverrideFromArgv(["node", "pi", "--model", "--approve"]), null);
  assert.equal(getProjectTrustOverrideFromArgv(["node", "pi", "--", "--approve"]), null);
});

test("registers both cycle-prevention CLI flag forms", () => {
  const harness = createPiHarness();
  assert.equal(harness.flags.get("subagent-prevent-cycles").type, "boolean");
  assert.equal(harness.flags.get("no-subagent-prevent-cycles").type, "boolean");
});

for (const scenario of ["existing agents", "starter creation", "starter creation failure"]) {
  test(`startup notifications: ${scenario}`, async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-startup-"));
    const configDir = path.join(tmpDir, "config");
    const projectDir = path.join(tmpDir, "project");
    const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = configDir;

    try {
      fs.mkdirSync(projectDir);
      if (scenario === "existing agents") {
        writeAgent(path.join(configDir, "agents"), "existing");
      } else if (scenario === "starter creation failure") {
        fs.writeFileSync(configDir, "not a directory");
      }

      const harness = createPiHarness();
      const ctx = createContext(projectDir, false);
      const notifications = [];
      ctx.hasUI = true;
      ctx.ui.notify = (message, type) => notifications.push({ message, type });

      await harness.handlers.get("session_start")[0]({ reason: "startup" }, ctx);
      const promptPatch = await harness.handlers.get("before_agent_start")[0](
        { systemPrompt: "base" },
        ctx,
      );

      if (scenario === "existing agents") {
        assert.match(promptPatch.systemPrompt, /\*\*existing\*\*:/);
        assert.deepEqual(notifications, []);
      } else if (scenario === "starter creation") {
        assert.match(promptPatch.systemPrompt, /\*\*explore\*\* \(persistent\):/);
        assert.equal(notifications.length, 1);
        assert.match(notifications[0].message, /Created starter subagent "explore"/);
        assert.equal(notifications[0].type, "info");
      } else {
        assert.equal(promptPatch, undefined);
        assert.equal(notifications.length, 1);
        assert.match(notifications[0].message, /No subagents found\..*Could not create starter agent/);
        assert.equal(notifications[0].type, "info");
      }
    } finally {
      if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
}

test("available agents use a structured section when present and append to legacy prompts otherwise", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-section-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  setEnv(t, "PI_CODING_AGENT_DIR", dir);
  writeAgent(path.join(dir, "agents"), "worker");
  const { handlers } = createPiHarness();
  const ctx = createContext(dir, false);
  await handlers.get("session_start")[0]({}, ctx);
  const beforeStart = handlers.get("before_agent_start")[0];
  const sections = { other: "Keep me" };
  const event = { systemPrompt: "base", systemPromptOptions: { sections } };
  assert.equal(await beforeStart(event, ctx), undefined);
  assert.deepEqual(sections, { other: "Keep me", subagents: "- **worker**: worker description" });
  assert.equal(event.systemPrompt, "base");
  for (const legacy of [{ systemPrompt: "base" }, { systemPrompt: "base", systemPromptOptions: {} }]) {
    assert.deepEqual(await beforeStart(legacy, ctx), { systemPrompt: `base\n\n## Available Subagents\n\n${sections.subagents}` });
  }
});

test("invalid calls explain how to repair the request", () => {
  for (const calls of [undefined, []]) {
    const { error } = normalizeCalls(calls, process.cwd());
    const example = JSON.parse(error.slice(error.indexOf("{")));
    assert.equal(normalizeCalls(example.calls, process.cwd()).error, undefined);
  }
  assert.match(normalizeCalls([{ agent: "worker", prompt: " " }], process.cwd()).error, /calls\[0\]\.prompt must be a non-empty string/);
});

test("named sessions explain how to delegate from non-persistent parents", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-parent-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  setEnv(t, "PI_CODING_AGENT_DIR", dir);
  writeAgent(path.join(dir, "agents"), "worker");
  const tool = createPiHarness().tools.get("subagent");
  const ctx = createContext(dir, false);
  const run = () => tool.execute("named", { calls: [{ agent: "worker", prompt: "hello", session: "work" }] }, undefined, undefined, ctx);
  assert.match((await run()).content[0].text, /Omit `session`.*without --no-session/);
  setEnv(t, "PI_SUBAGENT_TEMP_PARENT_SESSION", "1");
  assert.match((await run()).content[0].text, /Omit `session` or use a named parent subagent session/);
});

test("implicit Pi trust does not enable project-only agents", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-index-"));
  const configDir = path.join(tmpDir, "config");
  const projectDir = path.join(tmpDir, "project");
  const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = configDir;
  writeAgent(path.join(projectDir, ".pi", "agents"), "project-only");

  try {
    const harness = createPiHarness();
    const ctx = createContext(projectDir, true);
    await harness.handlers.get("session_start")[0]({ reason: "startup" }, ctx);
    const promptPatch = await harness.handlers.get("before_agent_start")[0](
      { systemPrompt: "base" },
      ctx,
    );

    assert.match(promptPatch.systemPrompt, /\*\*explore\*\* \(persistent\):/);
    assert.doesNotMatch(promptPatch.systemPrompt, /project-only/);
  } finally {
    if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("saved project trust enables project-only agents", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-index-"));
  const configDir = path.join(tmpDir, "config");
  const projectDir = path.join(tmpDir, "project");
  const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = configDir;
  writeAgent(path.join(projectDir, ".pi", "agents"), "project-only");
  new ProjectTrustStore(configDir).set(projectDir, true);

  try {
    const harness = createPiHarness();
    const ctx = createContext(projectDir, true);
    await harness.handlers.get("session_start")[0]({ reason: "startup" }, ctx);
    const promptPatch = await harness.handlers.get("before_agent_start")[0](
      { systemPrompt: "base" },
      ctx,
    );

    assert.match(promptPatch.systemPrompt, /\*\*project-only\*\* \(project\)/);
  } finally {
    if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("extension lifecycle excludes untrusted project agents consistently", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-subagent-index-"));
  const configDir = path.join(tmpDir, "config");
  const projectDir = path.join(tmpDir, "project");
  const previousConfigDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = configDir;
  writeAgent(path.join(projectDir, ".pi", "agents"), "project-only");

  try {
    const harness = createPiHarness();
    const ctx = createContext(projectDir, false);

    await harness.handlers.get("session_start")[0]({ reason: "startup" }, ctx);
    const promptPatch = await harness.handlers.get("before_agent_start")[0](
      { systemPrompt: "base" },
      ctx,
    );

    assert.match(promptPatch.systemPrompt, /\*\*explore\*\* \(persistent\):/);
    assert.doesNotMatch(promptPatch.systemPrompt, /project-only/);

    const invalidTimeout = await harness.tools.get("subagent").execute(
      "invalid-timeout",
      { calls: [{ agent: "project-only", prompt: "hello", timeout: 0 }] },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(invalidTimeout.details.failed, true);
    assert.match(invalidTimeout.content[0].text, /timeout must be an integer/);

    const invalidInactivityTimeout = await harness.tools.get("subagent").execute(
      "invalid-inactivity-timeout",
      { calls: [{ agent: "project-only", prompt: "hello", inactivityTimeout: 1.5 }] },
      undefined,
      undefined,
      ctx,
    );
    assert.equal(invalidInactivityTimeout.details.failed, true);
    assert.match(invalidInactivityTimeout.content[0].text, /inactivityTimeout must be an integer/);

    const result = await harness.tools.get("subagent").execute(
      "call-1",
      { calls: [{ agent: "project-only", prompt: "hello" }] },
      undefined,
      undefined,
      ctx,
    );

    assert.equal(result.details.kind, "pi-subagent");
    assert.equal(result.details.failed, true);
    assert.equal(result.details.projectAgentsDir, null);
    assert.equal(result.details.results.length, 1);
    assert.equal(result.details.results[0].agentSource, "unknown");
    assert.match(result.content[0].text, /Unknown agent: "project-only"/);

    const errorPatch = await harness.handlers.get("tool_result")[0](
      {
        toolName: "subagent",
        content: result.content,
        details: result.details,
        isError: false,
      },
      ctx,
    );
    assert.deepEqual(errorPatch, { isError: true });

    const successPatch = await harness.handlers.get("tool_result")[0](
      {
        toolName: "subagent",
        content: [{ type: "text", text: "ok" }],
        details: { kind: "pi-subagent", projectAgentsDir: null, results: [] },
        isError: false,
      },
      ctx,
    );
    assert.equal(successPatch, undefined);
  } finally {
    if (previousConfigDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousConfigDir;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("named-session setup failures and pre-cancelled calls release the resolved storage lock", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "subagent-setup-lock-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  const previousSessionDir = process.env.PI_CODING_AGENT_SESSION_DIR;
  process.env.PI_CODING_AGENT_DIR = path.join(dir, "agent");
  delete process.env.PI_CODING_AGENT_SESSION_DIR;
  const target = path.join(dir, "target");
  fs.mkdirSync(path.join(target, ".pi"), { recursive: true });
  fs.writeFileSync(path.join(target, ".pi", "settings.json"), JSON.stringify({ sessionDir: "storage" }));
  writeAgent(path.join(process.env.PI_CODING_AGENT_DIR, "agents"), "worker");
  try {
    const harness = createPiHarness();
    const tool = harness.tools.get("subagent");
    const ctx = createContext(dir, false);
    const manager = SessionManager.create(dir);
    ctx.sessionManager = manager;
    const lockRoot = path.join(target, "storage", ".pi-subagent-locks");
    const call = { agent: "worker", prompt: "No provider calls", session: "setup", cwd: target, initialContext: "parent" };
    const getHeader = manager.getHeader.bind(manager);
    manager.getHeader = () => undefined;
    const failed = await tool.execute("snapshot-failure", { calls: [call] }, undefined, undefined, ctx);
    assert.match(failed.content[0].text, /failed to snapshot/);
    assert.deepEqual(fs.readdirSync(lockRoot), []);
    manager.getHeader = getHeader;
    const controller = new AbortController();
    controller.abort();
    const cancelled = await tool.execute("cancelled", { calls: [call] }, controller.signal, undefined, ctx);
    assert.equal(cancelled.details.failed, true);
    assert.equal(cancelled.details.results[0].stopReason, "aborted");
    assert.deepEqual(fs.readdirSync(lockRoot), []);

    // A custom SDK/runtime directory keeps precedence over inherited env and target settings.
    const runtimeDirectory = path.join(dir, "runtime-storage");
    ctx.sessionManager = SessionManager.create(dir, runtimeDirectory);
    process.env.PI_CODING_AGENT_SESSION_DIR = path.join(dir, "env-storage");
    const unknown = await tool.execute("unknown", { calls: [{ ...call, agent: "missing", initialContext: "empty" }] }, undefined, undefined, ctx);
    assert.match(unknown.content[0].text, /Unknown agent/);
    assert.deepEqual(fs.readdirSync(path.join(runtimeDirectory, ".pi-subagent-locks")), []);
    assert.equal(fs.existsSync(process.env.PI_CODING_AGENT_SESSION_DIR), false);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    if (previousSessionDir === undefined) delete process.env.PI_CODING_AGENT_SESSION_DIR;
    else process.env.PI_CODING_AGENT_SESSION_DIR = previousSessionDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
