import { describe, expect, spyOn, test } from "bun:test";
import { handleInfer, USAGE_TABLE, type HandlerDeps } from "../src/handlers.ts";
import { OPENAI_CONNECTOR_ERROR_CODE, OPENAI_CONNECTOR_ERROR_HTTP_STATUS, OpenAiConnectorExtensionError } from "../src/errors.ts";
import {
  validateMessages,
  validateModelAgainstAllowlist,
  validateModelAllowlist,
  isEmbeddingModel,
} from "../src/validate.ts";
import type { AuthenticatedSender, SenderRequest } from "../src/outbound.ts";

const COMPLETION = {
  id: "chatcmpl-1",
  model: "gpt-4o-mini-2024-07-18",
  choices: [{ index: 0, message: { role: "assistant", content: "Hello." }, finish_reason: "stop" }],
  usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
};

function harness(opts: { status?: number; body?: unknown; insertFails?: boolean } = {}) {
  const sent: SenderRequest[] = [];
  const rows: Record<string, unknown>[] = [];
  const sender: AuthenticatedSender = {
    async send(_role, request) {
      sent.push(request);
      return { status: opts.status ?? 200, headers: {}, body: JSON.stringify(opts.body ?? COMPLETION) };
    },
  };
  const deps: HandlerDeps = {
    tables: {
      async insert(_t, row) {
        if (opts.insertFails) throw new Error("db down");
        rows.push(row);
      },
    },
    sender,
    // The install's settings: one allowed model, which is the default. Tests that need another shape override it.
    settings: { default_model: "gpt-4o-mini", models_allowlist: ["gpt-4o-mini"] },
  };
  return { deps, sent, rows };
}

const MSG = [{ role: "user", content: "Hi" }];

function withSettings(deps: HandlerDeps, settings: NonNullable<HandlerDeps["settings"]>): HandlerDeps {
  return { ...deps, settings };
}

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return (e as OpenAiConnectorExtensionError).code;
  }
  return "no-throw";
}

describe("handleInfer", () => {
  test("routes to chat completions and normalises the response", async () => {
    const h = harness();
    const r = await handleInfer({ messages: MSG }, h.deps);
    expect(r.status).toBe(200);
    expect(h.sent[0]!.url).toBe("/v1/chat/completions");
    const sentBody = JSON.parse(h.sent[0]!.body!);
    expect(sentBody.model).toBe("gpt-4o-mini");
    expect(sentBody.max_completion_tokens).toBe(1024);
    expect("max_tokens" in sentBody).toBe(false);
    expect(sentBody.messages).toEqual([{ role: "user", content: "Hi" }]);
    const body = r.body as Record<string, any>;
    expect(body.content).toBe("Hello.");
    expect(body.stop_reason).toBe("stop");
    expect(body.model_provenance).toEqual({
      model: "gpt-4o-mini-2024-07-18",
      requested_model: "gpt-4o-mini",
      provider: "openai",
    });
    expect(body.usage).toEqual({ input_tokens: 11, output_tokens: 5 });
  });

  test("a system prompt becomes the first message", async () => {
    const h = harness();
    await handleInfer({ messages: MSG, system: "Be brief." }, h.deps);
    expect(JSON.parse(h.sent[0]!.body!).messages[0]).toEqual({ role: "system", content: "Be brief." });
  });

  test("model outside the allowlist is refused before any request is made", async () => {
    const h = harness();
    expect(
      await codeOf(handleInfer({ messages: MSG, model: "gpt-5" }, h.deps)),
    ).toBe(OPENAI_CONNECTOR_ERROR_CODE.MODEL_NOT_ALLOWED);
    expect(h.sent.length).toBe(0);
  });

  test("an embedding model is refused whether requested or allow-listed; no request is made", async () => {
    const h = harness();
    expect(
      await codeOf(
        handleInfer({ messages: MSG, model: "text-embedding-3-small" }, withSettings(h.deps, { models_allowlist: ["text-embedding-3-small"] })),
      ),
    ).toBe(OPENAI_CONNECTOR_ERROR_CODE.EMBEDDINGS_NOT_SUPPORTED);
    expect(
      await codeOf(handleInfer({ messages: MSG }, withSettings(h.deps, { models_allowlist: ["gpt-4o-mini", "text-embedding-3-large"] }))),
    ).toBe(OPENAI_CONNECTOR_ERROR_CODE.EMBEDDINGS_NOT_SUPPORTED);
    // Requested but not allow-listed: still the embeddings refusal, never the generic allowlist one.
    expect(
      await codeOf(handleInfer({ messages: MSG, model: "text-embedding-3-small" }, withSettings(h.deps, { models_allowlist: ["gpt-4o-mini"] }))),
    ).toBe(OPENAI_CONNECTOR_ERROR_CODE.EMBEDDINGS_NOT_SUPPORTED);
    expect(h.sent.length).toBe(0);
  });

  test("hostile model name stays out of the error message", async () => {
    const h = harness();
    const bad = "gpt‮​-x";
    try {
      await handleInfer({ messages: MSG, model: bad }, h.deps);
      throw new Error("expected throw");
    } catch (e) {
      const err = e as OpenAiConnectorExtensionError;
      expect(err.code).toBe(OPENAI_CONNECTOR_ERROR_CODE.MODEL_NOT_ALLOWED);
      expect(err.message).not.toContain(bad);
      expect(err.context?.["model"]).toBe(bad);
    }
  });

  test("usage metering writes tokens only (no prompt or completion text); a metering failure does not fail inference", async () => {
    const ok = harness();
    await handleInfer({ messages: MSG }, ok.deps);
    await new Promise((r) => setTimeout(r, 0));
    expect(ok.rows.length).toBe(1);
    expect(Object.keys(ok.rows[0]!).sort()).toEqual(["input_tokens", "model", "output_tokens", "recorded_at"]);
    expect(JSON.stringify(ok.rows[0])).not.toContain("Hello.");
    expect(USAGE_TABLE).toBe("openai_connector_usage");

    const bad = harness({ insertFails: true });
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await handleInfer({ messages: MSG }, bad.deps)).status).toBe(200);
      expect(errors).toHaveBeenCalledTimes(1);
      expect(JSON.parse(String(errors.mock.calls[0]![0]))).toMatchObject({ event: "usage_metering_failed" });
    } finally {
      errors.mockRestore();
    }
  });

  test("operator settings in the request body change nothing: allowlist and default model are not caller input", async () => {
    // Allowlist: a body that allow-lists the requested model does not let it through.
    const a = harness();
    expect(
      await codeOf(handleInfer({ messages: MSG, model: "gpt-5", models_allowlist: ["gpt-5"] }, a.deps)),
    ).toBe(OPENAI_CONNECTOR_ERROR_CODE.MODEL_NOT_ALLOWED);
    expect(a.sent.length).toBe(0);
    // An empty or embedding allowlist in the body is not read either: the installed allowlist stays in force.
    const e = harness();
    expect((await handleInfer({ messages: MSG, models_allowlist: [] }, e.deps)).status).toBe(200);
    expect((await handleInfer({ messages: MSG, models_allowlist: ["text-embedding-3-small"] }, e.deps)).status).toBe(200);
    // Default model: a body default_model does not change the routed model.
    const d = harness();
    await handleInfer({ messages: MSG, default_model: "gpt-5" }, d.deps);
    expect(JSON.parse(d.sent[0]!.body!).model).toBe("gpt-4o-mini");
  });

  test("fails closed: no configured allowlist (none given, unset or empty) allows no model, whatever the body says", async () => {
    for (const settings of [undefined, {}, { models_allowlist: [] }, { models_allowlist: undefined, default_model: "gpt-4o-mini" }]) {
      const h = harness();
      const deps: HandlerDeps = { ...h.deps };
      if (settings === undefined) delete deps.settings;
      else deps.settings = settings;
      expect(await codeOf(handleInfer({ messages: MSG, models_allowlist: ["gpt-4o-mini"], model: "gpt-4o-mini" }, deps))).toBe(
        OPENAI_CONNECTOR_ERROR_CODE.NO_MODELS_ALLOWED,
      );
      expect(h.sent.length).toBe(0);
      expect(h.rows.length).toBe(0);
    }
    expect(OPENAI_CONNECTOR_ERROR_HTTP_STATUS[OPENAI_CONNECTOR_ERROR_CODE.NO_MODELS_ALLOWED]).toBe(403);
  });

  test("an OpenAI 408 or 504 is the stable timeout code with no upstream text", async () => {
    for (const status of [408, 504]) {
      const h = harness({ status, body: { error: "UPSTREAM-SECRET-TEXT" } });
      try {
        await handleInfer({ messages: MSG }, h.deps);
        throw new Error("expected throw");
      } catch (e) {
        const err = e as OpenAiConnectorExtensionError;
        expect(err.code).toBe(OPENAI_CONNECTOR_ERROR_CODE.UPSTREAM_TIMEOUT);
        expect(err.httpStatus).toBe(504);
        expect(JSON.stringify([err.message, err.context])).not.toContain("UPSTREAM-SECRET-TEXT");
      }
      expect(h.rows.length).toBe(0);
    }
  });

  test("installed settings, not the caller, decide the allowlist and the default model", async () => {
    const h = harness();
    await handleInfer({ messages: MSG }, withSettings(h.deps, { default_model: "gpt-5", models_allowlist: ["gpt-5"] }));
    expect(JSON.parse(h.sent[0]!.body!).model).toBe("gpt-5");
  });

  test("with no sender injected the production default refuses and nothing is metered", async () => {
    const h = harness();
    delete (h.deps as { sender?: unknown }).sender;
    expect(await codeOf(handleInfer({ messages: MSG }, h.deps))).toBe(
      OPENAI_CONNECTOR_ERROR_CODE.CREDENTIAL_BROKER_UNAVAILABLE,
    );
    expect(h.rows.length).toBe(0);
  });

  test("never raises a platform credit code: an upstream 429 is the OpenAI quota error, not K9O_OUT_OF_TOKENS", async () => {
    const h = harness({ status: 429, body: {} });
    const code = await codeOf(handleInfer({ messages: MSG }, h.deps));
    expect(code).toBe(OPENAI_CONNECTOR_ERROR_CODE.QUOTA_EXCEEDED);
    expect(code).not.toContain("OUT_OF_TOKENS");
  });
});

describe("validation", () => {
  test("allowlist must be a non-empty array of non-empty strings", () => {
    expect(() => validateModelAllowlist([])).toThrow(OpenAiConnectorExtensionError);
    expect(() => validateModelAllowlist(["", "x"])).toThrow(OpenAiConnectorExtensionError);
    expect(validateModelAllowlist([" gpt-4o-mini "])).toEqual(["gpt-4o-mini"]);
  });
  test("messages: roles and content type", () => {
    expect(() => validateMessages([])).toThrow(OpenAiConnectorExtensionError);
    expect(() => validateMessages([{ role: "tool", content: "x" }])).toThrow(OpenAiConnectorExtensionError);
    expect(() => validateMessages([{ role: "user", content: 5 }])).toThrow(OpenAiConnectorExtensionError);
    expect(() => validateMessages(["x"])).toThrow(OpenAiConnectorExtensionError);
  });
  test("embedding detection and allowlist membership", () => {
    expect(isEmbeddingModel("text-embedding-3-small")).toBe(true);
    expect(isEmbeddingModel("gpt-4o-mini")).toBe(false);
    expect(validateModelAgainstAllowlist("a", ["a", "b"])).toBe("a");
  });
});
