import { describe, expect, test } from "bun:test";
import { readOperatorSettings, type SettingsSource } from "../src/settings.ts";
import { OPENAI_CONNECTOR_ERROR_CODE } from "../src/errors.ts";

const src = (fetchFn: typeof fetch): SettingsSource => ({
  baseUrl: "https://gw.invalid",
  projectSlug: "proj",
  extensionSlug: "openai",
  pluginToken: "tok",
  fetchFn,
});
const reply = (values: unknown, status = 200) => (async () => Response.json({ data: { values } }, { status })) as unknown as typeof fetch;

describe("readOperatorSettings", () => {
  test("reads the install's own config with the plugin token and takes the first allowlist entry as the default", async () => {
    let seen: { url: string; auth: string | null } | undefined;
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, auth: new Headers(init.headers).get("authorization") };
      return Response.json({ data: { values: { models_allowlist: ["gpt-4.1", "o3-mini"] } } });
    }) as unknown as typeof fetch;
    const s = await readOperatorSettings(src(fetchFn));
    expect(seen).toEqual({ url: "https://gw.invalid/@proj/extensions/openai/config", auth: "Bearer tok" });
    expect(s).toEqual({ default_model: "gpt-4.1", models_allowlist: ["gpt-4.1", "o3-mini"] });
  });

  test("an unset allowlist passes through as unset (the handler refuses it) and a stored audit_inference_enabled value is not read", async () => {
    const s = await readOperatorSettings(src(reply({ audit_inference_enabled: true })));
    expect(s.models_allowlist).toBeUndefined();
    expect(s.default_model).toBeUndefined();
    expect(Object.keys(s)).toEqual(["models_allowlist"]);
  });

  test("a refusal, a bad body or a network error is SETTINGS_UNAVAILABLE, with nothing echoed", async () => {
    const cases: typeof fetch[] = [
      reply({}, 403),
      (async () => new Response("not json")) as unknown as typeof fetch,
      reply("nope"),
      (async () => Response.json({})) as unknown as typeof fetch,
      (async () => { throw new Error("ECONNRESET-SECRET"); }) as unknown as typeof fetch,
    ];
    for (const c of cases) {
      const err = await readOperatorSettings(src(c)).then(() => null, (e) => e as { code: string; message: string });
      expect(err?.code).toBe(OPENAI_CONNECTOR_ERROR_CODE.SETTINGS_UNAVAILABLE);
      expect(err?.message).not.toContain("SECRET");
    }
  });
});
