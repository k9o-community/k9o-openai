import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const SPEC = readFileSync(join(import.meta.dir, "..", "openapi.yaml"), "utf8");
const NAME = /^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;
const FORBIDDEN = ["then", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "__proto__", "toJSON"];
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

type Op = { route: string; operationId: string | null; method: string | null };

// Minimal line-based reader: operations are the method keys two levels under `paths:`.
function readOperations(text: string): Op[] {
  const ops: Op[] = [];
  let inPaths = false;
  let route = "";
  let cur: Op | null = null;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) {
      inPaths = /^paths:\s*$/.test(line);
      cur = null;
      continue;
    }
    if (!inPaths) continue;
    const r = /^ {2}(\S.*?):\s*$/.exec(line);
    if (r) {
      route = r[1]!.replace(/^["']|["']$/g, "");
      cur = null;
      continue;
    }
    const m = /^ {4}([a-z]+):\s*$/.exec(line);
    if (m && METHODS.includes(m[1]!)) {
      cur = { route: `${m[1]!.toUpperCase()} ${route}`, operationId: null, method: null };
      ops.push(cur);
      continue;
    }
    const id = /^ {6}operationId:\s*(\S+)/.exec(line);
    if (id && cur) cur.operationId = id[1]!;
    const x = /^ {6}x-k9o-method:\s*["']?([^"'\s]+)["']?\s*$/.exec(line);
    if (x && cur) cur.method = x[1]!;
  }
  return ops;
}

describe("x-k9o-method", () => {
  const ops = readOperations(SPEC);

  test("the spec has operations", () => {
    expect(ops.length).toBeGreaterThan(0);
  });

  test("every operation declares an x-k9o-method of the form group.verb", () => {
    for (const op of ops) {
      expect(op.method, `${op.route} has no x-k9o-method`).not.toBeNull();
      expect(NAME.test(op.method!), `${op.route}: ${op.method}`).toBe(true);
    }
  });

  test("no group or verb is a reserved property name", () => {
    for (const op of ops) {
      for (const part of (op.method ?? "").split(".")) {
        expect(FORBIDDEN.includes(part), `${op.route}: ${part}`).toBe(false);
      }
    }
  });

  test("names are unique", () => {
    const names = ops.map((o) => o.method);
    expect(new Set(names).size).toBe(names.length);
  });
});
