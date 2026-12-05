import type { HarnessAdapter, RawLogRecord, TelemetryEvent } from "../types.js";
import { claudeCode } from "./claude-code.js";

export const adapters: HarnessAdapter[] = [claudeCode];

export function adapterById(id: string): HarnessAdapter | undefined {
  return adapters.find((a) => a.id === id);
}

/** Normalize every record some adapter understands; drop the rest. */
export function normalize(records: RawLogRecord[], use: HarnessAdapter[] = adapters): TelemetryEvent[] {
  const events: TelemetryEvent[] = [];
  for (const record of records) {
    const adapter = use.find((a) => a.matches(record));
    const event = adapter?.normalize(record);
    if (event) events.push(event);
  }
  return events.sort((x, y) => x.timeMs - y.timeMs);
}

export { claudeCode };
