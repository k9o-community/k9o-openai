-- openai: initial schema
-- Schema: k9o_<proj_id>_ext_openai_connector
--
-- Usage metering only: token counts and the model ID per routed request, for the operator's own
-- cost visibility. No prompt or completion text is stored (by design). BYOM is billed by OpenAI to
-- the customer; this table is not a platform meter.

CREATE TABLE IF NOT EXISTS openai_connector_usage (
  id             BIGSERIAL   NOT NULL PRIMARY KEY,
  recorded_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  model          TEXT        NOT NULL,
  input_tokens   BIGINT      NOT NULL DEFAULT 0,
  output_tokens  BIGINT      NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_openai_usage_recorded ON openai_connector_usage (recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_openai_usage_model ON openai_connector_usage (model);
