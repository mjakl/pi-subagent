/**
 * Helpers for inheriting selected parent CLI flags in child subagent processes.
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const AGENT_SKILLS_DIR_ENV = "PI_SUBAGENT_AGENT_SKILLS_DIR";

function looksLikeExplicitRelativePath(value) {
  return (
    value.startsWith("./") ||
    value.startsWith("../") ||
    value.startsWith(".\\") ||
    value.startsWith("..\\")
  );
}

function resolvePathArg(value, options = {}) {
  const { allowPackageSource = false, alwaysResolveRelative = false } = options;
  if (!value) return value;
  if (allowPackageSource && (value.startsWith("npm:") || value.startsWith("git:"))) return value;
  if (value.startsWith("~/")) return path.join(os.homedir(), value.slice(2));
  if (path.isAbsolute(value)) return value;

  const resolved = path.resolve(process.cwd(), value);
  if (
    alwaysResolveRelative ||
    looksLikeExplicitRelativePath(value) ||
    path.extname(value) !== "" ||
    fs.existsSync(resolved)
  ) {
    return resolved;
  }
  return value;
}

function resolveSystemPromptArg(value) {
  const resolved = path.resolve(process.cwd(), value);
  try {
    if (fs.statSync(resolved).isFile()) {
      fs.accessSync(resolved, fs.constants.R_OK);
      return { file: resolved };
    }
  } catch {
    // Pi treats non-file inputs as literal prompt text, not path-like strings.
  }
  return { literal: value };
}

/** Build child trust flags without approving a different working directory. */
export function getInheritedProjectTrustArgs(projectTrustOverride, inheritProjectApproval) {
  if (projectTrustOverride === false) return ["--no-approve"];
  if (projectTrustOverride === true && inheritProjectApproval) return ["--approve"];
  return [];
}

/** Exclude host arguments when Pi is embedded instead of running through its CLI. */
export function selectInheritedPiArgv(argv, env) {
  return env.PI_CODING_AGENT === "true" ? argv : argv.slice(0, 2);
}

/**
 * Parse process.argv into groups used for child pi invocations.
 *
 * - extensionArgs: forwarded with path resolution
 * - alwaysProxy: forwarded to every child, except the separately resolved system prompt
 * - fallbackProvider/model/thinking/tools: used only when more specific configuration is absent
 */
export function parseInheritedCliArgs(argv, env = process.env) {
  const bundledSkillsDir = env[AGENT_SKILLS_DIR_ENV];
  let bundledSkillIndex = -1;
  const extensionArgs = [];
  const alwaysProxy = [];
  let fallbackProvider;
  let fallbackModel;
  let fallbackThinking;
  let fallbackTools;
  let fallbackNoTools = false;
  let systemPrompt;
  let sessionDir;
  let projectTrustOverride;

  let i = 2; // skip executable + script name
  while (i < argv.length) {
    const raw = argv[i];
    if (raw === "--") break;
    if (!raw.startsWith("-")) {
      i++;
      continue;
    }

    const eqIdx = raw.indexOf("=");
    const flagName = eqIdx !== -1 ? raw.slice(0, eqIdx) : raw;
    const inlineValue = eqIdx !== -1 ? raw.slice(eqIdx + 1) : undefined;

    const nextToken = argv[i + 1];
    const nextExists = nextToken !== undefined;
    const nextIsValue = nextExists && !nextToken.startsWith("-");

    const getValue = (options = {}) => {
      const { allowDashValue = false } = options;
      if (inlineValue !== undefined) return [inlineValue, 1];
      if (nextExists && (allowDashValue || nextIsValue)) return [nextToken, 2];
      return [undefined, 1];
    };

    if (
      [
        "--mode",
        "--session",
        "--session-id",
        "--fork",
        "--name",
        "-n",
        "--append-system-prompt",
        "--export",
        "--subagent-max-depth",
      ].includes(flagName)
    ) {
      const [, skip] = getValue({ allowDashValue: true });
      i += skip;
      continue;
    }

    if (flagName === "--subagent-prevent-cycles") {
      const normalizedNext = typeof nextToken === "string" ? nextToken.trim().toLowerCase() : "";
      const hasExplicitBooleanValue = ["1", "0", "true", "false", "yes", "no", "on", "off"].includes(normalizedNext);
      i += inlineValue === undefined && hasExplicitBooleanValue ? 2 : 1;
      continue;
    }

    if (flagName === "--list-models") {
      const [, skip] = getValue();
      i += skip;
      continue;
    }

    if (
      [
        "--print",
        "-p",
        "--no-session",
        "--continue",
        "-c",
        "--resume",
        "-r",
        "--offline",
        "--help",
        "-h",
        "--version",
        "-v",
        "--no-subagent-prevent-cycles",
      ].includes(flagName)
    ) {
      i++;
      continue;
    }

    if (flagName === "--no-extensions" || flagName === "-ne") {
      extensionArgs.push(flagName);
      i++;
      continue;
    }

    if (flagName === "--extension" || flagName === "-e") {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) {
        extensionArgs.push(flagName, resolvePathArg(value, { allowPackageSource: true }));
      }
      i += skip;
      continue;
    }

    if (["--skill", "--prompt-template", "--theme"].includes(flagName)) {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) {
        const resource = resolvePathArg(value);
        if (flagName === "--skill" && bundledSkillsDir && path.resolve(resource) === bundledSkillsDir) {
          bundledSkillIndex = alwaysProxy.length;
        }
        alwaysProxy.push(flagName, resource);
      }
      i += skip;
      continue;
    }

    if (flagName === "--session-dir") {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) {
        sessionDir = resolvePathArg(value, { alwaysResolveRelative: true });
      }
      i += skip;
      continue;
    }

    if (flagName === "--provider") {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) fallbackProvider = value;
      i += skip;
      continue;
    }

    if (flagName === "--system-prompt") {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) systemPrompt = resolveSystemPromptArg(value);
      i += skip;
      continue;
    }

    if (
      [
        "--api-key",
        "--models",
        "--exclude-tools",
        "-xt",
      ].includes(flagName)
    ) {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) alwaysProxy.push(flagName, value);
      i += skip;
      continue;
    }

    if (
      [
        "--no-mcp",
        "--no-skills",
        "-ns",
        "--no-prompt-templates",
        "-np",
        "--no-themes",
        "--no-context-files",
        "-nc",
        "--no-builtin-tools",
        "-nbt",
        "--verbose",
      ].includes(flagName)
    ) {
      alwaysProxy.push(flagName);
      i++;
      continue;
    }

    if (flagName === "--approve" || flagName === "-a") {
      projectTrustOverride = true;
      i++;
      continue;
    }

    if (flagName === "--no-approve" || flagName === "-na") {
      projectTrustOverride = false;
      i++;
      continue;
    }

    if (flagName === "--model") {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) fallbackModel = value;
      i += skip;
      continue;
    }

    if (flagName === "--thinking") {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) fallbackThinking = value;
      i += skip;
      continue;
    }

    if (flagName === "--tools" || flagName === "-t") {
      const [value, skip] = getValue({ allowDashValue: true });
      if (value !== undefined) fallbackTools = value;
      i += skip;
      continue;
    }

    if (flagName === "--no-tools" || flagName === "-nt") {
      fallbackNoTools = true;
      i++;
      continue;
    }

    if (inlineValue !== undefined) {
      alwaysProxy.push(flagName, inlineValue);
      i++;
      continue;
    }

    if (nextIsValue) {
      alwaysProxy.push(flagName, nextToken);
      i += 2;
      continue;
    }

    alwaysProxy.push(flagName);
    i++;
  }

  // The runner appends the bundle after user flags. Keep any earlier match in place.
  if (bundledSkillIndex !== -1) alwaysProxy.splice(bundledSkillIndex, 2);

  return {
    extensionArgs,
    alwaysProxy,
    fallbackProvider,
    fallbackModel,
    fallbackThinking,
    fallbackTools,
    fallbackNoTools,
    systemPrompt,
    sessionDir,
    projectTrustOverride,
  };
}
