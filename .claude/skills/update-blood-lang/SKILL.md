---
name: update-blood-lang
description: >-
  Upgrade the Blood programming language compiler on Windows, sync the
  project-scoped Blood skill, review UPGRADE.md and api-diff.txt breaking
  changes, refresh package locks, and verify the blood-dm codebase after the
  upgrade. Use when the user asks to update Blood, upgrade the Blood compiler
  or toolchain, sync the Blood skill to a new release, or migrate blood-dm after
  a Blood version bump.
---

# Update Blood Skill (Claude Code Entrypoint)

The canonical `update-blood-lang` procedure lives in the vendor-agnostic Agent Skills directory:

- Canonical skill: `.agents/skills/update-blood-lang/SKILL.md`
- Sync helper script: `tools/sync-blood-skill.ps1`

**Read `.agents/skills/update-blood-lang/SKILL.md` in full and follow its steps in order whenever upgrading Blood on Windows.**
