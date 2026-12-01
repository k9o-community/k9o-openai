import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createExtensionClient } from "@k9o/extension-runtime";
import { manifest, OPENAI_FUNCTION } from "../manifest.ts";
import { FUNCTION_NAME, ROUTES, registerOpenAiBackground, type DispatchClient } from "../src/background.ts";
import { OPENAI_CONNECTOR_ERROR_CODE } from "../src/errors.ts";

const specText = readFileSync(join(import.meta.dir, "..", "openapi.yaml"), "utf8");
const spec = Bun.YAML.parse(specText) as {
  servers: { url: string }[];
  paths: Record<string, Record<string, { operationId: string }>>;
  components: { schemas: { ErrorEnvelope: { properties: { code: { anyOf: { enum?: string[] }[] } } } } };
};

const OPERATIONS = ["get", "post", "put", "patch", "delete"];
const specRoutes = Object.entries(spec.paths).flatMap(([path, ops]) =>
  Object.keys(ops).filter((m) => OPERATIONS.includes(m)).map((m) => `${m.toUpperCase()} ${path.replace(/\{(\w+)\}/g, ":$1")}`),
);
const declared = manifest.external_endpoints.map((e) => `${e.method} ${e.path}`);

function registered() {
  return registerOpenAiBackground(
    createExtensionClient({
      context: { pluginToken: "b", baseUrl: "https://b.invalid", projectId: "b", projectSlug: "b", extensionSlug: "openai" },
    }),
    () => ({}) as DispatchClient,
  );
}

describe("manifest, spec and handlers agree", () => {
  test("every declared endpoint is in the spec, every spec route is declared, and the function serves exactly them", () => {
    expect([...declared].sort()).toEqual([...specRoutes].sort());
    expect(ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual([...declared].sort());
  });

  test("a handler is registered for every declared path, and for nothing else", () => {
    expect([...registered().bff.registeredPaths()].sort()).toEqual([...new Set(manifest.external_endpoints.map((e) => e.path))].sort());
  });

  test("every declared hook has a handler, and no other hook is registered", () => {
    const k9o = registered();
    const declaredHooks = Object.keys(manifest.hooks ?? {}).sort();
    expect(declaredHooks).toEqual(["purge"]);
    // a hook with no handler is a 5xx; a registered one reaches it
    for (const event of ["enable", "configure", "activate", "deactivate", "monitor", "data_export"] as const) {
      expect(declaredHooks).not.toContain(event);
    }
    expect(typeof k9o.hooks.dispatch).toBe("function");
    // hook paths and route paths are disjoint (the validator refuses an endpoint equal to a hook path)
    for (const e of manifest.external_endpoints) expect((manifest.hooks?.purge?.url ?? "").endsWith(e.path)).toBe(false);
  });

  test("the function the runtime API names is the one declared, a sandbox bun function with the source entry", () => {
    expect(manifest.surfaces.runtime_api?.function).toBe(OPENAI_FUNCTION);
    expect(OPENAI_FUNCTION).toBe(FUNCTION_NAME);
    expect(manifest.surfaces.background_logic?.functions).toEqual([
      expect.objectContaining({ name: OPENAI_FUNCTION, runtime: "bun", tier: "sandbox", entry_point: "src/background.ts" }),
    ]);
    expect(manifest.surfaces.background_logic).not.toHaveProperty("runtime_tier");
  });

  test("the spec server is a relative URL with no hardcoded domain", () => {
    expect(spec.servers[0]!.url.startsWith("/")).toBe(true);
    expect(specText).not.toMatch(/https?:\/\/api\.k9o\.io/);
    expect(specText).not.toMatch(/baseUrl/);
  });

  test("the error codes the spec lists are exactly the ones the code can return", () => {
    const listed = spec.components.schemas.ErrorEnvelope.properties.code.anyOf.find((a) => a.enum)!.enum!;
    expect([...listed].sort()).toEqual([...Object.values(OPENAI_CONNECTOR_ERROR_CODE)].sort());
  });

  test("grants: tables schema/write/read on _self (no tables create) and egress authenticated_send for exactly openai-api, nothing else", () => {
    expect(manifest.permissions).toEqual([
      { domain: "tables", action: "schema", qualifier: "_self" },
      { domain: "tables", action: "write", qualifier: "_self" },
      { domain: "tables", action: "read", qualifier: "_self" },
      { domain: "egress", action: "authenticated_send", qualifier: ["openai-api"] },
    ]);
    expect(manifest.requires).toEqual([
      { role: "openai-api", shape: "bearer", issuer: "openai", destination_hosts: ["api.openai.com"] },
    ]);
  });

  test("every route is operator-jwt; the spend route needs the editor role and no route admits a viewer", () => {
    for (const e of manifest.external_endpoints) expect(e.auth).toBe("operator-jwt");
    expect(manifest.external_endpoints.find((e) => e.path === "/infer")?.min_role).toBe("PROJECT_EDITOR");
    expect(manifest.external_endpoints.find((e) => e.path === "/usage")?.min_role).toBe("PROJECT_ADMIN");
    const ladder = ["PROJECT_VIEWER", "PROJECT_MEMBER", "PROJECT_EDITOR", "PROJECT_ADMIN"];
    const viewer = ladder.indexOf("PROJECT_VIEWER");
    // The one read route (/usage) is project-admin only, so no route admits a viewer.
    const reads: string[] = [];
    const admitted = manifest.external_endpoints.filter((e) => ladder.indexOf(e.min_role ?? "") <= viewer).map((e) => `${e.method} ${e.path}`);
    expect(admitted.sort()).toEqual(reads);
  });
});
