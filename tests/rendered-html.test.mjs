import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function render() {
  const workerUrl = new URL("../dist/server/index.js", import.meta.url);
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);

  return worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
    { ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) } },
    { waitUntil() {}, passThroughOnException() {} },
  );
}

test("server-renders the posture monitor", async () => {
  const response = await render();
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html\b/i);

  const html = await response.text();
  assert.match(html, /<title>正坐 · 头前伸坐姿监督<\/title>/);
  assert.match(html, /开启坐姿监督/);
  assert.match(html, /校正耳朵位置/);
  assert.match(html, /本地识别 · 画面不上传/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/);
});

test("uses a single-side, manually correctable head anchor", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /trackingSideRef/);
  assert.match(page, /earCorrectionRef/);
  assert.match(page, /handleEarClick/);
  assert.match(page, /croppedX/);
  assert.match(page, /setEarAdjusted\(true\)/);
  assert.doesNotMatch(page, /Math\.min\([^\n]*hip\.visibility/);
});
