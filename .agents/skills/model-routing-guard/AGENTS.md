# AGENTS.md

Zero-dependency Antigravity skill and lifecycle hooks that stop silent fallback to `gemini-helium-tiered-xhigh` and keep sessions pinned to explicit Gemini Neon models.

## Commands

- Run hook self-test suite: `node scripts/verify-guard.mjs`
- Run read-only transcript audit: `node scripts/scan-transcripts.mjs --only-helium`

## Structure

- `SKILL.md`: Antigravity skill entry point (YAML frontmatter + usage guide)
- `config.json`: Default Neon model IDs, Orchestrator pairing, and rewrite flags
- `scripts/guard-hook.mjs`: `SessionStart`, `PreInvocation`, and `PreToolUse` command hook (camelCase protojson stdout)
- `scripts/scan-transcripts.mjs`: Read-only local scanner across `~/.gemini/antigravity*/brain/*/.system_generated/logs/transcript.jsonl`
- `scripts/verify-guard.mjs`: Automated test harness for every guarded tool path and user override
- `templates/hooks.json`: Global or project `hooks.json` entry
- `templates/rule.md`: Optional always-on rule snippet for `GEMINI.md` or `.agents/rules/`

## Boundaries

- Keep all scripts dependency-free Node.js (Node 18+) with LF line endings.
- Never emit unknown top-level keys on hook stdout; Antigravity parses hook output strictly with protojson.
- Keep `scripts/scan-transcripts.mjs` strictly read-only and anonymized by default (8-char IDs, no local paths printed).
