/** Matches factory_recovery_version_satisfies: compare uint32 numeric parts only. */
export function recoveryVersionSatisfies(actual: string, minimum: string): boolean {
  const parse = (value: string): number[] | undefined => {
    const match = /^(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][\s\S]+)?$/.exec(value);
    if (!match || match[0] !== value) return undefined;
    const parts = [match[1]!, match[2]!, match[3] ?? "0"].map(Number);
    return parts.every(part => Number.isInteger(part) && part <= 0xffffffff) ? parts : undefined;
  };
  const a = parse(actual),
    b = parse(minimum);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return true;
}
