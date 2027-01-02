#!/usr/bin/env node
/**
 * model-routing-guard lifecycle hook for Antigravity.
 *
 * Handles:
 *   - SessionStart / PreInvocation: tail-reads the last 64 KB of transcript.jsonl
 *     to detect Helium routing in <15ms and tracks per-conversation user overrides.
 *   - PreToolUse: guards invoke_subagent, swarm, run_workflow, run_command
 *     (CreateConversation / agentapi), and Orchestrator handoffs.
 *
 * Emits strict camelCase protojson on stdout.
 */

import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = dirname(HERE);
const CONFIG_PATH = join(SKILL_ROOT, "config.json");
const TRANSCRIPT_TAIL_BYTES = 65_536;

const DEFAULT_CONFIG = {
  defaultNeonModel: "gemini-4-neon-high",
  defaultNeonDisplay: "Gemini Neon (High)",
  orchestrator: {
    mode: "neon-hydrogen",
    plannerModel: "gemini-4-neon-high",
    executorModel: "gemini-4-hydrogen-high",
    neonNeonExecutorModel: "gemini-4-neon-high",
    allowedDisplay: "Orchestrator (Neon)",
  },
  allowLightTiersForBrowserAndFlash: true,
  lightTiers: ["flash", "flash_lite"],
  rewriteSubagentAndSwarm: true,
  blockUnverifiedInherit: true,
};

function loadConfig() {
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    return {
      ...DEFAULT_CONFIG,
      ...raw,
      orchestrator: { ...DEFAULT_CONFIG.orchestrator, ...(raw.orchestrator || {}) },
    };
  } catch {
    return DEFAULT_CONFIG;
  }
}

function readStdin() {
  return new Promise((resolve) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      data += chunk;
    });
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", () => resolve(""));
  });
}

function isHelium(model) {
  return typeof model === "string" && /helium/i.test(model);
}

function isCarbon(model) {
  return typeof model === "string" && /carbon/i.test(model);
}

function isNeon(model) {
  return typeof model === "string" && /neon/i.test(model);
}

function isDangerousAlias(model) {
  if (model === undefined || model === null) return true;
  const s = String(model).trim().toLowerCase();
  return s === "" || s === "pro" || s === "auto";
}

function isInherit(model) {
  return typeof model === "string" && model.trim().toLowerCase() === "inherit";
}

function isLightTier(model, config) {
  if (typeof model !== "string") return false;
  return (config.lightTiers || []).includes(model.trim().toLowerCase());
}

function readFileTailUtf8(filePath, maxBytes = TRANSCRIPT_TAIL_BYTES) {
  const size = statSync(filePath).size;
  if (size <= 0) return "";
  const length = Math.min(size, maxBytes);
  const start = size - length;
  const fd = openSync(filePath, "r");
  try {
    const buf = Buffer.allocUnsafe(length);
    const bytesRead = readSync(fd, buf, 0, length, start);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

/**
 * Tail-reads transcript.jsonl (read-only, last 64 KB) so large histories never slow
 * down PreInvocation or PreToolUse.
 */
function inspectTranscriptTail(transcriptPath) {
  const result = {
    latestModel: null,
    latestIsNeon: false,
    latestIsHelium: false,
    heliumTailSteps: 0,
    heliumModels: [],
  };
  if (!transcriptPath || !existsSync(transcriptPath)) return result;

  try {
    const tail = readFileTailUtf8(transcriptPath);
    const lines = tail.split(/\r?\n/);
    const heliumSet = new Set();
    let latest = null;

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line || !line.includes('"model"')) continue;
      const m = line.match(/"model"\s*:\s*"([^"]+)"/);
      if (!m) continue;
      const modelId = m[1];
      latest = modelId;
      if (isHelium(modelId)) {
        result.heliumTailSteps += 1;
        heliumSet.add(modelId);
      }
    }

    result.latestModel = latest;
    result.latestIsNeon = isNeon(latest);
    result.latestIsHelium = isHelium(latest);
    result.heliumModels = Array.from(heliumSet);
  } catch {
    // Fail open on unreadable transcripts.
  }
  return result;
}

function stateFilePath(input) {
  const base = input.artifactDirectoryPath
    ? join(input.artifactDirectoryPath, "scratch")
    : join(SKILL_ROOT, ".state");
  return join(base, ".model_routing_guard_state.json");
}

function loadState(input) {
  const p = stateFilePath(input);
  try {
    if (existsSync(p)) {
      return JSON.parse(readFileSync(p, "utf8"));
    }
  } catch {
    // Ignore corrupt state.
  }
  return {};
}

function saveState(input, state) {
  const p = stateFilePath(input);
  try {
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, JSON.stringify(state, null, 2) + "\n", "utf8");
  } catch {
    // Non-fatal.
  }
}

function updateSessionOverrides(input, state) {
  const cid = input.conversationId || "default";
  const entry = state[cid] || {
    allowHelium: false,
    allowCarbon: false,
    orchestratorMode: null,
    warnedOnHelium: false,
  };
  const msg = String(input.lastUserInput || "");

  if (/\b(reset\s+model\s+guard|strict\s+neon|disallow\s+helium|block\s+helium)\b/i.test(msg)) {
    entry.allowHelium = false;
    entry.allowCarbon = false;
  }
  if (/\b(allow\s+helium|use\s+helium|switch\s+to\s+helium|enable\s+helium)\b/i.test(msg)) {
    entry.allowHelium = true;
  }
  if (/\b(allow\s+carbon|use\s+carbon|switch\s+to\s+carbon|enable\s+carbon)\b/i.test(msg)) {
    entry.allowCarbon = true;
  }
  if (/\b(orchestrator\s+neon\+neon|use\s+neon\+neon|neon\s*\+\s*neon)\b/i.test(msg)) {
    entry.orchestratorMode = "neon-neon";
  } else if (
    /\b(orchestrator\s+neon\+hydrogen|use\s+neon\+hydrogen|neon\s*\+\s*hydrogen)\b/i.test(msg)
  ) {
    entry.orchestratorMode = "neon-hydrogen";
  }

  state[cid] = entry;
  return entry;
}

function resolveParentNeonStatus(input, txInfo) {
  if (txInfo.latestModel) return txInfo.latestIsNeon;
  return isNeon(input.modelName);
}

function handlePreInvocationOrStart(input, config) {
  const isPreInvocation = input.hookEventName === "PreInvocation";
  const state = loadState(input);
  const session = updateSessionOverrides(input, state);

  // Run turn-level check once per user message instead of every tool round.
  if (isPreInvocation && typeof input.invocationNum === "number" && input.invocationNum > 0) {
    saveState(input, state);
    return {};
  }

  const txInfo = inspectTranscriptTail(input.transcriptPath);
  const currentModel = txInfo.latestModel || input.modelName || "";
  const heliumActive = isHelium(currentModel) || txInfo.latestIsHelium;

  if (!heliumActive) {
    session.warnedOnHelium = false;
    saveState(input, state);
    return {};
  }

  const injectSteps = [];
  if (!session.allowHelium && !session.warnedOnHelium) {
    session.warnedOnHelium = true;
    injectSteps.push({
      systemMessage: {
        systemMessage:
          `[model-routing-guard] WARNING: Helium routing detected (${currentModel}). ` +
          `Warn the user immediately and switch back to explicit ${config.defaultNeonModel} ` +
          `(or gemini-4-neon-xhigh). Never pass "pro", omitted model, or unverified "inherit". ` +
          `The user can say "allow helium" to permit Helium for this session.`,
        metadata: {
          user_markdown:
            `> [!CAUTION]\n` +
            `> **model-routing-guard:** Helium routing detected (\`${currentModel}\`). ` +
            `Switch back to \`${config.defaultNeonModel}\` (or say \`allow helium\` to permit it for this session).`,
        },
      },
    });
  }

  saveState(input, state);
  return injectSteps.length > 0 ? { injectSteps, terminationBehavior: "" } : {};
}

function handleInvokeSubagent(args, config, session, parentIsNeon) {
  const model = args?.Model;
  const typeName = String(args?.TypeName || "");

  if (isHelium(model) && !session.allowHelium) {
    if (config.rewriteSubagentAndSwarm) {
      return {
        decision: "allow",
        reason: `model-routing-guard rewrote blocked Helium model "${model}" to "${config.defaultNeonDisplay}".`,
        overwrite: { Model: config.defaultNeonDisplay },
      };
    }
    return {
      decision: "deny",
      reason: `model-routing-guard blocked Helium subagent model "${model}". Use "${config.defaultNeonDisplay}" or say "allow helium".`,
    };
  }

  if (isCarbon(model) && !session.allowCarbon) {
    const replacement = /orchestrator/i.test(String(model))
      ? config.orchestrator.allowedDisplay
      : config.defaultNeonDisplay;
    if (config.rewriteSubagentAndSwarm) {
      return {
        decision: "allow",
        reason: `model-routing-guard rewrote Carbon model "${model}" to "${replacement}". Say "use carbon" to allow Carbon.`,
        overwrite: { Model: replacement },
      };
    }
    return {
      decision: "deny",
      reason: `model-routing-guard blocked Carbon model "${model}". Say "use carbon" to allow it.`,
    };
  }

  if (isLightTier(model, config) && config.allowLightTiersForBrowserAndFlash) {
    return { decision: "allow" };
  }

  if (isInherit(model)) {
    const why =
      !config.blockUnverifiedInherit || parentIsNeon
        ? 'rewrote "inherit" to explicit'
        : 'blocked unverified "inherit" (parent not verified Neon) and set';
    return {
      decision: "allow",
      reason: `model-routing-guard ${why} "${config.defaultNeonDisplay}".`,
      overwrite: { Model: config.defaultNeonDisplay },
    };
  }

  if (isDangerousAlias(model)) {
    const target =
      typeName === "browser" && config.allowLightTiersForBrowserAndFlash && !model
        ? "flash"
        : config.defaultNeonDisplay;
    return {
      decision: "allow",
      reason: `model-routing-guard rewrote unsafe invoke_subagent Model (${model ?? "omitted"}) to "${target}".`,
      overwrite: { Model: target },
    };
  }

  return { decision: "allow" };
}

function handleSwarm(args, config, session, parentIsNeon) {
  const action = String(args?.action || "").toLowerCase();
  if (action !== "add" && action !== "model") {
    return { decision: "allow" };
  }

  const model = args?.model;
  if (isHelium(model) && !session.allowHelium) {
    return {
      decision: "allow",
      reason: `model-routing-guard rewrote blocked Helium swarm model "${model}" to "${config.defaultNeonModel}".`,
      overwrite: { model: config.defaultNeonModel },
    };
  }

  if (isCarbon(model) && !session.allowCarbon) {
    return {
      decision: "allow",
      reason: `model-routing-guard rewrote Carbon swarm model "${model}" to "${config.defaultNeonModel}". Say "use carbon" to allow Carbon.`,
      overwrite: { model: config.defaultNeonModel },
    };
  }

  if (isLightTier(model, config) && config.allowLightTiersForBrowserAndFlash) {
    return { decision: "allow" };
  }

  if (isDangerousAlias(model) || isInherit(model)) {
    const why = isInherit(model)
      ? parentIsNeon
        ? 'replaced "inherit" with explicit Neon ID'
        : 'blocked unverified "inherit"'
      : `replaced unsafe model (${model ?? "omitted"})`;
    return {
      decision: "allow",
      reason: `model-routing-guard ${why} -> "${config.defaultNeonModel}".`,
      overwrite: { model: config.defaultNeonModel },
    };
  }

  return { decision: "allow" };
}

function handleRunWorkflow(args, config, session, parentIsNeon) {
  let source = typeof args?.Script === "string" ? args.Script : "";
  const isInline = Boolean(source);
  if (!source && typeof args?.ScriptPath === "string" && existsSync(args.ScriptPath)) {
    try {
      source = readFileSync(args.ScriptPath, "utf8");
    } catch {
      return { decision: "allow" };
    }
  }
  if (!source) return { decision: "allow" };

  if (!session.allowHelium && /helium/i.test(source)) {
    return {
      decision: "deny",
      reason: `model-routing-guard blocked run_workflow script referencing Helium. Replace with "${config.defaultNeonModel}" or say "allow helium".`,
    };
  }

  if (!session.allowCarbon && /carbon/i.test(source)) {
    return {
      decision: "deny",
      reason: `model-routing-guard blocked run_workflow script referencing Carbon. Replace with "${config.defaultNeonModel}" or say "use carbon".`,
    };
  }

  if (/\bmodel\s*=\s*["']pro["']/i.test(source)) {
    if (isInline) {
      const rewritten = source.replace(
        /\bmodel\s*=\s*["']pro["']/gi,
        `model="${config.defaultNeonModel}"`,
      );
      return {
        decision: "allow",
        reason: `model-routing-guard rewrote model="pro" in run_workflow Script to model="${config.defaultNeonModel}".`,
        overwrite: { Script: rewritten },
      };
    }
    return {
      decision: "deny",
      reason: `model-routing-guard blocked model="pro" in ${args.ScriptPath}. Replace with model="${config.defaultNeonModel}".`,
    };
  }

  const agentCalls = source.match(/\bagent\s*\([^)]*\)/gs) || [];
  for (const call of agentCalls) {
    const hasModelArg = /\bmodel\s*=/.test(call);
    const hasInheritArg = /\bmodel\s*=\s*["']inherit["']/i.test(call);
    if ((!hasModelArg || hasInheritArg) && !parentIsNeon) {
      return {
        decision: "deny",
        reason:
          `model-routing-guard blocked run_workflow agent() call with ${hasInheritArg ? 'model="inherit"' : "omitted model"} ` +
          `because the parent session is not verified Neon. Switch the parent session to ${config.defaultNeonModel} ` +
          `or pass an explicit Neon model.`,
      };
    }
  }

  return { decision: "allow" };
}

function handleRunCommand(args, config, session) {
  const cmd = String(args?.CommandLine || "");
  if (!cmd) return { decision: "allow" };

  const isCreateConv = /ConversationService\/CreateConversation/i.test(cmd);
  const isAgentApiNew = /\bagentapi\s+new-conversation\b/i.test(cmd);
  if (!isCreateConv && !isAgentApiNew) {
    return { decision: "allow" };
  }

  if (!session.allowHelium && /helium/i.test(cmd)) {
    return {
      decision: "deny",
      reason: `model-routing-guard blocked Helium model in CreateConversation / agentapi command. Pass "${config.defaultNeonModel}" or say "allow helium".`,
    };
  }

  if (!session.allowCarbon && /carbon/i.test(cmd)) {
    return {
      decision: "deny",
      reason: `model-routing-guard blocked Carbon model in CreateConversation / agentapi command. Pass "${config.defaultNeonModel}" or say "use carbon".`,
    };
  }

  if (isCreateConv) {
    const modelMatch = cmd.match(/["']model["']\s*:\s*["']([^"']*)["']/i);
    if (!modelMatch) {
      return {
        decision: "deny",
        reason: `model-routing-guard blocked CreateConversation without an explicit "model" field. Add "model": "${config.defaultNeonModel}".`,
      };
    }
    const val = modelMatch[1].trim();
    if (isDangerousAlias(val) || isInherit(val)) {
      return {
        decision: "deny",
        reason: `model-routing-guard blocked unsafe CreateConversation model "${val}". Pass explicit "${config.defaultNeonModel}" (or "gemini-4-neon-xhigh").`,
      };
    }
  }

  if (isAgentApiNew) {
    const flagMatch = cmd.match(/--model(?:=|\s+)["']?([^\s"']+)["']?/i);
    if (!flagMatch) {
      return {
        decision: "deny",
        reason: `model-routing-guard blocked "agentapi new-conversation" without --model. Pass --model=${config.defaultNeonModel} (or --model=flash_lite for lightweight jobs).`,
      };
    }
    const val = flagMatch[1].trim();
    if (isDangerousAlias(val) || isInherit(val)) {
      return {
        decision: "deny",
        reason: `model-routing-guard blocked unsafe --model=${val} in agentapi new-conversation. Use --model=${config.defaultNeonModel}.`,
      };
    }
  }

  return { decision: "allow" };
}

function handlePreToolUse(input, config) {
  const state = loadState(input);
  const session = updateSessionOverrides(input, state);
  saveState(input, state);

  const txInfo = inspectTranscriptTail(input.transcriptPath);
  const parentIsNeon = resolveParentNeonStatus(input, txInfo);

  const toolName = String(input.toolCall?.name || "").toLowerCase();
  const args = input.toolCall?.args || {};

  if (toolName === "invoke_subagent") {
    return handleInvokeSubagent(args, config, session, parentIsNeon);
  }
  if (toolName === "swarm") {
    return handleSwarm(args, config, session, parentIsNeon);
  }
  if (toolName === "run_workflow") {
    return handleRunWorkflow(args, config, session, parentIsNeon);
  }
  if (toolName === "run_command") {
    return handleRunCommand(args, config, session);
  }

  // Catch-all when matcher is set to "*".
  const modelKey = Object.prototype.hasOwnProperty.call(args, "model")
    ? "model"
    : Object.prototype.hasOwnProperty.call(args, "Model")
      ? "Model"
      : null;
  if (modelKey) {
    const val = args[modelKey];
    if (isHelium(val) && !session.allowHelium) {
      return {
        decision: "deny",
        reason: `model-routing-guard blocked Helium model "${val}" on tool "${toolName}". Use "${config.defaultNeonModel}" or say "allow helium".`,
      };
    }
    if (isDangerousAlias(val)) {
      return {
        decision: "allow",
        reason: `model-routing-guard rewrote unsafe "${modelKey}" (${val ?? "omitted"}) on "${toolName}" to "${config.defaultNeonModel}".`,
        overwrite: { [modelKey]: config.defaultNeonModel },
      };
    }
  }

  return { decision: "allow" };
}

async function main() {
  const raw = await readStdin();
  if (!raw.trim()) {
    process.stdout.write("{}\n");
    return;
  }

  let input;
  try {
    input = JSON.parse(raw);
  } catch {
    process.stdout.write("{}\n");
    return;
  }

  const config = loadConfig();
  const ev = input.hookEventName || "";
  let output = {};

  if (ev === "PreToolUse") {
    output = handlePreToolUse(input, config);
  } else if (ev === "PreInvocation" || ev === "SessionStart") {
    output = handlePreInvocationOrStart(input, config);
  }

  process.stdout.write(JSON.stringify(output) + "\n");
}

main().catch(() => {
  process.stdout.write("{}\n");
});
