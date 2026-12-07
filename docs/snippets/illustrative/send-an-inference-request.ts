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
