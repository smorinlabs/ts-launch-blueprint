// Press configuration, difftree retention, and version-reset contract tests.
// Ships to pressed child repositories as well: every assertion stays valid both
// in the source blueprint and after a press rebrand.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const REPO_ROOT = resolve(import.meta.dirname, '..');

function readText(relPath: string): string {
  return readFileSync(join(REPO_ROOT, relPath), 'utf8');
}

/** Run a script with stub press/uvx/just/uname first on PATH; stubs echo their arguments. */
function runWithStubs(
  script: string,
  { platform, pressVersion }: { platform: string; pressVersion?: string }
): { status: number | null; stdout: string; stderr: string } {
  const bin = mkdtempSync(join(tmpdir(), 'press-verify-'));
  const stub = (name: string, body: string): void =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  try {
    const [os, arch] = platform.split(' ');
    stub('uname', `[ "$1" = -s ] && echo ${os} || echo ${arch}`);
    stub('uvx', 'echo "uvx $*"');
    stub('just', 'echo "just $*"');
    if (pressVersion !== undefined) {
      stub(
        'press',
        `[ "$1" = --version ] && echo "press ${pressVersion}" || echo "global press $*"`
      );
    }
    return spawnSync('/bin/sh', ['-c', script], {
      encoding: 'utf8',
      env: { PATH: `${bin}:/usr/bin:/bin` },
    });
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
}

/** Extract `key = "value"` pairs from a single-section TOML file. */
function readSimpleTomlStrings(text: string): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('[')) continue;
    const match = line.match(/^([a-z_][a-z0-9_]*)\s*=\s*"([^"]*)"\s*$/);
    if (match?.[1] !== undefined && match[2] !== undefined) {
      entries[match[1]] = match[2];
    }
  }
  return entries;
}

describe('template-press configuration contract', () => {
  const sourceToml = readText('press/press-source.toml');
  const rulesToml = readText('press/press-rules.toml');

  it('declares every required and Node/TS identity field in press/press-source.toml', () => {
    const identity = readSimpleTomlStrings(sourceToml);
    for (const field of [
      'package_name',
      'repo_name',
      'app_name',
      'author',
      'email',
      'owner',
      'display_name',
      'cli_name',
    ]) {
      expect(identity[field], `missing [identity].${field}`).toBeTruthy();
    }
  });

  it('declares Node language, pnpm-lock regeneration, and difftree/template-press keep_names', () => {
    expect(rulesToml).toMatch(/^\s*languages\s*=\s*\["node"\]/m);
    expect(rulesToml).toContain('"smorinlabs/difftree-action"');
    expect(rulesToml).toContain('"smorinlabs/template-press"');
    // Exact-name rule: the entry above does not cover the Rust repository, and
    // press verify passes even when that link is rewritten to the child's owner.
    expect(rulesToml).toContain('"smorinlabs/template-press-rs"');
    expect(rulesToml).toContain('"pnpm-lock.yaml"');
    expect(rulesToml).toContain('command = ["pnpm", "install", "--lockfile-only"]');
    expect(rulesToml).toContain('scan = "boundary"');
  });

  it('never removes .github/workflows/difftree-pr-comment.yml', () => {
    // Child repos MUST inherit difftree-pr-comment.yml intact via keep_names.
    const removeBlocks = rulesToml.split(/^\[\[remove\]\]/m).slice(1);
    const removedFiles = removeBlocks
      .map((block) => block.match(/^\s*file\s*=\s*"([^"]+)"/m)?.[1])
      .filter((file): file is string => file !== undefined);
    expect(removedFiles).not.toContain('.github/workflows/difftree-pr-comment.yml');
  });

  it('every [[reset]] stub_file exists on disk and contains no current source identity literals', () => {
    const identity = readSimpleTomlStrings(sourceToml);
    const stubMatches = [...rulesToml.matchAll(/^\s*stub_file\s*=\s*"([^"]+)"/gm)];
    expect(stubMatches.length).toBeGreaterThan(0);

    const leaked: string[] = [];
    const tokens = [
      identity['package_name'],
      identity['repo_name'],
      identity['app_name'],
      identity['cli_name'],
      identity['display_name'],
      identity['owner'],
    ].filter((token): token is string => Boolean(token));

    for (const match of stubMatches) {
      const stubRel = match[1]!;
      const stubAbs = join(REPO_ROOT, stubRel);
      expect(existsSync(stubAbs), `missing stub_file ${stubRel}`).toBe(true);
      const stubText = readFileSync(stubAbs, 'utf8');
      for (const token of tokens) {
        if (stubText.includes(token)) {
          leaked.push(`${stubRel} contains ${token}`);
        }
      }
    }
    expect(leaked).toEqual([]);
  });

  it('retains .github/workflows/difftree-pr-comment.yml with SHA-pinned smorinlabs/difftree-action', () => {
    const raw = readText('.github/workflows/difftree-pr-comment.yml');
    const parsed = parse(raw) as {
      jobs: Record<string, { steps?: { uses?: string }[] }>;
    };
    expect(parsed.jobs['difftree-pr-comment']).toBeDefined();
    expect(raw).toMatch(/uses:\s*actions\/checkout@v\d+/);
    // Use a plain string literal (no regex backslash) so keep_names protects
    // "smorinlabs/difftree-action" across presses too.
    const actionRef = 'smorinlabs/difftree-action';
    expect(raw).toContain(`uses: ${actionRef}@`);
    expect(raw).toMatch(new RegExp(`uses:\\s*${actionRef}@[0-9a-f]{40}\\s*#\\s*v\\d`));
  });

  it('ships .github/workflows/press-verify.yml with SHA-pinned setup-uv and press verify', () => {
    const raw = readText('.github/workflows/press-verify.yml');
    const parsed = parse(raw) as {
      permissions?: Record<string, string>;
      jobs: Record<string, { steps?: { uses?: string; run?: string }[] }>;
    };
    expect(parsed.permissions).toEqual({});
    expect(parsed.jobs['press-verify']).toBeDefined();
    expect(raw).toMatch(/astral-sh\/setup-uv@[0-9a-f]{40}\s*#\s*v\d/);
    expect(raw).toContain('uvx --from template-press==6.0.2 press verify');
    expect(raw).not.toContain('04769b24b7b5665d8932cac3a6c1ac876b8a98bb');
  });

  it('runs Justfile press-verify via PyPI template-press==6.0.2 without the old SHA pin', () => {
    const justfile = readText('Justfile');
    expect(justfile).toContain('uvx --from template-press==6.0.2 press verify');
    expect(justfile).not.toContain('04769b24b7b5665d8932cac3a6c1ac876b8a98bb');
  });

  describe.skipIf(process.platform === 'win32')('press-verify engine selection', () => {
    const recipe = (/^press-verify:\n((?: {4}.*\n)+)/m.exec(readText('Justfile'))?.[1] ?? '')
      .replace(/^ {4}/gm, '')
      .replace(/\{\{\w+\}\}/g, '');
    const hook = (
      parse(readText('lefthook.yml')) as {
        'pre-push': { jobs: { name: string; run: string }[] };
      }
    )['pre-push'].jobs.find((job) => job.name === 'press-verify')!.run;
    const pinned = 'uvx --from template-press==6.0.2 press verify\n';

    it('ignores a globally installed press of any other version', () => {
      expect(runWithStubs(recipe, { platform: 'Darwin arm64' }).stdout).toBe(pinned);
      expect(runWithStubs(recipe, { platform: 'Linux x86_64', pressVersion: '5.0.0' }).stdout).toBe(
        pinned
      );
      expect(runWithStubs(recipe, { platform: 'Linux x86_64', pressVersion: '6.0.2' }).stdout).toBe(
        'global press verify\n'
      );
    });

    it('fails with install guidance on Linux ARM64, where no 6.0.2 wheel exists', () => {
      const res = runWithStubs(recipe, { platform: 'Linux aarch64' });
      expect(res.status).toBe(1);
      expect(res.stdout).toBe('');
      expect(res.stderr).toContain('cargo install --locked template-press-cli --version 6.0.2');
      const built = runWithStubs(recipe, { platform: 'Linux aarch64', pressVersion: '6.0.2' });
      expect(built.stdout).toBe('global press verify\n');
    });

    it('lets the pre-push hook skip only on Linux ARM64 without press', () => {
      const skipped = runWithStubs(hook, { platform: 'Linux aarch64' });
      expect(skipped.status).toBe(0);
      expect(skipped.stdout).toBe('');
      expect(skipped.stderr).toContain('press-verify skipped');
      for (const env of [
        { platform: 'Linux aarch64', pressVersion: '6.0.2' },
        { platform: 'Linux x86_64' },
        { platform: 'Darwin arm64' },
      ]) {
        expect(runWithStubs(hook, env).stdout).toBe('just press-verify\n');
      }
    });
  });

  it('keeps template-receipt-guard.yml only when no press receipt is committed', () => {
    const hasReceipt = existsSync(join(REPO_ROOT, 'press', 'press-receipt.toml'));
    const hasGuard = existsSync(
      join(REPO_ROOT, '.github', 'workflows', 'template-receipt-guard.yml')
    );
    expect(hasGuard).toBe(!hasReceipt);
  });

  it('declares explicit [[clean]] build/coverage paths without globs (P07)', () => {
    const cleanBlocks = rulesToml
      .split(/^\[\[clean\]\]/m)
      .slice(1)
      .map((block) => block.split(/^\[/m)[0] ?? block);
    expect(cleanBlocks.length).toBeGreaterThan(0);
    const cleanSection = cleanBlocks.join('\n');
    for (const expectedPath of [
      'apps/cli/dist',
      'apps/api/dist',
      'apps/web/dist',
      'packages/core/dist',
      'coverage',
      'apps/cli/README.md',
      'apps/cli/LICENSE',
      'packages/core/LICENSE',
    ]) {
      expect(cleanSection).toContain(`"${expectedPath}"`);
    }
    expect(cleanSection).not.toContain('*');
  });

  it('resets packages/core/package.json version to 0.1.0 alongside root and CLI (P15)', () => {
    expect(rulesToml).toContain('file = "packages/core/package.json"');
    expect(rulesToml).toContain(
      'command = ["node", "scripts/reset-version.mjs", "packages/core/package.json"]'
    );
  });

  it('resets .github/SECURITY.md via press/stubs/security.md and keeps guard files in pressed children (P07)', () => {
    expect(rulesToml).toContain('".github/SECURITY.md"');
    expect(rulesToml).toContain('file = ".github/SECURITY.md"');
    expect(rulesToml).toContain('stub_file = "press/stubs/security.md"');

    const removeBlocks = rulesToml.split(/^\[\[remove\]\]/m).slice(1);
    const removedFiles = removeBlocks
      .map((block) => block.match(/^\s*file\s*=\s*"([^"]+)"/m)?.[1])
      .filter((file): file is string => file !== undefined);
    expect(removedFiles).not.toContain('scripts/guard.sh');
    expect(removedFiles).not.toContain('tests/guard.test.ts');
  });

  it('excludes and resets docs/POST_INIT.md via press/stubs/post-init.md (P13)', () => {
    const excludeSection = rulesToml.match(/extra_exclude_files\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? '';
    expect(excludeSection).toContain('"docs/POST_INIT.md"');
    expect(rulesToml).toMatch(
      /\[\[reset\]\]\s+file\s*=\s*"docs\/POST_INIT\.md"\s+stub_file\s*=\s*"press\/stubs\/post-init\.md"/
    );
  });

  it('removes .oss-scanner and assets/images/logos and keeps press/stubs/security.md aligned (P13 M6)', () => {
    expect(rulesToml).toMatch(/\[\[remove\]\]\s+dir\s*=\s*"\.oss-scanner"/);
    expect(rulesToml).toMatch(/\[\[remove\]\]\s+dir\s*=\s*"assets\/images\/logos"/);
    expect(rulesToml).not.toContain('template logo placeholder');

    const securityStub = readText('press/stubs/security.md');
    expect(securityStub).toContain('Reporting a Vulnerability');
    expect(securityStub).toContain('Code Scanning Setup');
    expect(securityStub).toContain('not-configured');
  });
});

describe('scripts/reset-version.mjs', () => {
  const scriptPath = join(REPO_ROOT, 'scripts', 'reset-version.mjs');

  it('resets a manifest version to 0.1.0 while preserving other fields', () => {
    const dir = mkdtempSync(join(tmpdir(), 'reset-version-test-'));
    try {
      const manifestPath = join(dir, 'package.json');
      writeFileSync(
        manifestPath,
        `${JSON.stringify({ name: 'sample-pkg', version: '2.4.1', private: true }, null, 2)}\n`,
        'utf8'
      );
      const result = spawnSync(process.execPath, [scriptPath, manifestPath], {
        encoding: 'utf8',
      });
      expect(result.status).toBe(0);
      const updated = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
        name: string;
        version: string;
        private: boolean;
      };
      expect(updated).toEqual({ name: 'sample-pkg', version: '0.1.0', private: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
