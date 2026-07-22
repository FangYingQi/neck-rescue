/// <reference lib="webworker" />

import { pipeline, RawImage } from "@huggingface/transformers";

type TargetKind = "ear" | "shoulder" | "body";
type PackedImage = { data: Uint8ClampedArray; width: number; height: number };
type Incoming =
  | { type: "init" }
  | { type: "reset" }
  | { type: "reference"; target: TargetKind; referenceId: number; image: PackedImage }
  | { type: "verify"; requestId: number; target: TargetKind; images: PackedImage[] };

const MODEL_ID = "onnx-community/dinov2-small-ONNX";
const references = new Map<TargetKind, Float32Array[]>();
const queue: Incoming[] = [];
let extractor: any = null;
let initializing = false;
let processing = false;

function normalize(values: Float32Array) {
  let magnitude = 0;
  for (const value of values) magnitude += value * value;
  magnitude = Math.sqrt(magnitude) || 1;
  for (let index = 0; index < values.length; index++) values[index] /= magnitude;
  return values;
}

function cosine(a: Float32Array, b: Float32Array) {
  let score = 0;
  const length = Math.min(a.length, b.length);
  for (let index = 0; index < length; index++) score += a[index] * b[index];
  return score;
}

async function createExtractor() {
  if (extractor || initializing) return;
  initializing = true;
  self.postMessage({ type: "state", state: "loading", progress: 0 });
  const progress_callback = (event: { status?: string; progress?: number }) => {
    if (event.status === "progress" && Number.isFinite(event.progress)) {
      self.postMessage({ type: "state", state: "loading", progress: Math.round(event.progress!) });
    }
  };
  try {
    extractor = await pipeline("image-feature-extraction", MODEL_ID, { device: "webgpu", dtype: "q4", progress_callback });
    self.postMessage({ type: "state", state: "ready", backend: "WebGPU", progress: 100 });
  } catch (webGpuError) {
    try {
      extractor = await pipeline("image-feature-extraction", MODEL_ID, { device: "wasm", dtype: "q8", progress_callback });
      self.postMessage({ type: "state", state: "ready", backend: "WASM", progress: 100 });
    } catch (wasmError) {
      self.postMessage({ type: "state", state: "error", message: wasmError instanceof Error ? wasmError.message : String(wasmError) });
      queue.length = 0;
    }
  } finally {
    initializing = false;
  }
  void drainQueue();
}

async function embed(images: PackedImage[]) {
  const raw = images.map((image) => new RawImage(image.data, image.width, image.height, 4));
  const output = await extractor(raw, { pool: true });
  const rows = images.length;
  const stride = output.data.length / rows;
  const vectors: Float32Array[] = [];
  for (let row = 0; row < rows; row++) {
    vectors.push(normalize(new Float32Array(output.data.slice(row * stride, (row + 1) * stride))));
  }
  return vectors;
}

async function handle(message: Incoming) {
  if (message.type === "reset") {
    references.clear();
    self.postMessage({ type: "references-reset" });
    return;
  }
  if (message.type === "reference") {
    const [vector] = await embed([message.image]);
    const bank = references.get(message.target) ?? [];
    if (bank.length < 4) bank.push(vector);
    references.set(message.target, bank);
    self.postMessage({ type: "reference-ready", target: message.target, count: bank.length, referenceId: message.referenceId });
    return;
  }
  if (message.type === "verify") {
    const bank = references.get(message.target) ?? [];
    if (!bank.length) {
      self.postMessage({ type: "verify-result", requestId: message.requestId, target: message.target, score: 0, bestIndex: 0, referenceCount: 0 });
      return;
    }
    const vectors = await embed(message.images);
    let bestIndex = 0;
    let bestScore = -1;
    for (let index = 0; index < vectors.length; index++) {
      for (const reference of bank) {
        const score = cosine(vectors[index], reference);
        if (score > bestScore) { bestScore = score; bestIndex = index; }
      }
    }
    self.postMessage({ type: "verify-result", requestId: message.requestId, target: message.target, score: bestScore, bestIndex, referenceCount: bank.length });
  }
}

async function drainQueue() {
  if (processing || !extractor) return;
  processing = true;
  while (queue.length && extractor) {
    const message = queue.shift()!;
    try {
      await handle(message);
    } catch (error) {
      self.postMessage({ type: "inference-error", requestId: "requestId" in message ? message.requestId : null, message: error instanceof Error ? error.message : String(error) });
    }
  }
  processing = false;
}

self.onmessage = (event: MessageEvent<Incoming>) => {
  const message = event.data;
  if (message.type === "init") {
    void createExtractor();
    return;
  }
  queue.push(message);
  if (!extractor) void createExtractor();
  else void drainQueue();
};

export {};
