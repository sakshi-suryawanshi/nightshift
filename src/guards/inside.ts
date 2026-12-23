import { isAbsolute, relative, resolve, sep } from "node:path";

/** Resolves a user-supplied path and refuses anything that leaves `root`, including `..` and absolute paths elsewhere. */
export function resolveInside(root: string, value: string): string {
  const full = resolve(root, value);
  const rel = relative(root, full);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`path "${value.slice(0, 80)}" is outside the repository`);
  }
  return full;
}
