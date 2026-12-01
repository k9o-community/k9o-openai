/**
 * k9o-openai: the outbound OpenAI chat-completions call behind the credential seam.
 *
 * No code in this file reads, stores, decrypts or forwards a vendor credential. The request is
 * handed to an injected `AuthenticatedSender`, which mirrors the platform oracle verb
 * `authenticated_send(role, request)`: the extension builds the canonical request (method,
 * path-relative URL, non-secret headers, body); the platform attaches the key inside its own
 * boundary (`Authorization: Bearer {secret}`, the `bearer` shape), sends it to the destination
 * the install binds (never one the extension names; `api.openai.com`) and returns only the
 * downstream response.
 *
 * Production wires `credentialsSender` (the platform's `k9o.credentials.send`). `refusingSender`
 * is the default where no sender is injected: it refuses with
 * OPENAI_CONNECTOR_CREDENTIAL_BROKER_UNAVAILABLE and does no network I/O.
 *
 * Operation: createChatCompletion (POST /v1/chat/completions).
 */

import { OPENAI_CONNECTOR_ERROR_CODE, OpenAiConnectorExtensionError } from "./errors.ts";

/** Credential role the install descriptor binds for OpenAI API calls (manifest `requires[].role`). */
export const OPENAI_CONNECTOR_ROLE ="openai-api";

export type SenderRequest = {
  method: string;
  /** Path-relative request target. The destination host is bound by the install. */
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

export type SenderResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

/** Mirrors the oracle verb `authenticated_send(role, request)`. */
export interface AuthenticatedSender {
  send(role: string, request: SenderRequest): Promise<SenderResponse>;
}

/** The platform's `k9o.credentials.send`, as far as this extension needs it. */
export interface CredentialsClient {
  send(
    role: string,
    request: { method: string; url: string; headers?: Record<string, string>; body?: string },
  ): Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }>;
}

/** The one vendor origin this connector sends to; the install's binding pins the same host. */
export const OPENAI_ORIGIN = "https://api.openai.com";

/**
 * The production sender: `k9o.credentials.send` with the origin prefixed to the path-relative target.
 * The platform attaches the key, checks the grant and the binding, and drops a response that carries
 * the key back; refusals reach the caller as the platform's own error.
 */
export function credentialsSender(credentials: CredentialsClient): AuthenticatedSender {
  return {
    async send(role, request) {
      const res = await credentials.send(role, {
        method: request.method,
        url: `${OPENAI_ORIGIN}${request.url}`,
        ...(request.headers !== undefined ? { headers: request.headers } : {}),
        ...(request.body !== undefined ? { body: request.body } : {}),
      });
      return { status: res.status, headers: res.headers, body: new TextDecoder().decode(res.body) };
    },
  };
}

/** Test and fallback default (never wired in the deployed function): refuses without making a request. */
export const refusingSender: AuthenticatedSender = {
  async send(): Promise<SenderResponse> {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE,
      "OpenAI calls require the platform's authenticated-send verb, which this sender does not have. No request was made.",
    );
  },
};

/**
 * POST /v1/chat/completions. `payload` is the already-validated request body (model, messages,
 * optional max_completion_tokens). Returns the parsed JSON response object.
 *
 * Vendor wire details (checked 2026-10-13 against OpenAI's published guidance, not against a live
 * call): `max_tokens` is deprecated in favour of `max_completion_tokens`, which every chat model
 * accepts; usage is reported as `prompt_tokens` and `completion_tokens`. Re-confirm when the
 * verb becomes callable.
 */
export async function createChatCompletion(
  payload: Record<string, unknown>,
  sender: AuthenticatedSender = refusingSender,
): Promise<Record<string, unknown>> {
  const res = await sender.send(OPENAI_CONNECTOR_ROLE, {
    method: "POST",
    url: "/v1/chat/completions",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (res.status === 401) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.API_KEY_INVALID,
      "OpenAI rejected the bound API key.",
    );
  }
  if (res.status === 408 || res.status === 504) {
    throw new OpenAiConnectorExtensionError(OPENAI_CONNECTOR_ERROR_CODE.UPSTREAM_TIMEOUT, "The call to OpenAI timed out.");
  }
  if (res.status === 429) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.QUOTA_EXCEEDED,
      "OpenAI rate limit or quota exceeded.",
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.UPSTREAM_ERROR,
      "OpenAI returned an error response.",
      { status: res.status },
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.UPSTREAM_ERROR,
      "OpenAI returned a non-JSON response.",
      { status: res.status },
    );
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.UPSTREAM_ERROR,
      "OpenAI returned no completion object.",
      { status: res.status },
    );
  }
  return parsed as Record<string, unknown>;
}
