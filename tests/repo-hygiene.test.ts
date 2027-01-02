// Repo-hygiene meta-tests (plan S2 field 7): the quality-gate configs must
// stay internally consistent, and the formatter gate must actually bite.
// cspell:ignore IHDR
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';
import type { ViteUserConfig } from 'vitest/config';
import { parse } from 'yaml';

import releasePleaseManifest from '../.release-please-manifest.json' with { type: 'json' };
import commitlintConfig from '../commitlint.config.mjs';
import packageJson from '../package.json' with { type: 'json' };
import releasePleaseConfig from '../release-please-config.json' with { type: 'json' };
import vitestConfig from '../vitest.config.js';

const REPO_ROOT = resolve(import.meta.dirname, '..');

// Both configs are JSONC with full-line comments only.
const readJsonc = (file: string): { ignorePatterns: string[] } => {
  const text = readFileSync(join(REPO_ROOT, file), 'utf8')
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  return JSON.parse(text);
};

interface SimpleTomlDoc {
  root: Record<string, string | string[]>;
  sections: Record<string, Record<string, string | string[]>>;
}

const parseSimpleToml = (text: string): SimpleTomlDoc => {
  const root: Record<string, string | string[]> = {};
  const sections: Record<string, Record<string, string | string[]>> = {};
  let current = root;

  for (const rawLine of text.split(/\r?\n/)) {
    let inQuotes = false;
    let stripped = '';
    for (let i = 0; i < rawLine.length; i += 1) {
      const ch = rawLine[i]!;
      if (ch === '"' && rawLine[i - 1] !== '\\') inQuotes = !inQuotes;
      if (ch === '#' && !inQuotes) break;
      stripped += ch;
    }
    const line = stripped.trim();
    if (!line) continue;

    const sectionMatch = line.match(/^\[([A-Za-z0-9_.-]+)\]$/);
    if (sectionMatch?.[1]) {
      sections[sectionMatch[1]] ??= {};
      current = sections[sectionMatch[1]]!;
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!kvMatch?.[1] || !kvMatch[2]) continue;
    const key = kvMatch[1];
    const val = kvMatch[2].trim();
    if (val.startsWith('[') && val.endsWith(']')) {
      current[key] = JSON.parse(val) as string[];
    } else if (val.startsWith('"') && val.endsWith('"')) {
      current[key] = val.slice(1, -1);
    }
  }
  return { root, sections };
};

const extractBlock = (source: string, startRe: RegExp, endRe: RegExp): string => {
  const lines = source.split(/\r?\n/);
  const startIdx = lines.findIndex((line) => startRe.test(line));
  if (startIdx === -1) return '';
  const collected = [lines[startIdx]!];
  for (let i = startIdx + 1; i < lines.length; i += 1) {
    if (endRe.test(lines[i]!)) break;
    collected.push(lines[i]!);
  }
  return collected.join('\n');
};

const JUSTFILE_BOUNDARY = /^(?:\[|#|alias\s|[A-Za-z0-9_@-][^:\n]*:)/;
const MAKEFILE_BOUNDARY = /^(?:#|[a-zA-Z_-]+:)/;

describe('commit-message contract (D-020(2,4))', () => {
  it('commitlint type-enum matches the .gitmessage type list exactly', () => {
    const rule = commitlintConfig.rules['type-enum'];
    expect(rule).toBeDefined();
    const commitlintTypes = rule[2];

    const gitmessage = readFileSync(join(REPO_ROOT, '.gitmessage'), 'utf8');
    const typesLine = gitmessage.split('\n').find((line) => line.startsWith('# Types:'));
    expect(typesLine).toBeDefined();
    const gitmessageTypes = typesLine!
      .replace('# Types:', '')
      .split(',')
      .map((t) => t.trim());

    // EXACT match — same members, same order (both lists are documentation
    // of one contract; drift here is the source repo's bug the port fixes).
    expect(gitmessageTypes).toEqual(commitlintTypes);
  });

  it('enforces relaxed 100/200/200 header/body/footer line-length limits (Q9.A)', () => {
    const rules = commitlintConfig.rules as Record<string, unknown>;
    expect(rules['header-max-length']).toEqual([2, 'always', 100]);
    expect(rules['body-max-line-length']).toEqual([2, 'always', 200]);
    expect(rules['footer-max-line-length']).toEqual([2, 'always', 200]);
  });

  it('commitlint.dependabot.config.mjs extends config-conventional and disables body/footer line-length limits', async () => {
    const dependabotConfigPath = join(REPO_ROOT, 'commitlint.dependabot.config.mjs');
    expect(existsSync(dependabotConfigPath)).toBe(true);
    const mod = (await import(pathToFileURL(dependabotConfigPath).href)) as {
      default: { extends: string[]; rules: Record<string, unknown> };
    };
    expect(mod.default.extends).toEqual(['@commitlint/config-conventional']);
    expect(mod.default.rules['body-max-line-length']).toEqual([0, 'always']);
    expect(mod.default.rules['footer-max-line-length']).toEqual([0, 'always']);
  });
});

describe('lefthook configuration (D-020(6), P05)', () => {
  const lefthook = parse(readFileSync(join(REPO_ROOT, 'lefthook.yml'), 'utf8'));

  it('parses as YAML with pre-commit, commit-msg, and pre-push hooks', () => {
    expect(lefthook).toBeTypeOf('object');
    expect(lefthook['pre-commit']).toBeDefined();
    expect(lefthook['commit-msg']).toBeDefined();
    expect(lefthook['pre-push']).toBeDefined();
  });

  it('pre-commit runs format (stage_fixed + toml), lint, typecheck, editorconfig-checker, cspell, and pnpm-lock-check', () => {
    const jobs = lefthook['pre-commit'].jobs as Array<{
      name: string;
      glob?: string;
      run: string;
      stage_fixed?: boolean;
    }>;
    const names = jobs.map((job) => job.name);
    expect(names).toContain('format');
    expect(names).toContain('lint');
    expect(names).toContain('typecheck');
    expect(names).toContain('editorconfig-checker');
    expect(names).toContain('cspell');
    expect(names).toContain('pnpm-lock-check');

    const format = jobs.find((job) => job.name === 'format')!;
    expect(format.stage_fixed).toBe(true);
    expect(format.glob).toContain('toml');

    const ecJob = jobs.find((job) => job.name === 'editorconfig-checker')!;
    expect(ecJob.run).toContain('editorconfig-checker');
    expect(ecJob.run).toContain('.editorconfig-checker.json');
    expect(ecJob.run).toContain('{staged_files}');

    const cspellJob = jobs.find((job) => job.name === 'cspell')!;
    expect(cspellJob.run).toContain('cspell lint');
    expect(cspellJob.run).toContain('--no-must-find-files');
    expect(cspellJob.run).toContain('--files {staged_files}');

    const lockJob = jobs.find((job) => job.name === 'pnpm-lock-check')!;
    expect(lockJob.glob).toContain('**/package.json');
    expect(lockJob.glob).toContain('pnpm-lock.yaml');
    expect(lockJob.run).toContain(
      'pnpm install --frozen-lockfile --lockfile-only --ignore-scripts'
    );
  });

  it('actionlint pre-commit job includes missing-binary hints for actionlint and shellcheck', () => {
    const jobs = lefthook['pre-commit'].jobs as Array<{ name: string; run: string }>;
    const actionlintJob = jobs.find((job) => job.name === 'actionlint')!;
    expect(actionlintJob).toBeDefined();
    expect(actionlintJob.run).toContain('command -v actionlint');
    expect(actionlintJob.run).toContain('command -v shellcheck');
    expect(actionlintJob.run).toContain('just install-shell-tools');
  });

  it('pre-commit includes the 1MB large-file hygiene check with docs/assets/ allowlist (P05)', () => {
    const jobs = lefthook['pre-commit'].jobs;
    const largeFiles = jobs.find((job: { name: string }) => job.name === 'check-large-files');
    expect(largeFiles).toBeDefined();
    // Runs over staged files and enforces the 1MB (1048576-byte) ceiling outside docs/assets/.
    expect(largeFiles.run).toContain('{staged_files}');
    expect(largeFiles.run).toContain('1048576');
    expect(largeFiles.run).toContain('docs/assets/');
  });

  it('pre-push includes the default-ON test gate with use_stdin replay (ADR 0019)', () => {
    const jobs = lefthook['pre-push'].jobs as Array<{
      name: string;
      run: string;
      use_stdin?: boolean;
    }>;
    // press:template-only start
    const pressVerify = jobs.find((job) => job.name === 'press-verify');
    expect(pressVerify).toBeDefined();
    expect(pressVerify!.run).toContain('just press-verify');
    // press:template-only end

    const testJob = jobs.find((job) => job.name === 'test');
    expect(testJob).toBeDefined();
    expect(testJob!.use_stdin).toBe(true);
    expect(testJob!.run).toContain('scripts/pre-push-tests.sh');

    const prePushScript = readFileSync(join(REPO_ROOT, 'scripts', 'pre-push-tests.sh'), 'utf8');
    expect(prePushScript).toContain('TS_PROJECTS_PREPUSH_TESTS:-1');
    expect(prePushScript).toContain('just test');
    expect(prePushScript).toContain('sh scripts/typecheck.sh');
  });

  it('commit-msg runs commitlint', () => {
    const jobs = lefthook['commit-msg'].jobs;
    expect(jobs.some((job: { run: string }) => job.run.includes('commitlint'))).toBe(true);
  });

  // Regression: oxfmt exits 2 (and oxlint exits 1) when EVERY path passed to
  // it is ignore-listed, which used to fail commits staging only port
  // artifacts (e.g. docs/port/TS_PORT_LOG.md). The jobs' lefthook `exclude`
  // lists must mirror the tools' ignorePatterns so excluded files never
  // reach the tools and lefthook skips when no staged files remain.
  it('format/lint excludes mirror the tools ignorePatterns', () => {
    const jobs = lefthook['pre-commit'].jobs;
    const jobExclude = (name: string): string[] =>
      jobs.find((job: { name: string }) => job.name === name).exclude;

    expect(new Set(jobExclude('format'))).toEqual(
      new Set(readJsonc('.oxfmtrc.json').ignorePatterns)
    );
    expect(new Set(jobExclude('lint'))).toEqual(
      new Set(readJsonc('.oxlintrc.json').ignorePatterns)
    );
  });
});

describe('Node version pin consistency (D-011(3))', () => {
  it('.nvmrc major equals the engines.node floor major', () => {
    const nvmrcMajor = Number.parseInt(readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf8').trim(), 10);
    const enginesMatch = packageJson.engines.node.match(/>=\s*(\d+)/);
    expect(enginesMatch).not.toBeNull();
    const enginesMajor = Number.parseInt(enginesMatch![1]!, 10);
    expect(nvmrcMajor).toBe(enginesMajor);
  });
});

describe('package manager: pnpm 10 (D-035)', () => {
  it('commits pnpm-lock.yaml and no package-lock.json', () => {
    expect(existsSync(join(REPO_ROOT, 'pnpm-lock.yaml'))).toBe(true);
    expect(existsSync(join(REPO_ROOT, 'package-lock.json'))).toBe(false);
  });

  it('package.json pins pnpm 10 via packageManager and drops the npm devEngines entry', () => {
    // packageManager: pnpm@10.x with the Corepack integrity suffix.
    expect(packageJson.packageManager).toMatch(/^pnpm@10\.\d+\.\d+\+sha512\./);
    // pnpm 10 does not read devEngines for the package manager, so the npm
    // entry is removed; only the Node runtime floor stays (D-035).
    expect('packageManager' in packageJson.devEngines).toBe(false);
    expect(packageJson.devEngines.runtime.name).toBe('node');
  });

  it('.npmrc turns on pnpm strict package-manager enforcement', () => {
    const npmrc = readFileSync(join(REPO_ROOT, '.npmrc'), 'utf8').replaceAll('\r\n', '\n');
    expect(npmrc).toMatch(/^managePackageManagerVersions\s*=\s*true$/m);
    expect(npmrc).toMatch(/^packageManagerStrict\s*=\s*true$/m);
    expect(npmrc).toMatch(/^packageManagerStrictVersion\s*=\s*true$/m);
  });
});

describe('formatter gate is real (D-014)', () => {
  const oxfmtBin = join(
    REPO_ROOT,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'oxfmt.cmd' : 'oxfmt'
  );
  const configPath = join(REPO_ROOT, '.oxfmtrc.json');

  const checkSnippet = (source: string): number | null => {
    const dir = mkdtempSync(join(tmpdir(), 'oxfmt-gate-'));
    try {
      const file = join(dir, 'snippet.ts');
      writeFileSync(file, source);
      const result = spawnSync(oxfmtBin, ['-c', configPath, '--check', file], {
        cwd: dir,
        encoding: 'utf8',
        shell: process.platform === 'win32',
      });
      return result.status;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('fails oxfmt --check for a misformatted snippet', () => {
    const status = checkSnippet('const   x = "double quoted"   ;;\nexport {x}\n');
    expect(status).not.toBe(0);
    expect(status).not.toBeNull();
  });

  it('passes oxfmt --check for a well-formatted snippet', () => {
    const status = checkSnippet("const x = 'single quoted';\nexport { x };\n");
    expect(status).toBe(0);
  });
});

describe('GitHub Actions workflows & Dependabot (S4: D-022, D-027)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');
  const PULL_REQUEST_PUBLIC_CONDITION = "${{ github.event.repository.visibility == 'public' }}";
  const CODEQL_PUBLIC_CONDITION = "${{ needs.repository-visibility.outputs.is-public == 'true' }}";
  const workflowFiles = readdirSync(WORKFLOW_DIR).filter(
    (name) => name.endsWith('.yml') || name.endsWith('.yaml')
  );

  it('has the expected S4 workflow files', () => {
    // ci, codeql, dependency-review, manual-pr-security-scan (+ any future).
    // commitlint, large-file-guard, and api-contract are consolidated into ci.yml:static.
    expect(workflowFiles.length).toBeGreaterThanOrEqual(4);
    expect(workflowFiles).toContain('ci.yml');
    expect(workflowFiles).toContain('codeql.yml');
    expect(workflowFiles).toContain('dependency-review.yml');
    expect(workflowFiles).toContain('manual-pr-security-scan.yml');
    expect(workflowFiles).not.toContain('commitlint.yml');
    expect(workflowFiles).not.toContain('large-file-guard.yml');
    expect(workflowFiles).not.toContain('api-contract.yml');
  });

  it.each(workflowFiles)('%s parses as YAML', (file) => {
    const parsed = parse(readFileSync(join(WORKFLOW_DIR, file), 'utf8'));
    expect(parsed).toBeTypeOf('object');
    expect(parsed).not.toBeNull();
  });

  it('dependency-review.yml skips unavailable products in private repositories', () => {
    const workflow = parse(readFileSync(join(WORKFLOW_DIR, 'dependency-review.yml'), 'utf8')) as {
      jobs: Record<string, { if?: string }>;
    };

    expect(workflow.jobs['dependency-review']?.if).toBe(PULL_REQUEST_PUBLIC_CONDITION);
  });

  it('codeql.yml uses trigger-independent repository visibility', () => {
    const workflow = parse(readFileSync(join(WORKFLOW_DIR, 'codeql.yml'), 'utf8')) as {
      jobs: Record<
        string,
        {
          if?: string;
          needs?: string;
          steps?: Array<{ run?: string; uses?: string; with?: { script?: string } }>;
        }
      >;
    };

    const visibilityJob = workflow.jobs['repository-visibility'];
    expect(visibilityJob?.if).toContain("github.event_name == 'schedule'");
    expect(visibilityJob?.if).toContain("github.event.repository.visibility == 'public'");
    const visibilityStep = visibilityJob?.steps?.[0];
    expect(visibilityStep?.uses).toBe('actions/github-script@v9');
    expect(visibilityStep?.with?.script).toContain('repository.visibility === "public"');
    expect(workflow.jobs.analyze?.needs).toBe('repository-visibility');
    expect(workflow.jobs.analyze?.if).toBe(CODEQL_PUBLIC_CONDITION);
  });

  it('codeql.yml runs when a private repository becomes public', () => {
    const workflow = parse(readFileSync(join(WORKFLOW_DIR, 'codeql.yml'), 'utf8')) as {
      on: Record<string, unknown>;
    };

    expect(workflow.on).toHaveProperty('public');
  });

  it.each(workflowFiles)(
    '%s declares an explicit top-level permissions key (D-022(10))',
    (file) => {
      const parsed = parse(readFileSync(join(WORKFLOW_DIR, file), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(Object.prototype.hasOwnProperty.call(parsed, 'permissions')).toBe(true);
    }
  );

  it('ci.yml test matrix covers ubuntu/macos/windows on 24.x and ubuntu on 26.x with runner overrides', () => {
    const ci = parse(readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8')) as {
      jobs: {
        changes: {
          steps: Array<{ id?: string; run?: string }>;
        };
        test: {
          'runs-on': string;
          strategy: {
            'fail-fast': boolean;
            matrix: string;
          };
        };
      };
    };
    const testJob = ci.jobs.test;
    expect(testJob.strategy['fail-fast']).toBe(false);
    expect(testJob.strategy.matrix).toBe('${{ fromJson(needs.changes.outputs.test_matrix) }}');
    const detectRun = ci.jobs.changes.steps.find((s) => s.id === 'detect')?.run ?? '';
    expect(detectRun).toContain('{"os":"ubuntu","node-version":"24.x"}');
    expect(detectRun).toContain('{"os":"macos","node-version":"24.x"}');
    expect(detectRun).toContain('{"os":"windows","node-version":"24.x"}');
    expect(detectRun).toContain('{"os":"ubuntu","node-version":"26.x"}');
    expect(testJob['runs-on']).toContain("vars.RUNNER_UBUNTU || 'ubuntu-latest'");
    expect(testJob['runs-on']).toContain("vars.RUNNER_MACOS || 'macos-latest'");
    expect(testJob['runs-on']).toContain("vars.RUNNER_WINDOWS || 'windows-latest'");
  });

  // D-035: the CI + publish workflows install with pnpm — pnpm/action-setup
  // (SHA-pinned) BEFORE setup-node's cache:'pnpm', then frozen-lockfile.
  it.each(['ci.yml', 'publish.yml'])(
    '%s sets up pnpm before setup-node with cache:pnpm + frozen-lockfile (D-035)',
    (file) => {
      const raw = readFileSync(join(WORKFLOW_DIR, file), 'utf8');
      expect(raw).toMatch(/pnpm\/action-setup@[0-9a-f]{40}\s*#\s*v\d/);
      expect(raw).toContain('version: 10.34.3');
      expect(raw).toMatch(/cache:\s*'?pnpm'?/);
      expect(raw).toContain('pnpm install --frozen-lockfile');
      // pnpm must be on PATH before setup-node whenever setup-node uses
      // cache:'pnpm' so its cache can find the store. Collect ordering per
      // pnpm-cached node-setup job, assert once.
      const parsed = parse(raw) as {
        jobs: Record<string, { steps: { uses?: string; with?: { cache?: string } }[] }>;
      };
      const orderingOk: boolean[] = [];
      for (const job of Object.values(parsed.jobs)) {
        const pnpmIdx = job.steps.findIndex((s) => (s.uses ?? '').startsWith('pnpm/action-setup@'));
        const cachedNodeIdx = job.steps.findIndex(
          (s) => (s.uses ?? '').startsWith('actions/setup-node@') && s.with?.cache === 'pnpm'
        );
        if (cachedNodeIdx !== -1) orderingOk.push(pnpmIdx !== -1 && pnpmIdx < cachedNodeIdx);
      }
      expect(orderingOk.length).toBeGreaterThan(0);
      expect(orderingOk.every(Boolean)).toBe(true);
    }
  );

  // S6b field 9: docs-check must run in CI on every PR (including docs-only PRs).
  it('ci.yml runs `just docs-check` inside the always-running static job', () => {
    const ci = parse(readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8')) as {
      jobs: {
        static: {
          if?: string;
          'runs-on'?: string;
          steps: { name?: string; run?: string }[];
        };
      };
    };
    const staticJob = ci.jobs.static;
    expect(staticJob).toBeDefined();
    expect(staticJob.if).toBeUndefined();
    expect(staticJob['runs-on']).toContain('RUNNER_UBUNTU');
    const docsCheckStep = staticJob.steps.find((step) => step.run?.includes('just docs-check'));
    expect(docsCheckStep).toBeDefined();
  });

  // Hybrid pinning policy (D-022(9)): official actions/* and github/* pin to a
  // major tag; every third-party action must be full-SHA-pinned with a trailing
  // version comment so Dependabot's github-actions ecosystem can refresh it.
  // Official actions may ALSO be SHA-pinned (with a version comment): some
  // official actions publish no floating major tag at all (e.g.
  // actions/dependency-review-action has only exact tags like v5.0.0 — a
  // `@v5` ref would fail to resolve), so a SHA pin is the only safe ref.
  it('third-party actions are SHA-pinned with a version comment; official actions use tags', () => {
    const usesLineRe = /^\s*(?:-\s*)?uses:\s*(\S+)(?:\s*#\s*(.+?))?\s*$/;
    const shaRe = /^[0-9a-f]{40}$/;
    const majorTagRe = /^v\d/;
    // Collect violations (asserted once, outside the loop) so there is no
    // conditional expect, and count the third-party pins we verified.
    const violations: string[] = [];
    let thirdPartyChecked = 0;

    for (const file of workflowFiles) {
      const lines = readFileSync(join(WORKFLOW_DIR, file), 'utf8').split('\n');
      for (const line of lines) {
        // Skip commented-out scaffolding (first non-space char is '#').
        if (line.trimStart().startsWith('#')) continue;
        const match = line.match(usesLineRe);
        if (!match) continue;
        const [, spec, comment] = match;
        const atIndex = spec!.lastIndexOf('@');
        const repoPath = spec!.slice(0, Math.max(atIndex, 0));
        const ref = atIndex > 0 ? spec!.slice(atIndex + 1) : '';
        const org = repoPath.split('/')[0];

        if (atIndex <= 0) {
          violations.push(`${spec}: missing @ref`);
        } else if (org === 'actions' || org === 'github') {
          // Official actions: a vN major-tag pin, OR a full SHA with a
          // version comment (for official actions without floating majors).
          if (shaRe.test(ref)) {
            if (!comment) violations.push(`${spec}: SHA pin needs a version comment`);
          } else if (!majorTagRe.test(ref)) {
            violations.push(`${spec}: official action should use a vN tag or SHA+comment`);
          }
        } else {
          // Third-party: full 40-hex SHA + a trailing version comment.
          thirdPartyChecked += 1;
          if (!shaRe.test(ref)) violations.push(`${spec}: third-party action must be SHA-pinned`);
          if (!comment) violations.push(`${spec}: third-party action needs a version comment`);
        }
      }
    }

    expect(violations).toEqual([]);
    // The port pins at least setup-just and osv-scanner-action by SHA.
    expect(thirdPartyChecked).toBeGreaterThanOrEqual(2);
  });

  it('dependabot.yml lists both the github-actions and npm ecosystems (D-022(8))', () => {
    const dependabot = parse(
      readFileSync(join(REPO_ROOT, '.github', 'dependabot.yml'), 'utf8')
    ) as { version: number; updates: { 'package-ecosystem': string }[] };
    expect(dependabot.version).toBe(2);
    const ecosystems = dependabot.updates.map((u) => u['package-ecosystem']);
    expect(ecosystems).toContain('github-actions');
    expect(ecosystems).toContain('npm');
  });

  it('ci.yml static job enforces Conventional Commits (with dependabot split), large-file guard, and consolidated static checks (P05)', () => {
    const ci = parse(readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8')) as {
      jobs: {
        static: {
          steps: Array<{
            id?: string;
            if?: string;
            uses?: string;
            with?: Record<string, unknown>;
            run?: string;
          }>;
        };
      };
    };
    const steps = ci.jobs.static.steps;

    const checkout = steps.find((s) => s.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['fetch-depth']).toBe(0);
    expect(checkout?.with?.['persist-credentials']).toBe(false);

    const commitlint = steps.find((s) => s.id === 'commitlint');
    expect(commitlint).toBeDefined();
    expect(commitlint?.if).toContain("github.event_name != 'merge_group'");
    expect(commitlint?.run).toContain('commitlint.config.mjs');
    expect(commitlint?.run).toContain('commitlint.dependabot.config.mjs');
    expect(commitlint?.run).toContain('dependabot[bot]');

    const installEcIdx = steps.findIndex((s) =>
      s.run?.includes('just install-editorconfig-checker')
    );
    const parallelIdx = steps.findIndex((s) => s.id === 'hygiene_parallel');
    const parallelRun = steps[parallelIdx]?.run ?? '';
    expect(installEcIdx).toBeGreaterThanOrEqual(0);
    expect(parallelIdx).toBeGreaterThan(installEcIdx);
    expect(parallelRun).toContain('scripts/ci-run-parallel.sh');
    expect(parallelRun).toContain('just check-editorconfig');
    expect(parallelRun).toContain('just check-spelling');
    expect(parallelRun).toContain('just format-check');
    expect(parallelRun).toContain('just docs-check');
    expect(parallelRun).toContain('just check-large-files');

    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');
    const largeFilesBlock = extractBlock(justfile, /^check-large-files:/, JUSTFILE_BOUNDARY);
    expect(largeFilesBlock).toContain('scripts/check-large-files.sh');

    const largeFilesScript = readFileSync(
      join(REPO_ROOT, 'scripts', 'check-large-files.sh'),
      'utf8'
    );
    expect(largeFilesScript).toContain('1048576');
    expect(largeFilesScript).toContain('docs/assets/');

    expect(steps.some((s) => s.run?.includes('just lint'))).toBe(true);
    expect(steps.some((s) => s.run?.includes('just check-boundaries'))).toBe(true);
    expect(steps.some((s) => s.run?.includes('just typecheck'))).toBe(true);
    expect(steps.some((s) => s.run?.includes('tests/repo-hygiene.test.ts'))).toBe(true);
    expect(steps.some((s) => s.run?.includes('scripts/ci-step-summary.mjs'))).toBe(true);
  });

  it('zero files under .github/ carry the 18-line MIT header and updated/new YAML files use SPDX (D-024(7), P05)', () => {
    const githubYamlFiles: string[] = [];
    const walkGithub = (dir: string, relBase: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const rel = `${relBase}/${entry.name}`;
        if (entry.isDirectory()) {
          walkGithub(join(dir, entry.name), rel);
        } else if (entry.name.endsWith('.yml') || entry.name.endsWith('.yaml')) {
          githubYamlFiles.push(rel);
        }
      }
    };
    walkGithub(join(REPO_ROOT, '.github'), '.github');

    const mitMatches = githubYamlFiles.filter((rel) =>
      readFileSync(join(REPO_ROOT, rel), 'utf8').includes(
        'Permission is hereby granted, free of charge'
      )
    );
    expect(mitMatches).toEqual([]);

    const spdxRequired = [
      '.github/codeql/codeql-config.yml',
      '.github/dependabot.yml',
      '.github/ISSUE_TEMPLATE/01-feature-request.yml',
      '.github/ISSUE_TEMPLATE/02-documentation-request.yml',
      '.github/ISSUE_TEMPLATE/03-bug-report.yml',
      '.github/ISSUE_TEMPLATE/config.yml',
      '.github/workflows/audit-triage.yml',
      '.github/workflows/canary.yml',
      '.github/workflows/ci.yml',
      '.github/workflows/codeql.yml',
      '.github/workflows/dep-audit.yml',
      '.github/workflows/dependency-review.yml',
      '.github/workflows/manual-pr-security-scan.yml',
      '.github/workflows/publish-container.yml',
      '.github/workflows/publish.yml',
      '.github/workflows/release-please.yml',
      '.github/workflows/secret-scan.yml',
    ];
    for (const rel of spdxRequired) {
      const firstLine = readFileSync(join(REPO_ROOT, rel), 'utf8').split(/\r?\n/)[0];
      expect({ file: rel, firstLine }).toEqual({
        file: rel,
        firstLine: '# SPDX-License-Identifier: MIT',
      });
    }

    // difftree-pr-comment.yml must stay byte-for-byte canonical without an SPDX rewrite.
    const difftreeFirstLine = readFileSync(
      join(WORKFLOW_DIR, 'difftree-pr-comment.yml'),
      'utf8'
    ).split(/\r?\n/)[0];
    expect(difftreeFirstLine).toBe('# Canonical consumer workflow for smorinlabs/difftree-action.');
  });

  const UPDATE_CONTRIBUTORS_PATH = join(WORKFLOW_DIR, 'update-contributors.yml');
  it.skipIf(!existsSync(UPDATE_CONTRIBUTORS_PATH))(
    'update-contributors.yml carries the SPDX one-liner header (D-024(7), P05)',
    () => {
      const firstLine = readFileSync(UPDATE_CONTRIBUTORS_PATH, 'utf8').split(/\r?\n/)[0];
      expect(firstLine).toBe('# SPDX-License-Identifier: MIT');
    }
  );
});

describe('Bun advisory dev/test lane (D-036)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');
  const ciRaw = readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8');
  const ci = parse(ciRaw) as {
    jobs: Record<string, { 'continue-on-error'?: boolean }>;
  };

  it('ci.yml defines a bun-lane job that is advisory (continue-on-error: true)', () => {
    expect(ci.jobs['bun-lane']).toBeDefined();
    // Advisory-only: it must never gate a PR (Bun tracks Node v23 parity, one
    // major behind the >=24 floor).
    expect(ci.jobs['bun-lane']!['continue-on-error']).toBe(true);
  });

  it('ci.yml SHA-pins oven-sh/setup-bun with a version comment (D-022(9))', () => {
    const line = ciRaw
      .split('\n')
      .find((l) => l.includes('oven-sh/setup-bun@') && !l.trimStart().startsWith('#'));
    expect(line).toBeDefined();
    expect(line).toMatch(/oven-sh\/setup-bun@[0-9a-f]{40}\s*#\s*v\d/);
  });

  it("ci.yml pins bun-version to exactly '1.3.14' (D-036)", () => {
    expect(ciRaw).toMatch(/bun-version:\s*1\.3\.14\s*$/m);
  });

  it('Justfile has a test-bun recipe that runs Vitest under Bun and excludes e2e', () => {
    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');
    expect(justfile).toMatch(/^test-bun:/m);
    // Vitest is the driver (never bare `bun test`); e2e tier stays Node-only.
    expect(justfile).toContain('bun run vitest run --exclude tests/e2e.test.ts');
  });
});

describe('release, versioning & packaging (S5: D-021, D-012)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');
  const readWorkflow = (file: string): string => readFileSync(join(WORKFLOW_DIR, file), 'utf8');

  it('release-please-config changelog-sections types are all commitlint types (D-021(3))', () => {
    const commitlintTypes = new Set<string>(commitlintConfig.rules['type-enum'][2]);
    const sections = releasePleaseConfig.packages['.']['changelog-sections'] as {
      type: string;
    }[];
    expect(Array.isArray(sections)).toBe(true);
    expect(sections.length).toBeGreaterThan(0);
    const sectionTypes = sections.map((s) => s.type);
    for (const type of sectionTypes) {
      expect(commitlintTypes.has(type)).toBe(true);
    }
    // Ports cog.toml's taxonomy: feat/fix/perf/docs/test/refactor visible.
    for (const visible of ['feat', 'fix', 'perf', 'docs', 'test', 'refactor']) {
      expect(sectionTypes).toContain(visible);
    }
  });

  it('release-please uses pre-1.0 bump semantics (D-021(1))', () => {
    expect(releasePleaseConfig['bump-minor-pre-major']).toBe(true);
    expect(releasePleaseConfig['bump-patch-for-minor-pre-major']).toBe(true);
    expect(releasePleaseConfig['release-type']).toBe('node');
    expect(releasePleaseConfig['include-v-in-tag']).toBe(true);
  });

  it('manifest version equals package.json version (D-021(1,2))', () => {
    expect(releasePleaseManifest['.']).toBe(packageJson.version);
  });

  // Read at runtime (not a static JSON import) and skipped when apps/cli is
  // absent, so `just check-removable cli` can typecheck and test the repo
  // without the CLI (docs/reference/boundary-rules.md, "Removing the CLI").
  const CLI_PACKAGE_JSON = join(REPO_ROOT, 'apps', 'cli', 'package.json');
  it.skipIf(!existsSync(CLI_PACKAGE_JSON))(
    'root, apps/cli and manifest versions move together (D-040)',
    () => {
      // apps/cli is the published package; release-please bumps it through
      // extra-files so its version never drifts from the root and the manifest.
      const cliPackageJson = JSON.parse(readFileSync(CLI_PACKAGE_JSON, 'utf8')) as {
        version: string;
      };
      expect(cliPackageJson.version).toBe(packageJson.version);
      expect(cliPackageJson.version).toBe(releasePleaseManifest['.']);
      const extraFiles = (
        releasePleaseConfig.packages['.'] as {
          'extra-files'?: { path: string; jsonpath: string }[];
        }
      )['extra-files'];
      expect(extraFiles).toContainEqual(
        expect.objectContaining({ path: 'apps/cli/package.json', jsonpath: '$.version' })
      );
    }
  );

  it('release PR version surfaces are atomic and need no lockfile repair', () => {
    const pnpmLock = parse(readFileSync(join(REPO_ROOT, 'pnpm-lock.yaml'), 'utf8')) as {
      importers?: Record<string, Record<string, unknown>>;
    };
    expect(pnpmLock.importers).toBeDefined();
    expect(pnpmLock.importers).toHaveProperty('.');
    expect(pnpmLock.importers?.['.']).not.toHaveProperty('version');

    const releaseWorkflow = readWorkflow('release-please.yml');
    expect(releaseWorkflow).not.toMatch(/sync-(?:pnpm|npm|bun)-lock/);
    expect(releaseWorkflow).not.toMatch(/\bgit push\b/);
    expect(releaseWorkflow).not.toContain('pnpm install --lockfile-only');
  });

  it('publish.yml gates publish behind a verify job with id-token + npm env (D-012(5))', () => {
    const publish = parse(readWorkflow('publish.yml')) as {
      on?: { push?: { tags?: string[] }; workflow_dispatch?: unknown };
      concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
      jobs: Record<
        string,
        { needs?: string | string[]; environment?: string; permissions?: Record<string, string> }
      >;
    };
    expect(publish.on?.push?.tags).toContain('v*');
    expect(publish.concurrency?.['cancel-in-progress']).toBe(false);
    const verifyJob = publish.jobs.verify;
    const publishJob = publish.jobs.publish;
    expect(verifyJob).toBeDefined();
    expect(publishJob).toBeDefined();

    const needs = publishJob!.needs;
    const needsList = Array.isArray(needs) ? needs : [needs];
    expect(needsList).toContain('verify');

    expect(publishJob!.environment).toBe('npm');
    expect(publishJob!.permissions?.['id-token']).toBe('write');
  });

  it('publish.yml never references NPM_TOKEN (Trusted Publishing only, D-021(5))', () => {
    expect(readWorkflow('publish.yml')).not.toContain('NPM_TOKEN');
  });

  it('publish.yml publishes with the npm CLI, not pnpm (D-035)', () => {
    // pnpm install/build, but `npm publish` for reliable OIDC Trusted
    // Publishing (pnpm 10's delegation is unresolved, pnpm#9812).
    const raw = readWorkflow('publish.yml');
    expect(raw).toMatch(/run:\s*npm publish/);
    expect(raw).not.toMatch(/run:\s*pnpm publish/);
  });

  it('release-please.yml SHA-pins release-please-action with a version comment (D-022(9))', () => {
    const line = readWorkflow('release-please.yml')
      .split('\n')
      .find(
        (l) => l.includes('googleapis/release-please-action@') && !l.trimStart().startsWith('#')
      );
    expect(line).toBeDefined();
    expect(line).toMatch(/googleapis\/release-please-action@[0-9a-f]{40}\s*#\s*v\d/);
  });
});

describe('coverage & pack-check CI contract (P02)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');

  it('vitest.config.ts sets text/html/lcov reporters and 95/95/90/95 thresholds', () => {
    const coverage = (vitestConfig as ViteUserConfig).test?.coverage as
      | { reporter?: unknown; thresholds?: unknown }
      | undefined;
    expect(coverage?.reporter).toEqual(['text', 'html', 'lcov']);
    expect(coverage?.thresholds).toEqual({
      lines: 95,
      functions: 95,
      branches: 90,
      statements: 95,
    });
  });

  it('Justfile provides open-coverage-report and keeps pack-check Linux-portable', () => {
    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');
    expect(justfile).toMatch(/^@?open-coverage-report:/m);
    expect(justfile).toContain('coverage/index.html');
    expect(justfile).not.toContain('/private/tmp');
  });

  it('.codecov.yml enforces CI pass, auto±1% project, 80% patch, and TS package paths', () => {
    const codecovPath = join(REPO_ROOT, '.codecov.yml');
    expect(existsSync(codecovPath)).toBe(true);
    const codecov = parse(readFileSync(codecovPath, 'utf8')) as {
      codecov?: { require_ci_to_pass?: boolean };
      coverage?: {
        status?: {
          project?: { default?: { target?: string; threshold?: string } };
          patch?: { default?: { target?: string } };
        };
      };
      flags?: { unittests?: { paths?: string[] } };
    };
    expect(codecov.codecov?.require_ci_to_pass).toBe(true);
    expect(codecov.coverage?.status?.project?.default).toEqual({
      target: 'auto',
      threshold: '1%',
    });
    expect(codecov.coverage?.status?.patch?.default).toEqual({
      target: '80%',
    });
    expect(codecov.flags?.unittests?.paths).toEqual(['packages/', 'apps/']);
  });

  it('ci.yml wires just coverage, ubuntu/24.x Codecov v7 OIDC upload, and Linux-only pack-check', () => {
    const ciRaw = readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8');
    const ci = parse(ciRaw) as {
      jobs: {
        test: {
          permissions?: Record<string, string>;
          steps: Array<{
            name?: string;
            if?: string;
            run?: string;
            uses?: string;
            with?: Record<string, unknown>;
          }>;
        };
        'pack-check': {
          'runs-on'?: string;
          needs?: string | string[];
          if?: string;
          steps: Array<{ name?: string; run?: string }>;
        };
      };
    };

    expect(ci.jobs.test.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
    });

    const ubuntu24Cond = "matrix.os == 'ubuntu' && matrix.node-version == '24.x'";
    const steps = ci.jobs.test.steps;
    const coverageStep = steps.find((step) => step.run?.trim() === 'just coverage');
    expect(coverageStep).toBeDefined();
    expect(coverageStep?.if).toContain(ubuntu24Cond);

    const testFallbackStep = steps.find((step) =>
      step.run?.includes('pnpm exec vitest run "${args[@]}"')
    );
    expect(testFallbackStep).toBeDefined();
    expect(testFallbackStep?.if).toContain(`!(${ubuntu24Cond})`);

    const codecovStep = steps.find((step) => step.uses?.startsWith('codecov/codecov-action@'));
    expect(codecovStep).toBeDefined();
    expect(codecovStep?.if).toContain(ubuntu24Cond);
    expect(codecovStep?.with).toEqual({
      use_oidc: true,
      files: './coverage/lcov.info',
      flags: 'unittests',
      fail_ci_if_error: false,
    });

    const codecovLine = ciRaw
      .split('\n')
      .find((l) => l.includes('codecov/codecov-action@') && !l.trimStart().startsWith('#'));
    expect(codecovLine).toBeDefined();
    expect(codecovLine).toMatch(/codecov\/codecov-action@[0-9a-f]{40}\s*#\s*v7\./);

    const packJob = ci.jobs['pack-check'];
    expect(packJob).toBeDefined();
    expect(packJob['runs-on']).toContain('RUNNER_UBUNTU');
    expect(packJob.if).toContain("needs.changes.outputs.packaging_core == 'true'");
    expect(packJob.if).toContain("needs.changes.outputs.packaging_cli == 'true'");
    expect(packJob.if).toContain("needs.changes.outputs.release == 'true'");
    const packCoreStep = packJob.steps.find((step) => step.run?.trim() === 'just pack-check-core');
    const packCliStep = packJob.steps.find((step) => step.run?.includes('just pack-check-cli'));
    expect(packCoreStep).toBeDefined();
    expect(packCliStep).toBeDefined();
  });

  it('publish.yml verify job installs shell tools + editorconfig-checker before just all and runs just pack-check', () => {
    const publish = parse(readFileSync(join(WORKFLOW_DIR, 'publish.yml'), 'utf8')) as {
      jobs: {
        verify: {
          steps: Array<{ run?: string }>;
        };
      };
    };
    const steps = publish.jobs.verify.steps;
    const shellToolsIdx = steps.findIndex((step) => step.run?.includes('just install-shell-tools'));
    const ecToolsIdx = steps.findIndex((step) =>
      step.run?.includes('just install-editorconfig-checker')
    );
    const justAllIdx = steps.findIndex((step) => step.run?.trim() === 'just all');
    const packCheckStep = steps.find((step) => step.run?.trim() === 'just pack-check');
    expect(shellToolsIdx).toBeGreaterThanOrEqual(0);
    expect(ecToolsIdx).toBeGreaterThanOrEqual(0);
    expect(justAllIdx).toBeGreaterThan(shellToolsIdx);
    expect(justAllIdx).toBeGreaterThan(ecToolsIdx);
    expect(packCheckStep).toBeDefined();
  });

  it('generated CHANGELOG.md and CONTRIBUTORS.md are excluded from oxfmt and editorconfig-checker', () => {
    const oxfmtIgnore = readJsonc('.oxfmtrc.json').ignorePatterns;
    expect(oxfmtIgnore).toContain('CHANGELOG.md');
    expect(oxfmtIgnore).toContain('CONTRIBUTORS.md');
    const ecConfig = JSON.parse(
      readFileSync(join(REPO_ROOT, '.editorconfig-checker.json'), 'utf8')
    ) as { Exclude: string[] };
    expect(ecConfig.Exclude).toContain('CHANGELOG\\.md');
    expect(ecConfig.Exclude).toContain('CONTRIBUTORS\\.md');
  });
});

describe('community files (S6a: D-022(11), D-024(9))', () => {
  const ISSUE_TEMPLATE_DIR = join(REPO_ROOT, '.github', 'ISSUE_TEMPLATE');
  const issueTemplateFiles = readdirSync(ISSUE_TEMPLATE_DIR).filter((name) =>
    name.endsWith('.yml')
  );

  it('has all 4 issue-template files (3 templates + config)', () => {
    expect(issueTemplateFiles).toContain('01-feature-request.yml');
    expect(issueTemplateFiles).toContain('02-documentation-request.yml');
    expect(issueTemplateFiles).toContain('03-bug-report.yml');
    expect(issueTemplateFiles).toContain('config.yml');
  });

  it.each(issueTemplateFiles)('%s parses as YAML', (file) => {
    const parsed = parse(readFileSync(join(ISSUE_TEMPLATE_DIR, file), 'utf8'));
    expect(parsed).toBeTypeOf('object');
    expect(parsed).not.toBeNull();
  });

  it('FUNDING.yml contains a github funding entry', () => {
    const funding = parse(readFileSync(join(REPO_ROOT, '.github', 'FUNDING.yml'), 'utf8')) as {
      github: string;
    };
    expect(funding.github).toBeTypeOf('string');
    expect(funding.github.length).toBeGreaterThan(0);
  });

  it('no shipped file references the replaced update_contributors.py script', () => {
    const candidateFiles = [
      'Justfile',
      'package.json',
      '.github/CONTRIBUTING.md',
      '.github/SECURITY.md',
      '.github/pull_request_template.md',
      ...issueTemplateFiles.map((f) => `.github/ISSUE_TEMPLATE/${f}`),
    ];
    for (const relPath of candidateFiles) {
      const content = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      expect(content).not.toContain('update_contributors.py');
    }
  });
});

/** Every tsconfig*.json in the repo, skipping installed and generated trees. */
function tsconfigs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) {
      return ['node_modules', 'dist', 'coverage', '.git'].includes(entry.name)
        ? []
        : tsconfigs(join(dir, entry.name));
    }
    return /^tsconfig.*\.json$/.test(entry.name) ? [join(dir, entry.name)] : [];
  });
}

describe('architecture boundaries (D-042)', () => {
  it('[no-path-alias] no tsconfig defines compilerOptions.paths', () => {
    // One import style: relative inside a package, the package name across
    // packages. A path alias could route around the boundary rules.
    const files = tsconfigs(REPO_ROOT);
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of files) {
      // tsconfig files are JSONC with full-line comments only (same as above).
      const text = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('//'))
        .join('\n')
        .replace(/\/\/[^"\n]*$/gm, '');
      const config = JSON.parse(text) as { compilerOptions?: { paths?: unknown } };
      expect({ file, paths: config.compilerOptions?.paths }).toEqual({ file, paths: undefined });
    }
  });
});

describe('P04 secret scanning, audits, canary, CodeQL & Dependabot', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');
  const readWorkflow = (file: string): string => readFileSync(join(WORKFLOW_DIR, file), 'utf8');

  it('includes secret-scan.yml, dep-audit.yml, canary.yml, and audit-triage.yml', () => {
    const workflowFiles = readdirSync(WORKFLOW_DIR).filter(
      (name) => name.endsWith('.yml') || name.endsWith('.yaml')
    );
    expect(workflowFiles).toContain('secret-scan.yml');
    expect(workflowFiles).toContain('dep-audit.yml');
    expect(workflowFiles).toContain('canary.yml');
    expect(workflowFiles).toContain('audit-triage.yml');
  });

  it('secret-scan.yml runs SHA-pinned TruffleHog --only-verified with PR diff / push full scan', () => {
    const raw = readWorkflow('secret-scan.yml');
    expect(raw).toMatch(/trufflesecurity\/trufflehog@[0-9a-f]{40}\s*#\s*v\d/);
    const parsed = parse(raw) as {
      permissions?: Record<string, unknown>;
      jobs: {
        trufflehog: {
          steps: Array<{ uses?: string; with?: Record<string, unknown> }>;
        };
      };
    };
    expect(parsed.permissions).toEqual({});
    const checkout = parsed.jobs.trufflehog.steps.find((s) =>
      s.uses?.startsWith('actions/checkout@')
    );
    expect(checkout?.with?.['fetch-depth']).toBe(0);
    const trufflehog = parsed.jobs.trufflehog.steps.find((s) =>
      s.uses?.startsWith('trufflesecurity/trufflehog@')
    );
    expect(trufflehog?.with?.extra_args).toBe('--only-verified');
    expect(String(trufflehog?.with?.base ?? '')).toContain("github.event_name == 'pull_request'");
    expect(String(trufflehog?.with?.head ?? '')).toContain("github.event_name == 'pull_request'");
  });

  it('dep-audit.yml (weekly-audit) runs pnpm audit + osv-scanner and files a rolling tracking issue', () => {
    const raw = readWorkflow('dep-audit.yml');
    expect(raw).toMatch(/google\/osv-scanner-action\/osv-scanner-action@[0-9a-f]{40}\s*#\s*v\d/);
    const parsed = parse(raw) as {
      name?: string;
      on?: Record<string, unknown>;
      permissions?: Record<string, unknown>;
      jobs: Record<
        string,
        {
          needs?: string[];
          if?: string;
          steps: Array<{ run?: string; uses?: string }>;
        }
      >;
    };
    expect(parsed.name).toBe('weekly-audit');
    expect(parsed.permissions).toEqual({});
    expect(parsed.on).toHaveProperty('schedule');
    expect(parsed.on).toHaveProperty('workflow_dispatch');
    const pnpmAuditJob = parsed.jobs['pnpm-audit'];
    expect(pnpmAuditJob).toBeDefined();
    expect(pnpmAuditJob!.steps.some((s) => s.run?.includes('pnpm audit --audit-level=high'))).toBe(
      true
    );
    expect(parsed.jobs['osv-scanner']).toBeDefined();
    const docsLinkcheckJob = parsed.jobs['docs-linkcheck'];
    expect(docsLinkcheckJob).toBeDefined();
    expect(docsLinkcheckJob!.steps.some((s) => s.run?.includes('scripts/check-links.mjs'))).toBe(
      true
    );
    const issueJob = parsed.jobs['file-tracking-issue'];
    expect(issueJob?.needs).toEqual(['pnpm-audit', 'osv-scanner', 'docs-linkcheck']);
    expect(issueJob?.if).toBe("failure() && github.event_name == 'schedule'");
    expect(raw).toContain('<!-- weekly-audit-tracking -->');
  });

  it('canary.yml resolves fresh dependencies weekly across Node 24.x and 26.x', () => {
    const raw = readWorkflow('canary.yml');
    const parsed = parse(raw) as {
      on?: Record<string, unknown>;
      permissions?: Record<string, unknown>;
      jobs: {
        canary: {
          strategy?: { matrix?: { 'node-version'?: string[] } };
          steps: Array<{ run?: string }>;
        };
      };
    };
    expect(parsed.permissions).toEqual({});
    expect(parsed.on).toHaveProperty('schedule');
    expect(parsed.on).toHaveProperty('workflow_dispatch');
    expect(parsed.jobs.canary.strategy?.matrix?.['node-version']).toEqual(['24.x', '26.x']);
    expect(raw).not.toContain('--frozen-lockfile');
    const runs = parsed.jobs.canary.steps.map((s) => s.run ?? '').join('\n');
    expect(runs).toContain('pnpm update --recursive');
    expect(runs).toContain('just typecheck');
    expect(runs).toContain('just build');
    expect(runs).toContain('just test');
  });

  it('codeql.yml wires .github/codeql/codeql-config.yml with security-extended and test/docs ignores', () => {
    const configPath = join(REPO_ROOT, '.github', 'codeql', 'codeql-config.yml');
    expect(existsSync(configPath)).toBe(true);
    const codeqlConfig = parse(readFileSync(configPath, 'utf8')) as {
      queries?: Array<{ uses?: string }>;
      'paths-ignore'?: string[];
    };
    expect(codeqlConfig.queries).toEqual([{ uses: 'security-extended' }]);
    expect(codeqlConfig['paths-ignore']).toContain('**/tests/**');
    expect(codeqlConfig['paths-ignore']).toContain('docs/**');

    const codeqlWorkflow = parse(readWorkflow('codeql.yml')) as {
      jobs: {
        analyze: {
          steps: Array<{ uses?: string; with?: Record<string, unknown> }>;
        };
      };
    };
    const initStep = codeqlWorkflow.jobs.analyze.steps.find((s) =>
      s.uses?.startsWith('github/codeql-action/init@')
    );
    expect(initStep?.with?.['config-file']).toBe('./.github/codeql/codeql-config.yml');
  });

  it('dependabot.yml configures cooldown, limits, labels, commit-message, and groups', () => {
    const dependabot = parse(
      readFileSync(join(REPO_ROOT, '.github', 'dependabot.yml'), 'utf8')
    ) as {
      updates: Array<{
        'package-ecosystem': string;
        schedule?: { interval?: string; day?: string };
        cooldown?: { 'default-days'?: number };
        'open-pull-requests-limit'?: number;
        labels?: string[];
        'commit-message'?: { prefix?: string; include?: string };
        groups?: Record<string, unknown>;
      }>;
    };
    expect(dependabot.updates.length).toBeGreaterThanOrEqual(3);
    expect(dependabot.updates.map((u) => u['package-ecosystem'])).toContain('docker');
    const checks = dependabot.updates.map((u) => ({
      ecosystem: u['package-ecosystem'],
      day: u.schedule?.day,
      cooldown: u.cooldown?.['default-days'],
      limit: u['open-pull-requests-limit'],
      hasLabels: Array.isArray(u.labels) && u.labels.length > 0,
      prefix: u['commit-message']?.prefix,
      include: u['commit-message']?.include,
      hasGroups: u.groups !== undefined && Object.keys(u.groups).length > 0,
    }));
    for (const item of checks) {
      expect(item.day).toBe('monday');
      expect(item.cooldown).toBe(5);
      expect(item.limit).toBe(5);
      expect(item.hasLabels).toBe(true);
      expect(item.prefix).toBe('chore');
      expect(item.include).toBe('scope');
      expect(item.hasGroups).toBe(true);
    }
  });

  it('gitleaks config, ignore file, Justfile recipes, lefthook hooks, and actionlint config exist', () => {
    const gitleaksPath = join(REPO_ROOT, '.gitleaks.toml');
    const gitleaksIgnorePath = join(REPO_ROOT, '.gitleaksignore');
    expect(existsSync(gitleaksPath)).toBe(true);
    expect(existsSync(gitleaksIgnorePath)).toBe(true);
    const gitleaksToml = readFileSync(gitleaksPath, 'utf8');
    expect(gitleaksToml).toContain('useDefault = true');
    expect(gitleaksToml).toContain('AKIAIOSFODNN7EXAMPLE');
    expect(gitleaksToml).not.toMatch(/paths\s*=\s*\[/);

    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');
    expect(justfile).toMatch(/^@?install-gitleaks:/m);
    expect(justfile).toMatch(/^@?check-gitleaks\b/m);
    expect(justfile).toMatch(/^@?audit:/m);
    expect(justfile).toContain('pnpm audit --audit-level=high');

    const lefthook = parse(readFileSync(join(REPO_ROOT, 'lefthook.yml'), 'utf8')) as {
      'pre-commit': { jobs: Array<{ name: string; run: string }> };
      'pre-push': { jobs: Array<{ name: string; run: string; use_stdin?: boolean }> };
    };
    const preCommitGitleaks = lefthook['pre-commit'].jobs.find((j) => j.name === 'gitleaks');
    expect(preCommitGitleaks).toBeDefined();
    expect(preCommitGitleaks!.run).toContain('check-gitleaks.sh --staged');
    expect(preCommitGitleaks!.run).toContain('CI');
    const prePushGitleaks = lefthook['pre-push'].jobs.find((j) => j.name === 'gitleaks-range');
    expect(prePushGitleaks).toBeDefined();
    expect(prePushGitleaks!.run).toContain('check-gitleaks.sh --range');
    expect(prePushGitleaks!.use_stdin).toBe(true);

    const actionlint = parse(
      readFileSync(join(REPO_ROOT, '.github', 'actionlint.yaml'), 'utf8')
    ) as { 'config-variables'?: string[] };
    expect(actionlint['config-variables']).toContain('MUSE_CI_ENABLED');
  });
});

describe('slim PR CI, merge_group, concurrency, and parallel Justfile (P03)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');
  const PR_ONLY_CANCEL = "${{ github.event_name == 'pull_request' }}";
  const isPressedChild = existsSync(join(REPO_ROOT, 'press', 'press-receipt.toml'));

  const mergeGroupWorkflows = [
    'ci.yml',
    'codeql.yml',
    // press:template-only start
    'press-verify.yml',
    // press:template-only end
    ...(isPressedChild ? [] : ['template-receipt-guard.yml']),
  ];

  const prConcurrencyWorkflows = [
    'ci.yml',
    'codeql.yml',
    'dependency-review.yml',
    // press:template-only start
    'press-verify.yml',
    // press:template-only end
    ...(isPressedChild ? [] : ['template-receipt-guard.yml']),
  ];

  it.each(mergeGroupWorkflows)('%s subscribes to merge_group events', (file) => {
    const parsed = parse(readFileSync(join(WORKFLOW_DIR, file), 'utf8')) as {
      on: Record<string, unknown>;
    };
    expect(Object.prototype.hasOwnProperty.call(parsed.on, 'merge_group')).toBe(true);
  });

  it.each(prConcurrencyWorkflows)(
    '%s cancels superseded pull_request runs without cancelling main or merge_group',
    (file) => {
      const parsed = parse(readFileSync(join(WORKFLOW_DIR, file), 'utf8')) as {
        concurrency?: { group?: string; 'cancel-in-progress'?: unknown };
      };
      expect(parsed.concurrency).toBeDefined();
      expect(parsed.concurrency?.group).toContain('github.event.pull_request.number || github.sha');
      expect(parsed.concurrency?.['cancel-in-progress']).toBe(PR_ONLY_CANCEL);
    }
  );

  it.each(['publish.yml', 'release-please.yml'])(
    '%s serializes runs without cancelling in-progress releases',
    (file) => {
      const parsed = parse(readFileSync(join(WORKFLOW_DIR, file), 'utf8')) as {
        concurrency?: { group?: string; 'cancel-in-progress'?: unknown };
      };
      expect(parsed.concurrency?.group).toBeTruthy();
      expect(parsed.concurrency?.['cancel-in-progress']).toBe(false);
    }
  );

  it('ci.yml ci-ok aggregate gate depends on every other job and always runs', () => {
    const ci = parse(readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8')) as {
      jobs: Record<
        string,
        {
          needs?: string[];
          if?: string;
          permissions?: Record<string, unknown>;
          'runs-on'?: string;
        }
      >;
    };
    const allOtherJobs = Object.keys(ci.jobs).filter((name) => name !== 'ci-ok');
    const ciOk = ci.jobs['ci-ok'];
    expect(ciOk).toBeDefined();
    expect(ciOk?.['runs-on']).toContain('RUNNER_SLIM');
    expect(ciOk?.if).toBe('always()');
    expect(ciOk?.permissions).toEqual({});
    expect(new Set(ciOk?.needs)).toEqual(new Set(allOtherJobs));
  });

  it('ci.yml gates heavy jobs on surface outputs from changes (ubuntu-slim) and keeps static always-on', () => {
    const ci = parse(readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8')) as {
      jobs: Record<
        string,
        {
          if?: string;
          needs?: string | string[];
          'runs-on'?: string;
          outputs?: Record<string, string>;
        }
      >;
    };
    expect(ci.jobs['changes']?.['runs-on']).toContain('RUNNER_SLIM');
    expect(ci.jobs['changes']?.outputs).toEqual(
      expect.objectContaining({
        code: '${{ steps.detect.outputs.code }}',
        core: '${{ steps.detect.outputs.core }}',
        cli: '${{ steps.detect.outputs.cli }}',
        api: '${{ steps.detect.outputs.api }}',
        web: '${{ steps.detect.outputs.web }}',
        api_image: '${{ steps.detect.outputs.api_image }}',
        packaging_core: '${{ steps.detect.outputs.packaging_core }}',
        packaging_cli: '${{ steps.detect.outputs.packaging_cli }}',
        removable: '${{ steps.detect.outputs.removable }}',
        repo_slow: '${{ steps.detect.outputs.repo_slow }}',
        release: '${{ steps.detect.outputs.release }}',
        ci_full: '${{ steps.detect.outputs.ci_full }}',
        test_matrix: '${{ steps.detect.outputs.test_matrix }}',
        test_projects: '${{ steps.detect.outputs.test_projects }}',
      })
    );
    expect(ci.jobs['static']?.if).toBeUndefined();
    expect(ci.jobs['static']?.['runs-on']).toContain('RUNNER_UBUNTU');

    expect(ci.jobs['test']?.needs).toBe('changes');
    expect(ci.jobs['test']?.if).toContain("needs.changes.outputs.code == 'true'");
    expect(ci.jobs['test']?.if).toContain("needs.changes.outputs.repo_slow == 'true'");
    expect(ci.jobs['check-removable']?.if).toBe("needs.changes.outputs.removable == 'true'");
    expect(ci.jobs['api-image']?.if).toBe("needs.changes.outputs.api_image == 'true'");
    expect(ci.jobs['bun-lane']?.if).toBe("needs.changes.outputs.code == 'true'");
    expect(ci.jobs['web-e2e']?.if).toBe("needs.changes.outputs.web == 'true'");

    for (const linuxJob of ['check-removable', 'api-image', 'bun-lane', 'web-e2e']) {
      expect(ci.jobs[linuxJob]?.needs).toBe('changes');
      expect(ci.jobs[linuxJob]?.['runs-on']).toContain('RUNNER_UBUNTU');
    }
  });

  it('.github/actionlint.yaml declares runner and CI mode config variables', () => {
    const actionlint = parse(
      readFileSync(join(REPO_ROOT, '.github', 'actionlint.yaml'), 'utf8')
    ) as {
      'config-variables'?: string[];
    };
    expect(actionlint['config-variables']).toEqual(
      expect.arrayContaining([
        'RUNNER_SLIM',
        'RUNNER_UBUNTU',
        'RUNNER_MACOS',
        'RUNNER_WINDOWS',
        'CI_PR_MODE',
        'CI_PR_OS_MATRIX',
      ])
    );
  });

  it('Justfile marks @all with [parallel]', () => {
    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8').replaceAll('\r\n', '\n');
    expect(justfile).toMatch(/\[parallel\]\n@all:/);
  });
});

describe('EditorConfig, cspell, and Justfile quality gates (P05)', () => {
  it('.editorconfig and .editorconfig-checker.json exist with expected rules and exclusions', () => {
    const editorconfigPath = join(REPO_ROOT, '.editorconfig');
    const ecCheckerPath = join(REPO_ROOT, '.editorconfig-checker.json');
    expect(existsSync(editorconfigPath)).toBe(true);
    expect(existsSync(ecCheckerPath)).toBe(true);

    const ec = readFileSync(editorconfigPath, 'utf8');
    expect(ec).toMatch(/^root\s*=\s*true$/m);
    expect(ec).toContain('charset = utf-8');
    expect(ec).toContain('end_of_line = lf');
    expect(ec).toContain('insert_final_newline = true');
    expect(ec).toContain('trim_trailing_whitespace = false');
    expect(ec).toContain('indent_style = tab');

    const ecConfig = JSON.parse(readFileSync(ecCheckerPath, 'utf8')) as {
      Exclude: string[];
      Disable: Record<string, boolean>;
    };
    expect(ecConfig.Disable.Indentation).toBe(true);
    expect(ecConfig.Disable.IndentSize).toBe(true);
    expect(ecConfig.Exclude).toContain('docs/port/');
    expect(ecConfig.Exclude).toContain('pnpm-lock\\.yaml');
    expect(ecConfig.Exclude).toContain('node_modules');
  });

  it('scripts/install-editorconfig-checker.sh is executable and checksum-verified', () => {
    const installerRelPath = 'scripts/install-editorconfig-checker.sh';
    const installerPath = join(REPO_ROOT, installerRelPath);
    expect(existsSync(installerPath)).toBe(true);
    const gitStageLine = execFileSync('git', ['ls-files', '--stage', installerRelPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    expect(gitStageLine).toMatch(/^100755\s/);
    // NTFS does not store POSIX execute bits, so check working-tree mode on POSIX only.
    const workingTreeExecMode =
      process.platform === 'win32' ? 0o111 : statSync(installerPath).mode & 0o111;
    expect(workingTreeExecMode).not.toBe(0);
    const script = readFileSync(installerPath, 'utf8');
    expect(script).toContain('EC_VERSION');
    expect(script).toContain('checksums.txt');
  });

  it('package.json devDependencies, cspell.json, and .vscode/extensions.json configure Node-native cspell (Q9.A)', () => {
    const devDeps = packageJson.devDependencies as Record<string, string>;
    expect(devDeps.cspell).toBeDefined();

    const extensions = JSON.parse(
      readFileSync(join(REPO_ROOT, '.vscode', 'extensions.json'), 'utf8')
    ) as { recommendations: string[] };
    expect(extensions.recommendations).toContain('streetsidesoftware.code-spell-checker');

    const cspellPath = join(REPO_ROOT, 'cspell.json');
    expect(existsSync(cspellPath)).toBe(true);
    const cspell = JSON.parse(readFileSync(cspellPath, 'utf8')) as {
      enableGlobDot?: boolean;
      words?: string[];
      ignoreRegExpList?: string[];
    };
    expect(cspell.enableGlobDot).toBe(true);
    expect(cspell.words).toContain('smorinlabs');
    const regexList = cspell.ignoreRegExpList ?? [];
    const matchesAction = (target: string): boolean =>
      regexList.some((pattern) => new RegExp(pattern.replace(/^\/|\/[a-z]*$/g, '')).test(target));
    expect(matchesAction('smorinlabs/difftree-action')).toBe(true);
    expect(matchesAction('smorinlabs/template-press')).toBe(true);
  });

  it('Justfile provides install-editorconfig-checker, check-editorconfig, and check-spelling wired into all and lefthook-backed pre-commit-run', () => {
    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');
    expect(justfile).toMatch(/^@?install-editorconfig-checker:/m);
    expect(justfile).toMatch(/^@?check-editorconfig:/m);
    expect(justfile).toMatch(/^@?check-spelling:/m);

    const allLine = justfile.split(/\r?\n/).find((l) => l.startsWith('@all:')) ?? '';
    expect(allLine).toContain('check-editorconfig');
    expect(allLine).toContain('check-spelling');

    const preCommitBlock = extractBlock(justfile, /^@?pre-commit-run:/, JUSTFILE_BOUNDARY);
    expect(preCommitBlock).toMatch(/lefthook run pre-commit --all-files/);
  });
});

describe('turnkey toolchains: mise, flox, and devcontainer (P06)', () => {
  it('[P06-TS01] mise.toml declares the synced TS toolset without Python-only or pnpm-managed tools', () => {
    const misePath = join(REPO_ROOT, 'mise.toml');
    expect(existsSync(misePath)).toBe(true);

    const doc = parseSimpleToml(readFileSync(misePath, 'utf8'));
    const tools = doc.sections.tools ?? {};
    const nvmrcVersion = readFileSync(join(REPO_ROOT, '.nvmrc'), 'utf8').trim();
    const pkgManagerMatch = packageJson.packageManager.match(/^pnpm@([^+]+)/);

    expect(tools.node).toBe(nvmrcVersion);
    expect(tools.pnpm).toBe(pkgManagerMatch?.[1]);
    expect(tools.just).toBeDefined();
    expect(tools.actionlint).toBe('1.7.12');
    expect(tools.shellcheck).toBe('0.11.0');
    expect(tools.gitleaks).toBe('8.27.2');
    expect(tools['editorconfig-checker']).toBe('4.0.2');
    expect(tools.gh).toBeDefined();
    expect(tools.make).toBeDefined();
    expect(tools.bun).toBe('1.3.14');
    // press:template-only start
    expect(tools.uv).toBeDefined();
    // press:template-only end

    for (const excluded of [
      'codespell',
      'taplo',
      'yamlfmt',
      'ruff',
      'lefthook',
      'cspell',
      'commitlint',
      'oxfmt',
      'oxlint',
    ]) {
      expect(tools[excluded]).toBeUndefined();
    }
  });

  it('[P06-TS01] .flox manifests declare the synced TS toolset and hygiene files', () => {
    const manifestPath = join(REPO_ROOT, '.flox', 'env', 'manifest.toml');
    const envJsonPath = join(REPO_ROOT, '.flox', 'env.json');
    const gitignorePath = join(REPO_ROOT, '.flox', '.gitignore');
    const gitattributesPath = join(REPO_ROOT, '.flox', '.gitattributes');

    expect(existsSync(manifestPath)).toBe(true);
    expect(existsSync(envJsonPath)).toBe(true);
    expect(existsSync(gitignorePath)).toBe(true);
    expect(existsSync(gitattributesPath)).toBe(true);

    const envJson = JSON.parse(readFileSync(envJsonPath, 'utf8')) as {
      name: string;
      version: number;
    };
    expect(envJson.name.length).toBeGreaterThan(0);
    expect(envJson.version).toBe(1);

    const floxGitignore = readFileSync(gitignorePath, 'utf8');
    for (const entry of ['run/', 'cache/', 'lib/', 'log/', '!env/', 'env/manifest.lock']) {
      expect(floxGitignore).toContain(entry);
    }

    const doc = parseSimpleToml(readFileSync(manifestPath, 'utf8'));
    const install = doc.sections.install ?? {};
    expect(install['nodejs_24.pkg-path']).toBe('nodejs_24');
    expect(install['pnpm.pkg-path']).toBe('pnpm_10');
    expect(install['just.pkg-path']).toBe('just');
    expect(install['actionlint.pkg-path']).toBe('actionlint');
    expect(install['actionlint.version']).toBe('1.7.12');
    expect(install['shellcheck.pkg-path']).toBe('shellcheck');
    expect(install['shellcheck.version']).toBe('0.11.0');
    expect(install['gitleaks.pkg-path']).toBe('gitleaks');
    expect(install['gitleaks.version']).toBe('8.27.2');
    expect(install['editorconfig-checker.pkg-path']).toBe('editorconfig-checker');
    expect(install['gh.pkg-path']).toBe('gh');
    expect(install['gnumake.pkg-path']).toBe('gnumake');
    expect(install['bun.pkg-path']).toBe('bun');
    // press:template-only start
    expect(install['uv.pkg-path']).toBe('uv');
    // press:template-only end

    const installKeys = Object.keys(install);
    for (const excluded of ['codespell', 'taplo', 'yamlfmt', 'ruff', 'lefthook']) {
      expect(installKeys.some((k) => k === excluded || k.startsWith(`${excluded}.`))).toBe(false);
    }

    const systems = doc.sections.options?.systems;
    expect(Array.isArray(systems)).toBe(true);
    expect(systems).toEqual(
      expect.arrayContaining(['aarch64-darwin', 'x86_64-linux', 'aarch64-linux'])
    );
  });

  it('[P06-TS01] .devcontainer/devcontainer.json and post-create.sh configure Node 24 + two-level setup', () => {
    const devcontainerPath = join(REPO_ROOT, '.devcontainer', 'devcontainer.json');
    const postCreateRelPath = '.devcontainer/post-create.sh';
    const postCreatePath = join(REPO_ROOT, postCreateRelPath);

    expect(existsSync(devcontainerPath)).toBe(true);
    expect(existsSync(postCreatePath)).toBe(true);

    const devcontainer = JSON.parse(readFileSync(devcontainerPath, 'utf8')) as {
      name: string;
      image: string;
      postCreateCommand: string;
      customizations?: {
        vscode?: {
          extensions?: string[];
          settings?: Record<string, unknown>;
        };
      };
      remoteEnv?: Record<string, string>;
    };
    const vscodeSettings = JSON.parse(
      readFileSync(join(REPO_ROOT, '.vscode', 'settings.json'), 'utf8')
    ) as Record<string, unknown>;

    expect(devcontainer.image).toMatch(/node.*24|24.*bookworm/);
    expect(devcontainer.postCreateCommand).toContain('.devcontainer/post-create.sh');
    expect(devcontainer.customizations?.vscode?.extensions).toEqual(
      expect.arrayContaining([
        'TypeScriptTeam.native-preview',
        'oxc.oxc-vscode',
        'tamasfe.even-better-toml',
        'redhat.vscode-yaml',
        'streetsidesoftware.code-spell-checker',
      ])
    );
    expect(devcontainer.customizations?.vscode?.settings).toEqual(vscodeSettings);
    expect(devcontainer.remoteEnv?.PATH).toContain('.local/bin');

    const workingTreeExecMode =
      process.platform === 'win32' ? 0o111 : statSync(postCreatePath).mode & 0o111;
    expect(workingTreeExecMode).not.toBe(0);
    const gitStageLine = execFileSync('git', ['ls-files', '--stage', postCreateRelPath], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    }).trim();
    expect(gitStageLine === '' || /^100755\s/.test(gitStageLine)).toBe(true);

    const postCreate = readFileSync(postCreatePath, 'utf8');
    expect(postCreate).toContain('set -eu');
    expect(postCreate).toContain('.local/bin');
    expect(postCreate).toContain('make bootstrap');
    expect(postCreate).toContain('just setup');
  });
});

describe('Makefile Level 1 bootstrap and Justfile DX parity (P06)', () => {
  it('[P06-TS02] Makefile provides POSIX bootstrap, hook-check, pnpm+docker checks, ~/.local/bin install-just, and install-flox/docker', () => {
    const makefile = readFileSync(join(REPO_ROOT, 'Makefile'), 'utf8');
    expect(makefile).toMatch(/^SHELL\s*:=\s*\/bin\/sh$/m);
    expect(makefile).not.toContain('echo -e');

    for (const target of [
      'bootstrap:',
      'hook-check:',
      'check:',
      'install-just:',
      'install-just-force:',
      'install-docker:',
      'install-docker-force:',
      'install-flox:',
    ]) {
      expect(makefile).toContain(target);
    }

    const checkBlock = extractBlock(makefile, /^check:/, MAKEFILE_BOUNDARY);
    expect(checkBlock).toContain('just');
    expect(checkBlock).toContain('node');
    expect(checkBlock).toContain('pnpm');
    expect(checkBlock).toContain('docker');
    expect(checkBlock).toContain('optional');

    const hookCheckBlock = extractBlock(makefile, /^hook-check:/, MAKEFILE_BOUNDARY);
    for (const tool of [
      'node',
      'pnpm',
      'just',
      'gitleaks',
      'actionlint',
      'shellcheck',
      'editorconfig-checker',
      'lefthook',
      'oxfmt',
      'oxlint',
      'depcruise',
      'cspell',
      'commitlint',
      'tsc',
    ]) {
      expect(hookCheckBlock).toContain(tool);
    }
    expect(hookCheckBlock).toContain('node_modules/.bin');

    const installJustBlock = extractBlock(makefile, /^install-just:/, MAKEFILE_BOUNDARY);
    const installJustForceBlock = extractBlock(makefile, /^install-just-force:/, MAKEFILE_BOUNDARY);
    expect(installJustBlock).toContain('.local/bin');
    expect(installJustBlock).not.toContain('~/bin');
    expect(installJustBlock).not.toContain('$(HOME)/bin');
    expect(installJustForceBlock).toContain('.local/bin');
    expect(installJustForceBlock).not.toContain('~/bin');
    expect(installJustForceBlock).not.toContain('$(HOME)/bin');
    expect(installJustForceBlock).toMatch(/--tag|rust-just/);
  });

  it('[P06-TS02] Justfile provides unified setup, workspace-wide clean/debug-info, dev/cycle, hooks-run, verify-commits, api-dev, reconciled ci, and omits D-024(1) testrepo trio', () => {
    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');

    expect(justfile).toMatch(/^setup:/m);
    expect(justfile).toMatch(/^@?dev:/m);
    expect(justfile).toMatch(/^alias cycle := dev$/m);
    expect(justfile).toMatch(/^@?select-shell:/m);
    expect(justfile).toMatch(/^@?hooks-run:/m);
    expect(justfile).toMatch(/^alias hooks := hooks-run$/m);
    expect(justfile).toMatch(/^verify-commits\b/m);
    expect(justfile).toMatch(/^@?api-dev:/m);
    expect(justfile).toMatch(/^@?api:/m);

    const setupBlock = extractBlock(justfile, /^setup:/, JUSTFILE_BOUNDARY);
    expect(setupBlock).toContain('make');
    expect(setupBlock).toContain('install-shellcheck.sh');
    expect(setupBlock).toContain('install-actionlint.sh');
    expect(setupBlock).toContain('install-editorconfig-checker.sh');
    expect(setupBlock).toContain('install-gitleaks.sh');
    expect(setupBlock).toContain('pnpm install');
    expect(setupBlock).toContain('setup-hooks');
    expect(setupBlock).toContain('projects/.gitkeep');
    expect(setupBlock).toContain('check-deps');

    const installBlock = extractBlock(justfile, /^@?install:/, JUSTFILE_BOUNDARY);
    expect(installBlock).toContain('install-gitleaks');

    const checkDepsBlock = extractBlock(justfile, /^check-deps:/, JUSTFILE_BOUNDARY);
    expect(checkDepsBlock).toContain('gitleaks');

    const cleanBlock = extractBlock(justfile, /^@?clean:/, JUSTFILE_BOUNDARY);
    expect(cleanBlock).toContain('apps/*/dist');
    expect(cleanBlock).toContain('packages/*/dist');

    const debugInfoBlock = extractBlock(justfile, /^debug-info:/, JUSTFILE_BOUNDARY);
    for (const tool of ['actionlint', 'shellcheck', 'gitleaks', 'editorconfig-checker']) {
      expect(debugInfoBlock).toContain(tool);
    }
    expect(debugInfoBlock).toContain('packages/*/package.json');
    expect(debugInfoBlock).toContain('apps/*/package.json');

    const apiBlock = extractBlock(justfile, /^@?api:/, JUSTFILE_BOUNDARY);
    expect(apiBlock).toContain('node apps/api/dist/server.js');

    const apiDevBlock = extractBlock(justfile, /^@?api-dev:/, JUSTFILE_BOUNDARY);
    expect(apiDevBlock).toContain('tsx watch src/server.ts');

    const ciBlock = extractBlock(justfile, /^@?ci:/, JUSTFILE_BOUNDARY);
    expect(ciBlock).toContain('install');
    expect(ciBlock).toContain('all');
    expect(ciBlock).toContain('docs-check');
    expect(ciBlock).toContain('build');
    expect(ciBlock).toContain('lefthook run pre-commit --all-files');

    expect(justfile).not.toMatch(/^@?(?:pr-to-testrepo|clean-pr-to-testrepo|create-test-pr)\b.*:/m);
  });
});

describe('P12-TS01: AI readiness hub and vendor rule retirement (P12)', () => {
  it('CLAUDE.md is a minimal <=10 line entrypoint importing @AGENTS.md without duplicated tables', () => {
    const claudeMd = readFileSync(join(REPO_ROOT, 'CLAUDE.md'), 'utf8').replaceAll('\r\n', '\n');
    const lines = claudeMd.replace(/\n$/, '').split('\n');
    expect(lines.length).toBeLessThanOrEqual(10);
    expect(lines).toContain('@AGENTS.md');
    expect(claudeMd).not.toContain('## Project Commands');
    expect(claudeMd).not.toContain('## Code Style');
    expect(claudeMd).not.toContain('50 chars');
  });

  it('retires .cursor/ and .windsurf/ vendor rule directories (Q10.A, Py ADR 0014)', () => {
    expect(existsSync(join(REPO_ROOT, '.cursor'))).toBe(false);
    expect(existsSync(join(REPO_ROOT, '.windsurf'))).toBe(false);
  });

  it('AGENTS.md stays <= 20,000 bytes and drops stale S3a/S3b, 50-char, and vendor-spoke claims', () => {
    const agentsMd = readFileSync(join(REPO_ROOT, 'AGENTS.md'), 'utf8');
    expect(Buffer.byteLength(agentsMd, 'utf8')).toBeLessThanOrEqual(20_000);
    expect(agentsMd).not.toContain('None yet');
    expect(agentsMd).not.toContain('S3a/S3b');
    expect(agentsMd).not.toContain('50-char');
    expect(agentsMd).not.toContain('72-char');
    expect(agentsMd).not.toContain('.cursor/rules');
    expect(agentsMd).not.toContain('.windsurf/rules');
    expect(agentsMd).not.toContain('new-ts-project');
    expect(agentsMd).not.toContain('make install-dev');

    for (const p06Token of [
      'make bootstrap',
      'make hook-check',
      'just setup',
      'just dev',
      'just cycle',
      'just select-shell',
      'just hooks-run',
      'just verify-commits',
      'just api-dev',
      'mise.toml',
      '.flox/env/manifest.toml',
      '.devcontainer/devcontainer.json',
    ]) {
      expect(agentsMd).toContain(p06Token);
    }

    const makefile = readFileSync(join(REPO_ROOT, 'Makefile'), 'utf8');
    const phonyLine = makefile.split(/\r?\n/).find((line) => line.startsWith('.PHONY:')) ?? '';
    const phonyTargets = new Set(
      phonyLine.replace('.PHONY:', '').trim().split(/\s+/).filter(Boolean)
    );
    const citedMakeTargets = [...agentsMd.matchAll(/`make\s+([a-zA-Z0-9_-]+)`/g)].map((m) => m[1]!);
    expect(citedMakeTargets.length).toBeGreaterThan(0);
    for (const target of citedMakeTargets) {
      expect(phonyTargets.has(target)).toBe(true);
    }
  });

  it('AGENTS.md documents all 4 workspace packages and accurate per-package runtime deps', () => {
    const agentsMd = readFileSync(join(REPO_ROOT, 'AGENTS.md'), 'utf8');
    for (const token of [
      'packages/core',
      'apps/cli',
      'apps/api',
      'apps/web',
      'ts-launch-blueprint-core',
      '@ts-launch-blueprint/api',
      '@ts-launch-blueprint/web',
      'ts-projects',
      'packages/core/dist',
      'apps/cli/dist',
      'apps/api/dist',
      'apps/web/dist',
      'zod',
      'commander',
      'hono',
      '@trpc/server',
      'react',
      '@tanstack/react-query',
      '@trpc/client',
    ]) {
      expect(agentsMd).toContain(token);
    }
  });

  it('AGENTS.md documents 100/200/200 commitlint, verification flow, merge guard, releases, doc link policy, and folded rules', () => {
    const agentsMd = readFileSync(join(REPO_ROOT, 'AGENTS.md'), 'utf8');
    for (const token of [
      '100',
      '200',
      'just all',
      'just coverage',
      'just pack-check',
      'just docs-check',
      // press:template-only start
      'just press-verify',
      // press:template-only end
      'just api',
      'just web',
      'required_review_thread_resolution',
      'resolveReviewThread',
      'release-please',
      '--merge',
      'publish.yml',
      'Trusted Publishing',
      'scripts/check-links.mjs',
      "[group('",
      'Introduction',
      'Purpose and Problem Solved by This Feature/Tool',
      'Getting Started',
      'Usage',
      'Configuration',
      'Testing',
      'Disabling the Feature',
      'References',
    ]) {
      expect(agentsMd).toContain(token);
    }
  });

  it('.claude/settings.json covers apps/web, api/web/coverage/docs-check announcements and preserves plugins', () => {
    const settings = JSON.parse(
      readFileSync(join(REPO_ROOT, '.claude', 'settings.json'), 'utf8')
    ) as {
      companyAnnouncements?: string[];
      enabledPlugins?: Record<string, boolean>;
      extraKnownMarketplaces?: Record<string, unknown>;
    };
    expect(Array.isArray(settings.companyAnnouncements)).toBe(true);
    const announcement = settings.companyAnnouncements?.[0] ?? '';
    expect(announcement).toContain('apps/web');
    expect(announcement).toContain('just setup');
    expect(announcement).toContain('just api');
    expect(announcement).toContain('just web');
    expect(announcement).toContain('just coverage');
    expect(announcement).toContain('just docs-check');
    expect(settings.enabledPlugins?.['typescript-lsp@claude-plugins-official']).toBe(true);
    expect(settings.enabledPlugins?.['ast-grep@ast-grep-marketplace']).toBe(true);
    expect(settings.extraKnownMarketplaces?.['ast-grep-marketplace']).toBeDefined();
  });
});

describe('P12-TS02: AI review configs, CODEOWNERS, PR template, llms.txt, and Claude workflows (P12)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');

  it('.coderabbit.yaml configures assertive non-failing review, TS/YAML path_instructions, and AGENTS/CLAUDE/docs knowledge_base', () => {
    const path = join(REPO_ROOT, '.coderabbit.yaml');
    expect(existsSync(path)).toBe(true);
    const raw = readFileSync(path, 'utf8');
    const parsed = parse(raw) as {
      knowledge_base?: { code_guidelines?: { enabled?: boolean; filePatterns?: string[] } };
      reviews?: {
        profile?: string;
        fail_commit_status?: boolean;
        commit_status?: boolean;
        auto_review?: { enabled?: boolean };
        path_instructions?: Array<{ path?: string; instructions?: string }>;
      };
    };
    expect(parsed.knowledge_base?.code_guidelines?.enabled).toBe(true);
    expect(parsed.knowledge_base?.code_guidelines?.filePatterns).toContain('AGENTS.md');
    expect(parsed.knowledge_base?.code_guidelines?.filePatterns).toContain('CLAUDE.md');
    expect(parsed.reviews?.profile).toBe('assertive');
    expect(parsed.reviews?.fail_commit_status).toBe(false);
    expect(parsed.reviews?.commit_status).toBe(true);
    expect(parsed.reviews?.auto_review?.enabled).toBe(true);
    const paths = parsed.reviews?.path_instructions?.map((entry) => entry.path ?? '') ?? [];
    expect(paths.some((p) => p.includes('ts'))).toBe(true);
    expect(paths.some((p) => p.includes('yml') || p.includes('yaml'))).toBe(true);
  });

  it('.greptile/config.json and .greptile/rules.md include TS checklist and PR-head prompt-injection guard', () => {
    const configPath = join(REPO_ROOT, '.greptile', 'config.json');
    const rulesPath = join(REPO_ROOT, '.greptile', 'rules.md');
    expect(existsSync(configPath)).toBe(true);
    expect(existsSync(rulesPath)).toBe(true);

    const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
      strictness?: number;
      statusCheck?: boolean;
      triggerOnUpdates?: boolean;
      instructions?: string;
    };
    expect(config.strictness).toBe(2);
    expect(config.statusCheck).toBe(true);
    expect(config.triggerOnUpdates).toBe(true);
    expect(config.instructions).toContain('AGENTS.md');
    expect(config.instructions).toContain('CLAUDE.md');
    expect(config.instructions).toContain('.greptile/');
    expect(config.instructions).toMatch(/merged into the base branch/i);

    const rules = readFileSync(rulesPath, 'utf8');
    expect(rules).toContain('AGENTS.md');
    expect(rules).toContain('CLAUDE.md');
    expect(rules).toContain('oxlint');
    expect(rules).toContain('oxfmt');
    expect(rules).toContain('typecheck');
    expect(rules).toMatch(/SHA-pinned/i);
  });

  it('.github/CODEOWNERS protects workflows, audit-triage, CODEOWNERS, and AI configs', () => {
    const codeownersPath = join(REPO_ROOT, '.github', 'CODEOWNERS');
    expect(existsSync(codeownersPath)).toBe(true);
    const content = readFileSync(codeownersPath, 'utf8');
    for (const protectedPath of [
      '/.github/workflows/',
      '/.github/scripts/muse_audit_triage.py',
      '/.github/muse-audit-triage/',
      '/.github/CODEOWNERS',
      '/AGENTS.md',
      '/CLAUDE.md',
      '/.coderabbit.yaml',
      '/.greptile/',
    ]) {
      expect(content).toContain(protectedPath);
    }
  });

  it('.github/pull_request_template.md removes stray --> and includes ## Review Trigger', () => {
    const tpl = readFileSync(join(REPO_ROOT, '.github', 'pull_request_template.md'), 'utf8');
    expect(tpl).not.toContain('```\n\n-->');
    const openCount = (tpl.match(/<!--/g) ?? []).length;
    const closeCount = (tpl.match(/-->/g) ?? []).length;
    expect(openCount).toBe(closeCount);
    expect(tpl).toContain('## Review Trigger');
    expect(tpl).toContain('@coderabbitai review');
    expect(tpl).toContain('@greptile-apps review');
    expect(tpl).toContain('@cubic-dev-ai review');
  });

  it('llms.txt indexes all 4 workspace packages and every repo link target exists on disk', () => {
    const llmsPath = join(REPO_ROOT, 'llms.txt');
    expect(existsSync(llmsPath)).toBe(true);
    const llms = readFileSync(llmsPath, 'utf8');
    for (const pkg of ['packages/core', 'apps/cli', 'apps/api', 'apps/web']) {
      expect(llms).toContain(pkg);
    }

    const linkRe = /\]\(([^)]+)\)/g;
    const targets = [...llms.matchAll(linkRe)].map((m) => m[1]!);
    expect(targets.length).toBeGreaterThanOrEqual(8);

    const repoRelPaths = targets.map((target) => {
      const ghMatch = target.match(/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/main\/(.+)$/);
      return ghMatch ? ghMatch[1]! : target;
    });
    expect(repoRelPaths.every((rel) => !rel.startsWith('http'))).toBe(true);
    expect(
      repoRelPaths.every((rel) => !rel.startsWith('docs/port/') && !rel.startsWith('projects/'))
    ).toBe(true);
    const missing = repoRelPaths.filter((rel) => !existsSync(join(REPO_ROOT, rel)));
    expect(missing).toEqual([]);
  });

  it('claude-code-review.yml passes SPDX, permissions, concurrency, pinning, fork/bot guards, and step gating', () => {
    const wfPath = join(WORKFLOW_DIR, 'claude-code-review.yml');
    expect(existsSync(wfPath)).toBe(true);
    const raw = readFileSync(wfPath, 'utf8');
    expect(raw.split(/\r?\n/)[0]).toBe('# SPDX-License-Identifier: MIT');

    const wf = parse(raw) as {
      permissions?: Record<string, unknown>;
      concurrency?: { group?: string; 'cancel-in-progress'?: unknown };
      jobs: {
        'claude-review': {
          if?: string;
          permissions?: Record<string, string>;
          'continue-on-error'?: boolean;
          steps: Array<{
            id?: string;
            if?: string;
            uses?: string;
            with?: Record<string, unknown>;
            env?: Record<string, string>;
            'continue-on-error'?: boolean;
          }>;
        };
      };
    };

    expect(wf.permissions).toEqual({});
    expect(wf.concurrency?.group).toContain('github.event.pull_request.number || github.sha');
    expect(wf.concurrency?.['cancel-in-progress']).toBe(
      "${{ github.event_name == 'pull_request' }}"
    );

    const job = wf.jobs['claude-review'];
    expect(job).toBeDefined();
    expect(job.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(job.if).toContain("github.event.pull_request.user.type != 'Bot'");
    expect(job.if).toContain("github.event.sender.type != 'Bot'");
    expect(job.if).not.toContain('vars.CLAUDE_REVIEW_ENABLED');
    expect(job.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'read',
      issues: 'read',
      'id-token': 'write',
    });
    expect(job['continue-on-error']).toBeUndefined();

    const [configuration, checkout, review] = job.steps;
    expect(configuration?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      '${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}'
    );
    const cond = `steps.${configuration!.id}.outputs.configured == 'true'`;
    expect(checkout?.if).toBe(cond);
    expect(checkout?.uses).toBe('actions/checkout@v7');
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    expect(review?.if).toBe(cond);
    expect(review?.['continue-on-error']).toBeUndefined();
    expect(raw).toMatch(/anthropics\/claude-code-action@[0-9a-f]{40}\s+#\s*v1\b/);
  });

  it.skipIf(process.platform === 'win32')(
    'claude-code-review.yml configuration step skips cleanly when CLAUDE_CODE_OAUTH_TOKEN is empty',
    () => {
      const wf = parse(readFileSync(join(WORKFLOW_DIR, 'claude-code-review.yml'), 'utf8')) as {
        jobs: { 'claude-review': { steps: Array<{ run?: string }> } };
      };
      const runScript = wf.jobs['claude-review'].steps[0]?.run ?? '';
      const dir = mkdtempSync(join(tmpdir(), 'claude-review-empty-'));
      try {
        const output = join(dir, 'output');
        const summary = join(dir, 'summary');
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const res = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', runScript],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              CLAUDE_CODE_OAUTH_TOKEN: '',
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: summary,
            },
          }
        );
        expect(res.status).toBe(0);
        expect(readFileSync(output, 'utf8')).toBe('configured=false\n');
        expect(res.stdout).toBe('Claude review is not configured; skipping.\n');
        expect(readFileSync(summary, 'utf8')).toBe('Claude review is not configured; skipping.\n');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it.skipIf(process.platform === 'win32')(
    'claude-code-review.yml configuration step skips cleanly when CLAUDE_CODE_OAUTH_TOKEN is whitespace-only',
    () => {
      const wf = parse(readFileSync(join(WORKFLOW_DIR, 'claude-code-review.yml'), 'utf8')) as {
        jobs: { 'claude-review': { steps: Array<{ run?: string }> } };
      };
      const runScript = wf.jobs['claude-review'].steps[0]?.run ?? '';
      const dir = mkdtempSync(join(tmpdir(), 'claude-review-ws-'));
      try {
        const output = join(dir, 'output');
        const summary = join(dir, 'summary');
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const res = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', runScript],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              CLAUDE_CODE_OAUTH_TOKEN: '   \t\n  ',
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: summary,
            },
          }
        );
        expect(res.status).toBe(0);
        expect(readFileSync(output, 'utf8')).toBe('configured=false\n');
        expect(res.stdout).toBe('Claude review is not configured; skipping.\n');
        expect(readFileSync(summary, 'utf8')).toBe('Claude review is not configured; skipping.\n');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it.skipIf(process.platform === 'win32')(
    'claude-code-review.yml configuration step sets configured=true without leaking synthetic token',
    () => {
      const wf = parse(readFileSync(join(WORKFLOW_DIR, 'claude-code-review.yml'), 'utf8')) as {
        jobs: { 'claude-review': { steps: Array<{ run?: string }> } };
      };
      const runScript = wf.jobs['claude-review'].steps[0]?.run ?? '';
      const token = 'synthetic-credential-$special"value';
      const dir = mkdtempSync(join(tmpdir(), 'claude-review-token-'));
      try {
        const output = join(dir, 'output');
        const summary = join(dir, 'summary');
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const res = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', runScript],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              CLAUDE_CODE_OAUTH_TOKEN: token,
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: summary,
            },
          }
        );
        expect(res.status).toBe(0);
        const outputText = readFileSync(output, 'utf8');
        expect(outputText).toBe('configured=true\n');
        expect(res.stdout + res.stderr + outputText).not.toContain(token);
        expect(readFileSync(summary, 'utf8')).toBe('');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it('claude.yml passes SPDX, permissions, triggers, pinning, fork/bot guards, and step gating', () => {
    const wfPath = join(WORKFLOW_DIR, 'claude.yml');
    expect(existsSync(wfPath)).toBe(true);
    const raw = readFileSync(wfPath, 'utf8');
    expect(raw.split(/\r?\n/)[0]).toBe('# SPDX-License-Identifier: MIT');

    const wf = parse(raw) as {
      on?: Record<string, unknown>;
      permissions?: Record<string, unknown>;
      jobs: {
        claude: {
          if?: string;
          permissions?: Record<string, string>;
          'continue-on-error'?: boolean;
          steps: Array<{
            id?: string;
            if?: string;
            uses?: string;
            with?: Record<string, unknown>;
            env?: Record<string, string>;
            'continue-on-error'?: boolean;
          }>;
        };
      };
    };

    expect(wf.permissions).toEqual({});
    expect(wf.on).toHaveProperty('issue_comment');
    expect(wf.on).toHaveProperty('pull_request_review_comment');
    expect(wf.on).toHaveProperty('issues');
    expect(wf.on).toHaveProperty('pull_request_review');

    const job = wf.jobs.claude;
    expect(job).toBeDefined();
    expect(job.if).toContain('@claude');
    expect(job.if).toContain("github.event.sender.type != 'Bot'");
    expect(job.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    expect(job['continue-on-error']).toBeUndefined();

    const [configuration, checkout, claude] = job.steps;
    expect(configuration?.env?.CLAUDE_CODE_OAUTH_TOKEN).toBe(
      '${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}'
    );
    const cond = `steps.${configuration!.id}.outputs.configured == 'true'`;
    expect(checkout?.if).toBe(cond);
    expect(checkout?.uses).toBe('actions/checkout@v7');
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    expect(claude?.if).toBe(cond);
    expect(claude?.['continue-on-error']).toBeUndefined();
    expect(raw).toMatch(/anthropics\/claude-code-action@[0-9a-f]{40}\s+#\s*v1\b/);
  });

  it.skipIf(process.platform === 'win32')(
    'claude.yml configuration step skips cleanly when CLAUDE_CODE_OAUTH_TOKEN is empty',
    () => {
      const wf = parse(readFileSync(join(WORKFLOW_DIR, 'claude.yml'), 'utf8')) as {
        jobs: { claude: { steps: Array<{ run?: string }> } };
      };
      const runScript = wf.jobs.claude.steps[0]?.run ?? '';
      const dir = mkdtempSync(join(tmpdir(), 'claude-empty-'));
      try {
        const output = join(dir, 'output');
        const summary = join(dir, 'summary');
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const res = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', runScript],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              CLAUDE_CODE_OAUTH_TOKEN: '',
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: summary,
            },
          }
        );
        expect(res.status).toBe(0);
        expect(readFileSync(output, 'utf8')).toBe('configured=false\n');
        expect(res.stdout).toBe('Claude is not configured; skipping.\n');
        expect(readFileSync(summary, 'utf8')).toBe('Claude is not configured; skipping.\n');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it.skipIf(process.platform === 'win32')(
    'claude.yml configuration step skips cleanly when CLAUDE_CODE_OAUTH_TOKEN is whitespace-only',
    () => {
      const wf = parse(readFileSync(join(WORKFLOW_DIR, 'claude.yml'), 'utf8')) as {
        jobs: { claude: { steps: Array<{ run?: string }> } };
      };
      const runScript = wf.jobs.claude.steps[0]?.run ?? '';
      const dir = mkdtempSync(join(tmpdir(), 'claude-ws-'));
      try {
        const output = join(dir, 'output');
        const summary = join(dir, 'summary');
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const res = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', runScript],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              CLAUDE_CODE_OAUTH_TOKEN: '   \t\n  ',
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: summary,
            },
          }
        );
        expect(res.status).toBe(0);
        expect(readFileSync(output, 'utf8')).toBe('configured=false\n');
        expect(res.stdout).toBe('Claude is not configured; skipping.\n');
        expect(readFileSync(summary, 'utf8')).toBe('Claude is not configured; skipping.\n');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it.skipIf(process.platform === 'win32')(
    'claude.yml configuration step sets configured=true without leaking synthetic token',
    () => {
      const wf = parse(readFileSync(join(WORKFLOW_DIR, 'claude.yml'), 'utf8')) as {
        jobs: { claude: { steps: Array<{ run?: string }> } };
      };
      const runScript = wf.jobs.claude.steps[0]?.run ?? '';
      const token = 'synthetic-credential-$special"value';
      const dir = mkdtempSync(join(tmpdir(), 'claude-token-'));
      try {
        const output = join(dir, 'output');
        const summary = join(dir, 'summary');
        writeFileSync(output, '');
        writeFileSync(summary, '');
        const res = spawnSync(
          'bash',
          ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-c', runScript],
          {
            cwd: dir,
            encoding: 'utf8',
            env: {
              ...process.env,
              CLAUDE_CODE_OAUTH_TOKEN: token,
              GITHUB_OUTPUT: output,
              GITHUB_STEP_SUMMARY: summary,
            },
          }
        );
        expect(res.status).toBe(0);
        const outputText = readFileSync(output, 'utf8');
        expect(outputText).toBe('configured=true\n');
        expect(res.stdout + res.stderr + outputText).not.toContain(token);
        expect(readFileSync(summary, 'utf8')).toBe('');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );
});

const isFinitePositive = (value: unknown): boolean =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

describe('Testing resilience and web browser E2E contract (P08)', () => {
  it('vitest.config.ts enables sequence.shuffle and finite positive timeouts across root and all 5 projects', async () => {
    const rootTest = (vitestConfig as ViteUserConfig).test as
      | {
          sequence?: { shuffle?: boolean };
          testTimeout?: unknown;
          hookTimeout?: unknown;
          projects?: Array<
            string | { test?: { name?: string; testTimeout?: unknown; hookTimeout?: unknown } }
          >;
        }
      | undefined;

    expect(rootTest?.sequence?.shuffle).toBe(true);
    expect(isFinitePositive(rootTest?.testTimeout)).toBe(true);
    expect(isFinitePositive(rootTest?.hookTimeout)).toBe(true);

    const triggers = (vitestConfig as ViteUserConfig).test?.forceRerunTriggers ?? [];
    for (const requiredTrigger of [
      '**/package.json/**',
      '**/tsconfig*.json',
      '**/pnpm-lock.yaml',
      '**/pnpm-workspace.yaml',
      '**/Justfile',
      '**/lefthook.yml',
      '**/press/**',
      '**/.github/**',
      '**/scripts/**',
    ]) {
      expect(triggers).toContain(requiredTrigger);
    }

    const repoProject = rootTest?.projects?.find(
      (
        project
      ): project is { test?: { name?: string; testTimeout?: unknown; hookTimeout?: unknown } } =>
        typeof project === 'object' && project !== null && project.test?.name === 'repo'
    );
    expect(repoProject).toBeDefined();
    expect(isFinitePositive(repoProject?.test?.testTimeout)).toBe(true);
    expect(isFinitePositive(repoProject?.test?.hookTimeout)).toBe(true);

    const subProjectConfigs = [
      'packages/core/vitest.config.ts',
      'apps/cli/vitest.config.ts',
      'apps/api/vitest.config.ts',
      'apps/web/vitest.config.ts',
    ];
    for (const relPath of subProjectConfigs) {
      const fullPath = join(REPO_ROOT, relPath);
      expect(existsSync(fullPath), `${relPath} must exist`).toBe(true);
      const mod = (await import(pathToFileURL(fullPath).href)) as {
        default?: { test?: { testTimeout?: unknown; hookTimeout?: unknown } };
      };
      expect(
        isFinitePositive(mod.default?.test?.testTimeout),
        `${relPath} must set a finite positive testTimeout`
      ).toBe(true);
      expect(
        isFinitePositive(mod.default?.test?.hookTimeout),
        `${relPath} must set a finite positive hookTimeout`
      ).toBe(true);
    }
  });

  it('ci.yml wires Chromium-only, apps/web-guarded web-e2e job into ci-ok', () => {
    const ci = parse(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')) as {
      jobs: Record<
        string,
        {
          needs?: string | string[];
          if?: string;
          permissions?: Record<string, unknown>;
          'runs-on'?: string;
          steps?: Array<{ id?: string; if?: string; run?: string; uses?: string }>;
        }
      >;
    };

    const webE2e = ci.jobs['web-e2e'];
    expect(webE2e).toBeDefined();
    expect(webE2e?.['runs-on']).toContain('RUNNER_UBUNTU');
    expect(webE2e?.needs).toBe('changes');
    expect(webE2e?.if).toBe("needs.changes.outputs.web == 'true'");
    expect(webE2e?.permissions).toEqual({ contents: 'read' });

    const steps = webE2e?.steps ?? [];
    const hasWebCheck = steps.some(
      (step) => typeof step.run === 'string' && step.run.includes('apps/web/package.json')
    );
    expect(hasWebCheck).toBe(true);

    const runsText = steps.map((step) => step.run ?? '').join('\n');
    expect(runsText).toContain('playwright install');
    expect(runsText).toContain('chromium');
    expect(runsText).not.toMatch(/playwright install[^\n]*\b(firefox|webkit)\b/);
    expect(runsText).toContain('just test-web-e2e');

    expect(ci.jobs['ci-ok']?.needs).toContain('web-e2e');
  });
});

describe('fork guard & bootstrap acceptance workflow (P07)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');
  const BOOTSTRAP_ACCEPTANCE_PATH = join(WORKFLOW_DIR, 'bootstrap-acceptance.yml');

  it('[P07-TS01] .gitignore ignores .blueprint-contributor and Justfile wires _blueprint_notice + _guard on artifact recipes only', () => {
    const gitignore = readFileSync(join(REPO_ROOT, '.gitignore'), 'utf8').replaceAll('\r\n', '\n');
    expect(gitignore).toMatch(/^\.blueprint-contributor$/m);

    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8').replaceAll('\r\n', '\n');
    expect(justfile).toContain("_blueprint_notice := shell('bash scripts/guard.sh warn')");
    expect(justfile).toMatch(/^\[private\]\n@_guard:\n\s+bash scripts\/guard\.sh block$/m);

    expect(justfile).toMatch(/^@build:\s+_guard$/m);
    expect(justfile).toMatch(/^@docker-build:\s+_guard$/m);
    expect(justfile).toMatch(/^pack-check:\s+_guard$/m);

    for (const unblocked of [
      'setup',
      'install',
      'all',
      'test',
      'test-changed',
      'lint',
      'typecheck',
      'check-deps',
      'debug-info',
      // press:template-only start
      'press-verify',
      // press:template-only end
      'clean',
    ]) {
      const headerMatch = justfile.match(new RegExp(`^@?${unblocked}[^:\\n]*:(.*)$`, 'm'));
      expect(headerMatch?.[0], `missing Justfile recipe ${unblocked}`).toBeTruthy();
      expect(headerMatch?.[1] ?? '', `${unblocked} must not depend on _guard`).not.toContain(
        '_guard'
      );
    }
  });

  // bootstrap-acceptance.yml is [[remove]]d in pressed child repositories.
  it.skipIf(existsSync(join(REPO_ROOT, 'press', 'press-receipt.toml')))(
    '[P07-TS02] bootstrap-acceptance.yml exists and satisfies CI hygiene, schedule/PR triggers, and live press run',
    () => {
      expect(existsSync(BOOTSTRAP_ACCEPTANCE_PATH)).toBe(true);
      const raw = readFileSync(BOOTSTRAP_ACCEPTANCE_PATH, 'utf8');
      expect(raw.split(/\r?\n/)[0]).toBe('# SPDX-License-Identifier: MIT');

      const parsed = parse(raw) as {
        permissions?: Record<string, unknown>;
        concurrency?: { group?: string; 'cancel-in-progress'?: string };
        on?: {
          schedule?: Array<{ cron?: string }>;
          workflow_dispatch?: unknown;
          pull_request?: { branches?: string[]; paths?: string[] };
        };
        jobs?: Record<
          string,
          {
            if?: string;
            'runs-on'?: string;
            permissions?: Record<string, unknown>;
            steps?: Array<{ uses?: string; run?: string }>;
          }
        >;
      };

      expect(parsed.permissions).toEqual({});
      expect(parsed.concurrency?.['cancel-in-progress']).toContain(
        "github.event_name == 'pull_request'"
      );
      expect(parsed.on?.schedule?.length).toBeGreaterThan(0);
      expect(Object.prototype.hasOwnProperty.call(parsed.on ?? {}, 'workflow_dispatch')).toBe(true);
      expect(parsed.on?.pull_request?.branches).toEqual(['main']);

      const job = parsed.jobs?.['press'];
      expect(job).toBeDefined();
      expect(job?.permissions).toEqual({ contents: 'read' });

      expect(raw).toMatch(/pnpm\/action-setup@[0-9a-f]{40}\s*#\s*v\d/);
      expect(raw).toMatch(/extractions\/setup-just@[0-9a-f]{40}\s*#\s*v\d/);
      expect(raw).toMatch(/astral-sh\/setup-uv@[0-9a-f]{40}\s*#\s*v\d/);

      const runs = (job?.steps ?? []).map((s) => s.run ?? '').join('\n');
      expect(runs).toContain('just setup');
      expect(runs).toContain(
        'PRESS_ACCEPTANCE=1 pnpm exec vitest run tests/press-acceptance.test.ts'
      );
    }
  );
});

describe('P10 API contract snapshot gate (consolidated into ci.yml:static)', () => {
  const WORKFLOW_DIR = join(REPO_ROOT, '.github', 'workflows');

  it('ci.yml static job runs semantic breaking-change checks on PRs touching the contract snapshot without git fetch', () => {
    const raw = readFileSync(join(WORKFLOW_DIR, 'ci.yml'), 'utf8');
    const parsed = parse(raw) as {
      permissions?: Record<string, unknown>;
      concurrency?: { group?: string; 'cancel-in-progress'?: string };
      jobs?: Record<
        string,
        {
          'runs-on'?: string;
          permissions?: Record<string, string>;
          steps?: Array<{ id?: string; if?: string; run?: string; uses?: string }>;
        }
      >;
    };

    expect(parsed.permissions).toEqual({});
    expect(parsed.concurrency?.['cancel-in-progress']).toContain(
      "github.event_name == 'pull_request'"
    );
    const job = parsed.jobs?.static;
    expect(job).toBeDefined();
    expect(job?.['runs-on']).toContain('RUNNER_UBUNTU');
    expect(job?.permissions).toEqual({ contents: 'read' });
    const contractStep = job?.steps?.find((s) => s.id === 'contract');
    expect(contractStep).toBeDefined();
    expect(contractStep?.if).toContain("github.event_name == 'pull_request'");
    expect(contractStep?.run).toContain('just api-contract');
    expect(contractStep?.run).not.toContain('git fetch');

    const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');
    const apiContractBlock = extractBlock(justfile, /^api-contract\b/, JUSTFILE_BOUNDARY);
    expect(apiContractBlock).toContain('docs/api/contract.snapshot.json');
    expect(apiContractBlock).toContain('scripts/check-contract-breaking.mjs');
    expect(apiContractBlock).toContain('"schemaVersion":1');
    expect(apiContractBlock).not.toContain('git fetch');
  });
});

describe('P13 M5 setup/release docs, ADRs, and design-decisions contract', () => {
  it('ships retained setup, post-init, release, ADR, and design-decisions docs and retires maintainers-release.md', () => {
    for (const relPath of [
      'docs/PROJECT_SETUP.md',
      'docs/POST_INIT.md',
      'docs/RELEASE.md',
      'docs/adr/README.md',
      'docs/adr/template.md',
      'docs/about/design-decisions.md',
    ]) {
      expect(existsSync(join(REPO_ROOT, relPath)), `missing ${relPath}`).toBe(true);
    }

    const retiredName = 'maintainers-release.md';
    expect(existsSync(join(REPO_ROOT, 'docs', retiredName))).toBe(false);

    const tracked = execFileSync(
      'git',
      [
        'ls-files',
        '-z',
        'README.md',
        'AGENTS.md',
        'llms.txt',
        'docs',
        '.claude',
        'press',
        '.github',
        'scripts',
      ],
      { cwd: REPO_ROOT, encoding: 'utf8' }
    )
      .split('\0')
      .filter(
        (rel) => Boolean(rel) && !rel.startsWith('docs/port/') && existsSync(join(REPO_ROOT, rel))
      );

    const staleRefs = tracked.filter((rel) =>
      readFileSync(join(REPO_ROOT, rel), 'utf8').includes(retiredName)
    );
    expect(staleRefs).toEqual([]);
  });

  it('retained docs and ADRs never link to template-only docs/port/ or projects/', () => {
    const adrFiles = readdirSync(join(REPO_ROOT, 'docs', 'adr'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `docs/adr/${name}`);

    const retainedDocs = [
      'docs/PROJECT_SETUP.md',
      'docs/POST_INIT.md',
      'docs/RELEASE.md',
      'docs/about/design-decisions.md',
      'docs/about/index.md',
      'docs/about/architecture.md',
      ...adrFiles,
    ];

    const badLinks: string[] = [];
    for (const relPath of retainedDocs) {
      const content = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      for (const match of content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
        const target = match[1]?.trim() ?? '';
        if (
          target.startsWith('http://') ||
          target.startsWith('https://') ||
          target.startsWith('#')
        ) {
          continue;
        }
        if (
          target.includes('docs/port') ||
          target.includes('../port/') ||
          target.includes('/projects/') ||
          target.startsWith('projects/')
        ) {
          badLinks.push(`${relPath} -> ${target}`);
        }
      }
    }
    expect(badLinks).toEqual([]);
  });
});

describe('P13 M6 security, community docs, actionlint, logos & badges contract', () => {
  it('ships aligned Code Scanning Setup and Reporting sections in .github/SECURITY.md', () => {
    const security = readFileSync(join(REPO_ROOT, '.github', 'SECURITY.md'), 'utf8');
    expect(security).toContain('Reporting a Vulnerability');
    expect(security).toContain('Code Scanning Setup');
    expect(security).toContain('not-configured');
  });

  it('repairs .github/CONTRIBUTING.md setup, workflow, releases, commitlint types/limits, and ShellCheck footer', () => {
    const contributing = readFileSync(join(REPO_ROOT, '.github', 'CONTRIBUTING.md'), 'utf8');
    expect(contributing).not.toMatch(
      /Each commit message should be structured as follows:\s+## Getting Help/
    );
    expect(contributing).toContain('## Setup');
    expect(contributing).toContain('## Daily workflow');
    expect(contributing).toContain('## Releases');
    expect(contributing).toContain('### Commit Message Format');
    expect(contributing).toContain('make bootstrap');
    expect(contributing).toContain('just setup');
    expect(contributing).toContain('just all');
    expect(contributing).toContain('just check-shell');
    expect(contributing).toContain('docs/RELEASE.md');
    expect(contributing).toContain('100');
    expect(contributing).toContain('200');

    const commitTypes = commitlintConfig.rules['type-enum'][2] as string[];
    const missingTypes = commitTypes.filter((t) => !contributing.includes(`\`${t}\``));
    expect(missingTypes).toEqual([]);
  });

  it('includes alternatives in 01-feature-request.yml and pre-filing-verification + pnpm in 03-bug-report.yml', () => {
    const featureForm = parse(
      readFileSync(join(REPO_ROOT, '.github', 'ISSUE_TEMPLATE', '01-feature-request.yml'), 'utf8')
    ) as { body?: Array<{ id?: string; type?: string }> };
    const alternativesField = (featureForm.body ?? []).find((item) => item.id === 'alternatives');
    expect(alternativesField).toBeDefined();
    expect(alternativesField?.type).toBe('textarea');

    const bugRaw = readFileSync(
      join(REPO_ROOT, '.github', 'ISSUE_TEMPLATE', '03-bug-report.yml'),
      'utf8'
    );
    const bugForm = parse(bugRaw) as { body?: Array<{ id?: string; type?: string }> };
    const preFilingField = (bugForm.body ?? []).find(
      (item) => item.id === 'pre-filing-verification'
    );
    expect(preFilingField).toBeDefined();
    expect(preFilingField?.type).toBe('checkboxes');
    expect(bugRaw).toContain('pnpm:');
  });

  it('refreshes .github/pull_request_template.md and removes dead publish.yml ignore from .github/actionlint.yaml', () => {
    const prTpl = readFileSync(join(REPO_ROOT, '.github', 'pull_request_template.md'), 'utf8');
    expect(prTpl).not.toContain('docs/tasks/using_ci_cd.md');
    expect(prTpl).toContain('docs/tasks/using-ci-cd.md');
    expect(prTpl).toContain('just all');
    expect(prTpl).toContain('just coverage');

    const actionlint = parse(
      readFileSync(join(REPO_ROOT, '.github', 'actionlint.yaml'), 'utf8')
    ) as {
      paths?: Record<string, unknown>;
      'config-variables'?: string[];
    };
    expect(actionlint.paths?.['.github/workflows/publish.yml']).toBeUndefined();
    expect(actionlint.paths?.['.github/workflows/release-please.yml']).toBeDefined();
    expect(actionlint['config-variables']).toEqual(
      expect.arrayContaining(['MUSE_CI_ENABLED', 'RUNNER_UBUNTU', 'RUNNER_MACOS', 'RUNNER_WINDOWS'])
    );
  });

  it('removes PLACEHOLDER.md references and refreshes drifted CI, versioning, and structure docs', () => {
    const aboutIndex = readFileSync(join(REPO_ROOT, 'docs', 'about', 'index.md'), 'utf8');
    const docsGuide = readFileSync(join(REPO_ROOT, 'docs', 'docs.md'), 'utf8');
    expect(aboutIndex).not.toContain('PLACEHOLDER.md');
    expect(docsGuide).not.toContain('PLACEHOLDER.md');
    expect(docsGuide).not.toContain('without a project logo');

    const ghActions = readFileSync(join(REPO_ROOT, 'docs', 'tools', 'github-actions.md'), 'utf8');
    const usingCiCd = readFileSync(join(REPO_ROOT, 'docs', 'tasks', 'using-ci-cd.md'), 'utf8');
    expect(ghActions).not.toContain('commented-out `pnpm audit`');
    expect(ghActions).not.toContain('# v5.0.0');
    expect(ghActions).toContain('ci-ok');
    expect(ghActions).toContain('merge_group');
    expect(ghActions).toContain('dep-audit.yml');

    expect(usingCiCd).not.toContain('Commented-but-documented');
    expect(usingCiCd).not.toContain('actions/setup-node@v6');
    expect(usingCiCd).toContain('ci-ok');
    expect(usingCiCd).toContain('merge_group');
    expect(usingCiCd).toContain('just coverage');
    expect(usingCiCd).toContain('just pack-check');

    const workflowRow = (filename: string): string => {
      const row = usingCiCd.split('\n').find((line) => line.includes(`\`${filename}\``));
      expect(row, `missing row for ${filename} in docs/tasks/using-ci-cd.md`).toBeDefined();
      return row!;
    };
    const workflowOn = (filename: string): Record<string, unknown> => {
      const parsed = parse(
        readFileSync(join(REPO_ROOT, '.github', 'workflows', filename), 'utf8')
      ) as { on?: Record<string, unknown> };
      return parsed.on ?? {};
    };
    expect(Object.hasOwn(workflowOn('codeql.yml'), 'merge_group')).toBe(true);
    expect(Object.hasOwn(workflowOn('codeql.yml'), 'public')).toBe(true);
    expect(workflowRow('codeql.yml')).toContain('merge_group');
    expect(workflowRow('codeql.yml')).toContain('public');
    expect(Object.hasOwn(workflowOn('ci.yml'), 'push')).toBe(true);
    expect(Object.hasOwn(workflowOn('ci.yml'), 'merge_group')).toBe(true);
    expect(workflowRow('ci.yml')).toContain('main');
    expect(workflowRow('ci.yml')).toContain('merge_group');
    expect(Object.hasOwn(workflowOn('publish-container.yml'), 'release')).toBe(true);
    expect(Object.hasOwn(workflowOn('publish-container.yml'), 'pull_request')).toBe(false);
    expect(workflowRow('publish-container.yml')).toContain('release');

    const versioning = readFileSync(join(REPO_ROOT, 'docs', 'reference', 'versioning.md'), 'utf8');
    expect(versioning).not.toContain('Uses the built-in `GITHUB_TOKEN` by default');
    expect(versioning).toContain('RELEASE_PLEASE_CLIENT_ID');

    const structure = readFileSync(
      join(REPO_ROOT, 'docs', 'reference', 'project-structure.md'),
      'utf8'
    );
    expect(structure).not.toContain('implements the default `projects` command');
    expect(structure).toContain('.oss-scanner/');
    expect(structure).toContain('projects.list');
    expect(structure).toContain('projects.get');

    const removedWorkflows = [
      'bootstrap-acceptance.yml',
      'template-receipt-guard.yml',
      'update-contributors.yml',
    ];
    // press:template-only start
    const rulesToml = readFileSync(join(REPO_ROOT, 'press', 'press-rules.toml'), 'utf8');
    const removeRules = rulesToml
      .split(/^\[\[remove\]\]/m)
      .slice(1)
      .map((block) => block.split(/^\[/m)[0] ?? block)
      .map((block) => block.match(/^\s*file\s*=\s*"\.github\/workflows\/([^"]+)"/m)?.[1])
      .filter((name): name is string => name !== undefined);
    expect(removeRules).toHaveLength(3);
    expect(new Set(removeRules)).toEqual(new Set(removedWorkflows));
    // press:template-only end

    const optionalOrgWorkflows = ['audit-triage.yml', 'claude.yml', 'claude-code-review.yml'];
    const blueprintOnlyLines = usingCiCd
      .split('\n')
      .filter((line) => /blueprint-only|removed on `press rebrand`/i.test(line));
    expect(blueprintOnlyLines.length).toBeGreaterThanOrEqual(2);
    for (const line of blueprintOnlyLines) {
      for (const wf of removedWorkflows) {
        expect(line).toContain(`\`${wf}\``);
      }
      for (const wf of optionalOrgWorkflows) {
        expect(line).not.toContain(wf);
      }
    }

    const optionalLine = usingCiCd
      .split('\n')
      .find((line) => line.includes('Optional / env-or-secret-gated org workflows'));
    expect(optionalLine).toBeDefined();
    expect(optionalLine).toContain('shipped in stamped child repositories');
    for (const wf of optionalOrgWorkflows) {
      expect(optionalLine).toContain(`\`${wf}\``);
    }

    const ghActionsBlueprintClause = ghActions.match(
      /blueprint-only maintenance workflows removed on `press rebrand` \([^)]*\)/
    )?.[0];
    expect(ghActionsBlueprintClause).toBeDefined();
    for (const wf of removedWorkflows) {
      expect(ghActionsBlueprintClause).toContain(`\`${wf}\``);
    }
    for (const wf of optionalOrgWorkflows) {
      expect(ghActionsBlueprintClause).not.toContain(wf);
    }

    const ghActionsOptionalClause = ghActions.match(
      /optional env\/secret-gated org workflows shipped in child repos \([^)]*\)/
    )?.[0];
    expect(ghActionsOptionalClause).toBeDefined();
    for (const wf of optionalOrgWorkflows) {
      expect(ghActionsOptionalClause).toContain(`\`${wf}\``);
    }
  });

  describe.skipIf(existsSync(join(REPO_ROOT, 'press', 'press-receipt.toml')))(
    'blueprint-only M6 security, .oss-scanner/, tutorial, logo PNGs, and README badges',
    () => {
      it('upgrades .github/SECURITY.md for TS 0.x scope, SLA, controls, and CodeQL default setup', () => {
        const security = readFileSync(join(REPO_ROOT, '.github', 'SECURITY.md'), 'utf8');
        expect(security).toContain('## Supported Versions');
        expect(security).toContain('0.x');
        expect(security).toContain('## Scope');
        expect(security).toContain('## What to Expect');
        expect(security).toContain('## Security Controls');
        expect(security).toContain('dep-audit.yml');
        expect(security).toContain('secret-scan.yml');
        expect(security).toContain('gitleaks');
        expect(security).toContain('steve.morin@gmail.com');
        expect(security).not.toContain('commented; uncomment to enable');
      });

      it('ships .oss-scanner/Dockerfile and .oss-scanner/threat_model.md grounded in real TS paths', () => {
        const dockerfilePath = join(REPO_ROOT, '.oss-scanner', 'Dockerfile');
        const threatModelPath = join(REPO_ROOT, '.oss-scanner', 'threat_model.md');
        expect(existsSync(dockerfilePath)).toBe(true);
        expect(existsSync(threatModelPath)).toBe(true);

        const dockerfile = readFileSync(dockerfilePath, 'utf8');
        expect(dockerfile).toContain('node:24-slim@sha256:');
        expect(dockerfile).toContain('pnpm@10.34.3');
        expect(dockerfile).toContain('pnpm install --frozen-lockfile --ignore-scripts');

        const threatModel = readFileSync(threatModelPath, 'utf8');
        expect(threatModel).toContain('apps/api/src/');
        expect(threatModel).toContain('apps/cli/src/');
        expect(threatModel).toContain('packages/core/src/');
        expect(threatModel).toContain('.github/workflows/');
      });

      it('refreshes docs/tutorials/full-project-setup.md command table and POST_INIT pointer', () => {
        const tutorial = readFileSync(
          join(REPO_ROOT, 'docs', 'tutorials', 'full-project-setup.md'),
          'utf8'
        );
        expect(tutorial).toContain('just check-boundaries');
        expect(tutorial).toContain('just pack-check');
        expect(tutorial).toContain('just release-status');
        expect(tutorial).toContain('docs/POST_INIT.md');
      });

      it('replaces PLACEHOLDER.md with valid <1 MiB TS logo PNGs (100x100, 150x150, 1024x1024)', () => {
        expect(existsSync(join(REPO_ROOT, 'assets', 'images', 'logos', 'PLACEHOLDER.md'))).toBe(
          false
        );

        const expectedSpecs: Array<[string, number, number]> = [
          ['ts_launch_blueprint_logo_100x100.png', 100, 100],
          ['ts_launch_blueprint_logo_150x150.png', 150, 150],
          ['ts_launch_blueprint_logo_1024x1024.png', 1024, 1024],
        ];
        const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        const violations: string[] = [];

        for (const [filename, expectedW, expectedH] of expectedSpecs) {
          const absPath = join(REPO_ROOT, 'assets', 'images', 'logos', filename);
          if (!existsSync(absPath)) {
            violations.push(`missing ${filename}`);
            continue;
          }
          const size = statSync(absPath).size;
          if (size <= 0 || size >= 1_048_576) {
            violations.push(`${filename} size ${size} out of (0, 1048576)`);
          }
          const buf = readFileSync(absPath);
          if (buf.length < 24 || !buf.subarray(0, 8).equals(pngSignature)) {
            violations.push(`${filename} invalid PNG signature`);
            continue;
          }
          if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
            violations.push(`${filename} missing IHDR chunk`);
            continue;
          }
          const width = buf.readUInt32BE(16);
          const height = buf.readUInt32BE(20);
          if (width !== expectedW || height !== expectedH) {
            violations.push(
              `${filename} dimensions ${width}x${height} !== ${expectedW}x${expectedH}`
            );
          }
        }
        expect(violations).toEqual([]);
      });

      it('wires the 100x100 TS logo and expanded badges row in README.md', () => {
        const readme = readFileSync(join(REPO_ROOT, 'README.md'), 'utf8');
        expect(readme).toContain('./assets/images/logos/ts_launch_blueprint_logo_100x100.png');
        expect(readme).toContain('npm/v/ts-launch-blueprint');
        expect(readme).toContain('ci.yml/badge.svg');
        expect(readme).toContain('codecov.io/gh/smorinlabs/ts-launch-blueprint');
        expect(readme).toContain('License-MIT');
        expect(readme).toContain('TypeScript');
        expect(readme).toContain('Oxc');
        expect(readme).toContain('pnpm');
        expect(readme).toContain('Conventional%20Commits');
      });
    }
  );

  describe('P15 standalone core library packaging & release wiring (ADR 0017)', () => {
    it('packages/core/package.json meets standalone npm library best practices and stays version-synced', () => {
      const corePkg = JSON.parse(
        readFileSync(join(REPO_ROOT, 'packages', 'core', 'package.json'), 'utf8')
      ) as {
        name: string;
        version: string;
        private?: boolean;
        type: string;
        sideEffects: boolean;
        files: string[];
        engines: { node: string };
        dependencies: Record<string, string>;
        exports: Record<string, unknown>;
        publishConfig: {
          access: string;
          exports: Record<string, unknown>;
        };
        scripts: Record<string, string>;
      };

      expect(corePkg.private).not.toBe(true);
      expect(corePkg.version).toBe(packageJson.version);
      expect(corePkg.version).toBe(releasePleaseManifest['.']);
      expect(corePkg.type).toBe('module');
      expect(corePkg.sideEffects).toBe(false);
      expect(corePkg.files).toContain('dist');
      expect(corePkg.engines.node).toBe(packageJson.engines.node);
      const coreDeps = Object.keys(corePkg.dependencies);
      coreDeps.sort();
      expect(coreDeps).toEqual(['zod']);
      expect(corePkg.exports).toEqual({
        '.': {
          types: './src/index.ts',
          default: './src/index.ts',
        },
        './package.json': './package.json',
      });
      expect(corePkg.publishConfig).toEqual({
        access: 'public',
        exports: {
          '.': {
            types: './dist/index.d.ts',
            default: './dist/index.js',
          },
          './package.json': './package.json',
        },
      });
      expect(corePkg.scripts['build']).toContain('tsdown');
      expect(corePkg.scripts['prepublishOnly']).toContain('guard-publish.mjs');
      expect(existsSync(join(REPO_ROOT, 'packages', 'core', 'README.md'))).toBe(true);
      expect(existsSync(join(REPO_ROOT, 'packages', 'core', 'tsdown.config.ts'))).toBe(true);

      const extraFiles = (
        releasePleaseConfig.packages['.'] as {
          'extra-files'?: { path: string; jsonpath: string }[];
        }
      )['extra-files'];
      expect(extraFiles).toContainEqual(
        expect.objectContaining({ path: 'packages/core/package.json', jsonpath: '$.version' })
      );
    });

    it('packages/core/scripts/guard-publish.mjs blocks bare npm publish and allows pnpm', () => {
      const guardPath = join(REPO_ROOT, 'packages', 'core', 'scripts', 'guard-publish.mjs');
      const npmRun = spawnSync(process.execPath, [guardPath], {
        encoding: 'utf8',
        env: { ...process.env, npm_execpath: '/usr/lib/node_modules/npm/bin/npm-cli.js' },
      });
      expect(npmRun.status).toBe(1);
      expect(npmRun.stderr).toContain('publishConfig.exports');

      const pnpmRun = spawnSync(process.execPath, [guardPath], {
        encoding: 'utf8',
        env: { ...process.env, npm_execpath: '/usr/local/bin/pnpm' },
      });
      expect(pnpmRun.status).toBe(0);
    });

    it('publish.yml verifies core version and gates parallel publish-core on vars.PUBLISH_CORE', () => {
      const raw = readFileSync(join(REPO_ROOT, '.github', 'workflows', 'publish.yml'), 'utf8');
      const publish = parse(raw) as {
        jobs: {
          verify: { steps: Array<{ run?: string }> };
          'publish-core': {
            needs?: string | string[];
            if?: string;
            environment?: string;
            permissions?: Record<string, string>;
            steps: Array<{ run?: string; 'working-directory'?: string }>;
          };
        };
      };

      const verifyVersionStep = publish.jobs.verify.steps.find((s) =>
        s.run?.includes('./packages/core/package.json')
      );
      expect(verifyVersionStep).toBeDefined();

      const publishCore = publish.jobs['publish-core'];
      expect(publishCore).toBeDefined();
      expect(publishCore.needs).toBe('verify');
      expect(publishCore.if).toBe("vars.PUBLISH_CORE == 'true'");
      expect(publishCore.environment).toBe('npm');
      expect(publishCore.permissions?.['id-token']).toBe('write');
      const packAndPublish = publishCore.steps.find(
        (s) => s['working-directory'] === 'packages/core'
      );
      expect(packAndPublish?.run).toContain('pnpm pack');
      expect(packAndPublish?.run).toContain('npm publish "$TARBALL" --access public');

      const actionlintCfg = readFileSync(join(REPO_ROOT, '.github', 'actionlint.yaml'), 'utf8');
      expect(actionlintCfg).toContain('PUBLISH_CORE');
    });

    it('ci.yml check-removable proves core-only standalone library (cli api web) and Justfile exposes pack-check-core', () => {
      const ci = parse(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')) as {
        jobs: {
          'check-removable': { steps: Array<{ id?: string; run?: string }> };
        };
      };
      const allRemovedStep = ci.jobs['check-removable'].steps.find((s) => s.id === 'removable_all');
      expect(allRemovedStep).toBeDefined();
      expect(allRemovedStep?.run).toContain('for app in cli api web');
      expect(allRemovedStep?.run).toContain('just check-removable "${apps[@]}"');
      expect(allRemovedStep?.run).toContain('just pack-check-core');

      const justfile = readFileSync(join(REPO_ROOT, 'Justfile'), 'utf8');
      expect(justfile).toMatch(/^pack-check-core:/m);
      expect(justfile).toMatch(/^pack-check-cli:/m);
      expect(justfile).toContain('packages/core/LICENSE');
    });
  });
});
