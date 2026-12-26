/**
 * Whether a row meets a query's `where`, for the fake databases of unit tests: plain values, `in`, `not`, OR, AND, a
 * related row's own conditions and a list's `none`, as the database reads them. A row that leaves out a field a
 * condition asks about does not meet it, so a fake that knows too little finds nothing instead of everything.
 */
export function meets(row: unknown, where: Record<string, unknown>): boolean {
  const has = row as Record<string, unknown>;
  return Object.entries(where).every(([key, want]) => {
    if (want === undefined) return true;
    if (key === 'OR') return (want as Record<string, unknown>[]).some((w) => meets(row, w));
    if (key === 'AND') return [want].flat().every((w) => meets(row, w as Record<string, unknown>));
    const value = has[key];
    if (want === null || typeof want !== 'object') return (value ?? null) === want;
    if ('in' in want) return (want.in as unknown[]).includes(value);
    if ('not' in want) return key in has && (value ?? null) !== want.not;
    if ('none' in want) return Array.isArray(value) && !value.some((x) => meets(x, want.none as Record<string, unknown>));
    return typeof value === 'object' && value !== null && meets(value, want as Record<string, unknown>);
  });
}
