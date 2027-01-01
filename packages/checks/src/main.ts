import { parseArgs } from "node:util";
import { formatMonitorReport, monitor, MonitorError, type FetchLike, type LookupLike } from "./monitor.js";
import { formatReport } from "./report.js";
import { runChecks } from "./run.js";
import { loadSite } from "./site.js";
import type { Mode } from "./types.js";

const USAGE = `usage: summit-checks <audit|gate> <dir> [options]
       summit-checks monitor <url> [--timeout <ms>] [--allow-private] [--json]

  audit     report only, always exits 0
  gate      exit 1 when any check reports an error
  monitor   fetch a live site and report whether search and AI crawlers can
            reach it: exit 0 with no error, 1 with an error, 3 when the site
            cannot be reached

exit 2 means the command line was wrong.

options:
  --base <path>            URL base the site is served under (default /)
  --mode <production|preview>   (default production)
  --allow-noindex <path>   page allowed to be noindex in production (repeatable)
  --ignore <prefix>        path prefix to skip (repeatable)
  --timeout <ms>           monitor: time allowed per request (default 10000)
  --allow-private          monitor: follow a redirect from a public host to a
                           loopback, link-local or private address
  --json                   print the full report as JSON`;

/**
 * The checks CLI as a function, so `summit check` can delegate to it. Resolves
 * to the exit code. `deps` replaces the network and DNS for `monitor` in tests.
 */
export async function main(argv: string[], deps: { fetch?: FetchLike; lookup?: LookupLike } = {}): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      base: { type: "string" },
      mode: { type: "string" },
      "allow-noindex": { type: "string", multiple: true },
      ignore: { type: "string", multiple: true },
      json: { type: "boolean" },
      timeout: { type: "string" },
      "allow-private": { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });

  const [command, dir] = positionals;
  if (values.help || !command || !dir) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  if (command === "monitor") {
    const timeoutMs = values.timeout === undefined ? undefined : Number(values.timeout);
    if (timeoutMs !== undefined && !(Number.isFinite(timeoutMs) && timeoutMs > 0)) {
      console.error(`--timeout must be a number of milliseconds above 0, got "${values.timeout}"`);
      return 2;
    }
    try {
      const report = await monitor(dir, {
        ...(deps.fetch ? { fetch: deps.fetch } : {}),
        ...(deps.lookup ? { lookup: deps.lookup } : {}),
        ...(timeoutMs ? { timeoutMs } : {}),
        allowPrivate: Boolean(values["allow-private"]),
      });
      console.log(values.json ? JSON.stringify(report, null, 2) : formatMonitorReport(report));
      return report.errorCount > 0 ? 1 : 0;
    } catch (error) {
      if (!(error instanceof MonitorError)) throw error;
      if (error.kind === "usage") {
        console.error(error.message);
        return 2;
      }
      console.error(`cannot reach ${dir}: ${error.message}`);
      return 3;
    }
  }
  if (command !== "audit" && command !== "gate") {
    console.error(`unknown command "${command}"\n\n${USAGE}`);
    return 2;
  }
  const mode = (values.mode ?? "production") as Mode;
  if (mode !== "production" && mode !== "preview") {
    console.error(`--mode must be production or preview, got "${mode}"`);
    return 2;
  }

  const options = {
    mode,
    ...(values.base ? { base: values.base } : {}),
    allowNoindex: values["allow-noindex"] ?? [],
    ignore: values.ignore ?? [],
  };
  const report = runChecks(loadSite(dir, options), options);
  console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report));
  return command === "gate" && report.errorCount > 0 ? 1 : 0;
}
