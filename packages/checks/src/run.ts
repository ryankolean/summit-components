import { ALL_CHECKS } from "./checks.js";
import type { Check, Report, RunOptions, Site } from "./types.js";

export function runChecks(site: Site, options: RunOptions = {}, checks: Check[] = ALL_CHECKS): Report {
  const mode = options.mode ?? "production";
  const allowNoindex = options.allowNoindex ?? [];
  const now = options.now ?? new Date();
  const findings = checks.flatMap((check) => check.run(site, { mode, allowNoindex, now }));
  const results = checks.map((check) => {
    const mine = findings.filter((f) => f.check === check.id);
    const errors = mine.filter((f) => f.severity === "error").length;
    const warnings = mine.length - errors;
    return {
      id: check.id,
      description: check.description,
      status: errors ? ("fail" as const) : warnings ? ("warn" as const) : ("pass" as const),
      errors,
      warnings,
    };
  });
  const errorCount = findings.filter((f) => f.severity === "error").length;
  return {
    root: site.root,
    base: site.base,
    mode,
    pageCount: site.pages.length,
    checks: results,
    findings,
    errorCount,
    warningCount: findings.length - errorCount,
  };
}
