/**
 * k9o-openai: OpenAI Connector (chat completions).
 *
 * Routes inference calls from extensions that declare `byo_llm_library_enabled` to OpenAI's chat
 * completions API with the operator's own OpenAI API key. Free: the operator pays OpenAI
 * directly and Kilimanjaro adds no markup. Available on every tier. v2: non-streaming only.
 *
 * Credential custody: this package holds no vendor credential, at install,
 * at rest or at use. `requires` names a role and the in-boundary `bearer` shape; the platform
 * attaches `Authorization: Bearer {secret}` and binds the destination: issuer "openai",
 * destination host api.openai.com (exact match).
 *
 * Category: `ai-tool` (singular). The gateway enum does not carry it yet, so
 * the real gateway validator refuses this one field until the gateway enum carries it; everything else
 * in the manifest passes.
 *
 * FUNCTION: one sandbox function, `bff` (src/background.ts), serves the `/infer` route and the one hook,
 * `purge` (deletes the usage rows; the platform then drops the schema). No `enable` or `configure` hook:
 * operator settings are never read from the request body and nothing needs setting up. NO `webhookIngress`.
 * `models_allowlist` (its first entry is the default model) is an install setting (`install_config`), admin-set and read by
 * the function with its plugin token; there is no feature flag. The function also serves `GET /usage` (project admin, read-only).
 *
 * Listing copy states only what the extension does. The key-custody wording stays held
 * until it is confirmed; there is no sovereign, private, on-premise, "stays with you"
 * or no-training claim. The third-party-processor sentence needs sign-off before it is added.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

export const OPENAI_FUNCTION = "bff";

/** A model id: a lowercase letter first (the signer refuses an open-list pattern that accepts a bare hex string). */
export const MODEL_ID_PATTERN = "^[a-z][a-z0-9._:-]{0,127}$";

type ExternalEndpoint = {
  path: string;
  method: "GET" | "POST" | "DELETE";
  auth: "operator-jwt";
  min_role: "PROJECT_VIEWER" | "PROJECT_EDITOR" | "PROJECT_ADMIN";
  version_attribute: number;
  description: string;
};

/**
 * One `install_config[]` entry (the install-settings wire shape). Declared locally as the wire shape: the installed manifest type may not
 * carry the field yet. `enum`, `integer` and the other forms are not used here.
 */
type InstallConfigEntry =
  | {
      readonly key: string;
      readonly label: string;
      readonly description: string;
      readonly type: "list";
      readonly default: readonly string[];
      readonly max_items: number;
      readonly item_pattern: string;
      readonly item_max_length: number;
      readonly sink: "header_value";
    }
  | {
      readonly key: string;
      readonly label: string;
      readonly description: string;
      readonly type: "boolean";
      readonly default: boolean;
    };

// `attribution` is widened locally: the SDK's `function_category` union does not carry `ai-tool`
// until the SDK enum carries it. Drop this widening then.
type OpenAiConnectorManifest = Omit<Manifest, "feature_flags" | "install_config" | "attribution"> & {
  readonly install_config: readonly InstallConfigEntry[];
  readonly attribution: { readonly built_by: string; readonly function_category: "ai-tool" };
  readonly external_endpoints: readonly ExternalEndpoint[];
};

export const manifest: OpenAiConnectorManifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "openai",
  name: "OpenAI Connector",
  version: "0.3.3",

  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev",
  },

  description:
    "Route inference calls from extensions that opt into byo_llm_library_enabled to OpenAI's API with your own OpenAI API key. Model allowlist and per-request token counts included. Free: you pay OpenAI directly.",

  permissions: [
    // No documents, collections, attributes or webhooks grants; a webhook subscription needs a declared verification scheme and a handler first.
    { domain: "tables", action: "schema", qualifier: "_self" },
    // Each routed request inserts one usage row (tables.insert); `purge` deletes them (tables.delete).
    { domain: "tables", action: "write", qualifier: "_self" },
    // GET /usage reads the usage rows back (tables.query), summed in the function.
    { domain: "tables", action: "read", qualifier: "_self" },
    // The one outbound call: the platform signs it with the bound `openai-api` credential (k9o.credentials.send).
    { domain: "egress", action: "authenticated_send", qualifier: ["openai-api"] },
  ],

  requires: [{ role: "openai-api", shape: "bearer", issuer: "openai", destination_hosts: ["api.openai.com"] }],

  surfaces: {
    console: null,
    runtime_api: { spec: "./openapi.yaml", function: OPENAI_FUNCTION },
    background_logic: {
      functions: [
        {
          name: OPENAI_FUNCTION,
          runtime: "bun",
          tier: "sandbox",
          entry_point: "src/background.ts",
          description: "OpenAI connector host: the /infer and /usage routes and the purge hook.",
        },
      ],
    },
  },

  // /infer spends the operator's own OpenAI key (the platform attaches it), so it needs the editor role.
  // /usage only reads stored counts, and is limited to a project admin.
  external_endpoints: [
    {
      path: "/usage",
      method: "GET",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      version_attribute: 2,
      description: "Report the stored usage: request count and token totals, in total and per model. Read-only.",
    },
    {
      path: "/infer",
      method: "POST",
      auth: "operator-jwt",
      min_role: "PROJECT_EDITOR",
      version_attribute: 2,
      description: "Route one inference call to OpenAI chat completions with the operator's own key.",
    },
  ],

  hooks: {
    purge: { url: "POST /hooks/purge" },
  },

  schema: {
    tables: ["openai_connector_usage"],
    migrations: "./migrations/",
  },

  // The usage table holds the model name, the token counts and the time of each routed request. No prompt or completion text, no user, no address.
  personal_data: [{ table: "openai_connector_usage", no_personal_data: true }],

  // Settings are set by a project admin in the install settings and read by the function with its plugin token. A request body never
  // supplies one. The allowlist defaults to empty, so a fresh install allows no model until an admin names one.
  install_config: [
    {
      key: "models_allowlist",
      label: "Allowed models",
      description:
        "The OpenAI chat model ids this install may route to, one per entry (lowercase letters, digits, dots, colons, underscores and hyphens, up to 128 characters, starting with a letter). The first entry is the default model, used when a request names none. A request for any other model is refused. While the list is empty, no model is allowed.",
      type: "list",
      default: [],
      max_items: 100,
      item_pattern: MODEL_ID_PATTERN,
      item_max_length: 128,
      sink: "header_value",
    },
  ],

  attribution: {
    built_by: "Kilimanjaro",
    function_category: "ai-tool",
  },

  listing: {
    documentation_url: "https://github.com/k9o-community/k9o-openai/docs/",
    tagline: "Route extension AI calls to OpenAI with your key.",
    description: `Lets extensions that opt into \`byo_llm_library_enabled\` send their AI calls to OpenAI instead of the platform's models. The calls use your own OpenAI API key. The platform holds the key and attaches it to each request, so the extension never sees it.

Prompts and content sent this way are processed by OpenAI under your own OpenAI account and its terms. OpenAI bills you directly, and Kilimanjaro adds no markup.

You choose a list of allowed models, and the first is the default. Until you add one, no model is allowed. A request for any other model is refused before it reaches OpenAI. Each request's token count is recorded so you can see your usage.`,
    categories_secondary: ["ai-tool", "inference", "llm"],
    keywords: ["openai", "llm", "inference", "ai", "byo-llm", "byom"],
  },
};
