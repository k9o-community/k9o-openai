# OpenAI Connector API reference

For operators and integrators. Every route, hook, table, setting and error the extension exposes.

## Contents

1. [Routes and webhooks](#1-routes-and-webhooks)
   - [`POST /infer`](#post-infer)
   - [`GET /usage`](#get-usage)
   - [Hook `purge`](#hook-purge)
2. [Tables](#2-tables)
3. [Settings](#3-settings)
4. [Errors](#4-errors)

Common to the routes:

- URL: `<gateway-url>/@<project-slug>/extensions/openai/api/<route>`.
- Authentication: `Authorization: Bearer <operator-token>`. The extension declares the `operator-jwt` scheme.
- Body: JSON.
- Errors: `{ "code": string, "message": string, "context"?: object }`. Messages are constant text; values from the request travel in `context`.
- The function is one sandbox function named `bff`. It registers no webhook route.

## 1. Routes and webhooks

### `POST /infer`

Handle method: `models.infer`

Sends one chat request to OpenAI's chat completions API with the operator's bound key and returns the normalized answer.

| | |
|---|---|
| Called by | operator |
| Needs | PROJECT_EDITOR, in the project named in the URL; a credential bound to role `openai-api` |
| Idempotent | no |
| Limits | none set by the extension; no retry on a failed OpenAI call |

**Input**

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `messages` | array of object | yes | none | At least 1 entry. Each is `{ role, content }`. |
| `messages[].role` | string | yes | none | `system`, `user` or `assistant`. |
| `messages[].content` | string | yes | none | Forwarded unchanged. |
| `system` | string | no | none | When a non-empty string, sent as the first message with role `system`. |
| `model` | string | no | the first entry of the allowlist | Must be in the allowlist. A model id that contains `embedding` is refused. |
| `max_tokens` | integer | no | 1024 | Sent to OpenAI as `max_completion_tokens`. A value that is not a number is ignored. |

Other fields are ignored. The allowlist, and the default model are not request fields; see [Settings](#3-settings).

**Output (200)**

| Field | Type | Notes |
|---|---|---|
| `content` | string or null | Text of the first choice's message; `null` when there is none. |
| `stop_reason` | string or null | OpenAI's `finish_reason` for the first choice; `null` when there is none. |
| `model_provenance.model` | string | The model id OpenAI reports; the requested id when OpenAI reports none. |
| `model_provenance.requested_model` | string | The model the connector asked for. |
| `model_provenance.provider` | string | Always `openai`. |
| `usage.input_tokens` | integer | OpenAI's `prompt_tokens`; 0 when absent. |
| `usage.output_tokens` | integer | OpenAI's `completion_tokens`; 0 when absent. |

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| `OPENAI_CONNECTOR_INVALID_REQUEST` | 400 | `messages` is missing, not an array or empty, a `role` is not allowed, or a `content` is not a string. | Fix the field in `context.field`. |
| `OPENAI_CONNECTOR_EMBEDDINGS_NOT_SUPPORTED` | 400 | The model id contains `embedding`. | Use a chat model. |
| `OPENAI_CONNECTOR_NO_MODELS_ALLOWED` | 403 | The install has no allowlist set, or it is empty. | A project admin adds models in the install settings. |
| `OPENAI_CONNECTOR_MODEL_NOT_ALLOWED` | 403 | The model is not in the allowlist. | Use an allowed model; `context.allowed` lists them. |
| `OPENAI_CONNECTOR_SETTINGS_UNAVAILABLE` | 503 | The install settings could not be read, so nothing was routed. | Send again. |
| `OPENAI_CONNECTOR_UPSTREAM_TIMEOUT` | 504 | The call to OpenAI timed out. | Send again. |
| `OPENAI_CONNECTOR_API_KEY_INVALID` | 502 | OpenAI answered 401. | Replace the key behind role `openai-api`. |
| `OPENAI_CONNECTOR_QUOTA_EXCEEDED` | 429 | OpenAI answered 429. | Wait, then send again. |
| `OPENAI_CONNECTOR_UPSTREAM_ERROR` | 502 | OpenAI answered another non-2xx status, or a body that is not a JSON object. | Send again. |
| `K9O_*` | 400, 403, 429 or 502 | The platform refused the send. | See the error table. |

**Example**: `snippets/illustrative/send-an-inference-request.ts` (SDK), `snippets/illustrative/send-an-inference-request.sh` (curl), `snippets/illustrative/request-a-model.ts` (SDK), `snippets/illustrative/request-a-model.sh` (curl)

### `GET /usage`

Reports the usage the connector stored: the number of routed requests and the input and output token counts, in total and per model.

| | |
|---|---|
| Called by | operator |
| Needs | PROJECT_ADMIN, in the project named in the URL; the `tables` read grant on its own schema |
| Idempotent | yes (read-only) |
| Limits | reads at most 20,000 stored rows per call |

**Input (query)**

| Field | Type | Required | Notes |
|---|---|---|---|
| `since` | string | no | ISO 8601 time with an offset. Counts rows recorded at or after it. |
| `until` | string | no | ISO 8601 time with an offset. Counts rows recorded before it. |

**Output (200)**

| Field | Type | Notes |
|---|---|---|
| `window` | object | `since` and `until` as applied (UTC), each `null` when not given. |
| `totals` | object | `requests`, `input_tokens`, `output_tokens` over the stored rows. |
| `by_model` | array | The same three counts per `model`, sorted by model id. |
| `complete` | boolean | `false` when the read stopped at its row limit before the last stored row; the figures are then a lower bound. |

The figures are sums of stored rows and nothing else. A request whose usage write failed left no row and is not counted. Errors: `OPENAI_CONNECTOR_INVALID_REQUEST` (400, `context.field` is `since` or `until`), and the platform's `K9O_*` refusals.

### Hook `purge`

Deletes every row in `openai_connector_usage`. Declared as `POST /hooks/purge`.

| | |
|---|---|
| Called by | the platform, at teardown of the extension; not an operator or end-user call |
| Needs | the extension's `tables` write grant on its own schema |
| Idempotent | yes (deleting rows that are gone changes nothing) |
| Limits | one delete of all rows per delivery |

**Input:** none.

**Output**

| Field | Type | Notes |
|---|---|---|
| `ok` | boolean | `true`. |

**Errors:** a failure to delete propagates as a server error and the platform retries the hook.

## 2. Tables

### `openai_connector_usage`

Schema `k9o_<proj_id>_ext_openai_connector`. One row per answered request. No prompt and no answer is stored.

| Column | Type | Nullable | Default | Notes |
|---|---|---|---|---|
| `id` | bigint | no | generated | Primary key. |
| `recorded_at` | timestamp with time zone | no | `now()` | The extension writes the time of the request. |
| `model` | text | no | none | The model id the connector asked for. |
| `input_tokens` | bigint | no | 0 | |
| `output_tokens` | bigint | no | 0 | |

Indexes: primary key on `id`; `idx_openai_usage_recorded` on `recorded_at` descending; `idx_openai_usage_model` on `model`.

Access: the function inserts rows, `GET /usage` reads the model and token columns, and the `purge` hook deletes them. Retention: rows stay until `purge`. A failed insert does not fail the request; the function writes one error line to its log.

## 3. Settings

Install settings, set by a project admin and read by the function on every request with its own plugin token. A request body never supplies one: a body field with the same name is ignored.

| Setting | Type | Default | Range | Takes effect |
|---|---|---|---|---|
| `models_allowlist` | list of string | empty | at most 100 entries; each 1 to 128 characters of lowercase letters, digits, `.`, `_`, `:` and `-`, starting with a letter; none may contain `embedding` | Per request |

The first entry of `models_allowlist` is the default model, used when a request names none. There is no built-in allowlist: while the list is empty or unset, `POST /infer` answers `403 OPENAI_CONNECTOR_NO_MODELS_ALLOWED`. If the settings cannot be read, it answers `503 OPENAI_CONNECTOR_SETTINGS_UNAVAILABLE`. The connector does not write audit events; the platform records settings changes and enable events itself.

## 4. Errors

A retry can succeed for `OPENAI_CONNECTOR_QUOTA_EXCEEDED`, `OPENAI_CONNECTOR_UPSTREAM_ERROR`, `OPENAI_CONNECTOR_UPSTREAM_TIMEOUT`, `OPENAI_CONNECTOR_SETTINGS_UNAVAILABLE` and the platform's 429 and 502 codes after a wait. The others need a change first.

| Code | Status | Reasons (`context`) and meaning |
|---|---|---|
| `OPENAI_CONNECTOR_INVALID_REQUEST` | 400 | `context.field` is `messages`, `messages[].role` or `messages[].content`; `context.index` is the position of the failing message. Messages: `messages must be a non-empty array.`, `messages[].role must be "system", "user" or "assistant".`, `messages[].content must be a string.` |
| `OPENAI_CONNECTOR_EMBEDDINGS_NOT_SUPPORTED` | 400 | `context.field` is `model` (message `Embedding models are not served by this extension.`) or `models_allowlist` with `context.index` (message `models_allowlist may not contain an embedding model; embeddings are served through Context.`). |
| `OPENAI_CONNECTOR_INVALID_ALLOWLIST` | 400 | The configured allowlist is not a list, or has an entry that is not a non-empty string. `context.field` is `models_allowlist`; `context.index` names the entry. |
| `OPENAI_CONNECTOR_NO_MODELS_ALLOWED` | 403 | No allowlist is set, or it is empty. No `context`. |
| `OPENAI_CONNECTOR_MODEL_NOT_ALLOWED` | 403 | `context.model` is the requested id; `context.allowed` is the allowlist. |
| `OPENAI_CONNECTOR_QUOTA_EXCEEDED` | 429 | OpenAI answered 429. No `context`. |
| `OPENAI_CONNECTOR_API_KEY_INVALID` | 502 | OpenAI answered 401: it rejected the bound key. No `context`. |
| `OPENAI_CONNECTOR_UPSTREAM_ERROR` | 502 | `context.status` is OpenAI's status. Messages: `OpenAI returned an error response.` (non-2xx other than 401 and 429), `OpenAI returned a non-JSON response.`, `OpenAI returned no completion object.` |
| `OPENAI_CONNECTOR_SETTINGS_UNAVAILABLE` | 503 | The install settings could not be read. Nothing was routed. No `context`. |
| `OPENAI_CONNECTOR_UPSTREAM_TIMEOUT` | 504 | OpenAI answered 408 or 504, or the platform or network timed out. Constant message, no `context`, nothing from the upstream or the platform. |
| `OPENAI_CONNECTOR_CREDENTIAL_BROKER_UNAVAILABLE` | 503 | The handler was given no sender and made no request. The function always gives it one, so a caller does not meet this code. |

Platform refusals pass through with the platform's own `code`, `message` and `context`. The status is chosen by the code:

| Code | Status |
|---|---|
| `K9O_INVALID_FIELD_VALUE` | 400 |
| `K9O_EXTENSION_PERMISSION_DENIED` | 403 |
| `K9O_ACCESS_DENIED` | 403 |
| `K9O_RATE_LIMITED` | 429 |
| `K9O_UPSTREAM_UNAVAILABLE` | 502 |
| any other `K9O_*` code | 502 |

Anything else the function throws is a server error (500), never a success.
