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
  assert.match(html, /开启本地追踪/);
  assert.match(html, /重选耳朵与肩膀/);
  assert.match(html, /本地光流追踪 · 画面不上传/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/);
});

test("uses grouped optical flow for manually selected ear and shoulder regions", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /结构张量/);
  assert.match(page, /const score = \(trace - Math\.sqrt/);
  assert.match(page, /calcOpticalFlowPyrLK/);
  assert.match(page, /earSamples/);
  assert.match(page, /shoulderSamples/);
  assert.match(page, /median\(/);
  assert.match(page, /croppedX/);
  assert.match(page, /trackingQuality/);
  assert.match(page, /tryRecoverTracking/);
  assert.match(page, /lostFrames > 16/);
  assert.match(page, /matchTemplate/);
  assert.match(page, /tryGlobalReacquire/);
  assert.match(page, /shoulderMatch\.score/);
  assert.doesNotMatch(page, /PoseLandmarker|tasks-vision/);
});
