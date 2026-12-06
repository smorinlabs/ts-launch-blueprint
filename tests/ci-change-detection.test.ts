// Tests the CI `changes` v2 surface-detector script in `.github/workflows/ci.yml`
// by executing it in bash inside synthetic temporary git repositories.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const REPOSITORY = 'owner/repo';
const RELEASE_BRANCH = 'release-please--branches--main--components--pkg';

const FULL_MATRIX = JSON.stringify({
  include: [
    { os: 'ubuntu', 'node-version': '24.x' },
    { os: 'macos', 'node-version': '24.x' },
    { os: 'windows', 'node-version': '24.x' },
    { os: 'ubuntu', 'node-version': '26.x' },
  ],
});
const LINUX_MATRIX = JSON.stringify({
  include: [{ os: 'ubuntu', 'node-version': '24.x' }],
});

const BASE_ROOT_PKG = JSON.stringify(
  {
    name: 'pkg-workspace',
    version: '1.0.0',
    private: true,
    devDependencies: { vitest: '^4.0.0' },
  },
  null,
  2
);

const BASE_CORE_PKG = JSON.stringify(
  {
    name: 'pkg-core',
    version: '1.0.0',
    dependencies: { zod: '^4.0.0' },
  },
  null,
  2
);

const BASE_CLI_PKG = JSON.stringify(
  {
    name: 'pkg',
    version: '1.0.0',
    dependencies: { commander: '^15.0.0' },
  },
  null,
  2
);

const BASE_FILES: Record<string, string> = {
  '.release-please-manifest.json': '{\n  ".": "1.0.0"\n}\n',
  'CHANGELOG.md': '# Changelog\n',
  'package.json': `${BASE_ROOT_PKG}\n`,
  'packages/core/package.json': `${BASE_CORE_PKG}\n`,
  'packages/core/README.md': '# Core\n',
  'apps/cli/package.json': `${BASE_CLI_PKG}\n`,
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  'packages/core/src/index.ts': 'export const version = 1;\n',
  'docs/index.md': '# Docs\n',
  'README.md': '# Project\n',
  '.contributors.jsonl': '{"login":"alice"}\n',
};

const RELEASE_BUMP: Record<string, string> = {
  '.release-please-manifest.json': '{\n  ".": "1.1.0"\n}\n',
  'CHANGELOG.md': '# Changelog\n\n## 1.1.0\n\n- feat: thing\n',
  'package.json': `${BASE_ROOT_PKG.replace('"1.0.0"', '"1.1.0"')}\n`,
  'packages/core/package.json': `${BASE_CORE_PKG.replace('"1.0.0"', '"1.1.0"')}\n`,
  'apps/cli/package.json': `${BASE_CLI_PKG.replace('"1.0.0"', '"1.1.0"')}\n`,
};

function getDetectScript(): string {
  const ci = parse(readFileSync(join(REPO_ROOT, '.github', 'workflows', 'ci.yml'), 'utf8')) as {
    jobs?: Record<string, { steps?: Array<{ id?: string; run?: string }> }>;
  };
  const changesJob = ci.jobs?.['changes'];
  if (!changesJob?.steps) {
    throw new Error('ci.yml is missing jobs.changes.steps');
  }
  const detect = changesJob.steps.find((step) => step.id === 'detect');
  if (!detect?.run) {
    throw new Error('ci.yml is missing jobs.changes.steps[id=detect].run');
  }
  return detect.run;
}

function git(repo: string, ...args: string[]): string {
  const result = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${result.status}): ${result.stderr}`);
  }
  return result.stdout.trim();
}

function writeFiles(repo: string, files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) {
    const filePath = join(repo, name);
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, content, 'utf8');
  }
}

interface RunOptions {
  event?: string;
  headRef?: string;
  headRepo?: string;
  baseShaOverride?: string;
  hasCiFull?: boolean;
  ciPrMode?: string;
  ciPrOsMatrix?: string;
  baseFiles?: Record<string, string>;
  mutate?: (repo: string) => void;
}

function runDetect(
  change: Record<string, string>,
  options: RunOptions = {}
): Record<string, string> {
  const event = options.event ?? 'pull_request';
  const headRef = options.headRef ?? 'feature';
  const headRepo = options.headRepo ?? REPOSITORY;

  const scratch = mkdtempSync(join(tmpdir(), 'ts-ci-changes-'));
  try {
    const repo = join(scratch, 'repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'ci@example.invalid');
    git(repo, 'config', 'user.name', 'ci');
    writeFiles(repo, { ...BASE_FILES, ...options.baseFiles });
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'base');
    const baseSha = git(repo, 'rev-parse', 'HEAD');

    writeFiles(repo, change);
    options.mutate?.(repo);
    git(repo, 'add', '-A');
    git(repo, 'commit', '-qm', 'change');

    const outputFile = join(scratch, 'output');
    writeFileSync(outputFile, '', 'utf8');

    const resolvedBaseSha =
      options.baseShaOverride !== undefined ? options.baseShaOverride : baseSha;

    const result = spawnSync('bash', ['-c', getDetectScript()], {
      cwd: repo,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        GITHUB_OUTPUT: outputFile,
        EVENT_NAME: event,
        BASE_SHA: resolvedBaseSha,
        HEAD_REF: event === 'pull_request' ? headRef : '',
        HEAD_REPO: event === 'pull_request' ? headRepo : '',
        REPOSITORY,
        HAS_CI_FULL: options.hasCiFull ? 'true' : 'false',
        CI_PR_MODE: options.ciPrMode ?? '',
        CI_PR_OS_MATRIX: options.ciPrOsMatrix ?? '',
      },
    });
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0);

    const pairs: Record<string, string> = {};
    for (const line of readFileSync(outputFile, 'utf8').trim().split('\n')) {
      if (!line) continue;
      const idx = line.indexOf('=');
      pairs[line.slice(0, idx)] = line.slice(idx + 1);
    }
    return pairs;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === 'win32')('CI changes v2 surface detector', () => {
  it('push event on strictly docs-only diff takes docs fast path', () => {
    const out = runDetect({ 'docs/index.md': '# Updated\n' }, { event: 'push' });
    expect(out.code).toBe('false');
    expect(out.docs).toBe('true');
    expect(out.api_image).toBe('false');
    expect(out.web).toBe('false');
  });

  it('merge_group event on strictly docs-only diff takes docs fast path', () => {
    const out = runDetect({ 'docs/index.md': '# Updated\n' }, { event: 'merge_group' });
    expect(out.code).toBe('false');
    expect(out.docs).toBe('true');
    expect(out.web).toBe('false');
  });

  it('push and merge_group with missing/zero BASE_SHA fail closed to 100% full', () => {
    for (const event of ['push', 'merge_group']) {
      const out = runDetect(
        { 'docs/index.md': '# Updated\n' },
        { event, baseShaOverride: '0000000000000000000000000000000000000000' }
      );
      expect(out.code).toBe('true');
      expect(out.ci_full).toBe('true');
      expect(out.test_matrix).toBe(FULL_MATRIX);
      expect(out.test_projects).toBe('core cli api web');
    }
  });

  it('push and merge_group with any non-doc edit force 100% full across all surfaces', () => {
    const out = runDetect(
      { 'apps/cli/src/cli.ts': 'export const cli = true;\n' },
      { event: 'merge_group' }
    );
    expect(out.code).toBe('true');
    expect(out.ci_full).toBe('true');
    expect(out.web).toBe('true');
    expect(out.api_image).toBe('true');
    expect(out.test_matrix).toBe(FULL_MATRIX);
    expect(out.test_projects).toBe('core cli api web');
  });

  it('docs-only pull request skips all heavy jobs', () => {
    const out = runDetect({
      'docs/index.md': '# Updated\n',
      'CHANGELOG.md': '# Changelog\n\n- docs\n',
      '.contributors.jsonl': '{"login":"alice"}\n{"login":"bob"}\n',
      '.vscode/settings.json': '{}\n',
      'assets/logo.svg': '<svg/>\n',
      '.github/ISSUE_TEMPLATE/bug.yml': 'name: Bug\n',
    });
    expect(out.code).toBe('false');
    expect(out.release).toBe('false');
    expect(out.web).toBe('false');
    expect(out.api_image).toBe('false');
    expect(out.packaging_core).toBe('false');
    expect(out.packaging_cli).toBe('false');
    expect(out.removable).toBe('false');
    expect(out.repo_slow).toBe('false');
    expect(out.docs).toBe('true');
  });

  it('README.md-only PR triggers CLI packaging only (no full OS test matrix or web E2E)', () => {
    const out = runDetect({ 'README.md': '# Updated README\n' });
    expect(out.packaging_cli).toBe('true');
    expect(out.packaging_core).toBe('false');
    expect(out.code).toBe('false');
    expect(out.web).toBe('false');
    expect(out.api_image).toBe('false');
  });

  it('packages/core/README.md-only PR triggers core packaging only (no web E2E)', () => {
    const out = runDetect({ 'packages/core/README.md': '# Updated Core README\n' });
    expect(out.packaging_core).toBe('true');
    expect(out.packaging_cli).toBe('false');
    expect(out.code).toBe('false');
    expect(out.web).toBe('false');
  });

  it('LICENSE edit triggers both packaging checks and removable without OS matrix', () => {
    const out = runDetect({ LICENSE: 'MIT\n' });
    expect(out.packaging_core).toBe('true');
    expect(out.packaging_cli).toBe('true');
    expect(out.removable).toBe('true');
    expect(out.removable_full).toBe('true');
    expect(out.code).toBe('false');
  });

  it('check-removable harness edit combined with web test still sets removable_full=true', () => {
    const out = runDetect({
      'scripts/check-removable.sh': '#!/bin/sh\n',
      'apps/web/tests/App.test.tsx': '// test\n',
    });
    expect(out.removable).toBe('true');
    expect(out.removable_full).toBe('true');
    expect(out.web).toBe('true');
  });

  it('packages/core source edit fans out to all packages, container, packaging, and removable', () => {
    const out = runDetect({ 'packages/core/src/index.ts': 'export const version = 2;\n' });
    expect(out.code).toBe('true');
    expect(out.core).toBe('true');
    expect(out.cli).toBe('true');
    expect(out.api).toBe('true');
    expect(out.web).toBe('true');
    expect(out.api_image).toBe('true');
    expect(out.packaging_core).toBe('true');
    expect(out.packaging_cli).toBe('true');
    expect(out.removable).toBe('true');
    expect(out.test_matrix).toBe(FULL_MATRIX);
    expect(out.test_projects).toBe('core cli api web');
  });

  it('apps/web source edit runs web + removable only (skips api-image and pack-check)', () => {
    const out = runDetect({ 'apps/web/src/App.tsx': 'export const App = () => null;\n' });
    expect(out.code).toBe('true');
    expect(out.web).toBe('true');
    expect(out.api).toBe('false');
    expect(out.cli).toBe('false');
    expect(out.api_image).toBe('false');
    expect(out.packaging_core).toBe('false');
    expect(out.packaging_cli).toBe('false');
    expect(out.removable).toBe('true');
    expect(out.test_projects).toBe('web');
  });

  it('apps/api source edit fans out to web, api_image, and removable (skips cli/pack-check)', () => {
    const out = runDetect({ 'apps/api/src/app.ts': 'export const app = null;\n' });
    expect(out.code).toBe('true');
    expect(out.api).toBe('true');
    expect(out.web).toBe('true');
    expect(out.api_image).toBe('true');
    expect(out.removable).toBe('true');
    expect(out.cli).toBe('false');
    expect(out.packaging_cli).toBe('false');
    expect(out.test_projects).toBe('api web');
  });

  it('apps/api/Dockerfile-only edit runs api_image only (skips OS matrix, web-e2e, pack-check)', () => {
    const out = runDetect({ 'apps/api/Dockerfile': 'FROM node:25-slim\n' });
    expect(out.api_image).toBe('true');
    expect(out.code).toBe('false');
    expect(out.web).toBe('false');
    expect(out.removable).toBe('false');
    expect(out.packaging_core).toBe('false');
    expect(out.packaging_cli).toBe('false');
  });

  it('apps/cli source edit runs cli, packaging_cli, removable (skips web, api_image, pack-core)', () => {
    const out = runDetect({ 'apps/cli/src/cli.ts': 'export const cli = true;\n' });
    expect(out.code).toBe('true');
    expect(out.cli).toBe('true');
    expect(out.packaging_cli).toBe('true');
    expect(out.removable).toBe('true');
    expect(out.web).toBe('false');
    expect(out.api_image).toBe('false');
    expect(out.packaging_core).toBe('false');
    expect(out.test_projects).toBe('cli');
  });

  it('apps/cli/package.json and apps/web/package.json trigger api_image (Dockerfile COPY inputs)', () => {
    expect(runDetect({ 'apps/cli/package.json': `${BASE_CLI_PKG}\n ` }).api_image).toBe('true');
    expect(runDetect({ 'apps/web/package.json': '{"name":"web"}\n' }).api_image).toBe('true');
  });

  it('workflow-only PR triggers repo_slow on LINUX_MATRIX only (never boots macOS/Windows)', () => {
    const out = runDetect({ '.github/workflows/codeql.yml': 'name: codeql\n' });
    expect(out.workflows).toBe('true');
    expect(out.repo_slow).toBe('true');
    expect(out.code).toBe('false');
    expect(out.test_matrix).toBe(LINUX_MATRIX);
  });

  it('CI_PR_OS_MATRIX=linux-only scopes PR test_matrix to ubuntu/24.x unless ci:full is set', () => {
    const slim = runDetect(
      { 'apps/cli/src/cli.ts': 'export const cli = true;\n' },
      { ciPrOsMatrix: 'linux-only' }
    );
    expect(slim.code).toBe('true');
    expect(slim.test_matrix).toBe(LINUX_MATRIX);

    const fullLabel = runDetect(
      { 'apps/cli/src/cli.ts': 'export const cli = true;\n' },
      { ciPrOsMatrix: 'linux-only', hasCiFull: true }
    );
    expect(fullLabel.ci_full).toBe('true');
    expect(fullLabel.test_matrix).toBe(FULL_MATRIX);

    const fullMergeGroup = runDetect(
      { 'apps/cli/src/cli.ts': 'export const cli = true;\n' },
      { event: 'merge_group', ciPrOsMatrix: 'linux-only' }
    );
    expect(fullMergeGroup.test_matrix).toBe(FULL_MATRIX);
  });

  it('CI_PR_MODE=full forces all surfaces even on docs-only PRs', () => {
    const out = runDetect({ 'docs/index.md': '# Updated\n' }, { ciPrMode: 'full' });
    expect(out.ci_full).toBe('true');
    expect(out.code).toBe('true');
    expect(out.web).toBe('true');
    expect(out.test_matrix).toBe(FULL_MATRIX);
  });

  it('manifest/tsconfig/unknown paths fail closed to all surfaces', () => {
    for (const file of ['pnpm-workspace.yaml', 'tsconfig.json', 'packages/new-pkg/src/a.ts']) {
      const out = runDetect({ [file]: 'x\n' });
      expect(out.code).toBe('true');
      expect(out.web).toBe('true');
      expect(out.api_image).toBe('true');
      expect(out.packaging_core).toBe('true');
      expect(out.packaging_cli).toBe('true');
      expect(out.test_projects).toBe('core cli api web');
    }
  });

  it('renaming a source file into docs/ is treated as a code change', () => {
    const sourceLines = Array.from({ length: 20 }, (_, i) => `export const line${i} = ${i};`).join(
      '\n'
    );
    const out = runDetect(
      {},
      {
        baseFiles: { 'packages/core/src/mod.ts': `${sourceLines}\n` },
        mutate: (repo) => {
          git(repo, 'mv', 'packages/core/src/mod.ts', 'docs/renamed.md');
        },
      }
    );
    expect(out.code).toBe('true');
    expect(out.web).toBe('true');
  });

  it('verified release-please version bump takes the release fast path (pack-check only)', () => {
    const out = runDetect(RELEASE_BUMP, { headRef: RELEASE_BRANCH });
    expect(out.release).toBe('true');
    expect(out.packaging_core).toBe('true');
    expect(out.packaging_cli).toBe('true');
    expect(out.code).toBe('false');
    expect(out.web).toBe('false');
    expect(out.api_image).toBe('false');
  });

  it('tampered or non-release release-please branches fail closed to full checks', () => {
    const cases: Array<[Record<string, string>, RunOptions]> = [
      [
        { ...RELEASE_BUMP, 'packages/core/src/index.ts': 'export const version = 2;\n' },
        { headRef: RELEASE_BRANCH },
      ],
      [
        {
          ...RELEASE_BUMP,
          'package.json': RELEASE_BUMP['package.json']!.replace('^4.0.0', '^4.1.0'),
        },
        { headRef: RELEASE_BRANCH },
      ],
      [
        {
          ...RELEASE_BUMP,
          'packages/core/package.json': RELEASE_BUMP['packages/core/package.json']!.replace(
            '^4.0.0',
            '^4.1.0'
          ),
        },
        { headRef: RELEASE_BRANCH },
      ],
      [
        {
          ...RELEASE_BUMP,
          'apps/cli/package.json': RELEASE_BUMP['apps/cli/package.json']!.replace(
            '^15.0.0',
            '^16.0.0'
          ),
        },
        { headRef: RELEASE_BRANCH },
      ],
      [
        { ...RELEASE_BUMP, 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n# updated\n" },
        { headRef: RELEASE_BRANCH },
      ],
      [
        {
          ...RELEASE_BUMP,
          '.release-please-manifest.json': '{\n  ".": "1.1.0",\n  "extra": "1.0.0"\n}\n',
        },
        { headRef: RELEASE_BRANCH },
      ],
      [RELEASE_BUMP, { headRef: RELEASE_BRANCH, headRepo: 'fork/repo' }],
      [RELEASE_BUMP, { headRef: 'feature/bump' }],
      [
        { 'package.json': `${BASE_ROOT_PKG.replace('true', 'false')}\n` },
        { headRef: RELEASE_BRANCH },
      ],
    ];
    for (const [change, opts] of cases) {
      const out = runDetect(change, opts);
      expect(out.code).toBe('true');
      expect(out.release).toBe('false');
    }
  });

  it('large non-version edit on release branch and large code diff have no SIGPIPE bug', () => {
    const filler = Array.from({ length: 20_000 }, (_, i) => `    "k${i}": "${i}"`).join(',\n');
    const largePkg = `${RELEASE_BUMP['package.json']!.slice(0, -2)},\n  "extra": {\n${filler}\n  }\n}\n`;
    const relOut = runDetect(
      { ...RELEASE_BUMP, 'package.json': largePkg },
      { headRef: RELEASE_BRANCH }
    );
    expect(relOut.code).toBe('true');
    expect(relOut.release).toBe('false');

    const change: Record<string, string> = { 'docs/index.md': '# Updated\n' };
    for (let i = 0; i < 3000; i += 1) {
      change[`packages/core/src/mod_${i}.ts`] = 'export const x = 1;\n';
    }
    const bigOut = runDetect(change);
    expect(bigOut.code).toBe('true');
    expect(bigOut.web).toBe('true');
  });
});
