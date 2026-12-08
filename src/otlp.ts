import { readFile, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import type { Attributes, RawLogRecord } from "./types.js";

/**
 * Reads OTLP/JSON log exports, the format the OpenTelemetry Collector's file
 * exporter writes: either one ExportLogsServiceRequest per line (JSON Lines)
 * or a single JSON document. Only log records are read; metric and trace
 * payloads in the same files are skipped.
 */

interface OtlpAnyValue {
  stringValue?: string;
  intValue?: string | number;
  doubleValue?: number;
  boolValue?: boolean;
  arrayValue?: { values?: OtlpAnyValue[] };
  kvlistValue?: { values?: OtlpKeyValue[] };
}

interface OtlpKeyValue {
  key: string;
  value?: OtlpAnyValue;
}

interface OtlpLogRecord {
  timeUnixNano?: string | number;
  observedTimeUnixNano?: string | number;
  body?: OtlpAnyValue;
  attributes?: OtlpKeyValue[];
}

interface OtlpExportLogs {
  resourceLogs?: Array<{
    resource?: { attributes?: OtlpKeyValue[] };
    scopeLogs?: Array<{ logRecords?: OtlpLogRecord[] }>;
  }>;
}

function anyValueToString(value: OtlpAnyValue | undefined): string | undefined {
  if (!value) return undefined;
  if (value.stringValue !== undefined) return value.stringValue;
  if (value.intValue !== undefined) return String(value.intValue);
  if (value.doubleValue !== undefined) return String(value.doubleValue);
  if (value.boolValue !== undefined) return String(value.boolValue);
  if (value.arrayValue) {
    return JSON.stringify((value.arrayValue.values ?? []).map(anyValueToString));
  }
  if (value.kvlistValue) {
    return JSON.stringify(Object.fromEntries(toEntries(value.kvlistValue.values)));
  }
  return undefined;
}

function toEntries(kvs: OtlpKeyValue[] | undefined): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (const kv of kvs ?? []) {
    const v = anyValueToString(kv.value);
    if (v !== undefined) out.push([kv.key, v]);
  }
  return out;
}

function nanosToMs(value: string | number | undefined): number | null {
  if (value === undefined || value === "" || value === "0" || value === 0) return null;
  // Nanosecond timestamps exceed Number precision; milliseconds do not.
  return Number(BigInt(value) / 1_000_000n);
}

function stripPrefix(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? name : name.slice(dot + 1);
}

/** Flatten one export request into log records. */
export function flattenExport(doc: OtlpExportLogs): RawLogRecord[] {
  const records: RawLogRecord[] = [];
  for (const rl of doc.resourceLogs ?? []) {
    const resourceAttrs = Object.fromEntries(toEntries(rl.resource?.attributes));
    for (const sl of rl.scopeLogs ?? []) {
      for (const lr of sl.logRecords ?? []) {
        const attributes: Attributes = { ...resourceAttrs, ...Object.fromEntries(toEntries(lr.attributes)) };
        const rawName = attributes["event.name"] ?? anyValueToString(lr.body) ?? "";
        const eventTs = attributes["event.timestamp"] ? Date.parse(attributes["event.timestamp"]) : NaN;
        const timeMs = Number.isFinite(eventTs)
          ? eventTs
          : nanosToMs(lr.timeUnixNano) ?? nanosToMs(lr.observedTimeUnixNano) ?? 0;
        records.push({ timeMs, name: stripPrefix(rawName), attributes });
      }
    }
  }
  return records;
}

/** Parse the text of one file, accepting JSON Lines or a single document. */
export function parseOtlpText(text: string): RawLogRecord[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  try {
    const doc = JSON.parse(trimmed) as OtlpExportLogs | OtlpExportLogs[];
    return (Array.isArray(doc) ? doc : [doc]).flatMap(flattenExport);
  } catch {
    // Not a single document, so treat it as JSON Lines.
  }
  const records: RawLogRecord[] = [];
  for (const [i, line] of trimmed.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try {
      records.push(...flattenExport(JSON.parse(line) as OtlpExportLogs));
    } catch (err) {
      throw new Error(`Line ${i + 1} is not valid JSON: ${(err as Error).message}`);
    }
  }
  return records;
}

async function collectFiles(path: string): Promise<string[]> {
  const info = await stat(path);
  if (info.isFile()) return [path];
  const out: string[] = [];
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const full = join(path, entry.name);
    if (entry.isDirectory()) out.push(...(await collectFiles(full)));
    else if (/\.(json|jsonl|ndjson)$/i.test(entry.name)) out.push(full);
  }
  return out.sort();
}

/** Read every OTLP/JSON file under the given files and directories. */
export async function readOtlpInputs(paths: string[]): Promise<RawLogRecord[]> {
  const records: RawLogRecord[] = [];
  for (const p of paths) {
    for (const file of await collectFiles(p)) {
      try {
        records.push(...parseOtlpText(await readFile(file, "utf8")));
      } catch (err) {
        throw new Error(`${file}: ${(err as Error).message}`);
      }
    }
  }
  return records;
}
