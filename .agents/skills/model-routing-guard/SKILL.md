---
name: model-routing-guard
description: >-
  Guards Antigravity model selection paths (CreateConversation, invoke_subagent,
  swarm, run_workflow, Orchestrator handoffs, and agentapi) against silent fallback
  to gemini-helium-tiered-xhigh. Enforces explicit Gemini Neon IDs, detects live
  Helium routing in transcripts, supports session-scoped opt-ins, and includes a
  read-only transcript scanner.
---

# Model Routing Guard

Antigravity has a routing bug where passing `"pro"`, omitting `model`, or using
`"inherit"` can silently route a session or child agent to
`gemini-helium-tiered-xhigh` instead of Gemini Neon.

This skill pairs three pieces you control yourself:

1. `scripts/guard-hook.mjs` via `templates/hooks.json` (`PreToolUse`, `PreInvocation`, `SessionStart`) to rewrite or block unsafe model calls before they run.
2. `templates/rule.md` as an optional always-on rule so the agent passes explicit Neon IDs up front.
3. `scripts/scan-transcripts.mjs` to audit local `transcript.jsonl` logs read-only for past Helium exposure.

## Guarded Paths

| Path | Blocked or Rewritten | Default Safe Value |
| --- | --- | --- |
| `CreateConversation` | omitted `model`, `"pro"`, `"inherit"`, Helium, Carbon | `"gemini-4-neon-high"` or `"gemini-4-neon-xhigh"` |
| `agentapi new-conversation` | omitted `--model`, `pro`, `inherit`, Helium, Carbon | `--model=gemini-4-neon-high` (`flash_lite` allowed) |
| `invoke_subagent` | omitted `Model`, `"pro"`, unverified `"inherit"`, Helium, Carbon | `"Gemini Neon (High)"` (`"flash"` allowed for `browser`) |
| `swarm` (`add` / `model`) | omitted `model`, `"pro"`, `"inherit"`, Helium, Carbon | `"gemini-4-neon-high"` |
| `run_workflow` (`agent()`) | `model="pro"`, Helium, Carbon, omitted/`"inherit"` on non-Neon parent | Explicit Neon ID or verified-Neon parent |
| Orchestrator | `Orchestrator (Carbon)`, implicit fallback | `Orchestrator (Neon)` (Planner `gemini-4-neon-high` + Executor `gemini-4-hydrogen-high`, or Neon + Neon) |

## Session Overrides

Overrides stay scoped to the active conversation in `<artifactDirectoryPath>/scratch/.model_routing_guard_state.json`:

- Say `"allow helium"` or `"use helium"` to permit Helium for the current conversation.
- Say `"allow carbon"` or `"use carbon"` to permit Carbon.
- Say `"use neon+neon"` (or `"use neon+hydrogen"`) to change the Orchestrator executor pairing.
- Say `"reset model guard"` or `"strict neon"` to re-lock strict Neon rules.

## Commands

Run the local verification suite:

```bash
node scripts/verify-guard.mjs
```

Scan past Antigravity transcripts (read-only, anonymized 8-char IDs by default):

```bash
node scripts/scan-transcripts.mjs --only-helium
node scripts/scan-transcripts.mjs --since 2026-12-28 --json
```

Edit [config.json](./config.json) to switch defaults (for example `gemini-4-neon-xhigh` / `Gemini Neon (XHigh)` or `"mode": "neon-neon"`).
