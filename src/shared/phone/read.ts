/**
 * Small checks that build a value up from unknown input: protocol.ts's tool.
 *
 * A reader gives back BAD or a new value made only of the fields it names, and
 * never throws. It goes no deeper than its own shape, so a very deep input costs
 * nothing. A field is read only if the object holds it itself.
 */
export const BAD: unique symbol = Symbol('bad');
export type Reader<T> = (v: unknown) => T | typeof BAD;
/** A field that may be left out. */
export interface Optional<T> { optional: Reader<T> }
/** A reader for every field of T, so one added to the type can't be forgotten here. */
export type Fields<T> = { [K in keyof T]-?: object extends Pick<T, K> ? Optional<Exclude<T[K], undefined>> : Reader<T[K]> };

export const optional = <T>(read: Reader<T>): Optional<T> => ({ optional: read });

export const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
export const own = (v: Record<string, unknown>, key: string): unknown => (Object.prototype.hasOwnProperty.call(v, key) ? v[key] : undefined);

export function object<T>(fields: Fields<T>): Reader<T> {
  const entries = Object.entries(fields) as Array<[string, Reader<unknown> | Optional<unknown>]>;
  return (v) => {
    if (!isRecord(v)) return BAD;
    const out: Record<string, unknown> = {};
    for (const [key, field] of entries) {
      const value = own(v, key);
      if (value === undefined && typeof field !== 'function') continue;
      const read = (typeof field === 'function' ? field : field.optional)(value);
      if (read === BAD) return BAD;
      out[key] = read;
    }
    return out as T;
  };
}

export function list<T>(item: Reader<T>, max = Infinity): Reader<T[]> {
  return (v) => {
    if (!Array.isArray(v) || v.length > max) return BAD;
    const out: T[] = [];
    for (const element of v) {
      const read = item(element);
      if (read === BAD) return BAD;
      out.push(read);
    }
    return out;
  };
}

/** An object used as a map. `fromEntries` defines each key, so `__proto__` stays an ordinary one. */
export function map<T>(item: Reader<T>): Reader<Record<string, T>> {
  return (v) => {
    if (!isRecord(v)) return BAD;
    const out: Array<[string, T]> = [];
    for (const [key, element] of Object.entries(v)) {
      const read = item(element);
      if (read === BAD) return BAD;
      out.push([key, read]);
    }
    return Object.fromEntries(out);
  };
}

/** One of a union's strings. The record makes TypeScript ask for every one of them. */
export function oneOf<T extends string>(values: Record<T, true>): Reader<T> {
  return (v) => (typeof v === 'string' && Object.prototype.hasOwnProperty.call(values, v) ? (v as T) : BAD);
}

export const exactly = <T extends string | number>(value: T): Reader<T> => (v) => (v === value ? value : BAD);
export const nullable = <T>(read: Reader<T>): Reader<T | null> => (v) => (v === null ? null : read(v));

export const str: Reader<string> = (v) => (typeof v === 'string' ? v : BAD);
export const bool: Reader<boolean> = (v) => (typeof v === 'boolean' ? v : BAD);
export const num: Reader<number> = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : BAD);
/** A whole number from 0 up. */
export const whole = (max = Number.MAX_SAFE_INTEGER): Reader<number> =>
  (v) => (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : BAD);
export const matching = (pattern: RegExp): Reader<string> => (v) => (typeof v === 'string' && pattern.test(v) ? v : BAD);
/** Text that says something, of at most `max` UTF-16 units, which is what a textarea's maxlength counts. */
export const words = (max: number): Reader<string> => (v) => (typeof v === 'string' && v.length <= max && v.trim() !== '' ? v : BAD);
/** Anything at all, as long as it's there. */
export const anything: Reader<unknown> = (v) => (v === undefined ? BAD : v);
