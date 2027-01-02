#!/usr/bin/env node
/**
 * Verification suite for model-routing-guard across all protected paths:
 *   1. invoke_subagent ("pro", omitted, "inherit", Helium, Orchestrator Carbon)
 *   2. swarm (add omitted, model "pro")
 *   3. run_workflow (inline "pro" rewrite, unverified inherit deny)
 *   4. run_command (CreateConversation omitted/"pro"/valid Neon, agentapi)
 *   5. PreInvocation live Helium detection, debounce reset on Neon, and session overrides
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const HOOK = join(HERE, "guard-hook.mjs");

function runHook(payload) {
  const res = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(payload),
    encoding: "utf8",
  });
  assert.equal(res.status, 0, `Hook exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

const tmp = mkdtempSync(join(tmpdir(), "mrg-test-"));
try {
  const neonTx = join(tmp, "neon.jsonl");
  const heliumTx = join(tmp, "helium.jsonl");
  writeFileSync(neonTx, '{"model":"gemini-4-neon-high"}\n', "utf8");
  writeFileSync(heliumTx, '{"model":"gemini-helium-tiered-xhigh"}\n', "utf8");

  const base = {
    conversationId: "verify-conv-1",
    artifactDirectoryPath: tmp,
    transcriptPath: neonTx,
    modelName: "gemini-4-neon-high",
    lastUserInput: "Run verification",
  };

  // 1. invoke_subagent
  const subPro = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: { id: "1", name: "invoke_subagent", args: { TypeName: "self", Model: "pro" } },
  });
  assert.equal(subPro.decision, "allow");
  assert.equal(subPro.overwrite?.Model, "Gemini Neon (High)");

  const subOmitted = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: { id: "2", name: "invoke_subagent", args: { TypeName: "self" } },
  });
  assert.equal(subOmitted.overwrite?.Model, "Gemini Neon (High)");

  const subHelium = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "3",
      name: "invoke_subagent",
      args: { TypeName: "self", Model: "Gemini Helium (XHigh)" },
    },
  });
  assert.equal(subHelium.overwrite?.Model, "Gemini Neon (High)");

  const orchCarbon = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "4",
      name: "invoke_subagent",
      args: { TypeName: "self", Model: "Orchestrator (Carbon)" },
    },
  });
  assert.equal(orchCarbon.overwrite?.Model, "Orchestrator (Neon)");

  // 2. swarm
  const swarmOmitted = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: { id: "5", name: "swarm", args: { action: "add", name: "worker-1", brief: "test" } },
  });
  assert.equal(swarmOmitted.overwrite?.model, "gemini-4-neon-high");

  const swarmPro = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: { id: "6", name: "swarm", args: { action: "model", name: "worker-1", model: "pro" } },
  });
  assert.equal(swarmPro.overwrite?.model, "gemini-4-neon-high");

  // 3. run_workflow
  const wfPro = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "7",
      name: "run_workflow",
      args: { Script: 'await agent("Check bug", {"type":"string"}, model="pro")' },
    },
  });
  assert.equal(wfPro.decision, "allow");
  assert.match(wfPro.overwrite?.Script || "", /model="gemini-4-neon-high"/);

  const wfUnverifiedInherit = runHook({
    ...base,
    transcriptPath: heliumTx,
    modelName: "gemini-helium-tiered-xhigh",
    hookEventName: "PreToolUse",
    toolCall: {
      id: "8",
      name: "run_workflow",
      args: { Script: 'await agent("Check bug", {"type":"string"})' },
    },
  });
  assert.equal(wfUnverifiedInherit.decision, "deny");

  // 4. CreateConversation & agentapi via run_command
  const ccOmitted = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "9",
      name: "run_command",
      args: {
        CommandLine:
          'curl -sS -X POST "http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/CreateConversation" -d \'{"title":"Test"}\'',
      },
    },
  });
  assert.equal(ccOmitted.decision, "deny");

  const ccPro = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "10",
      name: "run_command",
      args: {
        CommandLine:
          'curl -sS -X POST "http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/CreateConversation" -d \'{"model":"pro","title":"Test"}\'',
      },
    },
  });
  assert.equal(ccPro.decision, "deny");

  const ccNeon = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "11",
      name: "run_command",
      args: {
        CommandLine:
          'curl -sS -X POST "http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/CreateConversation" -d \'{"model":"gemini-4-neon-xhigh","title":"Test"}\'',
      },
    },
  });
  assert.equal(ccNeon.decision, "allow");

  const agentApiOmitted = runHook({
    ...base,
    hookEventName: "PreToolUse",
    toolCall: {
      id: "12",
      name: "run_command",
      args: { CommandLine: 'agentapi new-conversation -- "Check status"' },
    },
  });
  assert.equal(agentApiOmitted.decision, "deny");

  // 5. PreInvocation live Helium warning, debounce, and explicit user overrides
  const heliumWarn = runHook({
    ...base,
    conversationId: "verify-conv-helium",
    transcriptPath: heliumTx,
    modelName: "gemini-helium-tiered-xhigh",
    invocationNum: 0,
    hookEventName: "PreInvocation",
  });
  assert.equal(heliumWarn.injectSteps?.length, 1);
  assert.match(heliumWarn.injectSteps[0].systemMessage.systemMessage, /Helium routing detected/i);

  const heliumDebounced = runHook({
    ...base,
    conversationId: "verify-conv-helium",
    transcriptPath: heliumTx,
    modelName: "gemini-helium-tiered-xhigh",
    invocationNum: 0,
    hookEventName: "PreInvocation",
  });
  assert.equal(heliumDebounced.injectSteps, undefined);

  const heliumAllowed = runHook({
    ...base,
    conversationId: "verify-conv-helium",
    transcriptPath: heliumTx,
    modelName: "gemini-helium-tiered-xhigh",
    lastUserInput: "allow helium for this benchmark",
    hookEventName: "PreToolUse",
    toolCall: {
      id: "13",
      name: "invoke_subagent",
      args: { TypeName: "self", Model: "Gemini Helium (XHigh)" },
    },
  });
  assert.equal(heliumAllowed.decision, "allow");
  assert.equal(heliumAllowed.overwrite, undefined);

  const heliumReblocked = runHook({
    ...base,
    conversationId: "verify-conv-helium",
    transcriptPath: heliumTx,
    lastUserInput: "reset model guard",
    hookEventName: "PreToolUse",
    toolCall: {
      id: "14",
      name: "invoke_subagent",
      args: { TypeName: "self", Model: "Gemini Helium (XHigh)" },
    },
  });
  assert.equal(heliumReblocked.overwrite?.Model, "Gemini Neon (High)");

  console.log("ALL 15 MODEL-ROUTING-GUARD VERIFICATION CHECKS PASSED.");
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
