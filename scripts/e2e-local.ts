// Local end-to-end (run after `bun run build:function`): a mock gateway, the BUILT function and real /invoke frames.
// The mock follows the SDK source (`credentials/<role>/send` answers {data:{status,headers,body(base64),bodyEncoding}}),
// not a real gateway. No OpenAI key exists anywhere in this run and no request leaves the machine.
const COMPLETION = {
  id: "chatcmpl-1",
  model: "gpt-4o-mini-2024-07-18",
  choices: [{ index: 0, message: { role: "assistant", content: "Hello." }, finish_reason: "stop" }],
  usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
};
const seen: string[] = [];
const sends: { role: string; body: Record<string, unknown>; auth: string | null }[] = [];
const usageRows: unknown[] = [];
let deletes = 0;

const gw = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    seen.push(`${req.method} ${u.pathname}`);
    const send = u.pathname.match(/^\/@proj\/extensions\/openai\/credentials\/([^/]+)\/send$/);
    if (req.method === "POST" && send) {
      const body = (await req.json()) as Record<string, unknown>;
      sends.push({ role: decodeURIComponent(send[1]!), body, auth: req.headers.get("authorization") });
      const payload = JSON.parse(String(body["body"])) as { model: string };
      if (payload.model === "gpt-refused") {
        // the platform refuses (grant missing or binding refused): a non-2xx KError payload
        return Response.json(
          { code: "K9O_EXTENSION_PERMISSION_DENIED", message: "No authenticated_send grant for this role.", context: { role: send[1] }, recommendation: null },
          { status: 403 },
        );
      }
      return Response.json({
        data: {
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify(COMPLETION)).toString("base64"),
          bodyEncoding: "base64",
        },
      });
    }
    if (req.method === "POST" && u.pathname === "/@proj/extensions/openai/tables/openai_connector_usage/insert") {
      usageRows.push(((await req.json()) as { values: unknown }).values);
      return Response.json({ data: { rows: [], rowCount: 1 } });
    }
    if (req.method === "POST" && u.pathname === "/@proj/extensions/openai/tables/openai_connector_usage/delete") {
      deletes++;
      return Response.json({ data: { rows: [], rowCount: usageRows.length } });
    }
    return Response.json({ code: "NOT_FOUND", message: "no route", context: {}, recommendation: null }, { status: 404 });
  },
});

const fn = Bun.spawn(["bun", "dist/function/background.js"], {
  env: { ...process.env, K9O_INVOKE_LISTEN: "127.0.0.1:18121" },
  stdout: "inherit",
  stderr: "inherit",
});
await Bun.sleep(600);

let n = 0;
const context = (kind: string, extra: Record<string, unknown> = {}) => ({
  kind,
  pluginToken: "tok",
  baseUrl: `http://127.0.0.1:${gw.port}`,
  projectId: "p1",
  projectSlug: "proj",
  extensionSlug: "openai",
  ...extra,
});
async function frame(payload: unknown, ctx: unknown) {
  const res = await fetch("http://127.0.0.1:18121/invoke", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ functionName: "bff", invocationId: "inv" + ++n, payload, context: ctx }),
  });
  return { http: res.status, body: (await res.json()) as any };
}
const infer = (body: unknown) =>
  frame({ path: "/infer", params: {}, method: "POST", query: {}, headers: {}, body }, context("bff"));

const MSG = [{ role: "user", content: "Hi" }];
const out: Record<string, unknown> = {};
let failed = 0;
function check(name: string, ok: boolean, got: unknown) {
  out[name] = got;
  if (!ok) {
    failed++;
    console.error("FAIL", name, JSON.stringify(got));
  }
}

const ok = await infer({ messages: MSG });
check("vendor call 200", ok.http === 200 && ok.body.status === 200 && ok.body.body.content === "Hello.", ok);
await Bun.sleep(50);
const s0 = sends[0];
check(
  "send went through credentials/openai-api/send to the pinned origin with no key of ours",
  sends.length === 1 && s0!.role === "openai-api" && s0!.body["url"] === "https://api.openai.com/v1/chat/completions" && !JSON.stringify(s0!.body).match(/authorization/i),
  { role: s0?.role, url: s0?.body["url"], gatewayAuth: s0?.auth },
);
check("usage row inserted (tokens only)", usageRows.length === 1 && JSON.stringify(usageRows[0]).indexOf("Hello") < 0, usageRows);

const refused = await infer({ messages: MSG, model: "gpt-refused", models_allowlist: ["gpt-refused"] });
check(
  "refused send reaches the caller with the platform's code",
  refused.http === 200 && refused.body.status === 403 && refused.body.body.code === "K9O_EXTENSION_PERMISSION_DENIED",
  refused,
);

const SECRET = "sk-never-echoed";
const bad = await infer({ messages: [{ role: SECRET, content: "x" }] });
check(
  "400 names the field, not the value",
  bad.body.status === 400 && bad.body.body.context.field === "messages[].role" && !JSON.stringify(bad).includes(SECRET),
  bad,
);

const sendsBeforePurge = sends.length;
const purge = await frame({ event: "purge", extensionId: "e", projectId: "p1" }, context("hook", { hookName: "purge" }));
check("purge hook deletes the usage rows", purge.http === 200 && deletes === 1, purge);
const noHook = await frame({ event: "enable", extensionId: "e", projectId: "p1" }, context("hook", { hookName: "enable" }));
check("an undeclared hook is a 5xx, never a silent success", noHook.http >= 500, noHook);
const unknown = await frame({ path: "/nope", params: {}, method: "GET", query: {}, headers: {}, body: null }, context("bff"));
check("unknown path 404", unknown.body.status === 404, unknown);
check("nothing was sent for the 400, the purge or the unknown path", sends.length === sendsBeforePurge, sends.length);

console.log(JSON.stringify({ out, gatewayCalls: seen }, null, 1));
fn.kill();
gw.stop();
if (failed > 0) {
  console.error(`${failed} check(s) failed`);
  process.exit(1);
}
console.log("e2e: all checks passed");
