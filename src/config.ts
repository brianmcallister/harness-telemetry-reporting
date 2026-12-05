import { readFile } from "node:fs/promises";
import type { BillingInfo, GroupingOptions } from "./report.js";
import type { RateTable } from "./rates.js";

/** Contents of a harness-telemetry.config.json file. Every field is optional. */
export interface Config extends GroupingOptions {
  /** Section heading. Default "Run telemetry". */
  heading?: string;
  billing?: BillingInfo;
  /** Rates merged over the built-in table. */
  rates?: Partial<RateTable>;
  /** Attribute filters always applied, e.g. a team or repository. */
  where?: Record<string, string>;
}

export async function loadConfig(path: string | undefined): Promise<Config> {
  if (!path) return {};
  try {
    return JSON.parse(await readFile(path, "utf8")) as Config;
  } catch (err) {
    throw new Error(`Could not read config ${path}: ${(err as Error).message}`);
  }
}
