/**
 * OPENAI_CONNECTOR_* extension-typed-binding error codes.
 * Extension-emitted errors live in the extension namespace; K9O_* codes are gateway-emitted.
 *
 * Untrusted values (a caller-supplied model name, upstream status text) travel in
 * `context`, never in the message. Messages are constants.
 */

export const OPENAI_CONNECTOR_ERROR_CODE = {
  /** Requested model not in the operator's models_allowlist. */
  MODEL_NOT_ALLOWED: "OPENAI_CONNECTOR_MODEL_NOT_ALLOWED",

  /** OpenAI rate-limit or quota response. */
  QUOTA_EXCEEDED: "OPENAI_CONNECTOR_QUOTA_EXCEEDED",

  /** OpenAI rejected the bound key (401 upstream). Surfaced as an upstream-auth failure. */
  API_KEY_INVALID: "OPENAI_CONNECTOR_API_KEY_INVALID",

  /** models_allowlist is empty or contains invalid entries. */
  INVALID_ALLOWLIST: "OPENAI_CONNECTOR_INVALID_ALLOWLIST",

  /** No allowlist is configured (unset or empty): no model is allowed until an admin sets one. */
  NO_MODELS_ALLOWED: "OPENAI_CONNECTOR_NO_MODELS_ALLOWED",

  /** The install settings could not be read; nothing is routed on a guess. */
  SETTINGS_UNAVAILABLE: "OPENAI_CONNECTOR_SETTINGS_UNAVAILABLE",

  /** The call to OpenAI timed out (an upstream 408 or 504, or a platform timeout). No upstream text is echoed. */
  UPSTREAM_TIMEOUT: "OPENAI_CONNECTOR_UPSTREAM_TIMEOUT",

  /** Request payload invalid (missing messages, bad role, ...). */
  INVALID_REQUEST: "OPENAI_CONNECTOR_INVALID_REQUEST",

  /** An embedding model was named. Embeddings are Context's own BYO role, never this extension. */
  EMBEDDINGS_NOT_SUPPORTED: "OPENAI_CONNECTOR_EMBEDDINGS_NOT_SUPPORTED",

  /** Any other non-2xx status, or a non-JSON body. */
  UPSTREAM_ERROR: "OPENAI_CONNECTOR_UPSTREAM_ERROR",

  /**
   * No authenticated sender was injected (`refusingSender`), so the call refuses and no request is made.
   * The deployed function always injects `credentialsSender`.
   */
  CREDENTIAL_BROKER_UNAVAILABLE: "OPENAI_CONNECTOR_CREDENTIAL_BROKER_UNAVAILABLE",
} as const;

export type OpenAiConnectorErrorCode = (typeof OPENAI_CONNECTOR_ERROR_CODE)[keyof typeof OPENAI_CONNECTOR_ERROR_CODE];

export const OPENAI_CONNECTOR_ERROR_HTTP_STATUS: Record<OpenAiConnectorErrorCode, number> = {
  OPENAI_CONNECTOR_MODEL_NOT_ALLOWED: 403,
  OPENAI_CONNECTOR_QUOTA_EXCEEDED: 429,
  OPENAI_CONNECTOR_API_KEY_INVALID: 502,
  OPENAI_CONNECTOR_INVALID_ALLOWLIST: 400,
  OPENAI_CONNECTOR_NO_MODELS_ALLOWED: 403,
  OPENAI_CONNECTOR_SETTINGS_UNAVAILABLE: 503,
  OPENAI_CONNECTOR_UPSTREAM_TIMEOUT: 504,
  OPENAI_CONNECTOR_INVALID_REQUEST: 400,
  OPENAI_CONNECTOR_EMBEDDINGS_NOT_SUPPORTED: 400,
  OPENAI_CONNECTOR_UPSTREAM_ERROR: 502,
  OPENAI_CONNECTOR_CREDENTIAL_BROKER_UNAVAILABLE: 503,
};

export type ErrorContext = Readonly<Record<string, unknown>>;

export class OpenAiConnectorExtensionError extends Error {
  readonly code: OpenAiConnectorErrorCode;
  readonly httpStatus: number;
  readonly context?: ErrorContext | undefined;

  constructor(code: OpenAiConnectorErrorCode, message: string, context?: ErrorContext) {
    super(message);
    this.name = "OpenAiConnectorExtensionError";
    this.code = code;
    this.httpStatus = OPENAI_CONNECTOR_ERROR_HTTP_STATUS[code];
    this.context = context;
  }
}
