# OpenAI Connector

The OpenAI Connector sends a chat request to OpenAI's chat completions API with the operator's own OpenAI API key and returns the answer in one normalized shape. It connects to OpenAI at `api.openai.com`. The extension holds no key: the platform attaches the key from the Vault to each request.

For evaluators and integrators. The [usage guide](usage-guide.md) walks through the tasks and the [API reference](api-reference.md) lists the route, the hook, the table, the settings and every error.

## Contents

1. [What it does and does not do](#1-what-it-does-and-does-not-do)
2. [Placeholders](#2-placeholders)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Before your first call](#5-before-your-first-call)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Troubleshooting](#8-troubleshooting)
9. [Where to go next](#9-where-to-go-next)

## 1. What it does and does not do

**It does**

- Serves `POST /infer`. The caller sends `messages`, and optionally `system`, `model` and `max_tokens`; the connector checks them, calls OpenAI and answers with `content`, `stop_reason`, `model_provenance` and `usage`.
- Refuses any model that is not in its allowlist before anything is sent to OpenAI.
- Refuses embedding models (any model id that contains `embedding`).
- Records one row per answered request in `openai_connector_usage`: time, model, input tokens and output tokens.
- Passes a refusal from the platform (no credential bound, grant missing, rate limit) to the caller with the platform's own `K9O_*` code.
- Deletes its usage rows when the platform calls the `purge` hook.
- Is the route for AI calls of extensions that declare `byo_llm_library_enabled`.

**It does not**

- Take the model allowlist from the request body. It reads it from the install settings on every request. With no allowlist set it allows no model.
- Hold, show or log the OpenAI API key.
- Stream. Each answer is one complete response.
- Serve embeddings. A request for an embedding model answers `400 OPENAI_CONNECTOR_EMBEDDINGS_NOT_SUPPORTED`.
- Forward options other than the model, the messages and `max_tokens` (sent as `max_completion_tokens`). It returns the text of the first choice only.
- Store prompts or answers. The usage table holds token counts.
- Retry a failed OpenAI call.
- Provide a Console page, a schedule or a webhook route.

## 2. Placeholders

| Placeholder | Meaning |
|---|---|
| `<gateway-url>` | The base URL of the project's gateway. |
| `<project-slug>` | The project's slug. |
| `<operator-token>` | An operator's token (a JWT). Read from `K9O_OPERATOR_TOKEN` in the snippets. It is the access token from a Console sign-in or from CLI device login. A personal access token is refused. |
| `<model-id>` | An OpenAI model id in the allowlist. |
| `<vault-secret-name>` | The name of the Vault secret that holds your OpenAI API key. |

## 3. Requirements

| Need | Detail |
|---|---|
| Caller | An operator token with the PROJECT_EDITOR role. `POST /infer` spends the bound key. `GET /usage` is read-only and needs PROJECT_ADMIN. |
| OpenAI account | An OpenAI API key with access to the model you request. |
| Credential role | `openai-api`, shape `bearer`. Bind a Vault secret that holds the key to this role at install. The platform sends `Authorization: Bearer <key>`. |
| Network | The platform sends to `api.openai.com` on behalf of the extension. Allow-list that host if your deployment restricts outbound traffic. |
| Grants | `tables` schema, write and read on its own schema; `egress` authenticated send on role `openai-api`. |

## 4. Install and configure

Install the OpenAI Connector in the project from the catalogue and bind the key to role `openai-api`. Then a project admin sets the install settings. Until the allowlist has an entry, no model is allowed.

| Setting | Type | Default | Range | Effect |
|---|---|---|---|---|
| `models_allowlist` | list of string | empty | at most 100 ids; each up to 128 characters, none containing `embedding` | Models the connector accepts. The first entry is the default model. |

The function reads these on every request with its own plugin token, never from the request body. A request with no allowlist set answers `403 OPENAI_CONNECTOR_NO_MODELS_ALLOWED`; if the settings cannot be read it answers `503 OPENAI_CONNECTOR_SETTINGS_UNAVAILABLE`.

To see your usage, a project admin calls `GET /usage`: request and token counts from the stored rows, in total and per model, optionally between `since` and `until`.

## 5. Before your first call

Have these in place before you call the route:

- The OpenAI Connector is installed and enabled in the project ([section 4](#4-install-and-configure)).
- A Vault secret holds your OpenAI API key and is bound to role `openai-api`. Without the binding the platform refuses the send.
- You hold an operator token with the PROJECT_EDITOR role.
- You have filled the placeholders from [section 2](#2-placeholders).

The connector makes no proposals and has no approval step, so it needs no second admin. It writes one table row per answered request into `openai_connector_usage`, which the platform creates when it installs the extension. No collection needs to exist beforehand.

The first route to call is [`POST /infer`](api-reference.md#post-infer). Its required field is `messages`, an array of at least one `{ role, content }` object, where `role` is `system`, `user` or `assistant` and `content` is a string. `system`, `model` and `max_tokens` are optional. The answer carries `content`, `stop_reason`, `model_provenance` and `usage`. The [usage guide](usage-guide.md#2-send-the-first-request) walks through the steps.

## 6. What it stores and where it sends data

| Where | What |
|---|---|
| Table `openai_connector_usage` (schema `k9o_<proj_id>_ext_openai_connector`) | One row per answered request: `recorded_at`, `model`, `input_tokens`, `output_tokens`. No prompt, no answer. |
| Function log | When a usage row cannot be written, one JSON line on standard error with `event: usage_metering_failed`, the model and the error name and message. It holds no request content. The request still answers 200. |

The usage rows stay until the `purge` hook deletes them. `GET /usage` sums them for a project admin.

What leaves the platform: one HTTPS request per call to `https://api.openai.com/v1/chat/completions`, sent through the platform's authenticated send. It carries the model, `max_completion_tokens` and the messages (the `system` text first, when given). OpenAI processes the content under the OpenAI account the key belongs to. The extension sends to no other host.

## 7. Limits

| Limit | Value |
|---|---|
| `max_tokens` default | 1024 (a value that is not a number is ignored) |
| Models per request | 1 |
| Choices returned | the first |
| Retries on a failed OpenAI call | 0 |
| Audit events | none written by the connector; the platform records settings changes and enable events itself |
| Request body size, rate, timeout | none set by the extension; the platform and OpenAI apply theirs |

## 8. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `403 OPENAI_CONNECTOR_MODEL_NOT_ALLOWED` | The model is not in the allowlist. `context.allowed` lists the allowlist. | Omit `model` or name an allowed model. |
| `400 OPENAI_CONNECTOR_EMBEDDINGS_NOT_SUPPORTED` | The model id contains `embedding`. | Use a chat model. |
| `400 OPENAI_CONNECTOR_INVALID_REQUEST` | `messages` is missing or empty, a `role` is not `system`, `user` or `assistant`, or a `content` is not a string. `context.field` and `context.index` say which. | Fix the message. |
| `502 OPENAI_CONNECTOR_API_KEY_INVALID` | OpenAI answered 401: it rejected the bound key. | Put a valid key in the Vault secret bound to `openai-api`. |
| `429 OPENAI_CONNECTOR_QUOTA_EXCEEDED` | OpenAI answered 429: rate limit or quota. | Wait and send again. Check the quota of the OpenAI account. |
| `502 OPENAI_CONNECTOR_UPSTREAM_ERROR` | OpenAI answered another non-2xx status, or a body that was not a JSON object. `context.status` is the status. | Send again; if it persists, check OpenAI's status. |
| A `K9O_*` code such as `K9O_EXTENSION_PERMISSION_DENIED` | The platform refused the send: for example no credential is bound to `openai-api`. | Read `message` and `context`; bind the credential or fix the grant. |
| 200 but no row in `openai_connector_usage` | The usage insert failed. | Read the function log for `usage_metering_failed`. |

Every code, status and reason is in the [API reference](api-reference.md#4-errors).

## 9. Where to go next

- [Usage guide](usage-guide.md): connect the key, send a request, follow a request end to end, check which model answered, rotate the key, remove the data.
- [API reference](api-reference.md): the route, the hook, the table, the settings and every error.
