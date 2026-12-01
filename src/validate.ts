/**
 * Input validation. Model names are checked against the operator's allowlist before anything is
 * routed to OpenAI; message content is forwarded verbatim.
 *
 * Embedding models are refused everywhere (by design): OpenAI embeddings reach an application only
 * through Context's BYO embedding source, under its own credential role.
 */

import { OPENAI_CONNECTOR_ERROR_CODE, OpenAiConnectorExtensionError } from "./errors.ts";

export type ChatMessage = {
  role: "system" | "user" | "assistant";
  content: string;
};

/** A model ID that names an embedding model (e.g. `text-embedding-3-small`). */
export function isEmbeddingModel(model: string): boolean {
  return /embedding/i.test(model);
}

export function validateModelAllowlist(allowlist: unknown): string[] {
  if (!Array.isArray(allowlist) || allowlist.length === 0) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.INVALID_ALLOWLIST,
      "models_allowlist must be a non-empty array of OpenAI model IDs.",
      { field: "models_allowlist" },
    );
  }
  return allowlist.map((m, i) => {
    if (typeof m !== "string" || !m.trim()) {
      throw new OpenAiConnectorExtensionError(
        OPENAI_CONNECTOR_ERROR_CODE.INVALID_ALLOWLIST,
        "models_allowlist entries must be non-empty strings.",
        { field: "models_allowlist", index: i },
      );
    }
    const id = m.trim();
    if (isEmbeddingModel(id)) {
      throw new OpenAiConnectorExtensionError(
        OPENAI_CONNECTOR_ERROR_CODE.EMBEDDINGS_NOT_SUPPORTED,
        "models_allowlist may not contain an embedding model; embeddings are served through Context.",
        { field: "models_allowlist", index: i },
      );
    }
    return id;
  });
}

export function validateModelAgainstAllowlist(model: string, allowlist: readonly string[]): string {
  if (isEmbeddingModel(model)) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.EMBEDDINGS_NOT_SUPPORTED,
      "Embedding models are not served by this extension.",
      { field: "model" },
    );
  }
  if (!allowlist.includes(model)) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.MODEL_NOT_ALLOWED,
      "Requested model is not in the operator's models_allowlist.",
      { model, allowed: [...allowlist] },
    );
  }
  return model;
}

export function validateMessages(messages: unknown): ChatMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new OpenAiConnectorExtensionError(
      OPENAI_CONNECTOR_ERROR_CODE.INVALID_REQUEST,
      "messages must be a non-empty array.",
      { field: "messages" },
    );
  }
  return messages.map((msg, i) => {
    const m = (typeof msg === "object" && msg !== null ? msg : {}) as Record<string, unknown>;
    const role = m["role"];
    if (role !== "system" && role !== "user" && role !== "assistant") {
      throw new OpenAiConnectorExtensionError(
        OPENAI_CONNECTOR_ERROR_CODE.INVALID_REQUEST,
        'messages[].role must be "system", "user" or "assistant".',
        { field: "messages[].role", index: i },
      );
    }
    if (typeof m["content"] !== "string") {
      throw new OpenAiConnectorExtensionError(
        OPENAI_CONNECTOR_ERROR_CODE.INVALID_REQUEST,
        "messages[].content must be a string.",
        { field: "messages[].content", index: i },
      );
    }
    return { role, content: m["content"] };
  });
}
