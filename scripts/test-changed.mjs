#!/usr/bin/env node
// Diff-based selective test runner for the Inner Loop (ADR 0019).
// Zero external dependencies; invoked via `just test-changed [base]`.
// Keeps zero source-identity tokens so template-press and check-removable work cleanly.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const USAGE = `Usage: node scripts/test-changed.mjs [base] [--dry-run] [-- <vitest-args...>]

Run only Vitest test files impacted by current git changes:
  - Default scope: staged + unstaged + deleted + untracked files vs HEAD.
  - Clean-tree fallback: <merge-base>..HEAD against origin/HEAD -> origin/main -> main.
  - Explicit [base]: <merge-base(base, HEAD)>..HEAD + working tree + untracked.
  - Fails closed to the full suite on global config edits, deleted source files,
    unreachable/shallow bases, or unmapped non-doc files.

Options:
  --dry-run   Print the 1-line rationale and planned Vitest command without executing.
  -h, --help  Show this help message and exit 0.
`;

function git(repoRoot, args) {
  const res = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8' });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

function resolveRepoRoot() {
  const top = git(process.cwd(), ['rev-parse', '--show-toplevel']);
  if (top.status === 0 && top.stdout.trim()) {
    return top.stdout.trim();
  }
  return process.cwd();
}

function splitNull(text) {
  return text.split('\0').filter((entry) => entry.length > 0);
}

function resolveDefaultBase(repoRoot) {
  const candidates = [];
  const originHead = git(repoRoot, [
    'symbolic-ref',
    '--quiet',
    '--short',
    'refs/remotes/origin/HEAD',
  ]);
  if (originHead.status === 0 && originHead.stdout.trim()) {
    candidates.push(originHead.stdout.trim());
  }
  candidates.push('origin/main', 'main');
  for (const ref of candidates) {
    if (git(repoRoot, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).status === 0) {
      return ref;
    }
  }
  return null;
}

function collectChangedFiles(repoRoot, explicitBase) {
  const inGit = git(repoRoot, ['rev-parse', '--is-inside-work-tree']);
  if (inGit.status !== 0 || inGit.stdout.trim() !== 'true') {
    return {
      scope: 'no-git',
      files: [],
      forceFullReason: 'not inside a git worktree',
    };
  }

  const hasHead = git(repoRoot, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}']).status === 0;
  if (!hasHead) {
    const unbornRes = git(repoRoot, [
      'ls-files',
      '--cached',
      '--others',
      '--exclude-standard',
      '-z',
    ]);
    if (unbornRes.status !== 0) {
      return {
        scope: 'unborn-HEAD',
        files: [],
        forceFullReason: `git ls-files failed on unborn HEAD (exit ${unbornRes.status})`,
      };
    }
    const unbornFiles = splitNull(unbornRes.stdout);
    return {
      scope: 'unborn-HEAD',
      files: [...new Set(unbornFiles)],
      forceFullReason: null,
    };
  }

  const stagedRes = git(repoRoot, ['diff', '--cached', '--no-renames', '--name-only', '-z']);
  const unstagedRes = git(repoRoot, ['diff', '--no-renames', '--name-only', '-z']);
  const untrackedRes = git(repoRoot, ['ls-files', '--others', '--exclude-standard', '-z']);
  for (const [label, res] of [
    ['git diff --cached', stagedRes],
    ['git diff', unstagedRes],
    ['git ls-files --others', untrackedRes],
  ]) {
    if (res.status !== 0) {
      return {
        scope: 'working-tree+untracked',
        files: [],
        forceFullReason: `${label} failed (exit ${res.status})`,
      };
    }
  }
  const staged = splitNull(stagedRes.stdout);
  const unstaged = splitNull(unstagedRes.stdout);
  const untracked = splitNull(untrackedRes.stdout);
  const workingTree = [...new Set([...staged, ...unstaged, ...untracked])];

  if (!explicitBase && workingTree.length > 0) {
    return {
      scope: 'working-tree+untracked',
      files: workingTree,
      forceFullReason: null,
    };
  }

  const baseRef = explicitBase || resolveDefaultBase(repoRoot);
  if (!baseRef) {
    return {
      scope: explicitBase ? `base:${explicitBase}` : 'clean-tree',
      files: [],
      forceFullReason: 'no base ref (origin/HEAD, origin/main, main) available',
    };
  }
  if (git(repoRoot, ['rev-parse', '--verify', '--quiet', `${baseRef}^{commit}`]).status !== 0) {
    return {
      scope: `base:${baseRef}`,
      files: [],
      forceFullReason: `base ref '${baseRef}' unreachable (shallow clone or unknown ref)`,
    };
  }

  const mb = git(repoRoot, ['merge-base', baseRef, 'HEAD']);
  if (mb.status !== 0 || !mb.stdout.trim()) {
    return {
      scope: `${baseRef}..HEAD`,
      files: [],
      forceFullReason: `no merge-base with '${baseRef}' (shallow clone or unrelated history)`,
    };
  }

  const mergeBase = mb.stdout.trim();
  const committedDiff = git(repoRoot, [
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    `${mergeBase}..HEAD`,
  ]);
  if (committedDiff.status !== 0) {
    return {
      scope: `${baseRef}(${mergeBase.slice(0, 7)})..HEAD`,
      files: [],
      forceFullReason: `git diff failed against '${baseRef}'`,
    };
  }

  const committed = splitNull(committedDiff.stdout);
  const merged = [...new Set([...committed, ...workingTree])];
  const shortBase = mergeBase.slice(0, 7);
  const scope =
    workingTree.length > 0
      ? `${baseRef}(${shortBase})..HEAD+working-tree`
      : `${baseRef}(${shortBase})..HEAD`;
  return { scope, files: merged, forceFullReason: null };
}

function isGlobalTrigger(file) {
  return (
    file === 'package.json' ||
    file === 'pnpm-lock.yaml' ||
    file === 'pnpm-workspace.yaml' ||
    file === '.nvmrc' ||
    file === '.npmrc' ||
    file === 'vitest.config.ts' ||
    file === 'tsconfig.json' ||
    file === 'tsconfig.base.json' ||
    file === 'scripts/test-changed.mjs' ||
    /^(?:packages|apps)\/[^/]+\/(?:package\.json|tsconfig.*\.json|vitest\.config\.ts|vite\.config\.ts)$/.test(
      file
    )
  );
}

function isRepoHygienePinnedDoc(file) {
  return (
    file === 'docs/PROJECT_SETUP.md' ||
    file === 'docs/POST_INIT.md' ||
    file === 'docs/RELEASE.md' ||
    file === 'docs/docs.md' ||
    file.startsWith('docs/about/') ||
    file.startsWith('docs/adr/') ||
    file === 'docs/tools/github-actions.md' ||
    file === 'docs/tasks/using-ci-cd.md' ||
    file === 'docs/reference/versioning.md' ||
    file === 'docs/reference/project-structure.md' ||
    file === 'docs/tutorials/full-project-setup.md'
  );
}

function isInnerDocsOnly(file) {
  if (
    file === 'docs/api/contract.snapshot.json' ||
    file === 'docs/skills/new-ts-project.md' ||
    isRepoHygienePinnedDoc(file)
  ) {
    return false;
  }
  if (
    file === 'README.md' ||
    file === 'packages/core/README.md' ||
    file === 'CHANGELOG.md' ||
    file === 'PROJECTS.md' ||
    file === 'LICENSE'
  ) {
    return true;
  }
  return (
    file.startsWith('docs/') ||
    file.startsWith('projects/') ||
    file.startsWith('.project-harness/') ||
    file === '.github/CODE_OF_CONDUCT.md' ||
    (file.startsWith('assets/') && !file.startsWith('assets/images/logos/'))
  );
}

function addIfExists(repoRoot, set, relPath) {
  if (existsSync(join(repoRoot, relPath))) {
    set.add(relPath);
  }
}

function classifyAndPlan(repoRoot, files) {
  const globalHits = files.filter(isGlobalTrigger);
  if (globalHits.length > 0) {
    const preview = globalHits.slice(0, 3).join(', ');
    const suffix = globalHits.length > 3 ? ', ...' : '';
    return {
      mode: 'full',
      reason: `global config trigger (${preview}${suffix})`,
    };
  }

  const explicitTests = new Set();
  const relatedInputs = new Set();
  const deletedSources = [];
  let nonDocsCount = 0;

  for (const file of files) {
    if (isInnerDocsOnly(file)) {
      continue;
    }
    nonDocsCount += 1;
    const exists = existsSync(join(repoRoot, file));

    // Direct test file (including untracked new tests); ignore deleted test files.
    if (/^(?:(?:packages|apps)\/[^/]+\/)?tests\/.+\.test\.tsx?$/.test(file)) {
      if (exists) {
        explicitTests.add(file);
      }
      continue;
    }

    // Golden CLI help snapshots (loaded via fs, invisible to Vite graph).
    if (file.startsWith('apps/cli/tests/__snapshots__/')) {
      addIfExists(repoRoot, explicitTests, 'apps/cli/tests/help-snapshots.test.ts');
      continue;
    }

    // API contract snapshot (read via fs.readFileSync in contract-snapshot.test.ts).
    if (file === 'docs/api/contract.snapshot.json') {
      addIfExists(repoRoot, explicitTests, 'apps/api/tests/contract-snapshot.test.ts');
      continue;
    }

    // Core package source / test helpers / build config.
    if (file.startsWith('packages/core/src/') || file.startsWith('packages/core/tests/')) {
      if (exists) {
        relatedInputs.add(file);
      } else {
        deletedSources.push(file);
      }
      if (file.startsWith('packages/core/src/')) {
        addIfExists(repoRoot, explicitTests, 'apps/cli/tests/e2e.test.ts');
        addIfExists(repoRoot, explicitTests, 'apps/api/tests/e2e.test.ts');
        addIfExists(repoRoot, explicitTests, 'apps/web/tests/bundle.test.ts');
        addIfExists(repoRoot, explicitTests, 'apps/web/tests/types.test.ts');
      }
      continue;
    }
    if (file === 'packages/core/tsdown.config.ts' || file.startsWith('packages/core/scripts/')) {
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      if (file === 'packages/core/tsdown.config.ts') {
        addIfExists(repoRoot, explicitTests, 'apps/cli/tests/e2e.test.ts');
        addIfExists(repoRoot, explicitTests, 'apps/api/tests/e2e.test.ts');
      }
      continue;
    }

    // CLI app source / helpers / build config.
    if (
      file.startsWith('apps/cli/src/') ||
      file.startsWith('apps/cli/tests/') ||
      file === 'apps/cli/tsdown.config.ts'
    ) {
      if (exists && file !== 'apps/cli/tsdown.config.ts') {
        relatedInputs.add(file);
      } else if (!exists) {
        deletedSources.push(file);
      }
      addIfExists(repoRoot, explicitTests, 'apps/cli/tests/e2e.test.ts');
      continue;
    }
    if (file.startsWith('apps/cli/scripts/')) {
      addIfExists(repoRoot, explicitTests, 'apps/cli/tests/e2e.test.ts');
      continue;
    }

    // API app source / helpers / build config / Dockerfile.
    if (
      file.startsWith('apps/api/src/') ||
      file.startsWith('apps/api/tests/') ||
      file === 'apps/api/tsdown.config.ts'
    ) {
      if (exists && file !== 'apps/api/tsdown.config.ts') {
        relatedInputs.add(file);
      } else if (!exists) {
        deletedSources.push(file);
      }
      addIfExists(repoRoot, explicitTests, 'apps/api/tests/e2e.test.ts');
      if (file === 'apps/api/src/router.ts' || file === 'apps/api/src/trpc.ts') {
        addIfExists(repoRoot, explicitTests, 'apps/web/tests/types.test.ts');
      }
      continue;
    }
    if (file === 'apps/api/Dockerfile') {
      addIfExists(repoRoot, explicitTests, 'tests/publish-container.test.ts');
      continue;
    }

    // Web app source / helpers / HTML entry.
    if (
      file.startsWith('apps/web/src/') ||
      file.startsWith('apps/web/tests/') ||
      file === 'apps/web/index.html'
    ) {
      if (exists && file !== 'apps/web/index.html') {
        relatedInputs.add(file);
      } else if (!exists) {
        deletedSources.push(file);
      }
      addIfExists(repoRoot, explicitTests, 'apps/web/tests/bundle.test.ts');
      continue;
    }
    if (file.startsWith('apps/web/e2e/') || file === 'apps/web/playwright.config.ts') {
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }

    // Repo-level contract test routing (all 13 tests/*.test.ts blind-spot map).
    if (
      file === '.github/workflows/audit-triage.yml' ||
      file === '.github/scripts/muse_audit_triage.py' ||
      file.startsWith('.github/muse-audit-triage/')
    ) {
      addIfExists(repoRoot, explicitTests, 'tests/audit-triage.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    if (
      file.startsWith('.claude/skills/new-ts-project/') ||
      file.startsWith('.agents/skills/new-ts-project') ||
      file === 'docs/skills/new-ts-project.md'
    ) {
      addIfExists(repoRoot, explicitTests, 'tests/bootstrap-skill.test.ts');
      continue;
    }
    if (file === '.oxlintrc.json' || file === '.dependency-cruiser.cjs') {
      addIfExists(repoRoot, explicitTests, 'tests/boundaries.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    if (file === '.github/workflows/ci.yml') {
      addIfExists(repoRoot, explicitTests, 'tests/ci-change-detection.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    if (
      file === 'scripts/ci-run-parallel.sh' ||
      file === 'scripts/ci-step-summary.mjs' ||
      file === '.github/matchers/gcc.json'
    ) {
      addIfExists(repoRoot, explicitTests, 'tests/ci-observability.test.ts');
      continue;
    }
    if (
      file === 'CONTRIBUTORS.md' ||
      file === '.contributors.yml' ||
      file === '.contributors.jsonl' ||
      file === '.github/workflows/update-contributors.yml'
    ) {
      addIfExists(repoRoot, explicitTests, 'tests/contributors-automation.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    if (
      file === 'scripts/check-gitleaks.sh' ||
      file === 'scripts/install-gitleaks.sh' ||
      file === '.gitleaks.toml' ||
      file === '.gitleaksignore'
    ) {
      addIfExists(repoRoot, explicitTests, 'tests/gitleaks-scripts.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    if (file === 'scripts/guard.sh') {
      addIfExists(repoRoot, explicitTests, 'tests/guard.test.ts');
      continue;
    }
    if (file === 'scripts/pre-push-tests.sh') {
      addIfExists(repoRoot, explicitTests, 'tests/test-changed.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    if (file.startsWith('press/') || file === 'scripts/reset-version.mjs') {
      addIfExists(repoRoot, explicitTests, 'tests/press-config.test.ts');
      // press:template-only start
      addIfExists(repoRoot, explicitTests, 'tests/press-rules.test.ts');
      // press:template-only end
      addIfExists(repoRoot, explicitTests, 'tests/bootstrap-skill.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    // press:template-only start
    if (file === '.github/workflows/press-verify.yml') {
      addIfExists(repoRoot, explicitTests, 'tests/press-rules.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    // press:template-only end
    if (file === '.github/workflows/difftree-pr-comment.yml') {
      addIfExists(repoRoot, explicitTests, 'tests/press-config.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }
    if (file === 'scripts/publish-container.mjs' || file === 'scripts/publish-container.d.mts') {
      addIfExists(repoRoot, explicitTests, 'tests/publish-container.test.ts');
      continue;
    }
    if (
      file === 'scripts/setup-github-environments.sh' ||
      file === 'scripts/setup-npm-publishing.sh'
    ) {
      addIfExists(repoRoot, explicitTests, 'tests/setup-scripts.test.ts');
      continue;
    }
    if (file === 'Justfile') {
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      addIfExists(repoRoot, explicitTests, 'tests/press-config.test.ts');
      continue;
    }
    if (
      isRepoHygienePinnedDoc(file) ||
      file === 'lefthook.yml' ||
      file === '.gitmessage' ||
      file.startsWith('commitlint') ||
      file === '.oxfmtrc.json' ||
      file === '.editorconfig' ||
      file === '.editorconfig-checker.json' ||
      file === 'cspell.json' ||
      file === '.codecov.yml' ||
      file === 'Makefile' ||
      file === 'mise.toml' ||
      file === 'AGENTS.md' ||
      file === 'CLAUDE.md' ||
      file === '.claude/settings.json' ||
      file === '.coderabbit.yaml' ||
      file === 'llms.txt' ||
      file === '.gitignore' ||
      file === 'release-please-config.json' ||
      file === '.release-please-manifest.json' ||
      file === 'scripts/check-large-files.sh' ||
      file === 'scripts/install-editorconfig-checker.sh' ||
      file.startsWith('.github/') ||
      file.startsWith('.flox/') ||
      file.startsWith('.devcontainer/') ||
      file.startsWith('.vscode/') ||
      file.startsWith('.greptile/') ||
      file.startsWith('.oss-scanner/') ||
      file.startsWith('assets/images/logos/')
    ) {
      addIfExists(repoRoot, explicitTests, 'tests/repo-hygiene.test.ts');
      continue;
    }

    // Fail closed on any unmapped non-doc file.
    return {
      mode: 'full',
      reason: `unmapped file (${file})`,
    };
  }

  if (nonDocsCount === 0) {
    return { mode: 'skip', reason: 'docs-only diff' };
  }
  if (deletedSources.length > 0) {
    const preview = deletedSources.slice(0, 3).join(', ');
    const suffix = deletedSources.length > 3 ? ', ...' : '';
    return {
      mode: 'full',
      reason: `deleted source file (${preview}${suffix})`,
    };
  }
  if (relatedInputs.size > 0) {
    return {
      mode: 'related',
      related: [...relatedInputs, ...explicitTests],
      sourceCount: relatedInputs.size,
      explicitTests: [...explicitTests],
    };
  }
  if (explicitTests.size > 0) {
    return { mode: 'direct', files: [...explicitTests].toSorted() };
  }
  return { mode: 'skip', reason: 'deleted test file(s) only' };
}

function parseCliArgs(argv) {
  let explicitBase = null;
  let dryRun = false;
  let showHelp = false;
  const extraVitestArgs = [];

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') {
      extraVitestArgs.push(...argv.slice(i + 1));
      break;
    }
    if (arg === '-h' || arg === '--help') {
      showHelp = true;
      continue;
    }
    if (arg === '--dry-run') {
      dryRun = true;
      continue;
    }
    if (arg.startsWith('-')) {
      extraVitestArgs.push(arg);
    } else if (explicitBase === null) {
      explicitBase = arg;
    } else {
      extraVitestArgs.push(arg);
    }
  }

  return { explicitBase, dryRun, showHelp, extraVitestArgs };
}

export function quoteWin32CmdArg(arg) {
  if (arg.length === 0) {
    return '""';
  }
  if (!/[\s"&|<>()^%!]/.test(arg)) {
    return arg;
  }
  const escaped = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  return `"${escaped}"`;
}

export function resolveVitestEntry(repoRoot) {
  const pkgCandidates = [join(repoRoot, 'node_modules', 'vitest', 'package.json')];
  try {
    const req = createRequire(join(repoRoot, 'package.json'));
    const resolvedPkg = req.resolve('vitest/package.json');
    if (!pkgCandidates.includes(resolvedPkg)) {
      pkgCandidates.push(resolvedPkg);
    }
  } catch {
    // Vitest not resolvable via Node resolution from repoRoot.
  }

  for (const pkgPath of pkgCandidates) {
    if (!existsSync(pkgPath)) {
      continue;
    }
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
      const binField = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin?.vitest;
      if (typeof binField === 'string' && binField.length > 0) {
        const entry = resolve(dirname(pkgPath), binField);
        if (existsSync(entry)) {
          return entry;
        }
      }
    } catch {
      // Ignore malformed package.json and continue fallback chain.
    }
  }
  return null;
}

export function buildVitestSpawnSpec(
  repoRoot,
  vitestArgs,
  platform = process.platform,
  execPath = process.execPath
) {
  const vitestEntry = resolveVitestEntry(repoRoot);
  if (vitestEntry) {
    return {
      command: execPath,
      args: [vitestEntry, ...vitestArgs],
      shell: false,
    };
  }

  const isWin = platform === 'win32';
  const localBin = join(repoRoot, 'node_modules', '.bin', isWin ? 'vitest.cmd' : 'vitest');
  if (existsSync(localBin)) {
    return isWin
      ? {
          command: quoteWin32CmdArg(localBin),
          args: vitestArgs.map(quoteWin32CmdArg),
          shell: true,
        }
      : { command: localBin, args: vitestArgs, shell: false };
  }

  const pnpmArgs = ['exec', 'vitest', ...vitestArgs];
  return isWin
    ? {
        command: 'pnpm.cmd',
        args: pnpmArgs.map(quoteWin32CmdArg),
        shell: true,
      }
    : { command: 'pnpm', args: pnpmArgs, shell: false };
}

function runVitest(repoRoot, vitestArgs, dryRun) {
  if (dryRun) {
    console.log(`test-changed[dry-run]: vitest ${vitestArgs.join(' ')}`);
    return 0;
  }

  const spec = buildVitestSpawnSpec(repoRoot, vitestArgs);
  const res = spawnSync(spec.command, spec.args, {
    cwd: repoRoot,
    stdio: 'inherit',
    shell: spec.shell,
  });
  return res.status ?? 1;
}

function main() {
  const { explicitBase, dryRun, showHelp, extraVitestArgs } = parseCliArgs(process.argv.slice(2));
  if (showHelp) {
    process.stdout.write(USAGE);
    process.exit(0);
  }

  const repoRoot = resolveRepoRoot();
  const { scope, files, forceFullReason } = collectChangedFiles(repoRoot, explicitBase);
  const commonFlags = [
    '--reporter=minimal',
    '--silent=passed-only',
    '--passWithNoTests',
    ...extraVitestArgs,
  ];

  if (forceFullReason) {
    console.log(`test-changed: scope=${scope} | fallback=full (${forceFullReason})`);
    process.exit(runVitest(repoRoot, ['run', ...commonFlags], dryRun));
  }

  if (files.length === 0) {
    console.log(`test-changed: scope=${scope} (0 files) -> skip (0 tests)`);
    process.exit(0);
  }

  const plan = classifyAndPlan(repoRoot, files);
  if (plan.mode === 'skip') {
    console.log(
      `test-changed: scope=${scope} (${files.length} file(s), ${plan.reason}) -> skip (0 tests)`
    );
    process.exit(0);
  }

  if (plan.mode === 'full') {
    console.log(
      `test-changed: scope=${scope} (${files.length} file(s)) | fallback=full (${plan.reason})`
    );
    process.exit(runVitest(repoRoot, ['run', ...commonFlags], dryRun));
  }

  if (plan.mode === 'direct') {
    console.log(
      `test-changed: scope=${scope} (${files.length} file(s)) -> direct [${plan.files.join(', ')}]`
    );
    process.exit(runVitest(repoRoot, ['run', ...plan.files, ...commonFlags], dryRun));
  }

  const routedNote =
    plan.explicitTests.length > 0 ? ` + ${plan.explicitTests.length} routed e2e/contract` : '';
  console.log(
    `test-changed: scope=${scope} (${files.length} file(s)) -> related (${plan.sourceCount} src${routedNote})`
  );
  const absRelated = plan.related.map((relPath) => resolve(repoRoot, relPath));
  process.exit(runVitest(repoRoot, ['related', ...absRelated, '--run', ...commonFlags], dryRun));
}

const isDirectRun = (() => {
  if (!process.argv[1]) {
    return false;
  }
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();

if (isDirectRun) {
  main();
}
