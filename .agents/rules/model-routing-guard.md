---
trigger: always_on
description: Enforce explicit Gemini Neon model IDs across Antigravity tools and prevent silent fallback to gemini-helium-tiered-xhigh.
---

# Model Routing Guard

Prevent silent fallback to `gemini-helium-tiered-xhigh` across Antigravity model selection paths:

1. Never pass `"pro"`, omit `model` / `Model`, or rely on `"inherit"` unless the parent transcript's latest step is verified as `gemini-4-neon-*`.
2. Pass an explicit Neon identifier matching each tool:
   - `CreateConversation`, `swarm`, `agentapi new-conversation`: `"gemini-4-neon-high"` or `"gemini-4-neon-xhigh"`.
   - `invoke_subagent`: `"Gemini Neon (High)"` or `"Gemini Neon (XHigh)"` (`"flash"` is fine for browser subagents).
   - `run_workflow`: verify the parent session runs on `gemini-4-neon-*` before calling `agent()`; never pass `model="pro"`.
   - Orchestrator: pair Neon planner (`gemini-4-neon-high`) with Hydrogen executor (`gemini-4-hydrogen-high`), or Neon + Neon when requested. Do not use `Orchestrator (Carbon)` or Helium unless asked.
3. If `transcript.jsonl` records any `gemini-helium-*` step without an explicit override (`"allow helium"`), warn the user right away and switch back to explicit Neon.
4. Respect explicit session overrides (`"allow helium"`, `"use carbon"`, `"use neon+neon"`, `"reset model guard"`) only when the user writes them.
