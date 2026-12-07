// Property-based invariant tests for the API contract breaking-change detector (ADR 0018).
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  type ApiContractSnapshot,
  assertValidApiContractSnapshot,
  CONTRACT_SCHEMA_VERSION,
  detectBreakingContractChanges,
  type JsonSchemaObject,
  type ProcedureContract,
} from '../src/contract.js';

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'constructor',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
]);

const identifierArb: fc.Arbitrary<string> = fc
  .stringMatching(/^[a-z][a-zA-Z0-9_]{0,11}$/)
  .filter((name) => !FORBIDDEN_KEYS.has(name));

const procedureNameArb: fc.Arbitrary<string> = fc
  .tuple(identifierArb, fc.option(identifierArb, { nil: undefined }))
  .map(([ns, leaf]) => (leaf === undefined ? ns : `${ns}.${leaf}`));

const procedureTypeArb: fc.Arbitrary<ProcedureContract['type']> = fc.constantFrom(
  'query',
  'mutation',
  'subscription'
);

const stringSchemaArb: fc.Arbitrary<JsonSchemaObject> = fc.oneof(
  fc
    .tuple(
      fc.option(fc.integer({ min: 0, max: 10 }), { nil: undefined }),
      fc.option(fc.integer({ min: 0, max: 20 }), { nil: undefined }),
      fc.option(fc.constantFrom('^[a-z]+$', '^[0-9]+$', '^[a-zA-Z0-9_-]+$'), { nil: undefined })
    )
    .map(([minLen, rawMaxLen, pattern]) => {
      const schema: JsonSchemaObject = { type: 'string' };
      if (minLen !== undefined) {
        schema['minLength'] = minLen;
      }
      if (rawMaxLen !== undefined) {
        schema['maxLength'] = minLen === undefined ? rawMaxLen : Math.max(minLen, rawMaxLen);
      }
      if (pattern !== undefined) {
        schema['pattern'] = pattern;
      }
      return schema;
    }),
  fc
    .uniqueArray(fc.stringMatching(/^[a-z]{1,8}$/), { minLength: 1, maxLength: 4 })
    .map((values) => ({ type: 'string', enum: values })),
  fc.stringMatching(/^[a-z]{1,8}$/).map((value) => ({ type: 'string', const: value }))
);

const integerSchemaArb: fc.Arbitrary<JsonSchemaObject> = fc
  .tuple(
    fc.option(fc.integer({ min: -500, max: 500 }), { nil: undefined }),
    fc.option(fc.integer({ min: -500, max: 500 }), { nil: undefined }),
    fc.option(fc.constantFrom(1, 2, 5, 10), { nil: undefined })
  )
  .map(([minVal, rawMaxVal, multipleOf]) => {
    const schema: JsonSchemaObject = { type: 'integer' };
    if (minVal !== undefined) {
      schema['minimum'] = minVal;
    }
    if (rawMaxVal !== undefined) {
      schema['maximum'] = minVal === undefined ? rawMaxVal : Math.max(minVal, rawMaxVal);
    }
    if (multipleOf !== undefined) {
      schema['multipleOf'] = multipleOf;
    }
    return schema;
  });

const numberSchemaArb: fc.Arbitrary<JsonSchemaObject> = fc
  .tuple(
    fc.option(fc.integer({ min: -500, max: 500 }), { nil: undefined }),
    fc.option(fc.integer({ min: -500, max: 500 }), { nil: undefined }),
    fc.option(fc.constantFrom(0.5, 1, 2, 5), { nil: undefined })
  )
  .map(([minVal, rawMaxVal, multipleOf]) => {
    const schema: JsonSchemaObject = { type: 'number' };
    if (minVal !== undefined) {
      schema['minimum'] = minVal;
    }
    if (rawMaxVal !== undefined) {
      schema['maximum'] = minVal === undefined ? rawMaxVal : Math.max(minVal, rawMaxVal);
    }
    if (multipleOf !== undefined) {
      schema['multipleOf'] = multipleOf;
    }
    return schema;
  });

const nonNullLeafSchemaArb: fc.Arbitrary<JsonSchemaObject> = fc.oneof(
  stringSchemaArb,
  integerSchemaArb,
  numberSchemaArb,
  fc.constant({ type: 'boolean' })
);

const leafSchemaArb: fc.Arbitrary<JsonSchemaObject> = fc.oneof(
  nonNullLeafSchemaArb,
  fc.constant({ type: 'null' })
);

function buildObjectSchema(
  entries: readonly (readonly [string, JsonSchemaObject, boolean])[],
  additionalProperties: boolean | undefined
): JsonSchemaObject {
  const properties: Record<string, JsonSchemaObject> = {};
  const required: string[] = [];
  for (const [key, propSchema, isRequired] of entries) {
    properties[key] = propSchema;
    if (isRequired) {
      required.push(key);
    }
  }
  const schema: JsonSchemaObject = { type: 'object', properties };
  if (required.length > 0) {
    schema['required'] = required;
  }
  if (additionalProperties !== undefined) {
    schema['additionalProperties'] = additionalProperties;
  }
  return schema;
}

const schemaTie = fc.letrec((tie) => {
  const child = tie('schema') as fc.Arbitrary<JsonSchemaObject>;

  const objectSchema: fc.Arbitrary<JsonSchemaObject> = fc
    .tuple(
      fc
        .uniqueArray(identifierArb, { maxLength: 4 })
        .chain((keys) =>
          fc.tuple(
            ...keys.map(
              (key) =>
                fc.tuple(fc.constant(key), child, fc.boolean()) as fc.Arbitrary<
                  readonly [string, JsonSchemaObject, boolean]
                >
            )
          )
        ),
      fc.constantFrom(undefined, false, true)
    )
    .map(([entries, additionalProperties]) => buildObjectSchema(entries, additionalProperties));

  const arraySchema: fc.Arbitrary<JsonSchemaObject> = fc
    .tuple(
      child,
      fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
      fc.option(fc.integer({ min: 0, max: 10 }), { nil: undefined })
    )
    .map(([items, minItems, rawMaxItems]) => {
      const schema: JsonSchemaObject = { type: 'array', items };
      if (minItems !== undefined) {
        schema['minItems'] = minItems;
      }
      if (rawMaxItems !== undefined) {
        schema['maxItems'] = minItems === undefined ? rawMaxItems : Math.max(minItems, rawMaxItems);
      }
      return schema;
    });

  const nonNullSchema: fc.Arbitrary<JsonSchemaObject> = fc.oneof(
    { depthSize: 'small', withCrossShrink: true },
    nonNullLeafSchemaArb,
    objectSchema,
    arraySchema
  );

  const nullableSchema: fc.Arbitrary<JsonSchemaObject> = nonNullSchema.map((inner) => ({
    anyOf: [inner, { type: 'null' }],
  }));

  const unionSchema: fc.Arbitrary<JsonSchemaObject> = fc
    .tuple(nonNullLeafSchemaArb, nonNullLeafSchemaArb)
    .map(([a, b]) => ({ anyOf: [a, b] }));

  return {
    schema: fc.oneof(
      { depthSize: 'small', withCrossShrink: true },
      leafSchemaArb,
      nullableSchema,
      unionSchema,
      objectSchema,
      arraySchema
    ),
    objectSchema,
  };
});

const jsonSchemaArb: fc.Arbitrary<JsonSchemaObject> = schemaTie.schema;

const standardObjectSchemaArb: fc.Arbitrary<JsonSchemaObject> = fc
  .tuple(
    fc
      .uniqueArray(identifierArb, { minLength: 1, maxLength: 5 })
      .chain((keys) =>
        fc.tuple(
          ...keys.map(
            (key) =>
              fc.tuple(fc.constant(key), leafSchemaArb, fc.boolean()) as fc.Arbitrary<
                readonly [string, JsonSchemaObject, boolean]
              >
          )
        )
      ),
    fc.constantFrom(undefined, false)
  )
  .map(([entries, additionalProperties]) => buildObjectSchema(entries, additionalProperties));

const procedureContractArb: fc.Arbitrary<ProcedureContract> = fc
  .tuple(
    procedureTypeArb,
    fc.option(jsonSchemaArb, { nil: null }),
    fc.boolean(),
    fc.option(jsonSchemaArb, { nil: null })
  )
  .map(([type, input, rawInputOptional, output]) => ({
    type,
    inputOptional: input === null ? true : rawInputOptional,
    input,
    output,
  }));

function snapshotArb(minProcedures = 0, maxProcedures = 5): fc.Arbitrary<ApiContractSnapshot> {
  return fc
    .tuple(
      fc.constantFrom('0.0.0', '0.1.0', '1.2.3'),
      fc
        .uniqueArray(procedureNameArb, { minLength: minProcedures, maxLength: maxProcedures })
        .chain((names) =>
          fc.tuple(
            ...names.map(
              (name) =>
                fc.tuple(fc.constant(name), procedureContractArb) as fc.Arbitrary<
                  readonly [string, ProcedureContract]
                >
            )
          )
        )
    )
    .map(([version, pairs]) => {
      const procedures: Record<string, ProcedureContract> = {};
      for (const [name, contract] of pairs) {
        procedures[name] = contract;
      }
      return {
        schemaVersion: CONTRACT_SCHEMA_VERSION,
        version,
        procedures,
      };
    });
}

function makeSingleProcedureSnapshot(proc: ProcedureContract): ApiContractSnapshot {
  return {
    schemaVersion: CONTRACT_SCHEMA_VERSION,
    version: '0.0.0',
    procedures: { 'items.op': proc },
  };
}

describe('detectBreakingContractChanges properties', () => {
  it('is reflexive across arbitrary valid snapshots and JSON round-trips', () => {
    fc.assert(
      fc.property(snapshotArb(0, 5), (snapshot) => {
        expect(() => assertValidApiContractSnapshot(snapshot)).not.toThrow();
        const cloned = JSON.parse(JSON.stringify(snapshot)) as ApiContractSnapshot;
        expect(() => assertValidApiContractSnapshot(cloned)).not.toThrow();

        const diff = detectBreakingContractChanges(snapshot, cloned);
        expect(diff.breaking).toEqual([]);
        expect(diff.nonBreaking).toEqual([]);
      }),
      { numRuns: 75 }
    );
  });

  it('always flags removing an existing procedure as breaking', () => {
    fc.assert(
      fc.property(snapshotArb(1, 5), fc.nat(), (base, pick) => {
        const names = Object.keys(base.procedures);
        const removedName = names[pick % names.length]!;
        const head = structuredClone(base);
        delete head.procedures[removedName];

        const diff = detectBreakingContractChanges(base, head);
        expect(
          diff.breaking.some(
            (change) => change.procedure === removedName && change.reason === 'Procedure removed'
          )
        ).toBe(true);
      }),
      { numRuns: 75 }
    );
  });

  it('never flags adding a brand-new procedure as breaking', () => {
    fc.assert(
      fc.property(
        snapshotArb(0, 4),
        procedureNameArb,
        procedureContractArb,
        (base, rawName, proc) => {
          const addedName = Object.hasOwn(base.procedures, rawName) ? `${rawName}_new` : rawName;
          const head = structuredClone(base);
          head.procedures[addedName] = proc;

          const diff = detectBreakingContractChanges(base, head);
          expect(diff.breaking).toEqual([]);
          expect(diff.nonBreaking).toContain(`${addedName}: procedure added`);
        }
      ),
      { numRuns: 75 }
    );
  });

  it('always flags changing a procedure type (query/mutation/subscription) as breaking', () => {
    const allTypes: readonly ProcedureContract['type'][] = ['query', 'mutation', 'subscription'];

    fc.assert(
      fc.property(
        snapshotArb(1, 4),
        fc.nat(),
        fc.integer({ min: 1, max: 2 }),
        (base, pick, step) => {
          const names = Object.keys(base.procedures);
          const target = names[pick % names.length]!;
          const head = structuredClone(base);
          const currentIdx = allTypes.indexOf(base.procedures[target]!.type);
          const nextType = allTypes[(currentIdx + step) % allTypes.length]!;
          head.procedures[target]!.type = nextType;

          const diff = detectBreakingContractChanges(base, head);
          expect(
            diff.breaking.some(
              (change) => change.procedure === target && change.reason.includes('type changed')
            )
          ).toBe(true);
        }
      ),
      { numRuns: 75 }
    );
  });

  it('flags tightening inputOptional (true -> false) as breaking, and loosening (false -> true) as non-breaking', () => {
    fc.assert(
      fc.property(procedureTypeArb, jsonSchemaArb, (type, inputSchema) => {
        const optionalBase = makeSingleProcedureSnapshot({
          type,
          inputOptional: true,
          input: inputSchema,
          output: null,
        });
        const requiredHead = makeSingleProcedureSnapshot({
          type,
          inputOptional: false,
          input: structuredClone(inputSchema),
          output: null,
        });

        const tightenDiff = detectBreakingContractChanges(optionalBase, requiredHead);
        expect(
          tightenDiff.breaking.some(
            (change) =>
              change.procedure === 'items.op' &&
              change.path === 'input' &&
              change.reason === 'Procedure input is no longer optional'
          )
        ).toBe(true);

        const loosenDiff = detectBreakingContractChanges(requiredHead, optionalBase);
        expect(loosenDiff.breaking).toEqual([]);
      }),
      { numRuns: 60 }
    );
  });

  it('enforces object input contravariance: new optional field is non-breaking; new required field is breaking', () => {
    fc.assert(
      fc.property(
        standardObjectSchemaArb,
        identifierArb,
        leafSchemaArb,
        (baseInput, rawNewField, fieldSchema) => {
          const baseProps = (baseInput['properties'] ?? {}) as Record<string, JsonSchemaObject>;
          const newField = Object.hasOwn(baseProps, rawNewField)
            ? `${rawNewField}_extra`
            : rawNewField;

          const baseSnap = makeSingleProcedureSnapshot({
            type: 'query',
            inputOptional: false,
            input: baseInput,
            output: null,
          });

          const headOptional = structuredClone(baseSnap);
          const optProps = headOptional.procedures['items.op']!.input!['properties'] as Record<
            string,
            JsonSchemaObject
          >;
          optProps[newField] = fieldSchema;

          const optDiff = detectBreakingContractChanges(baseSnap, headOptional);
          expect(optDiff.breaking).toEqual([]);
          expect(optDiff.nonBreaking.some((msg) => msg.includes(`input.${newField}`))).toBe(true);

          const headRequired = structuredClone(headOptional);
          const reqList = Array.isArray(headRequired.procedures['items.op']!.input!['required'])
            ? [...(headRequired.procedures['items.op']!.input!['required'] as string[])]
            : [];
          reqList.push(newField);
          headRequired.procedures['items.op']!.input!['required'] = reqList;

          const reqDiff = detectBreakingContractChanges(baseSnap, headRequired);
          expect(
            reqDiff.breaking.some(
              (change) =>
                change.path === `input.${newField}` &&
                change.reason.includes('New required input field')
            )
          ).toBe(true);
        }
      ),
      { numRuns: 75 }
    );
  });

  it('enforces object output covariance: adding fields is non-breaking; removing or making required fields optional is breaking', () => {
    fc.assert(
      fc.property(
        standardObjectSchemaArb,
        identifierArb,
        leafSchemaArb,
        fc.boolean(),
        fc.nat(),
        (baseOutput, rawNewField, fieldSchema, markNewRequired, pick) => {
          const baseProps = (baseOutput['properties'] ?? {}) as Record<string, JsonSchemaObject>;
          const existingKeys = Object.keys(baseProps);
          const newField = Object.hasOwn(baseProps, rawNewField)
            ? `${rawNewField}_extra`
            : rawNewField;

          const baseSnap = makeSingleProcedureSnapshot({
            type: 'query',
            inputOptional: true,
            input: null,
            output: baseOutput,
          });

          // Adding a new output property (optional or required) is non-breaking.
          const headAdded = structuredClone(baseSnap);
          const addedOut = headAdded.procedures['items.op']!.output!;
          (addedOut['properties'] as Record<string, JsonSchemaObject>)[newField] = fieldSchema;
          if (markNewRequired) {
            const req = Array.isArray(addedOut['required'])
              ? [...(addedOut['required'] as string[])]
              : [];
            req.push(newField);
            addedOut['required'] = req;
          }
          const addDiff = detectBreakingContractChanges(baseSnap, headAdded);
          expect(addDiff.breaking).toEqual([]);
          expect(addDiff.nonBreaking.some((msg) => msg.includes(`output.${newField}`))).toBe(true);

          // Removing any existing output property is always breaking.
          const removedKey = existingKeys[pick % existingKeys.length]!;
          const headRemoved = structuredClone(baseSnap);
          const removedOut = headRemoved.procedures['items.op']!.output!;
          delete (removedOut['properties'] as Record<string, JsonSchemaObject>)[removedKey];
          if (Array.isArray(removedOut['required'])) {
            removedOut['required'] = (removedOut['required'] as string[]).filter(
              (k) => k !== removedKey
            );
          }
          const removeDiff = detectBreakingContractChanges(baseSnap, headRemoved);
          expect(
            removeDiff.breaking.some(
              (change) =>
                change.path === `output.${removedKey}` &&
                change.reason.includes(`Output property "${removedKey}" removed`)
            )
          ).toBe(true);

          // Making a required output property optional is always breaking.
          const baseReq = Array.isArray(baseOutput['required'])
            ? (baseOutput['required'] as string[])
            : [];
          const loosenedKey = baseReq[0] ?? existingKeys[0]!;
          const withRequiredBase = structuredClone(baseSnap);
          if (baseReq.length === 0) {
            withRequiredBase.procedures['items.op']!.output!['required'] = [loosenedKey];
          }
          const headWithOptionalField = structuredClone(withRequiredBase);
          headWithOptionalField.procedures['items.op']!.output!['required'] = (
            headWithOptionalField.procedures['items.op']!.output!['required'] as string[]
          ).filter((k) => k !== loosenedKey);
          const optDiff = detectBreakingContractChanges(withRequiredBase, headWithOptionalField);
          expect(
            optDiff.breaking.some(
              (change) =>
                change.path === `output.${loosenedKey}` && change.reason.includes('became optional')
            )
          ).toBe(true);

          // Removing the output schema entirely is always breaking.
          const headNoOutput = structuredClone(baseSnap);
          headNoOutput.procedures['items.op']!.output = null;
          const noOutputDiff = detectBreakingContractChanges(baseSnap, headNoOutput);
          expect(
            noOutputDiff.breaking.some(
              (change) => change.path === 'output' && change.reason === 'Output schema removed'
            )
          ).toBe(true);
        }
      ),
      { numRuns: 75 }
    );
  });

  it('enforces numeric bound monotonicity (contravariant inputs, covariant outputs)', () => {
    const numericRangeArb = fc
      .tuple(
        fc.constantFrom<'integer' | 'number'>('integer', 'number'),
        fc.integer({ min: -500, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 1, max: 200 }),
        fc.integer({ min: 1, max: 200 })
      )
      .map(([kind, min, span, widenLow, widenHigh]) => ({
        kind,
        narrow: { type: kind, minimum: min, maximum: min + span } as JsonSchemaObject,
        wide: {
          type: kind,
          minimum: min - widenLow,
          maximum: min + span + widenHigh,
        } as JsonSchemaObject,
      }));

    fc.assert(
      fc.property(numericRangeArb, ({ narrow, wide }) => {
        // Input: widening [min, max] is non-breaking; narrowing is breaking.
        const narrowInput = makeSingleProcedureSnapshot({
          type: 'query',
          inputOptional: false,
          input: narrow,
          output: null,
        });
        const wideInput = makeSingleProcedureSnapshot({
          type: 'query',
          inputOptional: false,
          input: wide,
          output: null,
        });
        expect(detectBreakingContractChanges(narrowInput, wideInput).breaking).toEqual([]);
        expect(
          detectBreakingContractChanges(wideInput, narrowInput).breaking.length
        ).toBeGreaterThan(0);

        // Output: narrowing [min, max] is non-breaking; widening is breaking.
        const narrowOutput = makeSingleProcedureSnapshot({
          type: 'query',
          inputOptional: true,
          input: null,
          output: narrow,
        });
        const wideOutput = makeSingleProcedureSnapshot({
          type: 'query',
          inputOptional: true,
          input: null,
          output: wide,
        });
        expect(detectBreakingContractChanges(wideOutput, narrowOutput).breaking).toEqual([]);
        expect(
          detectBreakingContractChanges(narrowOutput, wideOutput).breaking.length
        ).toBeGreaterThan(0);
      }),
      { numRuns: 75 }
    );
  });

  it('enforces nullability variance (widening input to nullable is safe; widening output to nullable is breaking)', () => {
    fc.assert(
      fc.property(nonNullLeafSchemaArb, (inner) => {
        const nullable: JsonSchemaObject = { anyOf: [structuredClone(inner), { type: 'null' }] };

        // Input: non-nullable -> nullable is safe; nullable -> non-nullable is breaking.
        const nonNullInput = makeSingleProcedureSnapshot({
          type: 'mutation',
          inputOptional: false,
          input: inner,
          output: null,
        });
        const nullableInput = makeSingleProcedureSnapshot({
          type: 'mutation',
          inputOptional: false,
          input: nullable,
          output: null,
        });
        expect(detectBreakingContractChanges(nonNullInput, nullableInput).breaking).toEqual([]);
        expect(
          detectBreakingContractChanges(nullableInput, nonNullInput).breaking.some((c) =>
            c.reason.includes('no longer nullable')
          )
        ).toBe(true);

        // Output: nullable -> non-nullable is safe; non-nullable -> nullable is breaking.
        const nonNullOutput = makeSingleProcedureSnapshot({
          type: 'query',
          inputOptional: true,
          input: null,
          output: inner,
        });
        const nullableOutput = makeSingleProcedureSnapshot({
          type: 'query',
          inputOptional: true,
          input: null,
          output: nullable,
        });
        expect(detectBreakingContractChanges(nullableOutput, nonNullOutput).breaking).toEqual([]);
        expect(
          detectBreakingContractChanges(nonNullOutput, nullableOutput).breaking.some((c) =>
            c.reason.includes('became nullable')
          )
        ).toBe(true);
      }),
      { numRuns: 60 }
    );
  });
});
