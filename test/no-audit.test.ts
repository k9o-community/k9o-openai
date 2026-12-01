import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { handleInfer, type HandlerDeps } from "../src/handlers.ts";
import type { AuthenticatedSender } from "../src/outbound.ts";

// The connector writes no audit events: the gateway serves no audit route, so a request must never depend on one.
// The platform records settings changes and enable events itself.

const SRC = join(import.meta.dir, "..", "src");
const walk = (d: string): string[] =>
  readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n.endsWith(".ts") ? [join(d, n)] : []));

describe("no audit events", () => {
  test("nothing under src mentions audit: no call, no dependency, no setting reader", () => {
    const files = walk(SRC);
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect([f, /audit/i.test(readFileSync(f, "utf8"))]).toEqual([f, false]);
  });

  test("the manifest source declares no audit setting (read as text, so this runs without the manifest package)", () => {
    const text = readFileSync(join(import.meta.dir, "..", "manifest.ts"), "utf8");
    expect(/audit/i.test(text)).toBe(false);
    expect(text.match(/key: "/g)?.length).toBe(1);
    expect(text).toContain('key: "models_allowlist"');
  });

  const sender: AuthenticatedSender = {
    async send() {
      return { status: 200, headers: {}, body: JSON.stringify({ model: "gpt-4o-mini", choices: [{ message: { role: "assistant", content: "Hello." }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) };
    },
  };
  const deps = (settings: Record<string, unknown>): HandlerDeps =>
    ({ tables: { async insert() {} }, sender, settings }) as unknown as HandlerDeps;

  test("a request succeeds with no audit setting and no audit client", async () => {
    const out = await handleInfer({ messages: [{ role: "user", content: "hi" }] }, deps({ default_model: "gpt-4o-mini", models_allowlist: ["gpt-4o-mini"] }));
    expect(out.status).toBe(200);
  });

  test("a stored or body field named audit_inference_enabled is ignored: the request still succeeds and writes nothing else", async () => {
    const out = await handleInfer(
      { messages: [{ role: "user", content: "hi" }], audit_inference_enabled: true },
      deps({ default_model: "gpt-4o-mini", models_allowlist: ["gpt-4o-mini"], audit_inference_enabled: true }),
    );
    expect(out.status).toBe(200);
    expect(JSON.stringify(out.body)).not.toContain("audit");
  });
});
