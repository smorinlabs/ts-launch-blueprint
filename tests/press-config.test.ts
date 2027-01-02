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

  it('keeps template-receipt-guard.yml only when no press receipt is committed', () => {
    const hasReceipt = existsSync(join(REPO_ROOT, 'press', 'press-receipt.toml'));
    const hasGuard = existsSync(
      join(REPO_ROOT, '.github', 'workflows', 'template-receipt-guard.yml')
    );
    expect(hasGuard).toBe(!hasReceipt);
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
