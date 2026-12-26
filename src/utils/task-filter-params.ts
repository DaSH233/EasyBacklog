/** Shared by browser deep links and HTTP queries. Preserve the first spelling of each value. */
export function taskFilterValues(params: URLSearchParams, ...names: string[]): string[] {
	const values = new Map<string, string>();
	for (const name of names) {
		for (const value of params.getAll(name).flatMap((v) => v.split(","))) {
			const trimmed = value.trim();
			const key = trimmed.toLowerCase();
			if (key && !values.has(key)) values.set(key, trimmed);
		}
	}
	return [...values.values()];
}
