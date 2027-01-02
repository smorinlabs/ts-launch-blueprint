// Behavioral tests for the Two-Loop TIA scripts (ADR 0019):
// - Inner Loop: scripts/test-changed.mjs (`just test-changed [base]`)
// - Outer Loop: scripts/pre-push-tests.sh (`lefthook` `pre-push` `test` job)
// Ships to pressed child repositories too: uses zero hardcoded repo/package
// identity literals (TS_PROJECTS_PREPUSH_TESTS rewrites alongside scripts/pre-push-tests.sh).
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const TEST_CHANGED_SCRIPT = join(REPO_ROOT, 'scripts', 'test-changed.mjs');
const PRE_PUSH_SCRIPT = join(REPO_ROOT, 'scripts', 'pre-push-tests.sh');

function cleanGitEnv(base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) {
      delete env[key];
    }
  }
  return env;
}

function runGit(cwd: string, args: string[]): string {
  const res = spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: cleanGitEnv(),
  });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed (${res.status}): ${res.stderr}`);
  }
  return res.stdout.trim();
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

const WORKSPACE_SEED: Record<string, string> = {
  'package.json': '{"name":"sample","private":true}\n',
  'tsconfig.base.json': '{"compilerOptions":{"strict":true}}\n',
  'pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  'vitest.config.ts': 'export default {};\n',
  Justfile: 'test:\n  echo ok\n',
  'lefthook.yml': 'pre-push:\n  parallel: true\n',
  '.oxlintrc.json': '{}\n',
  '.github/workflows/ci.yml': 'name: CI\n',
  'press/press-source.toml': '[rules]\n',
  'scripts/guard.sh': '#!/usr/bin/env bash\nexit 0\n',
  'scripts/pre-push-tests.sh': '#!/usr/bin/env bash\nexit 0\n',
  'docs/api/contract.snapshot.json': '{}\n',
  'docs/guide.md': '# Guide\n',
  'README.md': '# Sample\n',
  'packages/core/src/index.ts': 'export const core = 1;\n',
  'packages/core/src/services/projects.service.ts': 'export const svc = 1;\n',
  'packages/core/tests/projects.service.test.ts': '// core test\n',
  'apps/cli/src/cli/format.ts': 'export const fmt = 1;\n',
  'apps/cli/tests/e2e.test.ts': '// cli e2e\n',
  'apps/cli/tests/help-snapshots.test.ts': '// help snap\n',
  'apps/cli/tests/__snapshots__/help-snapshots.test.ts.snap': '// snap\n',
  'apps/api/src/router.ts': 'export const router = 1;\n',
  'apps/api/tests/e2e.test.ts': '// api e2e\n',
  'apps/api/tests/contract-snapshot.test.ts': '// snapshot\n',
  'apps/web/src/App.tsx': 'export const App = () => null;\n',
  'apps/web/tests/bundle.test.ts': '// bundle\n',
  'apps/web/tests/types.test.ts': '// types\n',
  'tests/boundaries.test.ts': '// boundaries\n',
  'tests/bootstrap-skill.test.ts': '// bootstrap\n',
  'tests/ci-change-detection.test.ts': '// ci\n',
  'tests/guard.test.ts': '// guard\n',
  'tests/press-config.test.ts': '// press\n',
  'tests/repo-hygiene.test.ts': '// hygiene\n',
  'tests/test-changed.test.ts': '// tia\n',
};

function createSeededRepo(
  extraFiles: Record<string, string> = {},
  withRemote = false
): { dir: string; repo: string; remote?: string } {
  const dir = mkdtempSync(join(tmpdir(), 'tia-test-'));
  const repo = join(dir, 'repo');
  mkdirSync(repo, { recursive: true });
  runGit(repo, ['init', '-q', '--initial-branch=main']);
  runGit(repo, ['config', 'user.name', 'Test User']);
  runGit(repo, ['config', 'user.email', 'test@example.invalid']);
  writeFiles(repo, { ...WORKSPACE_SEED, ...extraFiles });
  runGit(repo, ['add', '-A']);
  runGit(repo, ['commit', '-q', '-m', 'init']);

  if (!withRemote) {
    return { dir, repo };
  }
  const remote = join(dir, 'remote.git');
  runGit(dir, ['init', '-q', '--bare', remote]);
  runGit(repo, ['remote', 'add', 'origin', remote]);
  runGit(repo, ['push', '-q', 'origin', 'main']);
  runGit(repo, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  return { dir, repo, remote };
}

function runTestChanged(
  cwd: string,
  args: string[] = ['--dry-run'],
  extraEnv: Record<string, string | undefined> = {}
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [TEST_CHANGED_SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...cleanGitEnv(), ...extraEnv },
  });
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

describe('scripts/test-changed.mjs (Inner Loop TIA)', () => {
  it('exits 0 with usage help on --help', () => {
    const res = runTestChanged(REPO_ROOT, ['--help']);
    expect(res.status).toBe(0);
    expect(res.stdout).toContain('Usage:');
    expect(res.stdout).toContain('--dry-run');
  });

  it('handles untracked brand-new test files directly without graph scan', () => {
    const { dir, repo } = createSeededRepo();
    try {
      writeFiles(repo, { 'packages/core/tests/brand-new.test.ts': '// untracked\n' });
      const res = runTestChanged(repo);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('scope=working-tree+untracked');
      expect(res.stdout).toContain('-> direct [packages/core/tests/brand-new.test.ts]');
      expect(res.stdout).toContain('vitest run packages/core/tests/brand-new.test.ts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('routes core, cli, api, and web source edits to vitest related plus subprocess E2E/bundle/types', () => {
    const { dir, repo } = createSeededRepo();
    try {
      // 1. Core source edit -> injects CLI E2E, API E2E, Web bundle, Web types.
      writeFiles(repo, {
        'packages/core/src/services/projects.service.ts': 'export const svc = 2;\n',
      });
      const coreRes = runTestChanged(repo);
      expect(coreRes.status).toBe(0);
      expect(coreRes.stdout).toContain('-> related (1 src + 4 routed e2e/contract)');
      expect(coreRes.stdout).toContain('apps/cli/tests/e2e.test.ts');
      expect(coreRes.stdout).toContain('apps/api/tests/e2e.test.ts');
      expect(coreRes.stdout).toContain('apps/web/tests/bundle.test.ts');
      expect(coreRes.stdout).toContain('apps/web/tests/types.test.ts');
      runGit(repo, ['checkout', '--', 'packages/core/src/services/projects.service.ts']);

      // 2. CLI source edit -> injects CLI E2E only.
      writeFiles(repo, { 'apps/cli/src/cli/format.ts': 'export const fmt = 2;\n' });
      const cliRes = runTestChanged(repo);
      expect(cliRes.status).toBe(0);
      expect(cliRes.stdout).toContain('-> related (1 src + 1 routed e2e/contract)');
      expect(cliRes.stdout).toContain('apps/cli/tests/e2e.test.ts');
      expect(cliRes.stdout).not.toContain('apps/api/tests/e2e.test.ts');
      runGit(repo, ['checkout', '--', 'apps/cli/src/cli/format.ts']);

      // 3. API router edit -> injects API E2E + Web types.
      writeFiles(repo, { 'apps/api/src/router.ts': 'export const router = 2;\n' });
      const apiRes = runTestChanged(repo);
      expect(apiRes.status).toBe(0);
      expect(apiRes.stdout).toContain('-> related (1 src + 2 routed e2e/contract)');
      expect(apiRes.stdout).toContain('apps/api/tests/e2e.test.ts');
      expect(apiRes.stdout).toContain('apps/web/tests/types.test.ts');
      runGit(repo, ['checkout', '--', 'apps/api/src/router.ts']);

      // 4. Web source edit -> injects Web bundle.
      writeFiles(repo, { 'apps/web/src/App.tsx': 'export const App = () => "hi";\n' });
      const webRes = runTestChanged(repo);
      expect(webRes.status).toBe(0);
      expect(webRes.stdout).toContain('-> related (1 src + 1 routed e2e/contract)');
      expect(webRes.stdout).toContain('apps/web/tests/bundle.test.ts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('guards routed app tests with existsSync so removed apps (core-only repo) never break TIA', () => {
    const { dir, repo } = createSeededRepo();
    try {
      rmSync(join(repo, 'apps'), { recursive: true, force: true });
      runGit(repo, ['add', '-A']);
      runGit(repo, ['commit', '-q', '-m', 'remove all apps']);

      writeFiles(repo, { 'packages/core/src/index.ts': 'export const core = 2;\n' });
      const res = runTestChanged(repo);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('-> related (1 src)');
      expect(res.stdout).not.toContain('apps/cli/tests/e2e.test.ts');
      expect(res.stdout).not.toContain('apps/api/tests/e2e.test.ts');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fast-skips docs-only edits with exit 0 and zero Vitest invocation', () => {
    const { dir, repo } = createSeededRepo();
    try {
      writeFiles(repo, { 'README.md': '# Updated\n', 'docs/guide.md': '# Updated Guide\n' });
      const res = runTestChanged(repo);
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('docs-only diff) -> skip (0 tests)');
      expect(res.stdout).not.toContain('vitest');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed to full suite on global config triggers including tsconfig.base.json', () => {
    const { dir, repo } = createSeededRepo();
    try {
      for (const file of [
        'package.json',
        'tsconfig.base.json',
        'pnpm-lock.yaml',
        'vitest.config.ts',
      ]) {
        writeFiles(repo, { [file]: `${readFileSync(join(repo, file), 'utf8')}\n` });
        const res = runTestChanged(repo);
        expect(res.status).toBe(0);
        expect(res.stdout).toContain('fallback=full (global config trigger');
        expect(res.stdout).toContain(file);
        expect(res.stdout).toContain('vitest run --reporter=minimal');
        runGit(repo, ['checkout', '--', file]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('routes non-JS contract files, snapshots, pinned docs, and scripts directly to owning tests', () => {
    const { dir, repo } = createSeededRepo({
      'docs/tasks/using-ci-cd.md': '# CI/CD\n',
      'docs/adr/0019-sample.md': '# ADR\n',
      '.github/ISSUE_TEMPLATE/01-feature-request.yml': 'name: Feature\n',
      '.github/FUNDING.yml': 'github: sample\n',
    });
    try {
      const cases: Array<[string, string[]]> = [
        ['Justfile', ['tests/press-config.test.ts', 'tests/repo-hygiene.test.ts']],
        ['lefthook.yml', ['tests/repo-hygiene.test.ts']],
        [
          '.github/workflows/ci.yml',
          ['tests/ci-change-detection.test.ts', 'tests/repo-hygiene.test.ts'],
        ],
        ['.github/ISSUE_TEMPLATE/01-feature-request.yml', ['tests/repo-hygiene.test.ts']],
        ['.github/FUNDING.yml', ['tests/repo-hygiene.test.ts']],
        ['docs/tasks/using-ci-cd.md', ['tests/repo-hygiene.test.ts']],
        ['docs/adr/0019-sample.md', ['tests/repo-hygiene.test.ts']],
        ['.oxlintrc.json', ['tests/boundaries.test.ts', 'tests/repo-hygiene.test.ts']],
        [
          'press/press-source.toml',
          [
            'tests/bootstrap-skill.test.ts',
            'tests/press-config.test.ts',
            'tests/repo-hygiene.test.ts',
          ],
        ],
        ['scripts/guard.sh', ['tests/guard.test.ts']],
        ['scripts/pre-push-tests.sh', ['tests/repo-hygiene.test.ts', 'tests/test-changed.test.ts']],
        ['docs/api/contract.snapshot.json', ['apps/api/tests/contract-snapshot.test.ts']],
        [
          'apps/cli/tests/__snapshots__/help-snapshots.test.ts.snap',
          ['apps/cli/tests/help-snapshots.test.ts'],
        ],
      ];
      for (const [changedFile, expectedTests] of cases) {
        writeFiles(repo, { [changedFile]: `${readFileSync(join(repo, changedFile), 'utf8')}\n` });
        const res = runTestChanged(repo);
        expect(res.status).toBe(0);
        expect(res.stdout).toContain(`-> direct [${expectedTests.join(', ')}]`);
        runGit(repo, ['checkout', '--', changedFile]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails closed on deleted source files, renamed source-to-docs files (--no-renames), and unmapped files', () => {
    const { dir, repo } = createSeededRepo();
    try {
      // 1. Deleted source file -> fail closed.
      rmSync(join(repo, 'packages/core/src/services/projects.service.ts'));
      const delRes = runTestChanged(repo);
      expect(delRes.status).toBe(0);
      expect(delRes.stdout).toContain('fallback=full (deleted source file');
      runGit(repo, ['checkout', '--', 'packages/core/src/services/projects.service.ts']);

      // 2. Rename source into docs/ -> --no-renames reports deleted source -> fail closed.
      runGit(repo, ['mv', 'packages/core/src/services/projects.service.ts', 'docs/moved.md']);
      const mvRes = runTestChanged(repo);
      expect(mvRes.status).toBe(0);
      expect(mvRes.stdout).toContain('fallback=full (deleted source file');
      runGit(repo, ['reset', '--hard', 'HEAD']);

      // 3. Deleted test file only -> skip cleanly.
      rmSync(join(repo, 'packages/core/tests/projects.service.test.ts'));
      const delTestRes = runTestChanged(repo);
      expect(delTestRes.status).toBe(0);
      expect(delTestRes.stdout).toContain('deleted test file(s) only) -> skip (0 tests)');
      runGit(repo, ['checkout', '--', 'packages/core/tests/projects.service.test.ts']);

      // 4. Unmapped non-doc file -> fail closed.
      writeFiles(repo, { 'custom.unknown': 'data\n' });
      const unknownRes = runTestChanged(repo);
      expect(unknownRes.status).toBe(0);
      expect(unknownRes.stdout).toContain('fallback=full (unmapped file (custom.unknown))');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform === 'win32')(
    'preserves POSIX filenames with literal backslashes or leading spaces instead of skipping as docs',
    () => {
      const { dir, repo } = createSeededRepo();
      try {
        writeFiles(repo, { 'docs\\probe.ts': 'export const x = 1;\n' });
        const bsRes = runTestChanged(repo);
        expect(bsRes.status).toBe(0);
        expect(bsRes.stdout).toContain('fallback=full (unmapped file (docs\\probe.ts))');
        rmSync(join(repo, 'docs\\probe.ts'));

        writeFiles(repo, { ' docs/probe.ts': 'export const y = 1;\n' });
        const leadSpaceRes = runTestChanged(repo);
        expect(leadSpaceRes.status).toBe(0);
        expect(leadSpaceRes.stdout).toContain('fallback=full (unmapped file ( docs/probe.ts))');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  );

  it('fails closed to full suite when git change enumeration fails (corrupt index on normal or unborn HEAD)', () => {
    const { dir, repo } = createSeededRepo();
    try {
      const badIndex = join(dir, 'corrupt.index');
      writeFileSync(badIndex, 'not-a-valid-git-index', 'utf8');

      writeFiles(repo, { 'packages/core/src/index.ts': 'export const core = 99;\n' });
      const normalFail = runTestChanged(repo, ['--dry-run'], { GIT_INDEX_FILE: badIndex });
      expect(normalFail.status).toBe(0);
      expect(normalFail.stdout).toContain('fallback=full');
      expect(normalFail.stdout).toContain('failed');
      expect(normalFail.stdout).toContain('vitest run --reporter=minimal');

      const unbornRepo = join(dir, 'unborn-corrupt');
      mkdirSync(unbornRepo, { recursive: true });
      runGit(unbornRepo, ['init', '-q', '--initial-branch=main']);
      writeFiles(unbornRepo, { 'packages/core/src/index.ts': 'export const core = 1;\n' });
      const unbornFail = runTestChanged(unbornRepo, ['--dry-run'], { GIT_INDEX_FILE: badIndex });
      expect(unbornFail.status).toBe(0);
      expect(unbornFail.stdout).toContain('scope=unborn-HEAD');
      expect(unbornFail.stdout).toContain('fallback=full');
      expect(unbornFail.stdout).toContain('git ls-files failed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('launches Vitest directly via Node without shell splitting on checkout paths containing spaces and quotes win32 fallbacks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'tia-space-'));
    try {
      const spaceRepo = join(dir, 'Ann Lee', 'my repo');
      mkdirSync(spaceRepo, { recursive: true });
      runGit(spaceRepo, ['init', '-q', '--initial-branch=main']);
      runGit(spaceRepo, ['config', 'user.name', 'Test User']);
      runGit(spaceRepo, ['config', 'user.email', 'test@example.invalid']);
      writeFiles(spaceRepo, {
        ...WORKSPACE_SEED,
        '.gitignore': 'node_modules/\n',
        'node_modules/vitest/package.json': JSON.stringify({
          name: 'vitest',
          bin: { vitest: './vitest.mjs' },
        }),
        'node_modules/vitest/vitest.mjs': [
          "import { writeFileSync } from 'node:fs';",
          'writeFileSync(process.env.VITEST_CAPTURE_FILE, JSON.stringify(process.argv.slice(2)));',
        ].join('\n'),
      });
      runGit(spaceRepo, ['add', '-A']);
      runGit(spaceRepo, ['commit', '-q', '-m', 'init']);

      writeFiles(spaceRepo, { 'packages/core/src/index.ts': 'export const core = 42;\n' });
      const captureFile = join(dir, 'argv.json');
      const liveRes = runTestChanged(spaceRepo, [], { VITEST_CAPTURE_FILE: captureFile });
      expect(liveRes.status).toBe(0);
      const capturedArgs = JSON.parse(readFileSync(captureFile, 'utf8')) as string[];
      expect(capturedArgs[0]).toBe('related');
      expect(
        capturedArgs.some(
          (arg) =>
            arg.includes('Ann Lee') &&
            arg.includes('my repo') &&
            arg.replaceAll('\\', '/').endsWith('packages/core/src/index.ts')
        )
      ).toBe(true);

      // Verify buildVitestSpawnSpec across all 3 win32 branches (entry, vitest.cmd, pnpm.cmd).
      const cmdOnlyRepo = join(dir, 'Ann Lee', 'cmd only');
      writeFiles(cmdOnlyRepo, { 'node_modules/.bin/vitest.cmd': '@echo off\r\n' });
      const pnpmOnlyRepo = join(dir, 'Ann Lee', 'pnpm only');
      mkdirSync(pnpmOnlyRepo, { recursive: true });

      const scriptUrl = pathToFileURL(TEST_CHANGED_SCRIPT).href;
      const probeScript = [
        `import { buildVitestSpawnSpec } from ${JSON.stringify(scriptUrl)};`,
        'const sampleArgs = ["related", "C:\\\\Users\\\\Ann Lee\\\\repo\\\\packages\\\\core\\\\src\\\\index.ts", "--run"];',
        `console.log(JSON.stringify({`,
        `  direct: buildVitestSpawnSpec(${JSON.stringify(spaceRepo)}, sampleArgs, "win32", "C:\\\\Program Files\\\\nodejs\\\\node.exe"),`,
        `  localCmd: buildVitestSpawnSpec(${JSON.stringify(cmdOnlyRepo)}, sampleArgs, "win32"),`,
        `  pnpmCmd: buildVitestSpawnSpec(${JSON.stringify(pnpmOnlyRepo)}, sampleArgs, "win32"),`,
        '}));',
      ].join('\n');
      const probeEnv = cleanGitEnv();
      delete probeEnv['NODE_PATH'];
      const specRes = spawnSync(process.execPath, ['--input-type=module', '-e', probeScript], {
        encoding: 'utf8',
        env: probeEnv,
      });
      expect(specRes.status).toBe(0);
      const specs = JSON.parse(specRes.stdout) as Record<
        'direct' | 'localCmd' | 'pnpmCmd',
        { command: string; args: string[]; shell: boolean }
      >;
      expect(specs.direct.shell).toBe(false);
      expect(specs.direct.command).toBe('C:\\Program Files\\nodejs\\node.exe');
      expect(specs.direct.args[0]?.replaceAll('\\', '/')).toContain(
        'node_modules/vitest/vitest.mjs'
      );
      expect(specs.direct.args[2]).toBe('C:\\Users\\Ann Lee\\repo\\packages\\core\\src\\index.ts');

      expect(specs.localCmd.shell).toBe(true);
      expect(specs.localCmd.command.startsWith('"') && specs.localCmd.command.endsWith('"')).toBe(
        true
      );
      expect(specs.localCmd.args[1]).toBe(
        '"C:\\Users\\Ann Lee\\repo\\packages\\core\\src\\index.ts"'
      );

      expect(specs.pnpmCmd.shell).toBe(true);
      expect(specs.pnpmCmd.command).toBe('pnpm.cmd');
      expect(specs.pnpmCmd.args[3]).toBe(
        '"C:\\Users\\Ann Lee\\repo\\packages\\core\\src\\index.ts"'
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('handles clean-tree fallback (origin/HEAD, detached HEAD, explicit base, unreachable base, unborn HEAD)', () => {
    const { dir, repo } = createSeededRepo({}, true);
    try {
      // 1. Clean tree equal to origin/main -> skip 0 tests.
      const cleanSame = runTestChanged(repo);
      expect(cleanSame.status).toBe(0);
      expect(cleanSame.stdout).toContain('scope=origin/main(');
      expect(cleanSame.stdout).toContain('(0 files) -> skip (0 tests)');

      // 2. Commit on feature branch + detached HEAD -> clean-tree fallback resolves origin/main..HEAD.
      runGit(repo, ['checkout', '-q', '-b', 'feat/tia']);
      writeFiles(repo, { 'scripts/guard.sh': '#!/usr/bin/env bash\necho updated\n' });
      runGit(repo, ['add', 'scripts/guard.sh']);
      runGit(repo, ['commit', '-q', '-m', 'update guard']);
      const headSha = runGit(repo, ['rev-parse', 'HEAD']);
      runGit(repo, ['checkout', '-q', '--detach', headSha]);

      const detachedRes = runTestChanged(repo);
      expect(detachedRes.status).toBe(0);
      expect(detachedRes.stdout).toContain('scope=origin/main(');
      expect(detachedRes.stdout).toContain('-> direct [tests/guard.test.ts]');

      // 3. Explicit base unions committed + working tree changes.
      writeFiles(repo, { 'lefthook.yml': 'pre-push:\n  parallel: true\n# tweak\n' });
      const explicitRes = runTestChanged(repo, ['origin/main', '--dry-run']);
      expect(explicitRes.status).toBe(0);
      expect(explicitRes.stdout).toContain('+working-tree');
      expect(explicitRes.stdout).toContain('tests/guard.test.ts');
      expect(explicitRes.stdout).toContain('tests/repo-hygiene.test.ts');
      runGit(repo, ['checkout', '--', 'lefthook.yml']);

      // 4. Unreachable explicit base -> fails closed to full suite.
      const badBase = runTestChanged(repo, ['nonexistent-ref-xyz', '--dry-run']);
      expect(badBase.status).toBe(0);
      expect(badBase.stdout).toContain('fallback=full');
      expect(badBase.stdout).toContain('unreachable');

      // 5. Unborn HEAD repo -> inspects staged/untracked without crashing.
      const unbornRepo = join(dir, 'unborn');
      mkdirSync(unbornRepo, { recursive: true });
      runGit(unbornRepo, ['init', '-q', '--initial-branch=main']);
      writeFiles(unbornRepo, { 'README.md': '# brand new\n' });
      const unbornRes = runTestChanged(unbornRepo);
      expect(unbornRes.status).toBe(0);
      expect(unbornRes.stdout).toContain('scope=unborn-HEAD');
      expect(unbornRes.stdout).toContain('skip (0 tests)');

      // 6. Unrelated history / shallow clone with no merge-base -> fails closed.
      runGit(repo, ['checkout', '-q', '--orphan', 'orphan-branch']);
      writeFiles(repo, { 'README.md': '# orphan\n' });
      runGit(repo, ['add', 'README.md']);
      runGit(repo, ['commit', '-q', '-m', 'orphan commit']);
      const noMergeBase = runTestChanged(repo, ['origin/main', '--dry-run']);
      expect(noMergeBase.status).toBe(0);
      expect(noMergeBase.stdout).toContain('fallback=full');
      expect(noMergeBase.stdout).toContain('no merge-base');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

function setupPrePushSandbox(): {
  dir: string;
  repo: string;
  binDir: string;
  logFile: string;
  baseSha: string;
} {
  const { dir, repo } = createSeededRepo(
    {
      'scripts/typecheck.sh': '#!/bin/sh\necho "TYPECHECK" >> "$PREPUSH_LOG"\n',
    },
    true
  );
  const binDir = join(dir, 'bin');
  const logFile = join(dir, 'calls.log');
  mkdirSync(binDir, { recursive: true });
  writeFileSync(logFile, '', 'utf8');

  const fakeJust = join(binDir, 'just');
  writeFileSync(
    fakeJust,
    [
      '#!/usr/bin/env bash',
      'echo "JUST:$*" >> "$PREPUSH_LOG"',
      'echo "GIT_DIR=${GIT_DIR:-<unset>}" >> "$PREPUSH_LOG"',
      'echo "GIT_INDEX_FILE=${GIT_INDEX_FILE:-<unset>}" >> "$PREPUSH_LOG"',
      'echo "PRESS_ACCEPTANCE=${PRESS_ACCEPTANCE:-<unset>}" >> "$PREPUSH_LOG"',
      'exit "${FAKE_JUST_EXIT:-0}"',
    ].join('\n'),
    'utf8'
  );
  chmodSync(fakeJust, 0o755);

  const baseSha = runGit(repo, ['rev-parse', 'HEAD']);
  return { dir, repo, binDir, logFile, baseSha };
}

function runPrePush(
  repo: string,
  binDir: string,
  logFile: string,
  opts: { stdin?: string; env?: Record<string, string | undefined> } = {}
): { status: number | null; stdout: string; stderr: string; log: string } {
  const env: NodeJS.ProcessEnv = {
    ...cleanGitEnv(),
    PATH: `${binDir}:${process.env['PATH'] ?? ''}`,
    PREPUSH_LOG: logFile,
    ...opts.env,
  };
  if (opts.env && !('TS_PROJECTS_PREPUSH_TESTS' in opts.env)) {
    delete env['TS_PROJECTS_PREPUSH_TESTS'];
  }
  const res = spawnSync('bash', [PRE_PUSH_SCRIPT], {
    cwd: repo,
    encoding: 'utf8',
    input: opts.stdin,
    env,
  });
  const log = existsSync(logFile) ? readFileSync(logFile, 'utf8') : '';
  return { status: res.status, stdout: res.stdout, stderr: res.stderr, log };
}

describe.skipIf(process.platform === 'win32')(
  'scripts/pre-push-tests.sh (Outer Loop pre-push gate, POSIX)',
  () => {
    it('is executable and passes bash -n syntax check', () => {
      expect(statSync(PRE_PUSH_SCRIPT).mode & 0o111).toBeGreaterThan(0);
      const syntax = spawnSync('bash', ['-n', PRE_PUSH_SCRIPT], { encoding: 'utf8' });
      expect(syntax.status).toBe(0);
    });

    it('honors TS_PROJECTS_PREPUSH_TESTS=0 escape hatch immediately without running tests', () => {
      const { dir, repo, binDir, logFile } = setupPrePushSandbox();
      try {
        const res = runPrePush(repo, binDir, logFile, {
          env: { TS_PROJECTS_PREPUSH_TESTS: '0' },
        });
        expect(res.status).toBe(0);
        expect(res.stdout).toContain('pre-push tests skipped');
        expect(res.stdout).toContain('gitleaks-range');
        expect(res.log).toBe('');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('runs just test and scripts/typecheck.sh by default on code pushes and propagates exit code 2', () => {
      const { dir, repo, binDir, logFile, baseSha } = setupPrePushSandbox();
      try {
        runGit(repo, ['checkout', '-q', '-b', 'feat/code']);
        writeFiles(repo, { 'packages/core/src/index.ts': 'export const core = 99;\n' });
        runGit(repo, ['add', 'packages/core/src/index.ts']);
        runGit(repo, ['commit', '-q', '-m', 'feat: update core']);
        const headSha = runGit(repo, ['rev-parse', 'HEAD']);
        const stdin = `refs/heads/feat/code ${headSha} refs/heads/feat/code ${baseSha}\n`;

        const ok = runPrePush(repo, binDir, logFile, {
          stdin,
          env: {
            GIT_DIR: join(repo, '.git'),
            GIT_INDEX_FILE: join(repo, '.git', 'index'),
            PRESS_ACCEPTANCE: '1',
          },
        });
        expect(ok.status).toBe(0);
        expect(ok.log).toContain('JUST:test');
        expect(ok.log).toContain('GIT_DIR=<unset>');
        expect(ok.log).toContain('GIT_INDEX_FILE=<unset>');
        expect(ok.log).toContain('PRESS_ACCEPTANCE=<unset>');
        expect(ok.log).toContain('TYPECHECK');

        // Failure with exit code 2 must NOT fall through or succeed.
        writeFileSync(logFile, '', 'utf8');
        const fail2 = runPrePush(repo, binDir, logFile, {
          stdin,
          env: { FAKE_JUST_EXIT: '2' },
        });
        expect(fail2.status).toBe(2);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('fast-skips strictly unpinned docs pushes and branch deletions, but runs full gate on README.md / AGENTS.md', () => {
      const { dir, repo, binDir, logFile, baseSha } = setupPrePushSandbox();
      try {
        const zeroSha = '0'.repeat(40);

        // 1. Deleted ref push -> skipped.
        const delRes = runPrePush(repo, binDir, logFile, {
          stdin: `(delete) ${zeroSha} refs/heads/old ${baseSha}\n`,
          env: {},
        });
        expect(delRes.status).toBe(0);
        expect(delRes.stdout).toContain('deleted ref(s) only');
        expect(delRes.log).toBe('');

        // 2. Strictly unpinned docs push (new branch, remote_oid = 000...) -> fast-skipped.
        runGit(repo, ['checkout', '-q', '-b', 'docs/notes']);
        writeFiles(repo, {
          'docs/tasks/notes.md': '# Notes\n',
          'projects/P01-demo.md': '# Project\n',
        });
        runGit(repo, ['add', '-A']);
        runGit(repo, ['commit', '-q', '-m', 'docs: add notes']);
        const docsSha = runGit(repo, ['rev-parse', 'HEAD']);
        const docsRes = runPrePush(repo, binDir, logFile, {
          stdin: `refs/heads/docs/notes ${docsSha} refs/heads/docs/notes ${zeroSha}\n`,
          env: {},
        });
        expect(docsRes.status).toBe(0);
        expect(docsRes.stdout).toContain('strictly docs-only');
        expect(docsRes.log).toBe('');

        // 3. README.md, AGENTS.md, and docs/adr/* pushes -> NOT skipped.
        for (const [branchName, relPath, body] of [
          ['docs/readme', 'README.md', '# Updated README\n'],
          ['docs/agents', 'AGENTS.md', '# Updated AGENTS\n'],
          ['docs/adr-new', 'docs/adr/0019-sample.md', '# ADR\n'],
        ] as const) {
          writeFileSync(logFile, '', 'utf8');
          runGit(repo, ['checkout', '-q', '-b', branchName, 'main']);
          writeFiles(repo, { [relPath]: body });
          runGit(repo, ['add', relPath]);
          runGit(repo, ['commit', '-q', '-m', `docs: update ${relPath}`]);
          const sha = runGit(repo, ['rev-parse', 'HEAD']);
          const res = runPrePush(repo, binDir, logFile, {
            stdin: `refs/heads/${branchName} ${sha} refs/heads/${branchName} ${baseSha}\n`,
            env: {},
          });
          expect(res.status).toBe(0);
          expect(res.log).toContain('JUST:test');
          expect(res.log).toContain('TYPECHECK');
        }

        // 4. Manual invocation (no stdin) on docs-only branch -> fast-skips against origin/main.
        writeFileSync(logFile, '', 'utf8');
        runGit(repo, ['checkout', '-q', 'docs/notes']);
        const manualDocs = runPrePush(repo, binDir, logFile, { stdin: '', env: {} });
        expect(manualDocs.status).toBe(0);
        expect(manualDocs.stdout).toContain('strictly docs-only');
        expect(manualDocs.log).toBe('');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('runs the full gate on first push of main to an empty remote with no remote-tracking base', () => {
      const { dir, repo } = createSeededRepo({
        'scripts/typecheck.sh': '#!/bin/sh\necho "TYPECHECK" >> "$PREPUSH_LOG"\n',
      });
      try {
        const remote = join(dir, 'empty-remote.git');
        runGit(dir, ['init', '-q', '--bare', remote]);
        runGit(repo, ['remote', 'add', 'origin', remote]);

        const binDir = join(dir, 'bin');
        const logFile = join(dir, 'calls.log');
        mkdirSync(binDir, { recursive: true });
        writeFileSync(logFile, '', 'utf8');
        const fakeJust = join(binDir, 'just');
        writeFileSync(fakeJust, '#!/usr/bin/env bash\necho "JUST:$*" >> "$PREPUSH_LOG"\n', 'utf8');
        chmodSync(fakeJust, 0o755);

        const mainSha = runGit(repo, ['rev-parse', 'HEAD']);
        const zeroSha = '0'.repeat(40);
        const res = runPrePush(repo, binDir, logFile, {
          stdin: `refs/heads/main ${mainSha} refs/heads/main ${zeroSha}\n`,
          env: {},
        });
        expect(res.status).toBe(0);
        expect(res.stdout).toContain('running full non-live suite + typecheck');
        expect(res.stdout).toContain('without reachable remote-tracking base');
        expect(res.log).toContain('JUST:test');
        expect(res.log).toContain('TYPECHECK');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
);
