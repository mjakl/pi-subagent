/**
 * Helpers for parsing Pi RPC events and summarizing subagent results.
 */

import { createHash } from "node:crypto";
import { StringDecoder } from "node:string_decoder";

const MAX_CAPTURED_MESSAGE_BYTES = 5 * 1024 * 1024;
const MAX_DEDUP_SIGNATURES = 8192;
const TRUNCATION_MARKER = "\n\n[Subagent response truncated during capture]";

function getSeenMessageSignatures(result) {
  if (!Object.prototype.hasOwnProperty.call(result, "__seenMessageSignatures")) {
    Object.defineProperty(result, "__seenMessageSignatures", {
      value: new Set(),
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }
  return result.__seenMessageSignatures;
}

function serializeMessage(message) {
  try {
    const serialized = JSON.stringify(message);
    return {
      bytes: Buffer.byteLength(serialized, "utf8"),
      signature: createHash("sha256").update(serialized).digest("hex"),
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function getCapturedMessageState(result) {
  if (!Object.prototype.hasOwnProperty.call(result, "__capturedMessageState")) {
    Object.defineProperty(result, "__capturedMessageState", {
      value: { sizes: [], totalBytes: 0 },
      enumerable: false,
      configurable: false,
      writable: false,
    });
  }
  return result.__capturedMessageState;
}

function rememberSignature(seen, signature) {
  while (seen.size >= MAX_DEDUP_SIGNATURES) {
    const oldest = seen.values().next().value;
    if (oldest === undefined) break;
    seen.delete(oldest);
  }
  seen.add(signature);
}

function updateAssistantMetadata(result, message) {
  if (!message || message.role !== "assistant") return;
  if (!result.model && message.model) result.model = message.model;
  if (result.processError) return;
  result.stopReason = message.stopReason;
  result.errorMessage = message.errorMessage;
}

function truncateUtf8(text, maxBytes) {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= maxBytes) return text;
  return new StringDecoder("utf8").write(bytes.subarray(0, maxBytes));
}

function compactOversizedAssistantMessage(message) {
  const text = getTextContent(message.content);
  if (!text) return null;
  const compact = {
    role: "assistant",
    content: [{ type: "text", text: "" }],
    model: message.model,
    stopReason: message.stopReason,
    errorMessage: message.errorMessage,
    timestamp: message.timestamp,
    usage: message.usage,
  };
  // The capture budget counts JSON bytes, not just UTF-8. Leave room for escaped
  // quotes, control characters and the marker before evicting any earlier turns.
  const room = MAX_CAPTURED_MESSAGE_BYTES - Buffer.byteLength(JSON.stringify(compact));
  const prefixBudget = room - (Buffer.byteLength(JSON.stringify(TRUNCATION_MARKER)) - 2);
  if (prefixBudget <= 0) return null;
  if (Buffer.byteLength(JSON.stringify(text)) - 2 <= room) {
    compact.content[0].text = text;
  } else {
    let prefix = truncateUtf8(text, prefixBudget);
    while (Buffer.byteLength(JSON.stringify(prefix)) - 2 > prefixBudget) {
      prefix = prefix.slice(0, Math.floor(prefix.length / 2)).replace(/[\uD800-\uDBFF]$/, "");
    }
    compact.content[0].text = prefix + TRUNCATION_MARKER;
  }
  return compact;
}

function addAssistantMessage(result, message) {
  if (!message || message.role !== "assistant") return false;

  updateAssistantMetadata(result, message);

  let capturedMessage = message;
  let serialized = serializeMessage(capturedMessage);
  if (serialized.error) {
    result.captureTruncated = true;
    result.processError = true;
    result.stopReason = "error";
    result.errorMessage = `Could not safely capture a subagent message: ${serialized.error}`;
    return false;
  }
  if (serialized.bytes > MAX_CAPTURED_MESSAGE_BYTES) {
    result.captureTruncated = true;
    capturedMessage = compactOversizedAssistantMessage(message);
    if (!capturedMessage) return false;
    serialized = serializeMessage(capturedMessage);
    if (serialized.error) {
      result.processError = true;
      result.stopReason = "error";
      result.errorMessage = `Could not safely capture a subagent message: ${serialized.error}`;
      return false;
    }
  }
  const { signature, bytes } = serialized;
  const seen = getSeenMessageSignatures(result);
  if (seen.has(signature)) return false;

  const capture = getCapturedMessageState(result);
  while (
    result.messages.length > 0 &&
    capture.totalBytes + bytes > MAX_CAPTURED_MESSAGE_BYTES
  ) {
    result.messages.shift();
    capture.totalBytes -= capture.sizes.shift() ?? 0;
    result.captureTruncated = true;
  }
  if (bytes > MAX_CAPTURED_MESSAGE_BYTES) {
    result.captureTruncated = true;
    return false;
  }

  rememberSignature(seen, signature);
  result.messages.push(capturedMessage);
  capture.sizes.push(bytes);
  capture.totalBytes += bytes;

  result.usage.turns++;
  const usage = message.usage;
  if (usage) {
    result.usage.input += usage.input || 0;
    result.usage.output += usage.output || 0;
    result.usage.cacheRead += usage.cacheRead || 0;
    result.usage.cacheWrite += usage.cacheWrite || 0;
    result.usage.cost += usage.cost?.total || 0;
    result.usage.contextTokens = usage.totalTokens || 0;
  }

  return true;
}

function addAssistantMessages(result, messages) {
  if (!Array.isArray(messages)) return false;
  let changed = false;
  for (const message of messages) {
    if (addAssistantMessage(result, message)) changed = true;
  }
  return changed;
}

function getTextContent(content) {
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("")
    .trim();
}

function addToolError(result, event) {
  if (!event?.isError) return;
  const text = getTextContent(event.result?.content);
  if (!text) return;
  result.pendingToolError = text;
}

export function hasAttributedToolError(result) {
  if (result?.stopReason !== "error") return false;
  const errorMessage = typeof result.errorMessage === "string" ? result.errorMessage.trim() : "";
  const pendingToolError =
    typeof result.pendingToolError === "string" ? result.pendingToolError.trim() : "";
  return Boolean(errorMessage && pendingToolError && pendingToolError === errorMessage);
}

export function processPiEvent(event, result) {
  if (!event || typeof event !== "object") return false;

  switch (event.type) {
    case "agent_start":
      result.sawAgentStart = true;
      result.handledWithoutAgent = undefined;
      // A retry or continuation owns its own completion evidence. Retain the
      // earlier messages and usage for display, never as proof this run finished.
      result.sawAgentEnd = false;
      result.sawAgentSettled = false;
      result.pendingToolError = undefined;
      if (!result.processError) {
        result.stopReason = undefined;
        result.errorMessage = undefined;
      }
      return false;

    case "message_end":
      if (event.message?.role === "assistant") result.pendingToolError = undefined;
      return addAssistantMessage(result, event.message);

    case "turn_end":
      if (event.message?.role === "assistant") result.pendingToolError = undefined;
      return addAssistantMessage(result, event.message);

    case "agent_end": {
      result.sawAgentEnd = true;
      const changed = addAssistantMessages(result, event.messages);
      const last = Array.isArray(event.messages) ? event.messages.at(-1) : undefined;
      result.missingFinalAnswer = last?.role !== "assistant" || !getTextContent(last.content);
      return changed;
    }

    case "tool_execution_end":
      addToolError(result, event);
      return false;

    case "agent_settled":
      result.sawAgentSettled = true;
      if (event.aborted && !result.processError) {
        result.handledWithoutAgent = undefined;
        result.stopReason = "aborted";
        result.errorMessage ||= "Subagent run was aborted before completion.";
      }
      return false;

    case "response":
      if (event.command === "prompt" && event.success === true) {
        result.rpcPromptAccepted = true;
        result.rpcPromptDisposition = event.data?.disposition;
      } else if (
        event.command === "get_state" &&
        event.id === "pi-subagent-prompt-state" &&
        event.success === true &&
        event.data?.isStreaming === false
      ) {
        result.rpcPromptIdle = true;
        if (!result.sawAgentStart && !result.sawAgentSettled &&
            (!result.rpcPromptDisposition || result.rpcPromptDisposition === "handled")) {
          result.handledWithoutAgent = true;
          result.sawAgentSettled = true;
        }
      } else if (event.success === false) {
        if (!result.processError) {
          const message = typeof event.error === "string" ? event.error : "Subagent RPC prompt failed.";
          result.processError = true;
          result.stopReason = "error";
          result.errorMessage = message;
        }
        result.sawAgentSettled = true;
      }
      return false;

    default:
      return false;
  }
}

export function processPiJsonLine(line, result) {
  if (!line.trim()) return false;

  let event;
  try {
    event = JSON.parse(line);
  } catch {
    return false;
  }

  return processPiEvent(event, result);
}

export function getFinalAssistantText(messages) {
  if (!Array.isArray(messages)) return "";

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (!message || message.role !== "assistant" || !Array.isArray(message.content)) {
      continue;
    }

    const text = message.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .filter((partText) => partText.length > 0)
      .join("");
    if (text.trim()) return text;
  }

  return "";
}

export function getProcessErrorText(result) {
  if (!result?.processError) return "";

  const message =
    typeof result.errorMessage === "string" && result.errorMessage.trim()
      ? result.errorMessage.trim()
      : typeof result.stderr === "string" && result.stderr.trim()
        ? result.stderr.trim()
        : "Subagent process failed after completion.";

  return `Subagent process error after completion: ${message}`;
}

export function getResultErrorText(result) {
  if (result?.stopReason === "length") return "Subagent incomplete: model output limit reached.";
  const processErrorText = getProcessErrorText(result);
  const terminalErrorText =
    !processErrorText &&
    (result?.stopReason === "error" || result?.stopReason === "aborted") &&
    !hasAttributedToolError(result) &&
    typeof result?.errorMessage === "string" &&
    result.errorMessage.trim()
      ? `Subagent ${result.stopReason}: ${result.errorMessage.trim()}`
      : "";
  return processErrorText || terminalErrorText;
}

export function getResultSummaryText(result) {
  const finalText = getFinalAssistantText(result?.messages);
  if (!finalText && result?.handledWithoutAgent && !result.processError) {
    return "Subagent prompt was handled without an agent response.";
  }
  const errorText = getResultErrorText(result);
  const captureText = result?.captureTruncated
    ? "[Earlier or oversized subagent messages were omitted at the capture limit.]"
    : "";
  const suffix = [errorText, captureText].filter(Boolean).join("\n\n");
  if (finalText && suffix) return `${finalText}\n\n${suffix}`;
  if (finalText) return finalText;
  if (suffix) return suffix;

  if (typeof result?.errorMessage === "string" && result.errorMessage.trim()) {
    return result.errorMessage.trim();
  }

  const isError =
    (typeof result?.exitCode === "number" && result.exitCode > 0) ||
    result?.stopReason === "error" ||
    result?.stopReason === "aborted";

  if (isError && typeof result?.stderr === "string" && result.stderr.trim()) {
    return result.stderr.trim();
  }

  return "(no output)";
}
