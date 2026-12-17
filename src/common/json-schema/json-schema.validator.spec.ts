import { JsonSchema, lintSchema, validateJson } from './json-schema.validator';

const paths = (schema: JsonSchema, value: unknown) => validateJson(schema, value).map((e) => e.path);
const messages = (schema: JsonSchema, value: unknown) => validateJson(schema, value).map((e) => e.message);

describe('validateJson', () => {
  it('checks types, including integer and unions', () => {
    expect(paths({ type: 'integer' }, 1.5)).toEqual(['']);
    expect(paths({ type: 'integer' }, 2)).toEqual([]);
    expect(paths({ type: ['string', 'null'] }, null)).toEqual([]);
    expect(messages({ type: 'object' }, [])).toEqual(['must be object']);
    expect(paths({ type: 'number' }, Number.NaN)).toEqual(['']);
  });

  it('checks enum and const by value', () => {
    expect(paths({ enum: [{ a: 1 }, 'x'] }, { a: 1 })).toEqual([]);
    expect(paths({ const: [1, 2] }, [1, 2])).toEqual([]);
    expect(paths({ const: [1, 2] }, [2, 1])).toEqual(['']);
  });

  it('checks string length in characters, pattern and format', () => {
    expect(paths({ maxLength: 2 }, '😀😀')).toEqual([]);
    expect(paths({ minLength: 3 }, 'ab')).toEqual(['']);
    expect(paths({ pattern: '^a+$' }, 'aab')).toEqual(['']);
    expect(paths({ format: 'uri' }, 'https://agent.example.com/a')).toEqual([]);
    expect(paths({ format: 'uri' }, 'not a uri')).toEqual(['']);
    expect(paths({ format: 'semver' }, '1.2.3-rc.1')).toEqual([]);
    expect(paths({ format: 'semver' }, '01.2.3')).toEqual(['']);
    expect(paths({ format: 'uuid' }, '11111111-1111-4111-8111-111111111111')).toEqual([]);
    expect(paths({ format: 'date-time' }, '2026-12-17T10:00:00Z')).toEqual([]);
    expect(paths({ format: 'date-time' }, '2026-13-45T10:00:00Z')).toEqual(['']);
    expect(paths({ format: 'email' }, 'ops@prom.dev')).toEqual([]);
  });

  it('checks numeric bounds', () => {
    const schema = { minimum: 0, exclusiveMaximum: 1, multipleOf: 0.25 };
    expect(paths(schema, 0.75)).toEqual([]);
    expect(messages(schema, 1)).toEqual(['must be < 1']);
    expect(messages(schema, -0.5)).toEqual(['must be >= 0']);
    expect(messages(schema, 0.3)).toEqual(['must be a multiple of 0.25']);
    expect(messages({ maximum: 5, exclusiveMinimum: 2 }, 2)).toEqual(['must be > 2']);
  });

  it('checks arrays with item pointers', () => {
    const schema = { type: 'array', minItems: 1, maxItems: 3, uniqueItems: true, items: { type: 'string' } };
    expect(paths(schema, ['a', 1, 'a'])).toEqual(['/2', '/1']);
    expect(messages(schema, [])).toEqual(['must have at least 1 items']);
    expect(messages(schema, ['a', 'b', 'c', 'd'])).toEqual(['must have at most 3 items']);
  });

  it('checks objects: required, properties, additionalProperties and counts', () => {
    const schema = {
      type: 'object',
      required: ['id'],
      properties: { id: { type: 'string' }, 'a/b': { type: 'number' } },
      additionalProperties: false,
      maxProperties: 3,
    };
    expect(paths(schema, { 'a/b': 'x', extra: 1 })).toEqual(['/id', '/a~1b', '/extra']);
    expect(paths({ additionalProperties: { type: 'number' } }, { x: 'one' })).toEqual(['/x']);
    expect(messages({ minProperties: 1 }, {})).toEqual(['must have at least 1 properties']);
  });

  it('resolves local references', () => {
    const schema = {
      type: 'array',
      items: { $ref: '#/definitions/point' },
      definitions: { point: { type: 'object', required: ['x'] } },
    };
    expect(paths(schema, [{ x: 1 }, {}])).toEqual(['/1/x']);
    expect(messages({ $ref: '#/definitions/missing' }, 1)).toEqual(['unresolvable $ref #/definitions/missing']);
    expect(paths({ $ref: '#/$defs/n', $defs: { n: { type: 'number' } } }, 'x')).toEqual(['']);
  });

  it('supports allOf, anyOf, oneOf and not', () => {
    expect(paths({ allOf: [{ type: 'number' }, { minimum: 2 }] }, 1)).toEqual(['']);
    expect(paths({ anyOf: [{ type: 'string' }, { type: 'number' }] }, 1)).toEqual([]);
    expect(messages({ anyOf: [{ type: 'string' }] }, 1)).toEqual(['must match at least one of anyOf']);
    expect(messages({ oneOf: [{ type: 'number' }, { minimum: 0 }] }, 3)).toEqual([
      'must match exactly one of oneOf (matched 2)',
    ]);
    expect(messages({ not: { type: 'null' } }, null)).toEqual(['must not match the "not" schema']);
  });

  it('handles boolean schemas', () => {
    expect(paths(true, 'anything')).toEqual([]);
    expect(paths({ properties: { forbidden: false } }, { forbidden: 1 })).toEqual(['/forbidden']);
  });

  it('stops at a self-referencing schema instead of recursing forever', () => {
    const schema = { $ref: '#/definitions/loop', definitions: { loop: { $ref: '#/definitions/loop' } } };
    expect(messages(schema, 1)[0]).toContain('deeper than');
  });

  it('caps the number of reported errors', () => {
    expect(validateJson({ items: { type: 'string' } }, Array.from({ length: 500 }, () => 1))).toHaveLength(50);
  });
});

describe('lintSchema', () => {
  it('accepts schemas made of supported keywords', () => {
    expect(
      lintSchema({
        type: 'object',
        required: ['text'],
        properties: { text: { type: 'string', maxLength: 10000 }, lang: { enum: ['en', 'de'] } },
        additionalProperties: false,
      }),
    ).toEqual([]);
  });

  it('reports keywords it would otherwise silently ignore', () => {
    expect(lintSchema({ type: 'object', patternProperties: {}, properties: { a: { if: {} } } })).toEqual([
      { path: '/patternProperties', message: 'unsupported keyword' },
      { path: '/properties/a/if', message: 'unsupported keyword' },
    ]);
  });

  it('reports unknown types, formats, broken patterns and remote refs', () => {
    expect(lintSchema({ type: 'float' }).map((e) => e.path)).toEqual(['/type']);
    expect(lintSchema({ format: 'ipv6' }).map((e) => e.path)).toEqual(['/format']);
    expect(lintSchema({ pattern: '(' }).map((e) => e.path)).toEqual(['/pattern']);
    expect(lintSchema({ $ref: 'https://evil.example.com/s.json' }).map((e) => e.path)).toEqual(['/$ref']);
    expect(lintSchema({ items: [{}, {}] }).map((e) => e.path)).toEqual(['/items']);
  });

  it('walks nested schemas', () => {
    expect(
      lintSchema({ anyOf: [{ type: 'string' }, { nope: 1 }], definitions: { d: { items: { bad: 1 } } } }).map(
        (e) => e.path,
      ),
    ).toEqual(['/definitions/d/items/bad', '/anyOf/1/nope']);
  });

  it('rejects values that are not schemas', () => {
    expect(lintSchema('string')).toEqual([{ path: '', message: 'a schema must be an object or a boolean' }]);
    expect(lintSchema(false)).toEqual([]);
  });
});
