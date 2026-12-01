/**
 * The install's own settings, read with this dispatch's plugin token.
 *
 * `GET /@<project>/extensions/<slug>/config` is the call behind the platform's `extensions.readConfig`:
 * it answers the effective value of every setting the installed manifest declares (`install_config`),
 * the declared default where an admin set nothing. The base URL, project and token all come from the
 * dispatch frame, so no host is named here.
 *
 * Settings are admin-set and never come from a request body. Any failure to read them (a refusal, an
 * unreadable body, a network error) is SETTINGS_UNAVAILABLE and the route answers 503: the handler is
 * never given a guessed or default allowlist.
 */

import { OPENAI_CONNECTOR_ERROR_CODE, OpenAiConnectorExtensionError } from "./errors.ts";

export const DEFAULT_MODEL = "gpt-4o-mini";

export interface OperatorSettings {
  default_model?: string;
  models_allowlist?: unknown;
}

export type SettingsSource = {
  baseUrl: string;
  projectSlug: string;
  extensionSlug: string;
  pluginToken: string;
  fetchFn?: typeof globalThis.fetch;
};

function unavailable(): OpenAiConnectorExtensionError {
  return new OpenAiConnectorExtensionError(
    OPENAI_CONNECTOR_ERROR_CODE.SETTINGS_UNAVAILABLE,
    "The install settings could not be read, so no request was routed.",
  );
}

export async function readOperatorSettings(source: SettingsSource): Promise<OperatorSettings> {
  const fetchFn = source.fetchFn ?? globalThis.fetch;
  let values: Record<string, unknown>;
  try {
    const url = `${source.baseUrl}/@${encodeURIComponent(source.projectSlug)}/extensions/${encodeURIComponent(source.extensionSlug)}/config`;
    const res = await fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${source.pluginToken}`, Accept: "application/json" },
    });
    if (!res.ok) throw unavailable();
    const body = (await res.json()) as { data?: { values?: unknown } } | null;
    const v = body?.data?.values;
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw unavailable();
    values = v as Record<string, unknown>;
  } catch (e) {
    if (e instanceof OpenAiConnectorExtensionError) throw e;
    throw unavailable();
  }
  const list = values["models_allowlist"];
  // The first entry of the allowlist is the default model (the install declares no separate default).
  const first = Array.isArray(list) ? list[0] : undefined;
  return {
    ...(typeof first === "string" && first.trim().length > 0 ? { default_model: first.trim() } : {}),
    // Passed on as read: the handler validates it and treats a missing or empty list as "no models allowed".
    models_allowlist: values["models_allowlist"],
  };
}
