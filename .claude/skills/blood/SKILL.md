---
name: blood
description: Write, test and ship Blood code, or work on the Blood compiler. Use when a task touches `.blood` files, a `package.blood` or `workspace.blood`, a Blood store directory, `@derive`, the compiler under `compiler/`, or a Blood diagnostic that needs decoding.
---

# Blood Skill (Claude Code Entrypoint)

The canonical, version-pinned Blood language skill for this repository lives in the vendor-agnostic Agent Skills directory:

- Main skill: `.agents/skills/blood/SKILL.md`
- Language reference: `.agents/skills/blood/references/language.md`
- Traps & ownership pitfalls: `.agents/skills/blood/references/traps.md`
- Checker diagnostic codes: `.agents/skills/blood/references/errors.md`
- Working examples: `.agents/skills/blood/examples/`

**Read `.agents/skills/blood/SKILL.md` in full before writing or editing any `.blood` files, manifests, or FFI definitions.**

Also check `AGENTS.md` and `PRODUCT.md` for `blood-dm`-specific architecture and FFI isolation rules. When upgrading the Blood compiler, run `pwsh -File tools/sync-blood-skill.ps1` to refresh `.agents/skills/blood/` from the installed toolchain.
