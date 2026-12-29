import { check } from "../errors";
/** Reject duplicate keys before JSON.parse can discard them. Input is bounded by the manifest limit. */
export function strictJson(source: string): unknown {
  let at = 0;
  const space = () => {
    while (/[\x20\t\r\n]/.test(source[at] ?? "x")) at++;
  };
  const string = (): string => {
    const start = at++;
    while (at < source.length) {
      const c = source[at++];
      if (c === "\\") at++;
      else if (c === '"') return JSON.parse(source.slice(start, at)) as string;
    }
    throw new Error("Unterminated JSON string");
  };
  const value = (depth: number): void => {
    check(depth < 32, "Manifest nesting too deep");
    space();
    const c = source[at];
    if (c === '"') {
      string();
      return;
    }
    if (c === "{" || c === "[") {
      const object = c === "{",
        end = object ? "}" : "]",
        keys = new Set<string>();
      at++;
      space();
      if (source[at] === end) {
        at++;
        return;
      }
      while (at < source.length) {
        if (object) {
          space();
          check(source[at] === '"', "Invalid JSON key");
          const key = string();
          check(!keys.has(key), "Duplicate manifest key");
          keys.add(key);
          space();
          check(source[at++] === ":", "Invalid JSON separator");
        }
        value(depth + 1);
        space();
        if (source[at] === end) {
          at++;
          return;
        }
        check(source[at++] === ",", "Invalid JSON list");
      }
      throw new Error("Truncated JSON");
    }
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(source.slice(at));
    check(m, "Invalid JSON value");
    at += m[0].length;
  };
  value(0);
  space();
  check(at === source.length, "Trailing JSON input");
  return JSON.parse(source) as unknown;
}
