#!/usr/bin/env node
// Render unified Pattern C Markdown scoreboards for GitHub Actions summaries.
// Combines Pattern A step outcomes (STEPS_JSON + STEP_MAP) and optional
// Pattern B parallel-phase records (RESULTS_DIR) into a single concise GFM
// table plus capped <details> failure tails under $GITHUB_STEP_SUMMARY.
// Zero third-party dependencies so it runs cleanly on any runner.

import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const MAX_CHECK_BYTES = 16_384;
const MAX_TOTAL_BYTES = 262_144;

const STATUS_ICONS = {
  success: '✅ pass',
  failure: '❌ fail',
  skipped: '⏭️ skip',
  cancelled: '🚫 cancel',
};

function parseJobLabel(argv) {
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--job' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return process.env.JOB_LABEL || 'CI';
}

function renderJobSummary(jobLabel, steps, stepMap, resultsDir) {
  const rows = [];
  const failedLogs = [];
  const mappedIds = new Set();

  for (const rawLine of stepMap.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split('|');
    if (parts.length < 3) continue;
    const [sid, label, repro, skipReason = ''] = parts;
    mappedIds.add(sid);
    const stepInfo = steps[sid] ?? {};
    const outcome = String(stepInfo.outcome ?? 'skipped');
    let status = STATUS_ICONS[outcome] ?? outcome;
    if (outcome === 'skipped' && skipReason) {
      status = `⏭️ skip (${skipReason})`;
    }
    rows.push([label, status, '—', `\`${repro}\``]);
  }

  // Surface failed or cancelled prerequisite steps (e.g., `setup` or `tools`)
  // that are not listed in STEP_MAP so the job badge never falsely shows pass.
  for (const [sid, stepInfo] of Object.entries(steps)) {
    if (mappedIds.has(sid)) continue;
    const outcome = String(stepInfo?.outcome ?? '');
    if (outcome === 'failure' || outcome === 'cancelled') {
      rows.unshift([`Prerequisite (${sid})`, STATUS_ICONS[outcome] ?? outcome, '—', '—']);
    }
  }

  if (resultsDir && existsSync(resultsDir) && statSync(resultsDir).isDirectory()) {
    const tsvFiles = readdirSync(resultsDir)
      .filter((name) => name.endsWith('.tsv'))
      .toSorted();
    for (const file of tsvFiles) {
      const content = readFileSync(join(resultsDir, file), 'utf8').replace(/\r?\n$/, '');
      const parts = content.split('\t');
      if (parts.length < 5) continue;
      const [name, rc, durMs, repro] = parts;
      const logPath = parts.slice(4).join('\t');
      const status = rc === '0' ? '✅ pass' : `❌ fail (exit ${rc})`;
      const dur = `${(Number(durMs) / 1000).toFixed(1)}s`;
      rows.push([name, status, dur, `\`${repro}\``]);
      if (rc !== '0' && logPath && existsSync(logPath)) {
        const tail = readFileSync(logPath, 'utf8').split(/\r?\n/).slice(-60).join('\n');
        failedLogs.push([name, repro, tail]);
      }
    }
  }

  const failedCount = rows.filter(([, status]) => status.includes('❌')).length;
  const badge = failedCount > 0 ? `❌ ${failedCount} failed` : '✅ all passed';
  const lines = [
    `### \`${jobLabel}\` — ${badge}`,
    '',
    '| Check | Status | Duration | Local repro |',
    '| :--- | :--- | ---: | :--- |',
    ...rows.map(([label, status, dur, repro]) => `| ${label} | ${status} | ${dur} | ${repro} |`),
  ];

  let totalBytes = 0;
  for (const [name, repro, text] of failedLogs) {
    const excerpt = text.slice(0, MAX_CHECK_BYTES);
    if (totalBytes + excerpt.length > MAX_TOTAL_BYTES) {
      lines.push(
        '\n> Additional failure logs omitted to stay within `$GITHUB_STEP_SUMMARY` limits.'
      );
      break;
    }
    totalBytes += excerpt.length;
    lines.push(
      '',
      '<details>',
      `<summary><b>❌ ${name}</b> — repro: <code>${repro}</code></summary>`,
      '',
      '```text',
      excerpt,
      '```',
      '</details>'
    );
  }

  return `${lines.join('\n')}\n`;
}

const jobLabel = parseJobLabel(process.argv.slice(2));
const steps = JSON.parse(process.env.STEPS_JSON || '{}');
const stepMap = process.env.STEP_MAP || '';
const resultsDir = process.env.RESULTS_DIR || '';

const rendered = renderJobSummary(jobLabel, steps, stepMap, resultsDir);
const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath) {
  appendFileSync(summaryPath, rendered, 'utf8');
} else {
  process.stdout.write(rendered);
}
