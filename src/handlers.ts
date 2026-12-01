/**
 * BFF handler logic, dependency-injected so it can be exercised without the extension runtime.
 * main.ts wires the real tables client and the production (refusing) sender.
 *
 * Nothing here holds a vendor credential: the OpenAI call goes through the AuthenticatedSender
 * seam (outbound.ts).
 *
 * Configuration (`default_model`, `models_allowlist`) is operator
 * configuration. It is never read from the request body: the caller must not choose the
 * operator's allowlist. background.ts reads them from the install
 * settings per dispatch (src/settings.ts) and passes them as `HandlerDeps.settings`. There is no built-in
 * allowlist: an unset or empty `models_allowlist` allows no model.
 *
 * Credit: a wallet with no platform inference credit never blocks this path. K9O_OUT_OF_TOKENS
 * applies to platform-served inference only; BYOM calls are billed by OpenAI to the customer, and
 * this extension never raises that code.
 */

import { validateModelAllowlist, validateModelAgainstAllowlist, validateMessages } from "./validate.ts";
import { createChatCompletion, refusingSender, type AuthenticatedSender } from "./outbound.ts";
import { OPENAI_CONNECTOR_ERROR_CODE, OpenAiConnectorExtensionError } from "./errors.ts";
import { DEFAULT_MODEL, type OperatorSettings } from "./settings.ts";

export type { OperatorSettings };

export const USAGE_TABLE = "openai_connector_usage";
export { DEFAULT_MODEL };
export const DEFAULT_MAX_TOKENS = 1024;

export type HandlerResponse = { status: number; body: unknown };

export interface HandlerDeps {
  tables: {
    insert(table: string, row: Record<string, unknown>): Promise<unknown>;
  };
  sender?: AuthenticatedSender;
  /** Operator settings from the install. Absent until install settings exist: spec defaults apply. */
  settings?: OperatorSettings;
}

type Body = Record<string, unknown> | null | undefined;

/** Usage metering is the operator's cost visibility; a metering failure never fails inference. */
async function recordUsage(
  deps: HandlerDeps,
  model: string,
  inputTokens: number,
  outputTokens: number,
): Promise<void> {
  try {
    // The usage table has no unique key (one row per routed request), so this is an insert; an upsert
    // with no conflict target is refused by the SDK before any request is made.
    await deps.tables.insert(USAGE_TABLE, {
      recorded_at: new Date().toISOString(),
      model,
      input_tokens: inputTokens,
      output_tokens: outputTokens,
    });
  } catch (e) {
    // A metering failure must not fail inference, but it must leave a trace: one structured line on
    // stderr (the function's captured log). Names the error, never the prompt, completion or a row value.
    reportUsageFailure(model, e);
  }
}

/** One structured stderr line per failed usage write. Never echoes request content. */
function reportUsageFailure(model: string, e: unknown): void {
  const err = e as { name?: unknown; code?: unknown; message?: unknown } | null;
  console.error(
    JSON.stringify({
      level: "error",
      event: "usage_metering_failed",
      extension: "openai",
      table: USAGE_TABLE,
      model,
      error_name: typeof err?.name === "string" ? err.name : "Error",
      ...(typeof err?.code === "string" ? { error_code: err.code } : {}),
      error_message: typeof err?.message === "string" ? err.message : String(e),
    }),
  );
}

export async function handleInfer(body: Body, deps: HandlerDeps): Promise<HandlerResponse> {
  // Operator settings come from deps.settings (the install), never from the request body.
  const settings = deps.settings;
  const defaultModel = typeof settings?.default_model === "string" ? settings.default_model : DEFAULT_MODEL;
  const rawAllowlist = settings?.models_allowlist;
  // Fail closed: no configured allowlist means no model is allowed (never a built-in default list).
  if (rawAllowlist === undefined || rawAllowlist === null || (Array.isArray(rawAllowlist) && rawAllowlist.length === 0)) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.NO_MODELS_ALLOWED,
      "No models are allowed: the install has no models_allowlist configured.",
    );
  }
  const requestedModel = typeof body?.["model"] === "string" ? body["model"] : defaultModel;
  const systemPrompt = typeof body?.["system"] === "string" ? body["system"] : undefined;
  const maxTokens = typeof body?.["max_tokens"] === "number" ? body["max_tokens"] : DEFAULT_MAX_TOKENS;

  const allowlist = validateModelAllowlist(rawAllowlist);
  const model = validateModelAgainstAllowlist(requestedModel, allowlist);
  const messages = validateMessages(body?.["messages"]);

  const payload: Record<string, unknown> = {
    model,
    max_completion_tokens: maxTokens,
    messages: systemPrompt ? [{ role: "system", content: systemPrompt }, ...messages] : messages,
  };

  const responseBody = await createChatCompletion(payload, deps.sender ?? refusingSender);

  const usage = responseBody["usage"] as Record<string, unknown> | undefined;
  const inputTokens = typeof usage?.["prompt_tokens"] === "number" ? (usage["prompt_tokens"] as number) : 0;
  const outputTokens =
    typeof usage?.["completion_tokens"] === "number" ? (usage["completion_tokens"] as number) : 0;
  await recordUsage(deps, model, inputTokens, outputTokens);

  const choices = responseBody["choices"] as Record<string, unknown>[] | undefined;
  const first = Array.isArray(choices) ? choices[0] : undefined;
  const message = first?.["message"] as Record<string, unknown> | undefined;
  const textContent = typeof message?.["content"] === "string" ? message["content"] : null;
  const returnedModel = typeof responseBody["model"] === "string" ? responseBody["model"] : model;

  const normalised: Record<string, unknown> = {
    content: textContent,
    stop_reason: first?.["finish_reason"] ?? null,
    model_provenance: {
      model: returnedModel,
      requested_model: model,
      provider: "openai",
    },
    usage: { input_tokens: inputTokens, output_tokens: outputTokens },
  };

  return { status: 200, body: normalised };
}
