// Illustrative: shows the shape of the call. Replace the placeholders for your project.
// Report the stored usage.

import { createClient } from "@k9o/core";

const k9o = createClient({
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const openai = k9o.extensions.get("openai");

try {
  const result = await openai.usage.get();
  console.log(result);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
}
