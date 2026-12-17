/**
 * A small JSON Schema validator covering the draft-07 keywords the agent
 * layer uses: type, enum, const, required, properties, additionalProperties,
 * items, min/maxItems, uniqueItems,
 * min/maxLength, pattern, format, minimum/maximum (and the exclusive forms),
 * multipleOf, min/maxProperties, allOf, anyOf, oneOf, not and local $ref
 * ("#/definitions/..." or "#/$defs/...").
 *
 * Written in-house rather than pulled in as a dependency: the manifests are
 * small, the subset is fixed, and unknown keywords are reported instead of
 * silently ignored, which is what a published contract needs.
 */

export type JsonSchema = boolean | { [keyword: string]: unknown };

export interface SchemaError {
  /** JSON pointer of the offending value, "" for the root. */
  path: string;
  message: string;
}

export const SUPPORTED_KEYWORDS = new Set([
  '$schema',
  '$id',
  '$ref',
  '$comment',
  'title',
  'description',
  'default',
  'examples',
  'definitions',
  '$defs',
  'type',
  'enum',
  'const',
  'required',
  'properties',
  'additionalProperties',
  'minProperties',
  'maxProperties',
  'items',
  'minItems',
  'maxItems',
  'uniqueItems',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'allOf',
  'anyOf',
  'oneOf',
  'not',
]);

const TYPES = new Set(['null', 'boolean', 'object', 'array', 'number', 'integer', 'string']);
const MAX_DEPTH = 32;
const MAX_ERRORS = 50;

const FORMATS: Record<string, (value: string) => boolean> = {
  uri: (value) => {
    try {
      return Boolean(new URL(value).protocol);
    } catch {
      return false;
    }
  },
  uuid: (value) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value),
  'date-time': (value) =>
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) &&
    !Number.isNaN(Date.parse(value)),
  email: (value) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value),
  semver: (value) =>
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/.test(value),
};

export const SUPPORTED_FORMATS = Object.keys(FORMATS);

function typeOf(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    default:
      return typeOf(value) === type;
  }
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeOf(a) !== typeOf(b) || typeof a !== 'object' || a === null) return false;
  if (Array.isArray(a)) {
    const other = b as unknown[];
    return a.length === other.length && a.every((item, i) => deepEqual(item, other[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => deepEqual(left[key], right[key]));
}

const pointer = (path: string, segment: string | number) =>
  `${path}/${String(segment).replace(/~/g, '~0').replace(/\//g, '~1')}`;

export class JsonSchemaValidator {
  private readonly root: JsonSchema;
  private errors: SchemaError[] = [];

  constructor(schema: JsonSchema) {
    this.root = schema;
  }

  validate(value: unknown): SchemaError[] {
    this.errors = [];
    this.check(this.root, value, '', 0);
    return this.errors;
  }

  private fail(path: string, message: string): void {
    if (this.errors.length < MAX_ERRORS) this.errors.push({ path, message });
  }

  private resolve(ref: string): JsonSchema | undefined {
    const match = /^#\/(definitions|\$defs)\/([^/]+)$/.exec(ref);
    if (!match || typeof this.root !== 'object') return undefined;
    const table = this.root[match[1]] as Record<string, JsonSchema> | undefined;
    return table?.[decodeURIComponent(match[2])];
  }

  /** Validates without recording errors; for anyOf/oneOf/not branches. */
  private passes(schema: JsonSchema, value: unknown, depth: number): boolean {
    const saved = this.errors;
    this.errors = [];
    this.check(schema, value, '', depth);
    const ok = this.errors.length === 0;
    this.errors = saved;
    return ok;
  }

  private check(schema: JsonSchema, value: unknown, path: string, depth: number): void {
    if (depth > MAX_DEPTH) {
      this.fail(path, `schema nesting deeper than ${MAX_DEPTH}`);
      return;
    }
    if (schema === true) return;
    if (schema === false) {
      this.fail(path, 'no value is allowed here');
      return;
    }
    const s = schema as Record<string, any>;

    if (typeof s.$ref === 'string') {
      const target = this.resolve(s.$ref);
      if (target === undefined) this.fail(path, `unresolvable $ref ${s.$ref}`);
      else this.check(target, value, path, depth + 1);
      return;
    }

    if (s.type !== undefined) {
      const types: string[] = Array.isArray(s.type) ? s.type : [s.type];
      if (!types.some((type) => matchesType(value, type))) {
        this.fail(path, `must be ${types.join(' or ')}`);
        return;
      }
    }
    if (s.enum !== undefined && !(s.enum as unknown[]).some((option) => deepEqual(option, value))) {
      this.fail(path, `must be one of ${JSON.stringify(s.enum)}`);
    }
    if (s.const !== undefined && !deepEqual(s.const, value)) {
      this.fail(path, `must equal ${JSON.stringify(s.const)}`);
    }

    if (typeof value === 'string') this.checkString(s, value, path);
    if (typeof value === 'number') this.checkNumber(s, value, path);
    if (Array.isArray(value)) this.checkArray(s, value, path, depth);
    else if (value !== null && typeof value === 'object') {
      this.checkObject(s, value as Record<string, unknown>, path, depth);
    }

    for (const sub of (s.allOf as JsonSchema[] | undefined) ?? []) this.check(sub, value, path, depth + 1);
    if (Array.isArray(s.anyOf) && !s.anyOf.some((sub: JsonSchema) => this.passes(sub, value, depth + 1))) {
      this.fail(path, 'must match at least one of anyOf');
    }
    if (Array.isArray(s.oneOf)) {
      const matching = s.oneOf.filter((sub: JsonSchema) => this.passes(sub, value, depth + 1)).length;
      if (matching !== 1) this.fail(path, `must match exactly one of oneOf (matched ${matching})`);
    }
    if (s.not !== undefined && this.passes(s.not, value, depth + 1)) {
      this.fail(path, 'must not match the "not" schema');
    }
  }

  private checkString(s: Record<string, any>, value: string, path: string): void {
    const length = [...value].length;
    if (typeof s.minLength === 'number' && length < s.minLength) {
      this.fail(path, `must be at least ${s.minLength} characters`);
    }
    if (typeof s.maxLength === 'number' && length > s.maxLength) {
      this.fail(path, `must be at most ${s.maxLength} characters`);
    }
    if (typeof s.pattern === 'string') {
      let regex: RegExp | undefined;
      try {
        regex = new RegExp(s.pattern, 'u');
      } catch {
        this.fail(path, `schema pattern ${s.pattern} is not a valid regular expression`);
      }
      if (regex && !regex.test(value)) this.fail(path, `must match pattern ${s.pattern}`);
    }
    if (typeof s.format === 'string' && FORMATS[s.format] && !FORMATS[s.format](value)) {
      this.fail(path, `must be a valid ${s.format}`);
    }
  }

  private checkNumber(s: Record<string, any>, value: number, path: string): void {
    if (typeof s.minimum === 'number' && value < s.minimum) this.fail(path, `must be >= ${s.minimum}`);
    if (typeof s.maximum === 'number' && value > s.maximum) this.fail(path, `must be <= ${s.maximum}`);
    if (typeof s.exclusiveMinimum === 'number' && value <= s.exclusiveMinimum) {
      this.fail(path, `must be > ${s.exclusiveMinimum}`);
    }
    if (typeof s.exclusiveMaximum === 'number' && value >= s.exclusiveMaximum) {
      this.fail(path, `must be < ${s.exclusiveMaximum}`);
    }
    if (typeof s.multipleOf === 'number' && s.multipleOf > 0) {
      const quotient = value / s.multipleOf;
      if (Math.abs(quotient - Math.round(quotient)) > 1e-9) this.fail(path, `must be a multiple of ${s.multipleOf}`);
    }
  }

  private checkArray(s: Record<string, any>, value: unknown[], path: string, depth: number): void {
    if (typeof s.minItems === 'number' && value.length < s.minItems) {
      this.fail(path, `must have at least ${s.minItems} items`);
    }
    if (typeof s.maxItems === 'number' && value.length > s.maxItems) {
      this.fail(path, `must have at most ${s.maxItems} items`);
    }
    if (s.uniqueItems === true) {
      for (let i = 0; i < value.length; i += 1) {
        if (value.slice(0, i).some((earlier) => deepEqual(earlier, value[i]))) {
          this.fail(pointer(path, i), 'duplicates an earlier item');
        }
      }
    }
    if (s.items !== undefined && !Array.isArray(s.items)) {
      value.forEach((item, i) => this.check(s.items, item, pointer(path, i), depth + 1));
    }
  }

  private checkObject(
    s: Record<string, any>,
    value: Record<string, unknown>,
    path: string,
    depth: number,
  ): void {
    const keys = Object.keys(value);
    if (typeof s.minProperties === 'number' && keys.length < s.minProperties) {
      this.fail(path, `must have at least ${s.minProperties} properties`);
    }
    if (typeof s.maxProperties === 'number' && keys.length > s.maxProperties) {
      this.fail(path, `must have at most ${s.maxProperties} properties`);
    }
    for (const required of (s.required as string[] | undefined) ?? []) {
      if (!(required in value)) this.fail(pointer(path, required), 'is required');
    }
    const properties = (s.properties as Record<string, JsonSchema> | undefined) ?? {};
    for (const key of keys) {
      if (key in properties) {
        this.check(properties[key], value[key], pointer(path, key), depth + 1);
      } else if (s.additionalProperties === false) {
        this.fail(pointer(path, key), 'is not allowed');
      } else if (s.additionalProperties !== undefined && s.additionalProperties !== true) {
        this.check(s.additionalProperties as JsonSchema, value[key], pointer(path, key), depth + 1);
      }
    }
  }
}

/** One-shot helper. */
export function validateJson(schema: JsonSchema, value: unknown): SchemaError[] {
  return new JsonSchemaValidator(schema).validate(value);
}

/**
 * Checks that a schema supplied by a client only uses what this validator
 * understands. A keyword we would silently skip is a constraint nobody
 * enforces, so it is reported rather than accepted.
 */
export function lintSchema(schema: unknown, path = '', depth = 0): SchemaError[] {
  if (typeof schema === 'boolean') return [];
  if (depth > MAX_DEPTH) return [{ path, message: `schema nesting deeper than ${MAX_DEPTH}` }];
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
    return [{ path, message: 'a schema must be an object or a boolean' }];
  }
  const s = schema as Record<string, unknown>;
  const errors: SchemaError[] = [];
  for (const keyword of Object.keys(s)) {
    if (!SUPPORTED_KEYWORDS.has(keyword)) errors.push({ path: pointer(path, keyword), message: 'unsupported keyword' });
  }
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (types.length === 0 || !types.every((type) => typeof type === 'string' && TYPES.has(type))) {
      errors.push({ path: pointer(path, 'type'), message: `must be one of ${[...TYPES].join(', ')}` });
    }
  }
  if (typeof s.format === 'string' && !FORMATS[s.format]) {
    errors.push({ path: pointer(path, 'format'), message: `unsupported format; use ${SUPPORTED_FORMATS.join(', ')}` });
  }
  if (s.pattern !== undefined) {
    try {
      new RegExp(String(s.pattern), 'u');
    } catch {
      errors.push({ path: pointer(path, 'pattern'), message: 'is not a valid regular expression' });
    }
  }
  if (s.$ref !== undefined && !/^#\/(definitions|\$defs)\/[^/]+$/.test(String(s.$ref))) {
    errors.push({ path: pointer(path, '$ref'), message: 'only local #/definitions or #/$defs references are supported' });
  }
  if (Array.isArray(s.items)) {
    errors.push({ path: pointer(path, 'items'), message: 'tuple form is not supported; use a single schema' });
  }
  const nested = (key: string, value: unknown) => errors.push(...lintSchema(value, pointer(path, key), depth + 1));
  for (const key of ['properties', 'definitions', '$defs']) {
    const table = s[key];
    if (table && typeof table === 'object') {
      for (const [name, sub] of Object.entries(table as Record<string, unknown>)) {
        errors.push(...lintSchema(sub, pointer(pointer(path, key), name), depth + 1));
      }
    }
  }
  for (const key of ['additionalProperties', 'not']) {
    if (s[key] !== undefined) nested(key, s[key]);
  }
  if (s.items !== undefined && !Array.isArray(s.items)) nested('items', s.items);
  for (const key of ['allOf', 'anyOf', 'oneOf']) {
    if (Array.isArray(s[key])) {
      (s[key] as unknown[]).forEach((sub, i) => errors.push(...lintSchema(sub, pointer(pointer(path, key), i), depth + 1)));
    }
  }
  return errors.slice(0, MAX_ERRORS);
}
