// Behavioral tests for Pattern C CI observability helpers:
// scripts/ci-run-parallel.sh, scripts/ci-step-summary.mjs,
// scripts/check-large-files.sh, and .github/matchers/gcc.json.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');

describe('Pattern C CI observability helpers', () => {
  it('.github/matchers/gcc.json is a valid problem matcher with gcc-style regex', () => {
    const matcher = JSON.parse(
      readFileSync(join(REPO_ROOT, '.github', 'matchers', 'gcc.json'), 'utf8')
    ) as {
      problemMatcher: Array<{ owner: string; pattern: Array<{ regexp: string }> }>;
    };
    expect(matcher.problemMatcher).toHaveLength(1);
    const re = new RegExp(matcher.problemMatcher[0]!.pattern[0]!.regexp);
    const match = re.exec('scripts/foo.sh:12:5: warning: Quote this to prevent word splitting.');
    expect(match?.[1]).toBe('scripts/foo.sh');
    expect(match?.[2]).toBe('12');
    expect(match?.[3]).toBe('5');
    expect(match?.[4]).toBe('warning');
  });

  it.skipIf(process.platform === 'win32')(
    'ci-run-parallel.sh groups passes, replays failures uncollapsed, escapes annotations, and feeds ci-step-summary.mjs',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'ts-ci-obs-'));
      try {
        const resultsDir = join(dir, 'results');
        const res = spawnSync(
          'bash',
          [
            join(REPO_ROOT, 'scripts', 'ci-run-parallel.sh'),
            resultsDir,
            '--',
            'good-check|just good|echo "all ok"',
            'bad-check|just bad|echo "error: 100% broken: bad, line" && exit 3',
          ],
          { encoding: 'utf8', timeout: 30_000 }
        );
        expect(res.status).toBe(1);
        expect(res.stdout).toContain('::group::PASS good-check');
        expect(res.stdout).toContain('::endgroup::');
        expect(res.stdout).toContain('==================== FAIL: bad-check (exit 3,');
        expect(res.stdout).toContain('Local repro: just bad');
        expect(res.stdout).toContain('::error title=bad-check failed::');
        expect(res.stdout).toContain('100%25 broken');

        const summaryFile = join(dir, 'summary.md');
        writeFileSync(summaryFile, '', 'utf8');
        const summaryRes = spawnSync(
          process.execPath,
          [join(REPO_ROOT, 'scripts', 'ci-step-summary.mjs'), '--job', 'static'],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              GITHUB_STEP_SUMMARY: summaryFile,
              RESULTS_DIR: resultsDir,
              STEPS_JSON: JSON.stringify({
                oxlint: { outcome: 'success' },
                contract: { outcome: 'skipped' },
              }),
              STEP_MAP: [
                'oxlint|Lint (oxlint)|just lint|',
                'contract|API contract|just export-contract|snapshot unchanged',
              ].join('\n'),
            },
          }
        );
        expect(summaryRes.stderr).toBe('');
        expect(summaryRes.status).toBe(0);
        const summary = readFileSync(summaryFile, 'utf8');
        expect(summary).toContain('### `static` — ❌ 1 failed');
        expect(summary).toContain('| Lint (oxlint) | ✅ pass |');
        expect(summary).toContain('| API contract | ⏭️ skip (snapshot unchanged) |');
        expect(summary).toContain('| bad-check | ❌ fail (exit 3) |');
        expect(summary).toContain(
          '<summary><b>❌ bad-check</b> — repro: <code>just bad</code></summary>'
        );

        // Prerequisite failure not in STEP_MAP must still flip the job badge to failed.
        const prerequisiteFile = join(dir, 'prerequisite-summary.md');
        writeFileSync(prerequisiteFile, '', 'utf8');
        const prerequisiteRes = spawnSync(
          process.execPath,
          [join(REPO_ROOT, 'scripts', 'ci-step-summary.mjs'), '--job', 'static'],
          {
            encoding: 'utf8',
            env: {
              ...process.env,
              GITHUB_STEP_SUMMARY: prerequisiteFile,
              STEPS_JSON: JSON.stringify({
                setup: { outcome: 'failure' },
                oxlint: { outcome: 'skipped' },
              }),
              STEP_MAP: 'oxlint|Lint (oxlint)|just lint|',
            },
          }
        );
        expect(prerequisiteRes.stderr).toBe('');
        expect(prerequisiteRes.status).toBe(0);
        const prerequisiteSummary = readFileSync(prerequisiteFile, 'utf8');
        expect(prerequisiteSummary).toContain('### `static` — ❌ 1 failed');
        expect(prerequisiteSummary).toContain('| Prerequisite (setup) | ❌ fail |');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});
