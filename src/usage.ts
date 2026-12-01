/**
 * GET /usage: what the usage table stores, summed. One row is stored per routed request (model, token
 * counts, time), so a request count, token totals and a per-model split are exactly what can be said.
 * Nothing is estimated: a window with no rows reports zero requests because none were stored in it, and
 * `complete` is false when the read stopped at the page cap before reaching the last row.
 *
 * A request whose usage write failed left no row (the failure is logged, never fatal), so the totals
 * count stored rows, not necessarily every request that was routed.
 */

import { OPENAI_CONNECTOR_ERROR_CODE, OpenAiConnectorExtensionError } from "./errors.ts";
import { USAGE_TABLE, type HandlerResponse } from "./handlers.ts";

export const USAGE_PAGE_SIZE = 1000;
export const USAGE_MAX_PAGES = 20;

export interface UsageDeps {
  tables: {
    query(
      table: string,
      filter: { field: string; op: "gte" | "lt"; value: unknown }[],
      opts: { select: string[]; order: { field: string; dir: "asc" | "desc" }[]; limit: number; cursor?: string },
    ): Promise<{ rows: Record<string, unknown>[]; cursor: string | null }>;
  };
}

function bound(query: Record<string, string | string[]>, name: "since" | "until"): string | undefined {
  const raw = query[name];
  if (raw === undefined) return undefined;
  const bad = () =>
    new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.INVALID_REQUEST,
      `${name} must be an ISO 8601 timestamp with an offset.`,
      { field: name },
    );
  if (typeof raw !== "string" || raw.length > 40 || !/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(raw)) throw bad();
  const ms = Date.parse(raw);
  if (Number.isNaN(ms)) throw bad();
  return new Date(ms).toISOString();
}

const num = (v: unknown): number => (typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : 0);

export async function handleUsage(query: Record<string, string | string[]>, deps: UsageDeps): Promise<HandlerResponse> {
  const since = bound(query, "since");
  const until = bound(query, "until");
  const filter: { field: string; op: "gte" | "lt"; value: unknown }[] = [];
  if (since !== undefined) filter.push({ field: "recorded_at", op: "gte", value: since });
  if (until !== undefined) filter.push({ field: "recorded_at", op: "lt", value: until });

  const byModel = new Map<string, { requests: number; input_tokens: number; output_tokens: number }>();
  let requests = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cursor: string | null = null;
  let complete = false;
  for (let page = 0; page < USAGE_MAX_PAGES; page++) {
    const res: { rows: Record<string, unknown>[]; cursor: string | null } = await deps.tables.query(USAGE_TABLE, filter, {
      select: ["model", "input_tokens", "output_tokens"],
      order: [{ field: "id", dir: "asc" }],
      limit: USAGE_PAGE_SIZE,
      ...(cursor !== null ? { cursor } : {}),
    });
    for (const row of res.rows) {
      const model = typeof row["model"] === "string" ? row["model"] : "unknown";
      const i = num(row["input_tokens"]);
      const o = num(row["output_tokens"]);
      const m = byModel.get(model) ?? { requests: 0, input_tokens: 0, output_tokens: 0 };
      m.requests += 1;
      m.input_tokens += i;
      m.output_tokens += o;
      byModel.set(model, m);
      requests += 1;
      inputTokens += i;
      outputTokens += o;
    }
    cursor = res.cursor;
    if (cursor === null || res.rows.length === 0) {
      complete = true;
      break;
    }
  }

  return {
    status: 200,
    body: {
      window: { since: since ?? null, until: until ?? null },
      totals: { requests, input_tokens: inputTokens, output_tokens: outputTokens },
      by_model: [...byModel.entries()]
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .map(([model, v]) => ({ model, ...v })),
      complete,
    },
  };
}
