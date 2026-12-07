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
