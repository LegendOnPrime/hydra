/**
 * Structural equality for the JSON-shaped records Hydra moves over the wire.
 *
 * Used to suppress no-op deltas: file sources re-read whole files every poll,
 * so without this every tick would broadcast every agent and the browser would
 * re-render the entire graph ~1.3 times a second.
 *
 * Handles exactly what the shared types contain — primitives, null, plain
 * objects, arrays. Not a general-purpose deep-equal (no Map/Set/Date cycles).
 */
export function jsonEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== 'object' || typeof b !== 'object') return false;

  const aIsArray = Array.isArray(a);
  if (aIsArray !== Array.isArray(b)) return false;

  if (aIsArray) {
    const arrA = a as readonly unknown[];
    const arrB = b as readonly unknown[];
    if (arrA.length !== arrB.length) return false;
    for (let i = 0; i < arrA.length; i += 1) {
      if (!jsonEqual(arrA[i], arrB[i])) return false;
    }
    return true;
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, key)) return false;
    if (!jsonEqual(objA[key], objB[key])) return false;
  }
  return true;
}
