// An answer of the BFF that does not have the shape `shared/contracts` says. The screen shows
// a failed read; this tells the people who can fix it.

interface Issue {
  path: readonly PropertyKey[];
  code?: string;
}

// A polled read fails the same way every few seconds, and one report says it all.
const reported = new Set<string>();

/** `source` is the method and path. Only field names go out: the values are someone's money. */
export function reportMismatch(source: string, issues: readonly Issue[]): void {
  const route = source.split("?")[0] ?? source;
  const fieldOf = (issue: Issue) => issue.path.map((key) => (typeof key === "number" ? "[]" : String(key))).join(".") || "body";
  const fields = [...new Set(issues.map((issue) => `${fieldOf(issue)}: ${issue.code ?? "invalid"}`))].sort();
  const signature = `${route} ${fields.join(", ")}`;
  if (reported.has(signature)) return;
  reported.add(signature);
  const error = new Error(`unreadable answer: ${route}`);
  error.name = "ContractMismatch";
  // Loaded on the failure itself, for the reason `app/[locale]/error.tsx` gives.
  void Promise.all([import("@sentry/react"), import("@evinvest/error-monitoring")]).then(
    ([Sentry, { createSentrySink }]) => createSentrySink(Sentry).reportError(error, { route, fields }),
    () => {},
  );
}
