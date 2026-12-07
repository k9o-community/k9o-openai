# OpenAI Connector usage guide

For integrators and operators. Each task starts from a project and ends in a result you can check. Placeholders (`<gateway-url>`, `<project-slug>`, `<model-id>`, `<vault-secret-name>`) are listed in the [README](README.md#8-placeholders). Each snippet calls the connector through its handle, `k9o.extensions.get("openai")` on the `@k9o/core` client. The operation `infer` in `openapi.yaml` declares the handle method `models.infer`, called as `openai.models.infer(input)`. The input object holds the request body fields under `body`, and no other key; the result holds the fields of its `200` answer. A handle method sends one request to the extension's declared route, with the caller's credential, and the gateway admits operator sessions only.

Operators reach this extension only through the extension forwarder, signed in with a Console or CLI session. A personal access token is refused.

## Contents

1. [Connect your OpenAI key](#1-connect-your-openai-key)
2. [Send the first request](#2-send-the-first-request)
3. [Follow one request end to end](#3-follow-one-request-end-to-end)
4. [Check which model answered](#4-check-which-model-answered)
5. [Rotate the OpenAI key](#5-rotate-the-openai-key)
6. [Stop the connector and remove its data](#6-stop-the-connector-and-remove-its-data)

## 1. Connect your OpenAI key

**Goal:** Give the connector an OpenAI key without the extension ever holding it.

**Before you start**

- An OpenAI API key with access to `gpt-4o-mini`.
- Permission to create a Vault secret and to install an extension in the project.

**Steps**

1. Store the key as a Vault secret. Its name is your choice: `<vault-secret-name>`.
2. Install the OpenAI Connector from the catalogue.
3. Bind `<vault-secret-name>` to the role `openai-api` (shape `bearer`) that the connector requires. The platform sends the key as `Authorization: Bearer <key>` to `api.openai.com`. The connector code never receives it.

**Check**

- A request to `POST /infer` (task 2) answers 200. Without a binding the platform refuses the call and the caller gets a `K9O_*` code with the platform's own message.

**When it goes wrong**

- A `K9O_EXTENSION_PERMISSION_DENIED` answer: the role is not bound or the grant is missing. Read `message` and `context`.
- `502 OPENAI_CONNECTOR_API_KEY_INVALID`: OpenAI rejected the key. Store a valid key in the secret.

**Next:** [Send the first request](#2-send-the-first-request).

## 2. Send the first request

**Goal:** Send one chat request and read the answer and the token counts.

**Before you start**

- Task 1 is done.
- An operator token with the PROJECT_EDITOR role.

**Steps**

1. Call [`POST /infer`](api-reference.md#post-infer) with `Authorization: Bearer <operator-token>` and a JSON body. `messages` is required: a non-empty array of `{ role, content }`. `system` is optional and is placed first. `max_tokens` is optional (default 1024).

   `snippets/illustrative/send-an-inference-request.ts`

   Illustrative: shows the shape of the call. Replace the placeholders for your project.

   ```ts
   // Send one chat request through the OpenAI Connector and read the answer and the token counts.
   // Needs a caller with the PROJECT_EDITOR role.
   import { createClient } from "@k9o/core";

   const k9o = createClient({
     apiKey: process.env.K9O_API_KEY,
     orgSlug: "<org-slug>",
     projectSlug: "<project-slug>",
   });

   const openai = k9o.extensions.get("openai");

   try {
     const answer = await openai.models.infer({
       body: {
         system: "Answer in one word.",
         messages: [{ role: "user", content: "What is the capital of France?" }],
         max_tokens: 50,
       },
     });
     console.log(answer.content, answer.stop_reason, answer.model_provenance, answer.usage);
   } catch (error) {
     // OPENAI_CONNECTOR_MODEL_NOT_ALLOWED lists the accepted models in its context.
     // OPENAI_CONNECTOR_QUOTA_EXCEEDED and K9O_RATE_LIMITED mean slow down: the connector does not retry; wait, then send again.
     // Other connector codes and the platform's K9O_* codes: see the error table in api-reference.md.
     console.log(`Request refused: ${error instanceof Error ? error.message : error}`);
   }
   ```

   `snippets/illustrative/send-an-inference-request.sh`

   ```bash
   # Illustrative: shows the shape of the call. Replace the placeholders for your project.
   curl -X POST "<gateway-url>/@<project-slug>/extensions/openai/api/infer" \
     -H "Authorization: Bearer <operator-token>" \
     -H "Content-Type: application/json" \
     -d '{
       "system": "Answer in one word.",
       "messages": [
         {
           "role": "user",
           "content": "What is the capital of France?"
         }
       ],
       "max_tokens": 50
     }'
   ```

   Expected result: status 200 with `content`, `stop_reason`, `model_provenance` (`model`, `requested_model`, `provider`) and `usage` (`input_tokens`, `output_tokens`). The fields are in the [API reference](api-reference.md#post-infer).

**Check**

- `content` holds the text of the first choice, or `null` when the answer has no text.
- `usage` holds the token counts OpenAI reported (0 when OpenAI reported none).

**When it goes wrong**

- `400 OPENAI_CONNECTOR_INVALID_REQUEST`: `messages` must be a non-empty array of `{ role, content }` with `role` `system`, `user` or `assistant` and a string `content`. `context.field` names the failing field.
- `429 OPENAI_CONNECTOR_QUOTA_EXCEEDED`: OpenAI rate limit or quota. The connector does not retry; wait and send again.
- `502 OPENAI_CONNECTOR_UPSTREAM_ERROR`: OpenAI answered with an error status (`context.status`) or a body that was not JSON.

**Next:** [Follow one request end to end](#3-follow-one-request-end-to-end).

## 3. Follow one request end to end

**Goal:** Know what arrives, what is stored and what leaves for one request.

**Before you start:** Task 2 is done.

**Steps**

1. What arrives at the connector: the body of task 2 (`system`, `messages`, `max_tokens`). A `model` is optional.
2. What leaves for OpenAI: one `POST https://api.openai.com/v1/chat/completions` through the platform's authenticated send. The body holds `model` (`gpt-4o-mini`), `max_completion_tokens` (50) and `messages`, with the `system` text as the first message. No other field from your request is forwarded.
3. What is stored: one row in `openai_connector_usage` with `recorded_at`, `model`, `input_tokens` and `output_tokens`. No prompt and no answer is stored.
4. What returns: `content`, `stop_reason` (OpenAI's `finish_reason`), `model_provenance` and `usage`.

**Check**

- The row count in `openai_connector_usage` grows by one for each answered request, and by none for a refused one.

**When it goes wrong**

- 200 but no row: the usage insert failed. The answer is unaffected and the function log holds a line with `event: usage_metering_failed`.

**Next:** [Check which model answered](#4-check-which-model-answered).

## 4. Check which model answered

**Goal:** Send a request that names a model and read which model OpenAI used.

**Before you start:** Task 2 is done.

**Steps**

1. Name the model. The id must be in the install's `models_allowlist`; with none set, every request answers `403 OPENAI_CONNECTOR_NO_MODELS_ALLOWED`.

   `snippets/illustrative/request-a-model.ts`

   Illustrative: shows the shape of the call. Replace the placeholders for your project.

   ```ts
   // Name a model in the request and read which model answered.
   // Needs a caller with the PROJECT_EDITOR role.
   import { createClient } from "@k9o/core";

   const k9o = createClient({
     apiKey: process.env.K9O_API_KEY,
     orgSlug: "<org-slug>",
     projectSlug: "<project-slug>",
   });

   const openai = k9o.extensions.get("openai");

   try {
     const answer = await openai.models.infer({
       body: {
         model: "<model-id>",
         messages: [{ role: "user", content: "What is the capital of France?" }],
       },
     });
     // requested_model is the id you sent; model is the id OpenAI reports it used.
     console.log(answer.model_provenance.requested_model, "->", answer.model_provenance.model);
   } catch (error) {
     console.log(`Request refused: ${error instanceof Error ? error.message : error}`);
   }
   ```

   `snippets/illustrative/request-a-model.sh`

   ```bash
   # Illustrative: shows the shape of the call. Replace the placeholders for your project.
   curl -X POST "<gateway-url>/@<project-slug>/extensions/openai/api/infer" \
     -H "Authorization: Bearer <operator-token>" \
     -H "Content-Type: application/json" \
     -d '{
       "model": "<model-id>",
       "messages": [
         {
           "role": "user",
           "content": "What is the capital of France?"
         }
       ]
     }'
   ```

   With `<model-id>` set to an id in the allowlist, the answer is 200 and `model_provenance.model` is the id OpenAI reports. With any other id, the answer is `403 OPENAI_CONNECTOR_MODEL_NOT_ALLOWED` and `context.allowed` lists the allowlist.

**Check**

- `model_provenance.requested_model` is the id you sent. `model_provenance.model` is the id OpenAI reports, often a dated snapshot of the same model.

**When it goes wrong**

- `403 OPENAI_CONNECTOR_MODEL_NOT_ALLOWED`: the id is not in the allowlist. Nothing was sent to OpenAI. The allowlist is not a request field; the install settings decide it.
- `400 OPENAI_CONNECTOR_EMBEDDINGS_NOT_SUPPORTED`: the id contains `embedding`.

**Next:** [Rotate the OpenAI key](#5-rotate-the-openai-key).

## 5. Rotate the OpenAI key

**Goal:** Replace the OpenAI key with a new one.

**Before you start**

- A new OpenAI API key.
- Access to the Vault secret bound to role `openai-api`.

**Steps**

1. Create the new key in your OpenAI account.
2. Put the new key in the Vault secret bound to `openai-api` (or bind a new secret to the role).
3. Send the request from task 2.
4. Delete the old key in your OpenAI account.

**Check**

- The request from step 3 answers 200.

**When it goes wrong**

- `502 OPENAI_CONNECTOR_API_KEY_INVALID`: OpenAI rejected the key that the role resolves to. Check that the secret holds the new key.

The extension stores nothing about the key, so there is nothing to change in the extension.

**Next:** [Stop the connector and remove its data](#6-stop-the-connector-and-remove-its-data).

## 6. Stop the connector and remove its data

**Goal:** Remove the connector and the usage rows it wrote.

**Before you start:** Permission to uninstall extensions in the project.

**Steps**

1. Uninstall the OpenAI Connector. The platform calls the `purge` hook (`POST /hooks/purge`), which deletes every row in `openai_connector_usage`, and then drops the extension's schema.
2. Unbind or delete the Vault secret if you no longer need it.

**Check**

- `openai_connector_usage` no longer exists after teardown.

**When it goes wrong**

- If the `purge` hook fails, the platform retries it. The hook is safe to repeat: deleting rows that are already gone changes nothing.

## More operations

| Operation | Route | Platform SDK | curl |
|---|---|---|---|
| `models.usage` | `GET /usage` | [SDK](snippets/illustrative/models-usage.ts) | [curl](snippets/illustrative/models-usage.sh) |
