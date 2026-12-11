import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { discoverAgents, discoverAgentsWithStarter } from "../agents.ts";

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "folder-agents-"));
  const config = path.join(root, "config");
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = config;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const warnings = [];
  t.mock.method(console, "warn", message => warnings.push(message));
  return { root, user: path.join(config, "agents"), project: path.join(root, ".pi", "agents"), warnings,
    discover: () => discoverAgents(root, "both", true).agents };
}

function write(dir, file, name, extra = "") {
  const target = path.join(dir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `---\nname: ${name}\ndescription: Test ${name}\n${extra}\n---\nBody.\n`);
  return target;
}

test("discovers flat and folder definitions in both scopes and resolves project overrides last", t => {
  const { discover, user, project, warnings } = setup(t);
  for (const [dir, format, name] of [
    [user, "one.md", "user-flat"], [user, "two/agent.md", "user-folder"],
    [user, "three/agent.md", "shared-flat"], [project, "three.md", "shared-flat"],
    [user, "four.md", "shared-folder"], [project, "four/agent.md", "shared-folder"],
  ]) write(dir, format, name);
  const paths = Object.fromEntries(discover().map(a => [a.name, a.filePath]));
  assert.deepEqual(paths, { "user-flat": path.join(user, "one.md"), "user-folder": path.join(user, "two/agent.md"),
    "shared-flat": path.join(project, "three.md"), "shared-folder": path.join(project, "four/agent.md") });
  assert.deepEqual(warnings, []);
});

test("follows folder, file and skills symlinks but never searches deeper or treats shared skills as bundled", t => {
  const { discover, root, user, warnings } = setup(t);
  const target = write(root, "outside.md", "linked");
  const folder = path.join(root, "folder");
  fs.mkdirSync(folder);
  fs.symlinkSync(target, path.join(folder, "agent.md"), "file");
  fs.mkdirSync(path.join(root, "resources"));
  fs.symlinkSync(path.join(root, "resources"), path.join(folder, "skills"), "dir");
  write(user, "skills/nested/agent.md", "too-deep");
  write(user, ".hidden/Agent.md", "wrong-case");
  fs.symlinkSync(user, path.join(folder, "agents"), "dir"); // A cycle if discovery eagerly recurses.
  fs.symlinkSync(folder, path.join(user, "linked"), "dir");
  fs.symlinkSync(write(root, "flat.md", "flat"), path.join(user, "alias.md"), "file");
  fs.symlinkSync(path.join(root, "missing"), path.join(user, "broken.md"), "file");
  fs.mkdirSync(path.join(user, "broken"));
  fs.symlinkSync(path.join(root, "missing"), path.join(user, "broken/agent.md"), "file");
  const found = discover();
  assert.deepEqual(found.map(a => a.name).sort(), ["flat", "linked"]);
  assert.equal(found.find(a => a.name === "linked").skillsDir, path.resolve(user, "linked/skills"));
  assert.equal(found.find(a => a.name === "flat").skillsDir, undefined);
  assert.equal(found.find(a => a.name === "linked").agentsDir, path.resolve(user, "linked/agents"));
  assert.equal(found.find(a => a.name === "flat").agentsDir, undefined);
  assert.deepEqual(warnings, []);
});

test("reports each valid same-directory collision once with its final winner", t => {
  const { discover, user, warnings } = setup(t);
  for (const [name, files] of [
    ["mixed", ["a.md", "z/agent.md"]], ["flats", ["a-flat.md", "Z-flat.md"]],
    ["folders", ["a-folder/agent.md", "Z-folder/agent.md"]],
  ]) for (const file of files) write(user, file, name);
  for (const [file, name] of [["invalid/agent.md", "flats"], ["invalid.md", "folders"]]) {
    fs.writeFileSync(write(user, file, name), `---\nname: ${name}\n---\nMissing description.\n`);
  }
  for (let i = 0; i < 2; i++) {
    const found = discover();
    assert.equal(found.length, 3);
    for (const [name, winner, loser] of [["mixed", "z/agent.md", "a.md"], ["flats", "Z-flat.md", "a-flat.md"],
      ["folders", "Z-folder/agent.md", "a-folder/agent.md"]]) {
      assert.equal(found.find(a => a.name === name).filePath, path.join(user, winner));
      const messages = warnings.filter(w => w.includes("collision") && w.includes(`"${name}"`));
      assert.equal(messages.length, 1);
      assert.ok(messages[0].startsWith("[pi-subagent]"));
      assert.ok(messages[0].includes(`"${path.join(user, winner)}" wins`));
      assert.ok(messages[0].includes(path.join(user, loser)));
    }
  }
  assert.equal(warnings.filter(w => w.includes("collision")).length, 3);
});

test("a lone folder owner suppresses the starter without flattening its local catalog", t => {
  const { root, user } = setup(t);
  write(user, "ux/agent.md", "ux");
  write(user, "ux/agents/helper.md", "helper");
  fs.mkdirSync(path.join(user, "ux/skills"));
  const result = discoverAgentsWithStarter(root, false);
  assert.equal(result.createdAgentPath, null);
  assert.deepEqual(result.discovery.agents.map(agent => agent.name), ["ux"]);
  const [owner] = result.discovery.agents;
  assert.equal(owner.skillsDir, path.join(user, "ux/skills"));
  assert.equal(owner.agentsDir, path.join(user, "ux/agents"));
});

test("warns once only for bundles explicitly denied both file-reading tools", t => {
  const { user, discover, warnings } = setup(t);
  for (const [name, tools] of [["disabled", "noTools: true"], ["limited", "tools: grep,find"],
    ["inherited", ""], ["empty", "tools: []"], ["reader", "tools: [grep, read]"], ["shell", "tools: bash"]]) {
    write(user, `${name}/agent.md`, name, tools);
    fs.mkdirSync(path.join(user, name, "skills"));
  }
  discover(); discover();
  assert.equal(warnings.length, 2);
  for (const name of ["disabled", "limited"]) assert.ok(warnings.some(w =>
    w.startsWith("[pi-subagent]") && w.includes(`"${name}"`) && /Pi omits skills.*read.*bash/.test(w)));
});

test("warns once only for local catalogs with the subagent tool explicitly disabled", t => {
  const { user, discover, warnings } = setup(t);
  for (const [name, tools] of [["disabled", "noTools: true"], ["limited", "tools: read,find"],
    ["inherited", ""], ["empty", "tools: []"], ["enabled", "tools: [read, subagent]"]]) {
    write(user, `${name}/agent.md`, name, tools);
    fs.mkdirSync(path.join(user, name, "agents"));
  }
  discover(); discover();
  assert.equal(warnings.length, 2);
  for (const name of ["disabled", "limited"]) assert.ok(warnings.some(w =>
    w.startsWith("[pi-subagent]") && w.includes(`"${name}"`) && /agents\/.*disables subagent/.test(w)));
});
