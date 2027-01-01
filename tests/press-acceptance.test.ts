// Live template-press acceptance test (blueprint-only; [[remove]]d in stamped
// child repositories so they do not recurse).
//
// Run explicitly:
//   PRESS_ACCEPTANCE=1 pnpm exec vitest run tests/press-acceptance.test.ts
// Run one name set only (CI runs each set as its own job):
//   PRESS_ACCEPTANCE=1 PRESS_NAME_SET=unrelated \
//     pnpm exec vitest run tests/press-acceptance.test.ts
// Optionally point at a local template-press checkout:
//   PRESS_ACCEPTANCE=1 TEMPLATE_PRESS_PROJECT=/path/to/template-press \
//     pnpm exec vitest run tests/press-acceptance.test.ts
// cspell:ignore quillon vexley quartzly beaconry zephyrapp orbitctl maplewick
import { spawn, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');
const RUN_ACCEPTANCE = process.env['PRESS_ACCEPTANCE'] === '1';
const TEMPLATE_PRESS_SPEC = 'template-press==7.0.0';

interface Identity {
  package_name: string;
  repo_name: string;
  app_name: string;
  author: string;
  email: string;
  owner: string;
  display_name: string;
  cli_name: string;
}

interface NameSet {
  id: string;
  identity: Identity;
  /** First template-press release that can press this set; skipped until the pin reaches it. */
  needsPress?: string;
}

const PERSON = {
  author: 'Example Maintainer',
  email: 'maintainer@example.com',
  owner: 'example-labs',
} as const;

const NAME_SETS: readonly NameSet[] = [
  {
    // app_name and cli_name differ only in the separator, as in the template.
    id: 'same-shape',
    identity: {
      ...PERSON,
      package_name: 'harbor_sample',
      repo_name: 'harbor-sample',
      app_name: 'harbor_cli',
      cli_name: 'harbor-cli',
      display_name: 'Harbor Sample',
    },
  },
  {
    // No name can be derived from another one, and none is a dictionary word.
    id: 'unrelated',
    identity: {
      ...PERSON,
      author: 'Quillon Vexley',
      package_name: 'quartzly_ledger',
      repo_name: 'beaconry-service-monorepo',
      app_name: 'zephyrapp',
      cli_name: 'orbitctl',
      display_name: 'Maplewick Desk',
    },
  },
  {
    // The new-ts-project skill's own defaults for a one-word repository name.
    id: 'one-word',
    identity: {
      ...PERSON,
      package_name: 'zephyr',
      repo_name: 'zephyr',
      app_name: 'zephyr',
      cli_name: 'zephyr',
      display_name: 'Zephyr',
    },
    needsPress: '7.1.0',
  },
];

const REQUESTED_NAME_SET = process.env['PRESS_NAME_SET'];
if (REQUESTED_NAME_SET !== undefined && !NAME_SETS.some((set) => set.id === REQUESTED_NAME_SET)) {
  throw new Error(`PRESS_NAME_SET names no known set: ${REQUESTED_NAME_SET}`);
}

function isWaiting(set: NameSet): boolean {
  const pinned = TEMPLATE_PRESS_SPEC.split('==')[1] ?? '';
  return (
    set.needsPress !== undefined &&
    pinned.localeCompare(set.needsPress, 'en', { numeric: true }) < 0
  );
}

function runOrThrow(cmd: string, args: string[], cwd: string): string {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env['pnpm_config_verify_deps_before_run'];
  delete env['npm_config_verify_deps_before_run'];
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    timeout: 240_000,
    env,
  });
  if (result.status !== 0) {
    throw new Error(
      `Command failed (${result.status}): ${cmd} ${args.join(' ')}\n` +
        `cwd: ${cwd}\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`
    );
  }
  return result.stdout;
}

function pressCommand(): [string, string[]] {
  const localProject = process.env['TEMPLATE_PRESS_PROJECT'];
  if (localProject) {
    return ['uv', ['run', '--project', localProject, 'press']];
  }
  return ['uvx', ['--from', TEMPLATE_PRESS_SPEC, 'press']];
}

function collectFiles(dir: string, relBase = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectFiles(abs, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

/** Copy tracked and unignored working-tree files into a fresh git repo. */
function copyWorkingTreeToTempRepo(targetDir: string, identity: Identity): void {
  const listed = runOrThrow(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    REPO_ROOT
  );
  for (const rel of listed.split('\0')) {
    if (!rel) continue;
    const src = join(REPO_ROOT, rel);
    if (!existsSync(src)) continue;
    const dst = join(targetDir, rel);
    mkdirSync(dirname(dst), { recursive: true });
    if (lstatSync(src).isSymbolicLink()) {
      symlinkSync(readlinkSync(src), dst);
    } else {
      cpSync(src, dst, { verbatimSymlinks: true });
    }
  }
  runOrThrow('git', ['init', '-q', '--initial-branch=main'], targetDir);
  runOrThrow('git', ['config', 'user.name', 'Press Acceptance'], targetDir);
  runOrThrow('git', ['config', 'user.email', 'acceptance@example.org'], targetDir);
  runOrThrow('git', ['add', '--all'], targetDir);
  runOrThrow('git', ['commit', '-q', '-m', 'test: seed template copy'], targetDir);
  runOrThrow(
    'git',
    ['remote', 'add', 'origin', `https://github.com/${identity.owner}/${identity.repo_name}.git`],
    targetDir
  );
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rejectPort);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (addr === null || typeof addr === 'string') {
        srv.close(() => rejectPort(new Error('Failed to bind ephemeral TCP port')));
        return;
      }
      const { port } = addr;
      srv.close((err) => {
        if (err) rejectPort(err);
        else resolvePort(port);
      });
    });
  });
}

async function smokeTestBuiltApi(targetDir: string): Promise<void> {
  const port = await getFreePort();
  const child = spawn(process.execPath, ['apps/api/dist/server.js'], {
    cwd: targetDir,
    env: {
      ...process.env,
      PORT: String(port),
      LOG_LEVEL: 'silent',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString('utf8');
  });

  try {
    runOrThrow('sh', ['scripts/smoke-api.sh', `http://127.0.0.1:${port}`, '20'], targetDir);
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}\napi stderr:\n${stderr}`, {
      cause: err,
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      await new Promise<void>((resolveStop) => {
        const killTimer = setTimeout(() => {
          child.kill('SIGKILL');
        }, 5000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolveStop();
        });
        child.kill('SIGTERM');
      });
    }
  }
}

async function pressAndExerciseChild(identity: Identity): Promise<void> {
  const scratch = mkdtempSync(join(tmpdir(), 'ts-press-acceptance-'));
  const target = join(scratch, identity.repo_name);
  mkdirSync(target, { recursive: true });

  try {
    copyWorkingTreeToTempRepo(target, identity);

    const answersPath = join(scratch, 'press-answers.toml');
    const answersLines = [
      '[answers]',
      ...Object.entries(identity).map(([k, v]) => `${k} = ${JSON.stringify(v)}`),
    ];
    writeFileSync(answersPath, `${answersLines.join('\n')}\n`, 'utf8');

    const [pressBin, pressBaseArgs] = pressCommand();
    const runPress = (args: string[]): string =>
      runOrThrow(pressBin, [...pressBaseArgs, ...args], target);

    // 0. [[clean]] removes declared ignored build/coverage outputs without
    // touching tracked files or unignored untracked files.
    mkdirSync(join(target, 'coverage'), { recursive: true });
    writeFileSync(join(target, 'coverage', 'tracked-control.txt'), 'tracked\n', 'utf8');
    runOrThrow('git', ['add', '--force', 'coverage/tracked-control.txt'], target);
    runOrThrow('git', ['commit', '-q', '-m', 'test: add tracked control'], target);
    writeFileSync(join(target, 'tests', 'local-control.txt'), 'unignored\n', 'utf8');

    const cleanableOutputs = [
      'apps/cli/dist/stale.js',
      'apps/api/dist/stale.js',
      'apps/web/dist/stale.js',
      'packages/core/dist/stale.js',
      'coverage/stale.txt',
      'apps/cli/README.md',
      'apps/cli/LICENSE',
      'packages/core/LICENSE',
    ];
    for (const rel of cleanableOutputs) {
      mkdirSync(dirname(join(target, rel)), { recursive: true });
      writeFileSync(join(target, rel), 'stale\n', 'utf8');
    }

    runPress(['clean', '--target', '.', '--show']);
    for (const rel of cleanableOutputs) {
      expect(existsSync(join(target, rel)), `clean --show must keep ${rel}`).toBe(true);
    }

    runPress(['clean', '--target', '.']);
    for (const rel of cleanableOutputs) {
      expect(existsSync(join(target, rel)), `clean must remove ${rel}`).toBe(false);
    }
    expect(existsSync(join(target, 'coverage', 'tracked-control.txt'))).toBe(true);
    expect(existsSync(join(target, 'tests', 'local-control.txt'))).toBe(true);

    rmSync(join(target, 'tests', 'local-control.txt'));
    runOrThrow('git', ['rm', '-q', '-f', 'coverage/tracked-control.txt'], target);
    runOrThrow('git', ['commit', '-q', '-m', 'test: drop tracked control'], target);

    // 1. Tool check, dry-run (leaves tree clean), then real rebrand.
    runPress(['check-tools', '--target', '.']);
    runPress(['rebrand', '--target', '.', '--config', answersPath, '--dry-run']);
    expect(runOrThrow('git', ['status', '--porcelain'], target).trim()).toBe('');
    runPress(['rebrand', '--target', '.', '--config', answersPath]);

    // 2. Receipt and refreshed press-source.toml.
    const receipt = readFileSync(join(target, 'press', 'press-receipt.toml'), 'utf8');
    expect(receipt).toContain('verified = true');
    expect(receipt).toContain('"smorinlabs/difftree-action"');
    expect(receipt).toContain('"smorinlabs/template-press"');
    expect(receipt).toContain('"smorinlabs/template-press-rs"');
    expect(
      readFileSync(join(target, 'docs', 'tasks', 'setting-up-development.md'), 'utf8')
    ).toContain('https://github.com/smorinlabs/template-press-rs');

    const refreshedSource = readFileSync(join(target, 'press', 'press-source.toml'), 'utf8');
    expect(refreshedSource).toContain(`repo_name = "${identity.repo_name}"`);
    expect(refreshedSource).toContain(`cli_name = "${identity.cli_name}"`);

    // 3. CRITICAL: difftree-pr-comment.yml survives byte-for-byte intact.
    const sourceDifftree = readFileSync(
      join(REPO_ROOT, '.github', 'workflows', 'difftree-pr-comment.yml'),
      'utf8'
    );
    const childDifftree = readFileSync(
      join(target, '.github', 'workflows', 'difftree-pr-comment.yml'),
      'utf8'
    );
    expect(childDifftree).toBe(sourceDifftree);
    expect(childDifftree).toContain('uses: smorinlabs/difftree-action@');

    // 4. press-verify.yml and fork guard ship intact; template-only files are removed.
    expect(
      readFileSync(join(target, '.github', 'workflows', 'press-verify.yml'), 'utf8')
    ).toContain(TEMPLATE_PRESS_SPEC);
    expect(statSync(join(target, 'scripts', 'guard.sh')).isFile()).toBe(true);
    expect(statSync(join(target, 'tests', 'guard.test.ts')).isFile()).toBe(true);

    for (const removed of [
      '.github/workflows/template-receipt-guard.yml',
      '.github/workflows/update-contributors.yml',
      '.github/workflows/bootstrap-acceptance.yml',
      '.contributors.yml',
      'CONTRIBUTORS.md',
      'tests/contributors-automation.test.ts',
      'tests/press-acceptance.test.ts',
      'tests/bootstrap-skill.test.ts',
      '.claude/skills/new-ts-project/SKILL.md',
      'docs/port',
      'projects',
      'assets/images/logos',
      '.oss-scanner',
    ]) {
      expect(existsSync(join(target, removed)), `expected removed: ${removed}`).toBe(false);
    }

    const agentsSkillDir = join(target, '.agents', 'skills', 'new-ts-project');
    const retiredStubText = readFileSync(
      join(target, 'press', 'stubs', 'retired-bootstrap.md'),
      'utf8'
    );
    const isSkillDir = process.platform === 'win32' ? true : statSync(agentsSkillDir).isDirectory();
    const resolvedSkillReadme =
      process.platform === 'win32'
        ? retiredStubText
        : readFileSync(join(agentsSkillDir, 'README.md'), 'utf8');
    expect(isSkillDir).toBe(true);
    expect(resolvedSkillReadme).toBe(retiredStubText);

    // .project-harness config ships intact into stamped child repositories.
    expect(
      readFileSync(join(target, '.project-harness', 'project-harness.config.json'), 'utf8')
    ).toBe(
      readFileSync(join(REPO_ROOT, '.project-harness', 'project-harness.config.json'), 'utf8')
    );

    // 5. Resets and aligned 0.1.0 version surface.
    const rootPkg = JSON.parse(readFileSync(join(target, 'package.json'), 'utf8')) as {
      name: string;
      version: string;
    };
    const cliPkg = JSON.parse(readFileSync(join(target, 'apps/cli/package.json'), 'utf8')) as {
      name: string;
      version: string;
      bin: Record<string, string>;
    };
    const corePkg = JSON.parse(
      readFileSync(join(target, 'packages/core/package.json'), 'utf8')
    ) as { name: string; version: string };
    const apiPkg = JSON.parse(readFileSync(join(target, 'apps/api/package.json'), 'utf8')) as {
      name: string;
    };
    const webPkg = JSON.parse(readFileSync(join(target, 'apps/web/package.json'), 'utf8')) as {
      name: string;
    };
    const manifest = JSON.parse(
      readFileSync(join(target, '.release-please-manifest.json'), 'utf8')
    ) as Record<string, string>;

    expect(rootPkg.name).toBe(`${identity.repo_name}-workspace`);
    expect(rootPkg.version).toBe('0.1.0');
    expect(cliPkg.name).toBe(identity.repo_name);
    expect(cliPkg.version).toBe('0.1.0');
    expect(cliPkg.bin).toEqual({ [identity.cli_name]: 'dist/cli.js' });
    expect(corePkg.name).toBe(`${identity.repo_name}-core`);
    expect(corePkg.version).toBe('0.1.0');
    expect(apiPkg.name).toBe(`@${identity.repo_name}/api`);
    expect(webPkg.name).toBe(`@${identity.repo_name}/web`);
    expect(manifest['.']).toBe('0.1.0');
    expect(readFileSync(join(target, 'CHANGELOG.md'), 'utf8')).toBe('# Changelog\n');

    for (const [page, stub] of [
      ['README.md', 'press/stubs/readme.md'],
      ['PROJECTS.md', 'press/stubs/projects.md'],
      ['.github/SECURITY.md', 'press/stubs/security.md'],
      ['.claude/skills/new-ts-project/README.md', 'press/stubs/retired-bootstrap.md'],
      ['docs/skills/new-ts-project.md', 'press/stubs/bootstrap-provenance.md'],
      ['docs/POST_INIT.md', 'press/stubs/post-init.md'],
      ['docs/about/index.md', 'press/stubs/about-index.md'],
      ['docs/about/philosophy.md', 'press/stubs/project-philosophy.md'],
      ['docs/tutorials/full-project-setup.md', 'press/stubs/application-setup.md'],
    ] as const) {
      expect(readFileSync(join(target, page), 'utf8')).toBe(
        readFileSync(join(target, stub), 'utf8')
      );
    }

    const provenanceDoc = readFileSync(join(target, 'docs/skills/new-ts-project.md'), 'utf8');
    expect(provenanceDoc).toContain('PROJECT_SETUP.md');
    expect(provenanceDoc).toContain('RELEASE.md');
    expect(provenanceDoc).not.toContain('maintainers-release.md');

    for (const retainedDoc of [
      'docs/PROJECT_SETUP.md',
      'docs/RELEASE.md',
      'docs/adr/README.md',
      'docs/about/design-decisions.md',
    ]) {
      expect(existsSync(join(target, retainedDoc)), `expected retained doc: ${retainedDoc}`).toBe(
        true
      );
    }

    // 6. Regenerated lockfile carries the new workspace scope and no source identity.
    const lockfile = readFileSync(join(target, 'pnpm-lock.yaml'), 'utf8');
    expect(lockfile).toContain(`${identity.repo_name}-core`);
    expect(lockfile).not.toContain('ts-launch-blueprint');

    // 7. No stray source identity outside press/press-receipt.toml and kept external repos.
    const forbiddenTokens = [
      'ts-launch-blueprint',
      'ts_launch_blueprint',
      'ts-projects',
      'TS_PROJECTS',
      'TS Launch Blueprint',
    ];
    const leaks: string[] = [];
    for (const rel of collectFiles(target)) {
      if (rel === 'press/press-receipt.toml') continue;
      const text = readFileSync(join(target, rel), 'utf8');
      for (const token of forbiddenTokens) {
        if (text.includes(token)) {
          leaks.push(`${rel} contains ${token}`);
        }
      }
    }
    expect(leaks).toEqual([]);

    // 8. Child repository verifies frozen lockfile, runs just setup, formats,
    // passes every quality gate, docs-check, build (including web), CLI --version,
    // live API HTTP smoke test, and press verify!
    runOrThrow('pnpm', ['install', '--frozen-lockfile', '--prefer-offline'], target);
    runOrThrow('just', ['setup'], target);
    runOrThrow('pnpm', ['exec', 'oxfmt'], target);
    runOrThrow('git', ['add', '--all'], target);
    runOrThrow('git', ['commit', '-q', '-m', 'feat: initialize application'], target);
    runOrThrow('just', ['all'], target);
    runOrThrow('just', ['docs-check'], target);
    runOrThrow('just', ['build'], target);
    expect(existsSync(join(target, 'packages/core/dist/index.js'))).toBe(true);
    expect(existsSync(join(target, 'packages/core/dist/index.d.ts'))).toBe(true);
    expect(existsSync(join(target, 'apps/web/dist/index.html'))).toBe(true);
    expect(existsSync(join(target, 'apps/api/dist/server.js'))).toBe(true);
    expect(existsSync(join(target, 'apps/cli/dist/cli.js'))).toBe(true);
    expect(runOrThrow('just', ['version'], target).trim()).toBe(`${identity.cli_name} 0.1.0`);
    await smokeTestBuiltApi(target);
    runPress(['verify', '--target', '.']);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe.skipIf(!RUN_ACCEPTANCE)('live template-press acceptance', () => {
  for (const set of NAME_SETS) {
    if (REQUESTED_NAME_SET !== undefined && REQUESTED_NAME_SET !== set.id) continue;
    // Naming a waiting set explicitly still runs it, to try an unreleased press.
    const waiting = REQUESTED_NAME_SET === undefined && isWaiting(set);
    const title = waiting
      ? `NOT YET SUPPORTED: needs template-press ${set.needsPress}`
      : 'stamps a child repo cleanly, preserves difftree-pr-comment.yml intact, and passes child gates';
    it.skipIf(waiting)(
      `[${set.id}] ${title}`,
      async () => {
        await expect(pressAndExerciseChild(set.identity)).resolves.toBeUndefined();
      },
      360_000
    );
  }
});

const WORKFLOW_PATH = join(REPO_ROOT, '.github', 'workflows', 'bootstrap-acceptance.yml');

interface AcceptanceWorkflow {
  on: Record<string, { paths?: string[]; 'paths-ignore'?: string[] } | null>;
  jobs: Record<
    string,
    {
      name?: string;
      if?: string;
      needs?: string | string[];
      strategy?: { matrix?: { 'name-set'?: string[] } };
      steps: Array<{ id?: string; run?: string; env?: Record<string, string> }>;
    }
  >;
}

function readWorkflow(): AcceptanceWorkflow {
  return parse(readFileSync(WORKFLOW_PATH, 'utf8')) as AcceptanceWorkflow;
}

function stepScript(job: string, id: string): string {
  const script = readWorkflow().jobs[job]?.steps.find((step) => step.id === id)?.run;
  if (script === undefined) throw new Error(`missing step ${job}/${id}`);
  return script;
}

function write(dir: string, rel: string, text: string): void {
  mkdirSync(dirname(join(dir, rel)), { recursive: true });
  writeFileSync(join(dir, rel), text, 'utf8');
}

describe('bootstrap-acceptance.yml as a required check', () => {
  it('always starts on pull requests and in the merge queue', () => {
    const { on } = readWorkflow();
    expect(Object.keys(on)).toEqual(expect.arrayContaining(['pull_request', 'merge_group']));
    expect(on['pull_request']).not.toHaveProperty('paths');
    expect(on['pull_request']).not.toHaveProperty('paths-ignore');
  });

  it('runs every supported name set and lists every waiting one', () => {
    const { jobs } = readWorkflow();
    expect(jobs['press']?.strategy?.matrix?.['name-set']).toEqual(
      NAME_SETS.filter((set) => !isWaiting(set)).map((set) => set.id)
    );
    const gate = jobs['bootstrap-acceptance']?.steps.find((step) => step.id === 'gate');
    expect(gate?.env?.['WAITING'] ?? '').toBe(
      NAME_SETS.filter(isWaiting)
        .map((set) => `${set.id} (needs template-press ${set.needsPress})`)
        .join(', ')
    );
  });

  it('reports one always-run result for the whole workflow', () => {
    const gate = readWorkflow().jobs['bootstrap-acceptance'];
    expect(gate?.name).toBe('bootstrap-acceptance');
    expect(gate?.if).toBe('always()');
    expect(gate?.needs).toEqual(['plan', 'press']);
  });

  // The steps below run on Linux only; Windows has no POSIX bash guarantee.
  describe.skipIf(process.platform === 'win32')('step scripts', () => {
    it.each([
      ['success', 'true', 'success', 0],
      ['success', 'false', 'skipped', 0],
      ['success', 'true', 'failure', 1],
      ['success', 'true', 'cancelled', 1],
      ['success', 'true', 'skipped', 1],
      ['failure', '', 'skipped', 1],
      ['cancelled', '', 'skipped', 1],
      ['success', '', 'skipped', 1],
    ])('gate: plan=%s run=%s press=%s exits %i', (plan, run, press, status) => {
      const result = spawnSync('bash', ['-c', stepScript('bootstrap-acceptance', 'gate')], {
        encoding: 'utf8',
        env: {
          PATH: process.env['PATH'],
          GITHUB_STEP_SUMMARY: '/dev/null',
          PLAN_RESULT: plan,
          RUN: run,
          PRESS_RESULT: press,
          WAITING: 'one-word',
        },
      });
      expect(result).toMatchObject({ status });
    });

    it.each<[string, string, (dir: string) => void]>([
      ['a file edited in a removed folder', 'false', (d) => write(d, 'projects/a.md', 'new\n')],
      ['a file added to a removed folder', 'false', (d) => write(d, 'docs/port/b.md', 'b\n')],
      ['no change', 'true', () => {}],
      ['a file outside the removed folders', 'true', (d) => write(d, 'README.md', 'new\n')],
      [
        'a mix of both',
        'true',
        (d) => {
          write(d, 'projects/a.md', 'new\n');
          write(d, 'docs/index.md', 'x\n');
        },
      ],
      // Both make press refuse: a stale [[remove]] rule, and a link in a removed folder.
      ['a deletion in a removed folder', 'true', (d) => rmSync(join(d, 'projects/a.md'))],
      ['a symlink in a removed folder', 'true', (d) => symlinkSync('a.md', join(d, 'projects/l'))],
      ['a folder with a similar name', 'true', (d) => write(d, 'projects-x/a.md', 'x\n')],
    ])('plan: %s -> run=%s', (_label, expected, change) => {
      const dir = mkdtempSync(join(tmpdir(), 'press-plan-'));
      try {
        const git = (...args: string[]): string =>
          runOrThrow(
            'git',
            ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args],
            dir
          ).trim();
        git('init', '-q');
        write(dir, 'projects/a.md', 'a\n');
        write(dir, 'README.md', 'r\n');
        git('add', '--all');
        git('commit', '-q', '-m', 'base');
        const base = git('rev-parse', 'HEAD');
        change(dir);
        git('add', '--all');
        git('commit', '-q', '--allow-empty', '-m', 'change');
        const plan = (eventName: string, baseSha: string): string => {
          const output = join(dir, '.git', 'github-output');
          writeFileSync(output, '');
          const result = spawnSync('bash', ['-c', stepScript('plan', 'decide')], {
            cwd: dir,
            encoding: 'utf8',
            env: {
              PATH: process.env['PATH'],
              GITHUB_OUTPUT: output,
              EVENT_NAME: eventName,
              BASE_SHA: baseSha,
            },
          });
          if (result.status !== 0) throw new Error(result.stdout + result.stderr);
          return readFileSync(output, 'utf8').trim();
        };
        expect(plan('pull_request', base)).toBe(`run=${expected}`);
        expect(plan('pull_request', '')).toBe('run=true');
        expect(plan('pull_request', 'f'.repeat(40))).toBe('run=true');
        expect(plan('merge_group', base)).toBe('run=true');
        expect(plan('schedule', '')).toBe('run=true');
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it('skips only for folders that press-rules.toml removes', () => {
      const folders = stepScript('plan', 'decide').match(/^removed='([^']+)'$/m)?.[1];
      const rules = readFileSync(join(REPO_ROOT, 'press', 'press-rules.toml'), 'utf8');
      const declared = [...rules.matchAll(/^\[\[remove\]\]\ndir = "([^"]+)"$/gm)].map((m) => m[1]);
      expect(folders).toBeTruthy();
      for (const folder of folders?.split('|') ?? []) {
        expect(declared).toContain(folder);
      }
    });
  });
});
