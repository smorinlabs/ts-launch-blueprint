// Property-based round-trip tests for the web URL workspace query parameter (ADR 0018).
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { readWorkspace, WORKSPACE_PARAM, withWorkspace } from '../src/projects/workspace-param.js';

// Well-formed Unicode strings (ASCII + full Unicode graphemes, including URL metacharacters
// and surrounding whitespace, without lone UTF-16 surrogates that WHATWG URL replaces with U+FFFD).
const workspaceValueArb: fc.Arbitrary<string> = fc.oneof(
  fc.string({ maxLength: 60 }),
  fc.string({ unit: 'grapheme', maxLength: 30 }),
  fc
    .tuple(
      fc.constantFrom('', ' ', '  ', '\t'),
      fc.constantFrom('Engineering', 'a&b=c?d#e%20+f/g', '日本語', ''),
      fc.constantFrom('', ' ', '  ', '\t')
    )
    .map(([lead, body, tail]) => `${lead}${body}${tail}`)
);

const extraParamKeyArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[a-z][a-z0-9_-]{0,10}$/)
  .filter((key) => key !== WORKSPACE_PARAM);

const extraParamsArb: fc.Arbitrary<Record<string, string>> = fc.dictionary(
  extraParamKeyArb,
  fc.string({ maxLength: 24 }),
  { maxKeys: 4 }
);

const pathArb: fc.Arbitrary<string> = fc.constantFrom('/', '/projects', '/app/v1/projects');
const hashArb: fc.Arbitrary<string> = fc.constantFrom('', '#top', '#section-2');

function buildBaseUrl(path: string, params: Record<string, string>, hash: string): string {
  const url = new URL(`https://example.test${path}`);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  url.hash = hash;
  return url.toString();
}

describe('workspace-param properties', () => {
  it('round-trips arbitrary workspace strings through withWorkspace and readWorkspace (modulo trim)', () => {
    fc.assert(
      fc.property(
        pathArb,
        extraParamsArb,
        hashArb,
        workspaceValueArb,
        (path, extraParams, hash, workspace) => {
          const baseHref = buildBaseUrl(path, extraParams, hash);
          const nextHref = withWorkspace(baseHref, workspace);
          const nextUrl = new URL(nextHref);

          const expected = workspace.trim();
          expect(readWorkspace(nextUrl.search)).toBe(expected);
          expect(nextUrl.searchParams.has(WORKSPACE_PARAM)).toBe(expected !== '');
        }
      ),
      { numRuns: 100 }
    );
  });

  it('preserves origin, pathname, hash, and all unrelated query parameters unchanged', () => {
    fc.assert(
      fc.property(
        pathArb,
        extraParamsArb,
        hashArb,
        workspaceValueArb,
        workspaceValueArb,
        (path, extraParams, hash, firstWorkspace, secondWorkspace) => {
          const baseHref = buildBaseUrl(path, extraParams, hash);
          const afterFirst = withWorkspace(baseHref, firstWorkspace);
          const afterSecond = withWorkspace(afterFirst, secondWorkspace);
          const finalUrl = new URL(afterSecond);

          expect(finalUrl.origin).toBe('https://example.test');
          expect(finalUrl.pathname).toBe(path);
          expect(finalUrl.hash).toBe(hash);
          for (const [k, v] of Object.entries(extraParams)) {
            expect(finalUrl.searchParams.get(k)).toBe(v);
          }
          expect(readWorkspace(finalUrl.search)).toBe(secondWorkspace.trim());
        }
      ),
      { numRuns: 100 }
    );
  });

  it('is idempotent and removes the parameter completely for empty or whitespace-only inputs', () => {
    const blankArb = fc
      .array(fc.constantFrom(' ', '\t', '\n', '\r'), { maxLength: 6 })
      .map((chars) => chars.join(''));

    fc.assert(
      fc.property(
        pathArb,
        extraParamsArb,
        hashArb,
        workspaceValueArb,
        blankArb,
        (path, extraParams, hash, workspace, blank) => {
          const baseHref = buildBaseUrl(path, extraParams, hash);
          const once = withWorkspace(baseHref, workspace);
          const twice = withWorkspace(once, workspace);
          expect(twice).toBe(once);

          const cleared = withWorkspace(once, blank);
          const clearedUrl = new URL(cleared);
          expect(clearedUrl.searchParams.has(WORKSPACE_PARAM)).toBe(false);
          expect(readWorkspace(clearedUrl.search)).toBe('');
          expect(cleared).toBe(baseHref);
        }
      ),
      { numRuns: 100 }
    );
  });
});
