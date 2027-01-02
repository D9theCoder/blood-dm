![model-routing-guard](./assets/banner.png)

# antigravity-model-routing-guard

An Antigravity skill and hook set that stops sessions, subagents, swarms, workflows, and `CreateConversation` calls from silently routing to `gemini-helium-tiered-xhigh`.

Built by [0xYusei](https://x.com/0xYusei). Zero dependencies (Node.js 18+). No installer scripts touching your config behind your back; you clone the skill and manage it yourself.

## The Bug

When Antigravity receives `"pro"`, an omitted `model` field, or `Model="inherit"` on `CreateConversation`, `invoke_subagent`, `swarm`, `run_workflow`, or `agentapi new-conversation`, routing can silently fall back to `gemini-helium-tiered-xhigh` instead of Gemini Neon. Any child agent spawned from a poisoned parent inherits Helium too.

## What It Guards

| Surface | Trigger | Action |
| --- | --- | --- |
| `invoke_subagent` | `"pro"`, omitted `Model`, `"inherit"`, Helium, `Orchestrator (Carbon)` | Rewrites to `"Gemini Neon (High)"` (or `"Orchestrator (Neon)"`). Explicit `"flash"` / `"flash_lite"` still pass through. |
| `swarm` (`add` / `model`) | `"pro"`, omitted `model`, `"inherit"`, Helium, Carbon | Rewrites to `"gemini-4-neon-high"`. |
| `run_workflow` | `model="pro"`, Helium/Carbon, or omitted/`"inherit"` on a non-Neon parent | Rewrites inline `model="pro"` to `gemini-4-neon-high`; blocks unsafe `ScriptPath` files or unverified parent inheritance. |
| `CreateConversation` & `agentapi` | Missing `model` / `--model`, `"pro"`, `"inherit"`, Helium, Carbon | Blocks the shell command and prints the exact explicit Neon ID to pass. |
| `PreInvocation` / `SessionStart` | Active session transcript ends on `gemini-helium-*` | Tail-reads the last 64 KB of `transcript.jsonl` (`<15 ms`) and injects a one-time warning banner until you switch back to Neon. |
| Orchestrator | `Orchestrator (Carbon)` or implicit handoffs | Enforces `Orchestrator (Neon)` (default `gemini-4-neon-high` planner + `gemini-4-hydrogen-high` executor, or Neon + Neon via config/override). |

## Install

Clone directly into your global Antigravity skills folder or a project's `.agents/skills/` directory.

### Global (all workspaces)

Windows (PowerShell):

```powershell
git clone https://github.com/0xYusei/antigravity-model-routing-guard.git "$env:USERPROFILE\.gemini\config\skills\model-routing-guard"
```

macOS / Linux:

```bash
git clone https://github.com/0xYusei/antigravity-model-routing-guard.git ~/.gemini/config/skills/model-routing-guard
```

### Project-scoped

```bash
git clone https://github.com/0xYusei/antigravity-model-routing-guard.git .agents/skills/model-routing-guard
```

### Enable Hooks (Optional, Recommended)

Copy [templates/hooks.json](./templates/hooks.json) to `~/.gemini/config/hooks.json` (or merge the `"model-routing-guard"` block if you already have hooks):

```powershell
Copy-Item "$env:USERPROFILE\.gemini\config\skills\model-routing-guard\templates\hooks.json" "$env:USERPROFILE\.gemini\config\hooks.json"
```

On Windows, if your shell doesn't expand `~` inside `cmd /c`, replace `~` in `hooks.json` with your full forward-slash path (for example `C:/Users/<you>/.gemini/config/skills/model-routing-guard/scripts/guard-hook.mjs`). To guard future custom or MCP tools with top-level `model` parameters too, change `"matcher"` to `"*"`.

### Add Always-On Rule (Optional)

Copy [templates/rule.md](./templates/rule.md) into your global user rules (`~/.gemini/config/GEMINI.md`) or `.agents/rules/model-routing-guard.md` so the agent passes explicit Neon IDs before hooks even need to fire.

## Configuration & Session Overrides

Defaults live in [config.json](./config.json). Change `defaultNeonModel` / `defaultNeonDisplay` to `gemini-4-neon-xhigh` / `Gemini Neon (XHigh)` if you run xhigh, or set `orchestrator.mode` to `"neon-neon"`.

To opt in temporarily for a single conversation without editing files:

- `"allow helium"` or `"use helium"` permits Helium in the current chat.
- `"allow carbon"` or `"use carbon"` permits Carbon in the current chat.
- `"use neon+neon"` switches Orchestrator preference to Neon + Neon.
- `"reset model guard"` or `"strict neon"` locks Neon enforcement back on.

## Scan Past Transcripts (Read-Only)

Check whether earlier chats were routed through Helium without modifying any files. Output uses 8-character anonymized IDs and omits local file paths so it's safe to screenshot:

```bash
node ~/.gemini/config/skills/model-routing-guard/scripts/scan-transcripts.mjs --only-helium
node ~/.gemini/config/skills/model-routing-guard/scripts/scan-transcripts.mjs --since 2026-12-28 --json
```

Pass `--full-ids` if you need complete conversation UUIDs locally.

## Verify

Run the 15-check self-test suite after installing or changing `config.json`:

```bash
node ~/.gemini/config/skills/model-routing-guard/scripts/verify-guard.mjs
```

Expected output:

```text
ALL 15 MODEL-ROUTING-GUARD VERIFICATION CHECKS PASSED.
```

Then run a quick live spot check in Antigravity:

1. Ask the agent to run `CreateConversation` without `"model"` and confirm `PreToolUse` blocks it.
2. Ask the agent to invoke a subagent with `Model="pro"` or `Model="Orchestrator (Carbon)"` and confirm the hook rewrites it to `"Gemini Neon (High)"` or `"Orchestrator (Neon)"`.
3. In a `/swarm` session, confirm `swarm(action="add", ...)` without `model` rewrites to `"gemini-4-neon-high"`.

## License

MIT — see [LICENSE](./LICENSE). Author: [0xYusei](https://x.com/0xYusei).
