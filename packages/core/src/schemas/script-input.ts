import type { ScriptInputField, ScriptInputs, ScriptMeta } from './script.js';

export class ScriptInputError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = 'ScriptInputError';
  }
}

export interface ValidateScriptInputOptions {
  /**
   * The values came from a craftbook step's script ref, whose `{{param}}`
   * tokens were interpolated at task create. Interpolation renders every
   * launch parameter as text, so `"{{threshold}}"` for a `type: number`
   * param arrives as `"20"`: a declared number or boolean input then takes
   * the exact text of one (`"20"`, `"-1.5"`, `"true"`). Any other text still
   * fails. Without this, a `verify-inventory-report` gate could never run
   * (`"lowStockThreshold" must be a finite number, got string`), and its
   * task paused for good as a gate infrastructure error.
   */
  interpolated?: boolean;
}

/**
 * Normalize raw input against a script's declared `meta.inputs`. Applies
 * defaults, enforces `required`, validates `pattern` / `min` / `max`,
 * and rejects values that don't match the declared type. Returns the
 * validated input object — the exact shape the script sees as
 * `gezel.input`.
 */
export function validateScriptInput(
  meta: ScriptMeta,
  raw: Record<string, unknown> | undefined,
  opts?: ValidateScriptInputOptions,
): Record<string, unknown> {
  const inputs: ScriptInputs = meta.inputs ?? {};
  const source = raw ?? {};
  const out: Record<string, unknown> = {};

  // Unknown names first: a misnamed required input (`reportPath` for `path`)
  // should hear that its name is wrong and what the right one is, not only
  // that `path` is missing.
  for (const key of Object.keys(source)) {
    if (!(key in inputs)) {
      throw new ScriptInputError(`unknown input "${key}"; ${declaredInputsLine(inputs)}`, key);
    }
  }

  for (const [name, spec] of Object.entries(inputs)) {
    const hasValue =
      Object.prototype.hasOwnProperty.call(source, name) && source[name] !== undefined;
    if (hasValue) {
      const value = opts?.interpolated ? fromParamText(spec, source[name]) : source[name];
      out[name] = validateField(name, spec, value);
      continue;
    }
    const defaultValue = specDefault(spec);
    if (defaultValue !== undefined) {
      out[name] = defaultValue;
      continue;
    }
    if (spec.required) {
      throw new ScriptInputError(`input "${name}" is required`, name);
    }
  }

  return out;
}

const DECIMAL_TEXT = /^-?\d+(?:\.\d+)?$/;

/** The typed value a launch parameter's text stands for, when the input wants one. */
function fromParamText(spec: ScriptInputField, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (spec.type === 'number' && DECIMAL_TEXT.test(value)) return Number(value);
  if (spec.type === 'boolean' && (value === 'true' || value === 'false')) return value === 'true';
  return value;
}

function validateField(name: string, spec: ScriptInputField, value: unknown): unknown {
  switch (spec.type) {
    case 'string': {
      if (typeof value !== 'string') {
        throw new ScriptInputError(`"${name}" must be a string, got ${typeOf(value)}`, name);
      }
      if (spec.pattern && !new RegExp(spec.pattern).test(value)) {
        throw new ScriptInputError(`"${name}" does not match pattern ${spec.pattern}`, name);
      }
      return value;
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new ScriptInputError(`"${name}" must be a finite number, got ${typeOf(value)}`, name);
      }
      if (spec.integer && !Number.isInteger(value)) {
        throw new ScriptInputError(`"${name}" must be an integer`, name);
      }
      if (spec.min !== undefined && value < spec.min) {
        throw new ScriptInputError(`"${name}" must be >= ${spec.min}`, name);
      }
      if (spec.max !== undefined && value > spec.max) {
        throw new ScriptInputError(`"${name}" must be <= ${spec.max}`, name);
      }
      return value;
    }
    case 'boolean': {
      if (typeof value !== 'boolean') {
        throw new ScriptInputError(`"${name}" must be boolean, got ${typeOf(value)}`, name);
      }
      return value;
    }
    case 'choice': {
      if (typeof value !== 'string') {
        throw new ScriptInputError(`"${name}" must be one of the choice values`, name);
      }
      if (!spec.options.some((o) => o.value === value)) {
        const allowed = spec.options.map((o) => o.value).join(', ');
        throw new ScriptInputError(`"${name}" must be one of: ${allowed}`, name);
      }
      return value;
    }
    case 'ref': {
      if (typeof value !== 'string' || value.length === 0) {
        throw new ScriptInputError(`"${name}" must be a non-empty ref string`, name);
      }
      return value;
    }
    case 'json': {
      return value;
    }
  }
}

/**
 * The inputs a script accepts, for an unknown-input error. Models guess input
 * names from the script's purpose (`reportPath` for a script that reads a
 * report); naming the real ones is what lets the next call succeed.
 */
function declaredInputsLine(inputs: ScriptInputs): string {
  const names = Object.entries(inputs).map(
    ([name, spec]) => `${name} (${spec.type}${spec.required ? ', required' : ''})`,
  );
  return names.length > 0
    ? `this script takes: ${names.join(', ')}`
    : 'this script takes no inputs; call it without any';
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  return typeof v;
}

function specDefault(spec: ScriptInputField): unknown {
  switch (spec.type) {
    case 'string':
    case 'number':
    case 'boolean':
    case 'choice':
    case 'json':
      return spec.default;
    case 'ref':
      return undefined;
  }
}
