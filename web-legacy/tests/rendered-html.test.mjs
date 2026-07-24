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
  assert.match(html, /<title>救救脖子 · 头前伸坐姿监督<\/title>/);
  assert.match(html, /救救脖子/);
  assert.match(html, /头部可选择耳朵、眼角、鼻尖或嘴角/);
  assert.match(html, /开启本地追踪/);
  assert.match(html, /重选三个参考点/);
  assert.match(html, /光流 \+ 本地视觉 Transformer · 画面不上传/);
  assert.match(html, /视觉监工待命/);
  assert.doesNotMatch(html, /codex-preview|Your site is taking shape/);
});

test("uses multi-reference absolute localization with optical-flow prediction", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.match(page, /结构张量/);
  assert.match(page, /const score = \(trace - Math\.sqrt/);
  assert.match(page, /calcOpticalFlowPyrLK/);
  assert.match(page, /type TrackInstance/);
  assert.match(page, /INSTANCE_CONFIGS/);
  assert.match(page, /small/);
  assert.match(page, /medium/);
  assert.match(page, /large/);
  assert.match(page, /forwardPts/);
  assert.match(page, /backPts/);
  assert.match(page, /forwardBackward/);
  assert.match(page, /consensusFor/);
  assert.match(page, /cluster\.length < 2/);
  assert.match(page, /verifyInstanceTemplate/);
  assert.match(page, /templateScore/);
  assert.match(page, /rebuildInstance/);
  assert.match(page, /selectedBodyRef/);
  assert.match(page, /bodyTemplate/);
  assert.match(page, /type ReferenceModel/);
  assert.match(page, /CALIBRATION_FRAMES = 144/);
  assert.match(page, /captureReferenceModel/);
  assert.match(page, /locateTargetFromReferences/);
  assert.match(page, /localizeFromReferences/);
  assert.match(page, /originOffset/);
  assert.match(page, /absoluteConfidence/);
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

test("keeps the desktop monitor in one compact viewport", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /@media \(min-width:901px\)/);
  assert.match(css, /height:100dvh/);
  assert.match(css, /body \{ overflow:hidden; \}/);
  assert.match(css, /height:min\(58vh,560px\)/);
  assert.match(css, /\.setup-guide,footer \{ display:none; \}/);
  assert.match(css, /max-height:700px/);
});

test("uses a low-frequency browser transformer to supervise optical flow", async () => {
  const page = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const worker = await readFile(new URL("../app/vision-worker.ts", import.meta.url), "utf8");
  assert.match(page, /requestVisionSupervision/);
  assert.match(page, /applyVisionSignal/);
  assert.match(page, /visionInFlightRef/);
  assert.match(page, /localizeFromReferences\(gray, tracker\)/);
  assert.match(page, /discrepancy > 38/);
  assert.match(worker, /dinov2-small-ONNX/);
  assert.match(worker, /device: "webgpu"/);
  assert.match(worker, /device: "wasm"/);
  assert.match(worker, /dtype: "q4"/);
  assert.match(worker, /cosine/);
  assert.match(worker, /references\.get/);
});
