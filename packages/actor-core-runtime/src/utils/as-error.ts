const hasErrorBrand =
  (Error as ErrorConstructor & { isError?: (value: unknown) => boolean }).isError ??
  (typeof process !== 'undefined' && typeof process.getBuiltinModule === 'function'
    ? process.getBuiltinModule('node:util')?.types?.isNativeError
    : undefined);

/** Return the original error, never the result of coercing the thrown value. */
export function asError(value: unknown): Error | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  try {
    const branded = hasErrorBrand
      ? hasErrorBrand(value)
      : !(Symbol.toStringTag in value) &&
        Object.prototype.toString.call(value) === '[object Error]';
    if (branded) return value as Error;
    // A DOMException can have its own brand. Check the internal slot, not just the prototype.
    if (typeof DOMException !== 'undefined' && value instanceof DOMException) {
      const name = Object.getOwnPropertyDescriptor(DOMException.prototype, 'name')?.get;
      if (name && typeof Reflect.apply(name, value, []) === 'string') return value;
    }
  } catch {
    // Legacy brand/prototype inspection can encounter an opaque or revoked proxy.
  }
  return undefined;
}
