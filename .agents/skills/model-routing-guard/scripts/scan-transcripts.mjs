#!/usr/bin/env node
/**
 * Read-only local transcript scanner for Helium routing exposure.
 * Outputs anonymized 8-character IDs and omits local file paths by default.
 *
 * Usage:
 *   node scripts/scan-transcripts.mjs
 *   node scripts/scan-transcripts.mjs --only-helium
 *   node scripts/scan-transcripts.mjs --since 2026-12-28
 *   node scripts/scan-transcripts.mjs --full-ids
 *   node scripts/scan-transcripts.mjs --json
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const onlyHelium = args.includes("--only-helium");
const asJson = args.includes("--json");
const showFullIds = args.includes("--full-ids");

function flagValue(name) {
  const idx = args.indexOf(name);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : null;
}

const targetConvId = flagValue("--conversation");
const customRoot = flagValue("--root");
const sinceRaw = flagValue("--since");
const sinceMs = sinceRaw ? Date.parse(sinceRaw) : null;

function discoverBrainDirs() {
  if (customRoot) return [customRoot];
  const home = homedir();
  const candidates = [
    join(home, ".gemini", "antigravity", "brain"),
    join(home, ".gemini", "antigravity-cli", "brain"),
    join(home, ".gemini", "antigravity-ide", "brain"),
  ];
  return candidates.filter((d) => existsSync(d));
}

function scanTranscriptFile(conversationId, filePath) {
  const counts = {};
  let totalModelSteps = 0;
  let heliumSteps = 0;
  let firstHeliumAt = null;
  let lastHeliumAt = null;
  let latestModel = null;

  const content = readFileSync(filePath, "utf8");
  const lines = content.split(/\r?\n/);

  for (const line of lines) {
    if (!line || !line.includes('"model"')) continue;
    if (sinceMs !== null && Number.isFinite(sinceMs)) {
      const tsStr = line.match(/"created_at"\s*:\s*"([^"]+)"/)?.[1];
      if (tsStr) {
        const tsMs = Date.parse(tsStr);
        if (Number.isFinite(tsMs) && tsMs < sinceMs) continue;
      }
    }
    const m = line.match(/"model"\s*:\s*"([^"]+)"/);
    if (!m) continue;
    const model = m[1];
    totalModelSteps += 1;
    latestModel = model;
    counts[model] = (counts[model] || 0) + 1;

    if (/helium/i.test(model)) {
      heliumSteps += 1;
      const ts = line.match(/"created_at"\s*:\s*"([^"]+)"/)?.[1] || null;
      if (ts) {
        if (!firstHeliumAt) firstHeliumAt = ts;
        lastHeliumAt = ts;
      }
    }
  }

  return {
    id: showFullIds ? conversationId : conversationId.slice(0, 8),
    totalModelSteps,
    heliumSteps,
    heliumPct: totalModelSteps > 0 ? Number(((heliumSteps / totalModelSteps) * 100).toFixed(1)) : 0,
    latestModel,
    firstHeliumAt,
    lastHeliumAt,
    models: counts,
  };
}

function main() {
  const brainDirs = discoverBrainDirs();
  const results = [];

  for (const brainDir of brainDirs) {
    let entries = [];
    try {
      entries = readdirSync(brainDir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (targetConvId && entry !== targetConvId && !entry.startsWith(targetConvId)) continue;
      const convDir = join(brainDir, entry);
      try {
        if (!statSync(convDir).isDirectory()) continue;
      } catch {
        continue;
      }
      const txPath = join(convDir, ".system_generated", "logs", "transcript.jsonl");
      if (!existsSync(txPath)) continue;
      const summary = scanTranscriptFile(entry, txPath);
      if (summary.totalModelSteps === 0) continue;
      if (onlyHelium && summary.heliumSteps === 0) continue;
      results.push(summary);
    }
  }

  results.sort((a, b) => b.heliumSteps - a.heliumSteps || b.totalModelSteps - a.totalModelSteps);

  const totals = {
    conversationsScanned: results.length,
    conversationsWithHelium: results.filter((r) => r.heliumSteps > 0).length,
    totalModelSteps: results.reduce((s, r) => s + r.totalModelSteps, 0),
    totalHeliumSteps: results.reduce((s, r) => s + r.heliumSteps, 0),
  };

  if (asJson) {
    process.stdout.write(JSON.stringify({ totals, conversations: results }, null, 2) + "\n");
    return;
  }

  console.log("=== model-routing-guard: read-only transcript audit ===");
  console.log(
    `Scanned ${totals.conversationsScanned} conversation(s) | ` +
      `Helium exposed: ${totals.conversationsWithHelium} | ` +
      `Helium steps: ${totals.totalHeliumSteps} / ${totals.totalModelSteps}`,
  );
  console.log("");

  for (const r of results) {
    const flag = r.heliumSteps > 0 ? "[HELIUM]" : "[CLEAN] ";
    const heliumList = Object.entries(r.models)
      .filter(([k]) => /helium/i.test(k))
      .map(([k, v]) => `${k}:${v}`)
      .join(", ");
    console.log(
      `${flag} ${r.id} | latest=${r.latestModel} | ` +
        `helium=${r.heliumSteps}/${r.totalModelSteps} (${r.heliumPct}%)` +
        (heliumList ? ` | ${heliumList}` : ""),
    );
  }
}

main();
