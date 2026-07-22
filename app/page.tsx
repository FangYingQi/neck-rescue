"use client";

import { MouseEvent, useCallback, useEffect, useRef, useState } from "react";

type MonitorState = "idle" | "loading" | "selecting" | "calibrating" | "good" | "warning" | "lost" | "error";
type SelectionStep = "ear" | "shoulder" | "body" | null;
type XY = { x: number; y: number };
type Cv = any;
type TargetKind = "ear" | "shoulder" | "body";
type ScaleName = "small" | "medium" | "large";
type TrackInstance = {
  id: string;
  target: TargetKind;
  scaleName: ScaleName;
  radius: number;
  template: any;
  points: any;
  anchor: XY;
  quality: number;
  templateScore: number;
  valid: boolean;
  lostFrames: number;
};
type Tracker = {
  prevGray: any;
  instances: TrackInstance[];
  ear: XY;
  shoulder: XY;
  body: XY;
  scale: number;
  frame: number;
  lostFrames: number;
  referenceMisses: number;
};
type RecoveryMemory = {
  earTemplate: any;
  shoulderTemplate: any;
  bodyTemplate: any;
  relative: XY;
  bodyRelative: XY;
};
type ReferencePatch = { template: any; originOffset: XY };
type ReferenceModel = {
  id: number;
  patches: Record<TargetKind, ReferencePatch>;
  postureScore: number;
};
type VisionState = "idle" | "loading" | "ready" | "error";
type VisionSignal = { target: TargetKind; point: XY; score: number; receivedAt: number };

const INSTANCE_CONFIGS: Record<TargetKind, Array<{ name: ScaleName; radius: number; maxCorners: number; template: [number, number] }>> = {
  ear: [
    { name: "small", radius: 30, maxCorners: 18, template: [32, 32] },
    { name: "medium", radius: 48, maxCorners: 28, template: [48, 48] },
    { name: "large", radius: 68, maxCorners: 36, template: [72, 64] },
  ],
  shoulder: [
    { name: "small", radius: 38, maxCorners: 20, template: [40, 32] },
    { name: "medium", radius: 62, maxCorners: 32, template: [64, 52] },
    { name: "large", radius: 88, maxCorners: 42, template: [88, 68] },
  ],
  body: [
    { name: "small", radius: 42, maxCorners: 22, template: [44, 36] },
    { name: "medium", radius: 66, maxCorners: 32, template: [68, 56] },
    { name: "large", radius: 92, maxCorners: 42, template: [92, 72] },
  ],
};

const CALIBRATION_FRAMES = 144;
const REFERENCE_INTERVAL = 18;

function formatTime(total: number) {
  return `${Math.floor(total / 60).toString().padStart(2, "0")}:${Math.floor(total % 60).toString().padStart(2, "0")}`;
}

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const visionCropCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const cvRef = useRef<Cv | null>(null);
  const trackerRef = useRef<Tracker | null>(null);
  const recoveryRef = useRef<RecoveryMemory | null>(null);
  const autoSearchingRef = useRef(false);
  const lastReacquireRef = useRef(0);
  const animationRef = useRef<number | null>(null);
  const lastFrameRef = useRef(0);
  const selectedEarRef = useRef<XY | null>(null);
  const selectedShoulderRef = useRef<XY | null>(null);
  const selectedBodyRef = useRef<XY | null>(null);
  const referenceModelsRef = useRef<ReferenceModel[]>([]);
  const visionWorkerRef = useRef<Worker | null>(null);
  const visionStateRef = useRef<VisionState>("idle");
  const visionInFlightRef = useRef(false);
  const visionRequestRef = useRef(0);
  const visionCandidatesRef = useRef(new Map<number, XY[]>());
  const visionSignalRef = useRef<VisionSignal | null>(null);
  const lastVisionRunRef = useRef(0);
  const visionTargetIndexRef = useRef(0);
  const needsInitRef = useRef(false);
  const baselineRef = useRef<number | null>(null);
  const calibrationRef = useRef<number[]>([]);
  const badSinceRef = useRef<number | null>(null);
  const lastAlertRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const goodFramesRef = useRef(0);
  const totalFramesRef = useRef(0);
  const stateRef = useRef<MonitorState>("idle");
  const selectionRef = useRef<SelectionStep>(null);
  const soundRef = useRef(true);
  const sensitivityRef = useRef(55);
  const delayRef = useRef(3);
  const forwardDirectionRef = useRef(1);

  const [state, setState] = useState<MonitorState>("idle");
  const [selectionStep, setSelectionStep] = useState<SelectionStep>(null);
  const [sound, setSound] = useState(true);
  const [sensitivity, setSensitivity] = useState(55);
  const [delay, setDelay] = useState(3);
  const [forwardDirection, setForwardDirection] = useState(1);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [goodPercent, setGoodPercent] = useState(100);
  const [offset, setOffset] = useState(0);
  const [trackingQuality, setTrackingQuality] = useState(0);
  const [calibrationProgress, setCalibrationProgress] = useState(0);
  const [error, setError] = useState("");
  const [cameraReady, setCameraReady] = useState(false);
  const [autoSearching, setAutoSearching] = useState(false);
  const [visionState, setVisionState] = useState<VisionState>("idle");
  const [visionBackend, setVisionBackend] = useState("");
  const [visionProgress, setVisionProgress] = useState(0);
  const [visionSimilarity, setVisionSimilarity] = useState(0);
  const [visionReferenceCount, setVisionReferenceCount] = useState(0);

  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => { selectionRef.current = selectionStep; }, [selectionStep]);
  useEffect(() => { soundRef.current = sound; }, [sound]);
  useEffect(() => { sensitivityRef.current = sensitivity; }, [sensitivity]);
  useEffect(() => { delayRef.current = delay; }, [delay]);
  useEffect(() => { forwardDirectionRef.current = forwardDirection; }, [forwardDirection]);

  const disposeTracker = () => {
    const tracker = trackerRef.current;
    if (tracker) {
      tracker.prevGray?.delete?.();
      tracker.instances.forEach((instance) => {
        instance.points?.delete?.();
        instance.template?.delete?.();
      });
    }
    trackerRef.current = null;
  };

  const disposeRecovery = () => {
    recoveryRef.current?.earTemplate?.delete?.();
    recoveryRef.current?.shoulderTemplate?.delete?.();
    recoveryRef.current?.bodyTemplate?.delete?.();
    recoveryRef.current = null;
    autoSearchingRef.current = false;
    setAutoSearching(false);
  };

  const disposeReferenceModels = () => {
    referenceModelsRef.current.forEach((model) => {
      Object.values(model.patches).forEach((patch) => patch.template?.delete?.());
    });
    referenceModelsRef.current = [];
  };

  const stopMonitor = useCallback(() => {
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
    disposeTracker();
    disposeRecovery();
    disposeReferenceModels();
    visionWorkerRef.current?.terminate();
    visionWorkerRef.current = null;
    visionStateRef.current = "idle";
    visionInFlightRef.current = false;
    visionCandidatesRef.current.clear();
    visionSignalRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    startedAtRef.current = null;
    baselineRef.current = null;
    selectedEarRef.current = null;
    selectedShoulderRef.current = null;
    selectedBodyRef.current = null;
    needsInitRef.current = false;
    setSelectionStep(null);
    setTrackingQuality(0);
    setCameraReady(false);
    setVisionState("idle");
    setVisionBackend("");
    setVisionProgress(0);
    setVisionSimilarity(0);
    setVisionReferenceCount(0);
    setState("idle");
  }, []);

  useEffect(() => () => stopMonitor(), [stopMonitor]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (startedAtRef.current) setSessionSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const beep = () => {
    if (!soundRef.current) return;
    const AudioContextClass = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.frequency.setValueAtTime(520, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(760, context.currentTime + .18);
    gain.gain.setValueAtTime(.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(.14, context.currentTime + .02);
    gain.gain.exponentialRampToValueAtTime(.0001, context.currentTime + .3);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(); oscillator.stop(context.currentTime + .32);
  };

  const loadOpenCv = async () => {
    if (cvRef.current) return cvRef.current;
    const module = await import("@techstark/opencv-js");
    let cv = module.default as Cv;
    if (cv && typeof cv.then === "function") cv = await cv;
    if (!cv?.Mat) {
      await new Promise<void>((resolve) => { cv.onRuntimeInitialized = () => resolve(); });
    }
    cvRef.current = cv;
    return cv;
  };

  const captureGray = (cv: Cv) => {
    const video = videoRef.current;
    if (!video?.videoWidth || !video.videoHeight) return null;
    const canvas = workCanvasRef.current ?? document.createElement("canvas");
    workCanvasRef.current = canvas;
    const width = Math.min(640, video.videoWidth);
    const height = Math.round(video.videoHeight * width / video.videoWidth);
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(video, 0, 0, width, height);
    const rgba = cv.matFromImageData(context.getImageData(0, 0, width, height));
    const gray = new cv.Mat();
    cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
    rgba.delete();
    return gray;
  };

  const cropVisionImage = (center: XY, size: number) => {
    const source = workCanvasRef.current;
    if (!source?.width || !source.height) return null;
    const canvas = visionCropCanvasRef.current ?? document.createElement("canvas");
    visionCropCanvasRef.current = canvas;
    canvas.width = size; canvas.height = size;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return null;
    context.fillStyle = "#777"; context.fillRect(0, 0, size, size);
    const x = Math.max(0, Math.min(source.width - size, Math.round(center.x - size / 2)));
    const y = Math.max(0, Math.min(source.height - size, Math.round(center.y - size / 2)));
    const width = Math.min(size, source.width - x); const height = Math.min(size, source.height - y);
    context.drawImage(source, x, y, width, height, 0, 0, width, height);
    const image = context.getImageData(0, 0, size, size);
    return { data: image.data, width: size, height: size };
  };

  const ensureVisionSupervisor = () => {
    if (visionWorkerRef.current || typeof Worker === "undefined") return visionWorkerRef.current;
    const worker = new Worker(new URL("./vision-worker.ts", import.meta.url), { type: "module" });
    visionWorkerRef.current = worker;
    visionStateRef.current = "loading";
    setVisionState("loading");
    worker.onmessage = (event: MessageEvent<any>) => {
      const message = event.data;
      if (message.type === "state") {
        visionStateRef.current = message.state;
        setVisionState(message.state);
        if (message.backend) setVisionBackend(message.backend);
        if (Number.isFinite(message.progress)) setVisionProgress(message.progress);
      } else if (message.type === "reference-ready") {
        setVisionReferenceCount(message.count);
      } else if (message.type === "verify-result") {
        const candidates = visionCandidatesRef.current.get(message.requestId);
        visionCandidatesRef.current.delete(message.requestId);
        visionInFlightRef.current = false;
        setVisionSimilarity(Math.max(0, Math.round(message.score * 100)));
        if (candidates?.[message.bestIndex] && message.referenceCount > 0) {
          visionSignalRef.current = { target: message.target, point: candidates[message.bestIndex], score: message.score, receivedAt: performance.now() };
        }
      } else if (message.type === "inference-error") {
        visionInFlightRef.current = false;
      }
    };
    worker.onerror = () => {
      visionStateRef.current = "error";
      visionInFlightRef.current = false;
      setVisionState("error");
    };
    worker.postMessage({ type: "init" });
    return worker;
  };

  const sendVisionReference = (target: TargetKind, referenceId: number, center: XY) => {
    const worker = ensureVisionSupervisor();
    const image = cropVisionImage(center, target === "ear" ? 144 : 168);
    if (!worker || !image) return;
    worker.postMessage({ type: "reference", target, referenceId, image }, [image.data.buffer]);
  };

  const findFeatures = (gray: any, anchor: XY, radius: number, maxCorners: number) => {
    const width = gray.cols; const height = gray.rows; const pixels = gray.data as Uint8Array;
    const candidates: { x: number; y: number; score: number }[] = [];
    const startX = Math.max(4, Math.floor(anchor.x - radius));
    const endX = Math.min(width - 5, Math.ceil(anchor.x + radius));
    const startY = Math.max(4, Math.floor(anchor.y - radius));
    const endY = Math.min(height - 5, Math.ceil(anchor.y + radius));
    // 当前 OpenCV 构建未导出 goodFeaturesToTrack，因此直接在灰度图上计算
    // 5×5 结构张量的最小特征值，并在点击区域内做非极大值筛选。
    for (let y = startY; y <= endY; y += 3) {
      for (let x = startX; x <= endX; x += 3) {
        if ((x - anchor.x) ** 2 + (y - anchor.y) ** 2 > radius ** 2) continue;
        let xx = 0; let yy = 0; let xy = 0;
        for (let wy = -2; wy <= 2; wy++) {
          for (let wx = -2; wx <= 2; wx++) {
            const index = (y + wy) * width + x + wx;
            const gx = pixels[index + 1] - pixels[index - 1];
            const gy = pixels[index + width] - pixels[index - width];
            xx += gx * gx; yy += gy * gy; xy += gx * gy;
          }
        }
        const trace = xx + yy;
        const score = (trace - Math.sqrt((xx - yy) ** 2 + 4 * xy * xy)) / 2;
        if (score > 80) candidates.push({ x, y, score });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const points: XY[] = [];
    for (const candidate of candidates) {
      if (points.every((point) => Math.hypot(point.x - candidate.x, point.y - candidate.y) >= 7)) points.push({ x: candidate.x, y: candidate.y });
      if (points.length >= maxCorners) break;
    }
    return points;
  };

  const buildPointMat = (cv: Cv, points: XY[]) => cv.matFromArray(points.length, 1, cv.CV_32FC2, points.flatMap((p) => [p.x, p.y]));

  const extractTemplate = (cv: Cv, gray: any, center: XY, width: number, height: number) => {
    const x = Math.max(0, Math.min(gray.cols - width, Math.round(center.x - width / 2)));
    const y = Math.max(0, Math.min(gray.rows - height, Math.round(center.y - height / 2)));
    return gray.roi(new cv.Rect(x, y, width, height)).clone();
  };

  const extractReferencePatch = (cv: Cv, gray: any, origin: XY, width: number, height: number): ReferencePatch => {
    const x = Math.max(0, Math.min(gray.cols - width, Math.round(origin.x - width / 2)));
    const y = Math.max(0, Math.min(gray.rows - height, Math.round(origin.y - height / 2)));
    const templateCenter = { x: x + width / 2, y: y + height / 2 };
    return {
      template: gray.roi(new cv.Rect(x, y, width, height)).clone(),
      originOffset: { x: origin.x - templateCenter.x, y: origin.y - templateCenter.y },
    };
  };

  const createInstance = (cv: Cv, gray: any, target: TargetKind, anchor: XY, config: (typeof INSTANCE_CONFIGS)[TargetKind][number]) => {
    const points = findFeatures(gray, anchor, config.radius, config.maxCorners);
    return {
      id: `${target}-${config.name}`,
      target,
      scaleName: config.name,
      radius: config.radius,
      template: extractTemplate(cv, gray, anchor, config.template[0], config.template[1]),
      points: buildPointMat(cv, points),
      anchor: { ...anchor },
      quality: points.length >= 4 ? 100 : 0,
      templateScore: 1,
      valid: points.length >= 4,
      lostFrames: 0,
    } satisfies TrackInstance;
  };

  const rebuildInstance = (gray: any, instance: TrackInstance, anchor: XY, expanded = false) => {
    const cv = cvRef.current;
    if (!cv) return false;
    const config = INSTANCE_CONFIGS[instance.target].find((item) => item.name === instance.scaleName)!;
    const points = findFeatures(gray, anchor, instance.radius * (expanded ? 1.25 : 1), config.maxCorners);
    instance.points.delete();
    instance.points = buildPointMat(cv, points);
    instance.anchor = { ...anchor };
    instance.valid = points.length >= 4;
    instance.quality = instance.valid ? Math.max(30, instance.quality) : 0;
    instance.lostFrames = instance.valid ? 0 : instance.lostFrames + 1;
    return instance.valid;
  };

  const consensusFor = (tracker: Tracker, target: TargetKind) => {
    const candidates = tracker.instances.filter((instance) => instance.target === target && instance.valid && instance.quality >= 15);
    if (candidates.length < 2) return null;
    const agreementRadius = Math.max(12, tracker.scale * .12);
    let cluster: TrackInstance[] = [];
    for (const candidate of candidates) {
      const nearby = candidates.filter((other) => Math.hypot(other.anchor.x - candidate.anchor.x, other.anchor.y - candidate.anchor.y) <= agreementRadius);
      if (nearby.length > cluster.length) cluster = nearby;
    }
    if (cluster.length < 2) return null;
    const point = { x: median(cluster.map((item) => item.anchor.x)), y: median(cluster.map((item) => item.anchor.y)) };
    return { point, cluster, agreement: cluster.length / 3 };
  };

  const initializeTracker = (gray: any, resetBaseline = true) => {
    const cv = cvRef.current;
    const ear = selectedEarRef.current;
    const shoulder = selectedShoulderRef.current;
    const body = selectedBodyRef.current;
    if (!cv || !ear || !shoulder || !body) return false;
    disposeTracker();
    const instances = [
      ...INSTANCE_CONFIGS.ear.map((config) => createInstance(cv, gray, "ear", ear, config)),
      ...INSTANCE_CONFIGS.shoulder.map((config) => createInstance(cv, gray, "shoulder", shoulder, config)),
      ...INSTANCE_CONFIGS.body.map((config) => createInstance(cv, gray, "body", body, config)),
    ];
    if (["ear", "shoulder", "body"].some((target) => instances.filter((item) => item.target === target && item.valid).length < 2)) {
      instances.forEach((instance) => { instance.points.delete(); instance.template.delete(); });
      return false;
    }
    trackerRef.current = {
      prevGray: gray.clone(), instances,
      ear: { ...ear }, shoulder: { ...shoulder }, body: { ...body },
      scale: Math.max(80, Math.hypot(ear.x - shoulder.x, ear.y - shoulder.y)),
      frame: 0, lostFrames: 0, referenceMisses: 0,
    };
    if (resetBaseline) {
      disposeRecovery();
      recoveryRef.current = {
        earTemplate: extractTemplate(cv, gray, ear, 48, 48),
        shoulderTemplate: extractTemplate(cv, gray, shoulder, 64, 52),
        bodyTemplate: extractTemplate(cv, gray, body, 68, 56),
        relative: { x: shoulder.x - ear.x, y: shoulder.y - ear.y },
        bodyRelative: { x: body.x - shoulder.x, y: body.y - shoulder.y },
      };
      disposeReferenceModels();
      baselineRef.current = null;
      calibrationRef.current = [];
      setCalibrationProgress(0);
    }
    autoSearchingRef.current = false;
    setAutoSearching(false);
    setTrackingQuality(100);
    setState(resetBaseline || baselineRef.current === null ? "calibrating" : "good");
    return true;
  };

  const matchTemplateInArea = (cv: Cv, gray: any, template: any, area: { x: number; y: number; width: number; height: number }) => {
    const x = Math.max(0, Math.min(gray.cols - template.cols, Math.round(area.x)));
    const y = Math.max(0, Math.min(gray.rows - template.rows, Math.round(area.y)));
    const width = Math.max(template.cols, Math.min(gray.cols - x, Math.round(area.width)));
    const height = Math.max(template.rows, Math.min(gray.rows - y, Math.round(area.height)));
    const search = gray.roi(new cv.Rect(x, y, width, height));
    const result = new cv.Mat();
    cv.matchTemplate(search, template, result, cv.TM_CCOEFF_NORMED);
    const match = cv.minMaxLoc(result);
    const point = { x: x + match.maxLoc.x + template.cols / 2, y: y + match.maxLoc.y + template.rows / 2 };
    search.delete(); result.delete();
    return { point, score: match.maxVal as number };
  };

  const tryGlobalReacquire = (gray: any) => {
    const cv = cvRef.current; const memory = recoveryRef.current;
    if (!cv || !memory || performance.now() - lastReacquireRef.current < 650) return false;
    lastReacquireRef.current = performance.now();
    const earMatch = matchTemplateInArea(cv, gray, memory.earTemplate, { x: 0, y: 0, width: gray.cols, height: Math.round(gray.rows * .88) });
    if (earMatch.score < .53) return false;
    const expectedShoulder = { x: earMatch.point.x + memory.relative.x, y: earMatch.point.y + memory.relative.y };
    const shoulderMatch = matchTemplateInArea(cv, gray, memory.shoulderTemplate, {
      x: expectedShoulder.x - 125, y: expectedShoulder.y - 95,
      width: 250 + memory.shoulderTemplate.cols, height: 190 + memory.shoulderTemplate.rows,
    });
    if (shoulderMatch.score < .48) return false;
    const expectedDistance = Math.hypot(memory.relative.x, memory.relative.y);
    const recoveredDistance = Math.hypot(shoulderMatch.point.x - earMatch.point.x, shoulderMatch.point.y - earMatch.point.y);
    if (recoveredDistance < expectedDistance * .55 || recoveredDistance > expectedDistance * 1.55) return false;
    const expectedBody = { x: shoulderMatch.point.x + memory.bodyRelative.x, y: shoulderMatch.point.y + memory.bodyRelative.y };
    const bodyMatch = matchTemplateInArea(cv, gray, memory.bodyTemplate, {
      x: expectedBody.x - 105, y: expectedBody.y - 85,
      width: 210 + memory.bodyTemplate.cols, height: 170 + memory.bodyTemplate.rows,
    });
    if (bodyMatch.score < .46) return false;
    const expectedBodyDistance = Math.hypot(memory.bodyRelative.x, memory.bodyRelative.y);
    const recoveredBodyDistance = Math.hypot(bodyMatch.point.x - shoulderMatch.point.x, bodyMatch.point.y - shoulderMatch.point.y);
    if (recoveredBodyDistance < expectedBodyDistance * .5 || recoveredBodyDistance > expectedBodyDistance * 1.65) return false;
    selectedEarRef.current = earMatch.point;
    selectedShoulderRef.current = shoulderMatch.point;
    selectedBodyRef.current = bodyMatch.point;
    const restored = initializeTracker(gray, false);
    if (restored) setTrackingQuality(Math.round(Math.min(earMatch.score, shoulderMatch.score) * 100));
    return restored;
  };

  const refreshInstances = (gray: any, tracker: Tracker, expanded = false) => {
    for (const target of ["ear", "shoulder", "body"] as TargetKind[]) {
      const anchor = target === "ear" ? tracker.ear : target === "shoulder" ? tracker.shoulder : tracker.body;
      const hasConsensus = consensusFor(tracker, target) !== null;
      for (const instance of tracker.instances.filter((item) => item.target === target)) {
        if (!hasConsensus || !instance.valid || instance.quality < 35 || instance.points.rows < 5) rebuildInstance(gray, instance, anchor, expanded);
      }
    }
    return consensusFor(tracker, "ear") !== null && consensusFor(tracker, "shoulder") !== null && consensusFor(tracker, "body") !== null;
  };

  const tryRecoverTracking = (gray: any, tracker: Tracker) => {
    tracker.lostFrames += 1;
    const recovered = refreshInstances(gray, tracker, true);
    tracker.prevGray.delete();
    tracker.prevGray = gray.clone();
    setTrackingQuality(recovered ? Math.max(8, 32 - tracker.lostFrames) : 0);
    setState("lost");
    drawTracking(tracker, "lost", recovered ? 20 : 0);
    if (recovered) tracker.lostFrames = Math.max(0, tracker.lostFrames - 2);
    if (tracker.lostFrames > 16) {
      disposeTracker();
      autoSearchingRef.current = true;
      setAutoSearching(true);
      setState("lost");
    }
  };

  const drawTracking = (tracker: Tracker, status: MonitorState, quality: number) => {
    const video = videoRef.current; const canvas = canvasRef.current;
    if (!video || !canvas || !video.videoWidth) return;
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) { canvas.width = video.videoWidth; canvas.height = video.videoHeight; }
    const context = canvas.getContext("2d"); if (!context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    const sx = canvas.width / (workCanvasRef.current?.width || canvas.width);
    const sy = canvas.height / (workCanvasRef.current?.height || canvas.height);
    const ear = { x: tracker.ear.x * sx, y: tracker.ear.y * sy };
    const shoulder = { x: tracker.shoulder.x * sx, y: tracker.shoulder.y * sy };
    const body = { x: tracker.body.x * sx, y: tracker.body.y * sy };
    const color = status === "warning" ? "#ff6b5f" : quality < 45 ? "#ffd369" : "#b8f36a";
    context.save();
    context.shadowBlur = 0;
    for (const instance of tracker.instances) {
      context.beginPath();
      context.arc(instance.anchor.x * sx, instance.anchor.y * sy, Math.max(3, canvas.width / 260), 0, Math.PI * 2);
      context.fillStyle = instance.valid ? "rgba(184,243,106,.72)" : "rgba(255,211,105,.42)";
      context.fill();
    }
    context.restore();
    context.strokeStyle = color; context.fillStyle = "#fff"; context.lineWidth = Math.max(4, canvas.width / 180); context.lineCap = "round";
    context.shadowColor = color; context.shadowBlur = 12;
    context.beginPath(); context.moveTo(ear.x, ear.y); context.lineTo(shoulder.x, shoulder.y); context.lineTo(body.x, body.y); context.stroke();
    [ear, shoulder, body].forEach((point, index) => {
      context.beginPath(); context.arc(point.x, point.y, Math.max(8, canvas.width / 95), 0, Math.PI * 2); context.fill();
      context.shadowBlur = 0; context.fillStyle = "#17251c"; context.font = `700 ${Math.max(11, canvas.width / 100)}px sans-serif`; context.textAlign = "center";
      context.fillText(index === 0 ? "头" : index === 1 ? "肩" : "身", point.x, point.y - 16); context.fillStyle = "#fff"; context.shadowBlur = 12;
    });
    context.shadowBlur = 0;
  };

  const postureScoreFor = (tracker: Tracker) => ((tracker.shoulder.x - tracker.ear.x) * forwardDirectionRef.current) / tracker.scale;

  const captureReferenceModel = (gray: any, tracker: Tracker) => {
    const cv = cvRef.current;
    if (!cv || referenceModelsRef.current.length >= 8) return;
    const model: ReferenceModel = {
      id: referenceModelsRef.current.length,
      patches: {
        ear: extractReferencePatch(cv, gray, tracker.ear, 48, 48),
        shoulder: extractReferencePatch(cv, gray, tracker.shoulder, 64, 52),
        body: extractReferencePatch(cv, gray, tracker.body, 68, 56),
      },
      postureScore: postureScoreFor(tracker),
    };
    referenceModelsRef.current.push(model);
    // Transformer 特征库不需要保存全部帧；三组有间隔的参考图可控制后台计算量。
    if (model.id % 3 === 0) {
      sendVisionReference("ear", model.id, tracker.ear);
      sendVisionReference("shoulder", model.id, tracker.shoulder);
      sendVisionReference("body", model.id, tracker.body);
    }
  };

  const locateTargetFromReferences = (gray: any, tracker: Tracker, target: TargetKind) => {
    const cv = cvRef.current;
    const models = referenceModelsRef.current;
    if (!cv || models.length < 2) return null;
    const predicted = target === "ear" ? tracker.ear : target === "shoulder" ? tracker.shoulder : tracker.body;
    const margin = target === "ear" ? 52 : target === "shoulder" ? 68 : 74;
    const minimumScore = target === "ear" ? .4 : .38;
    const candidates = models.map((model) => {
      const patch = model.patches[target];
      const match = matchTemplateInArea(cv, gray, patch.template, {
        x: predicted.x - patch.template.cols / 2 - margin,
        y: predicted.y - patch.template.rows / 2 - margin,
        width: patch.template.cols + margin * 2,
        height: patch.template.rows + margin * 2,
      });
      return {
        point: { x: match.point.x + patch.originOffset.x, y: match.point.y + patch.originOffset.y },
        score: match.score,
      };
    }).filter((candidate) => Number.isFinite(candidate.score) && candidate.score >= minimumScore);
    if (candidates.length < 2) return null;
    let cluster: typeof candidates = [];
    for (const candidate of candidates) {
      const nearby = candidates.filter((other) => Math.hypot(other.point.x - candidate.point.x, other.point.y - candidate.point.y) <= 16);
      if (nearby.length > cluster.length) cluster = nearby;
    }
    if (cluster.length < 2) return null;
    const strongest = [...cluster].sort((a, b) => b.score - a.score).slice(0, 4);
    return {
      point: { x: median(strongest.map((item) => item.point.x)), y: median(strongest.map((item) => item.point.y)) },
      confidence: median(strongest.map((item) => item.score)),
      votes: strongest.length,
    };
  };

  const localizeFromReferences = (gray: any, tracker: Tracker) => {
    const memory = recoveryRef.current;
    if (!memory) return null;
    const ear = locateTargetFromReferences(gray, tracker, "ear");
    const shoulder = locateTargetFromReferences(gray, tracker, "shoulder");
    const body = locateTargetFromReferences(gray, tracker, "body");
    if (!ear || !shoulder || !body) return null;
    const earShoulderExpected = Math.hypot(memory.relative.x, memory.relative.y);
    const earShoulderCurrent = Math.hypot(shoulder.point.x - ear.point.x, shoulder.point.y - ear.point.y);
    const shoulderBodyExpected = Math.hypot(memory.bodyRelative.x, memory.bodyRelative.y);
    const shoulderBodyCurrent = Math.hypot(body.point.x - shoulder.point.x, body.point.y - shoulder.point.y);
    if (earShoulderCurrent < earShoulderExpected * .55 || earShoulderCurrent > earShoulderExpected * 1.55) return null;
    if (shoulderBodyCurrent < shoulderBodyExpected * .5 || shoulderBodyCurrent > shoulderBodyExpected * 1.65) return null;
    const absolute = { ear: ear.point, shoulder: shoulder.point, body: body.point };
    for (const target of ["ear", "shoulder", "body"] as TargetKind[]) {
      const current = target === "ear" ? tracker.ear : target === "shoulder" ? tracker.shoulder : tracker.body;
      const correction = Math.hypot(absolute[target].x - current.x, absolute[target].y - current.y);
      const corrected = { x: current.x * .25 + absolute[target].x * .75, y: current.y * .25 + absolute[target].y * .75 };
      if (target === "ear") tracker.ear = corrected;
      else if (target === "shoulder") tracker.shoulder = corrected;
      else tracker.body = corrected;
      const targetInstances = tracker.instances.filter((instance) => instance.target === target);
      if (correction > 4) {
        targetInstances.forEach((instance) => rebuildInstance(gray, instance, corrected));
      } else {
        targetInstances.forEach((instance) => {
          instance.anchor.x += corrected.x - current.x;
          instance.anchor.y += corrected.y - current.y;
        });
      }
    }
    return Math.min(ear.confidence, shoulder.confidence, body.confidence);
  };

  const requestVisionSupervision = (tracker: Tracker, quality: number) => {
    if (visionStateRef.current !== "ready" || visionInFlightRef.current || stateRef.current === "calibrating") return;
    const now = performance.now();
    const interval = quality < 55 ? 800 : 1500;
    if (now - lastVisionRunRef.current < interval) return;
    const targets: TargetKind[] = ["ear", "shoulder", "body"];
    const target = targets[visionTargetIndexRef.current++ % targets.length];
    const anchor = target === "ear" ? tracker.ear : target === "shoulder" ? tracker.shoulder : tracker.body;
    const offsets = [{ x: 0, y: 0 }, { x: -22, y: 0 }, { x: 22, y: 0 }, { x: 0, y: -22 }, { x: 0, y: 22 }];
    const candidates = offsets.map((offset) => ({ x: anchor.x + offset.x, y: anchor.y + offset.y }));
    const images = candidates.map((point) => cropVisionImage(point, target === "ear" ? 144 : 168));
    if (images.some((image) => !image) || !visionWorkerRef.current) return;
    const requestId = ++visionRequestRef.current;
    visionCandidatesRef.current.set(requestId, candidates);
    visionInFlightRef.current = true;
    lastVisionRunRef.current = now;
    const packed = images as Array<{ data: Uint8ClampedArray; width: number; height: number }>;
    visionWorkerRef.current.postMessage({ type: "verify", requestId, target, images: packed }, packed.map((image) => image.data.buffer));
  };

  const applyVisionSignal = (gray: any, tracker: Tracker) => {
    const signal = visionSignalRef.current;
    visionSignalRef.current = null;
    if (!signal || performance.now() - signal.receivedAt > 3000 || signal.score < .58) return null;
    const current = signal.target === "ear" ? tracker.ear : signal.target === "shoulder" ? tracker.shoulder : tracker.body;
    const original = { ...current };
    const discrepancy = Math.hypot(signal.point.x - current.x, signal.point.y - current.y);
    if (discrepancy > 38 && signal.score < .86) return null;
    const modelWeight = discrepancy < 5 ? .25 : discrepancy < 16 ? .65 : 1;
    const proposed = { x: current.x * (1 - modelWeight) + signal.point.x * modelWeight, y: current.y * (1 - modelWeight) + signal.point.y * modelWeight };
    if (signal.target === "ear") tracker.ear = proposed;
    else if (signal.target === "shoulder") tracker.shoulder = proposed;
    else tracker.body = proposed;
    // Transformer 只给候选区域；原始模板与三点几何必须再次确认后才允许重建光流。
    const localized = localizeFromReferences(gray, tracker);
    if (localized === null) {
      if (signal.target === "ear") tracker.ear = original;
      else if (signal.target === "shoulder") tracker.shoulder = original;
      else tracker.body = original;
      return null;
    }
    return Math.min(1, Math.max(0, signal.score));
  };

  const updatePosture = (tracker: Tracker, quality: number, gray: any) => {
    // 画面是镜像显示：显示坐标向右，对应原始视频坐标向左。
    const score = postureScoreFor(tracker);
    if (stateRef.current === "calibrating") {
      calibrationRef.current.push(score);
      const sampleCount = calibrationRef.current.length;
      if (sampleCount === 1 || sampleCount % REFERENCE_INTERVAL === 0) captureReferenceModel(gray, tracker);
      setCalibrationProgress(Math.min(100, Math.round(sampleCount / CALIBRATION_FRAMES * 100)));
      if (sampleCount >= CALIBRATION_FRAMES) {
        baselineRef.current = median(referenceModelsRef.current.map((model) => model.postureScore));
        calibrationRef.current = [];
        badSinceRef.current = null;
        setState("good");
      }
      return "calibrating" as MonitorState;
    }
    if (baselineRef.current === null) return stateRef.current;
    const delta = score - baselineRef.current;
    setOffset(Math.round(delta * 100));
    const threshold = .14 - sensitivityRef.current * .00115;
    const bad = delta > threshold;
    totalFramesRef.current += 1;
    if (!bad) goodFramesRef.current += 1;
    if (totalFramesRef.current % 8 === 0) setGoodPercent(Math.round(goodFramesRef.current / totalFramesRef.current * 100));
    if (!bad) { badSinceRef.current = null; setState("good"); return "good"; }
    badSinceRef.current ??= performance.now();
    const overdue = performance.now() - badSinceRef.current > delayRef.current * 1000;
    if (overdue && performance.now() - lastAlertRef.current > 8000) { beep(); lastAlertRef.current = performance.now(); }
    setState(overdue ? "warning" : "good");
    return overdue ? "warning" : "good";
  };

  const verifyInstanceTemplate = (gray: any, instance: TrackInstance) => {
    const cv = cvRef.current;
    if (!cv) return;
    const margin = Math.max(20, Math.round(instance.radius * .65));
    const match = matchTemplateInArea(cv, gray, instance.template, {
      x: instance.anchor.x - instance.template.cols / 2 - margin,
      y: instance.anchor.y - instance.template.rows / 2 - margin,
      width: instance.template.cols + margin * 2,
      height: instance.template.rows + margin * 2,
    });
    instance.templateScore = Number.isFinite(match.score) ? match.score : 0;
    const discrepancy = Math.hypot(match.point.x - instance.anchor.x, match.point.y - instance.anchor.y);
    const minimumScore = instance.scaleName === "large" ? .44 : instance.scaleName === "medium" ? .42 : .39;
    if (instance.templateScore >= minimumScore && discrepancy <= Math.max(16, instance.radius * .42)) {
      const corrected = { x: instance.anchor.x * .72 + match.point.x * .28, y: instance.anchor.y * .72 + match.point.y * .28 };
      instance.anchor = corrected;
      instance.lostFrames = 0;
      rebuildInstance(gray, instance, corrected);
    } else {
      instance.lostFrames += 1;
      instance.quality *= .55;
      if (instance.lostFrames >= 2) instance.valid = false;
    }
  };

  const trackInstances = (cv: Cv, prevGray: any, gray: any, instances: TrackInstance[]) => {
    const active = instances.filter((instance) => instance.valid && instance.points.rows >= 3);
    const inputPoints: XY[] = [];
    const owners: TrackInstance[] = [];
    for (const instance of active) {
      for (let index = 0; index < instance.points.rows; index++) {
        inputPoints.push({ x: instance.points.data32F[index * 2], y: instance.points.data32F[index * 2 + 1] });
        owners.push(instance);
      }
    }
    if (!inputPoints.length) return;
    const allPoints = buildPointMat(cv, inputPoints);
    const forwardPts = new cv.Mat(); const forwardStatus = new cv.Mat(); const forwardErrors = new cv.Mat();
    const backPts = new cv.Mat(); const backStatus = new cv.Mat(); const backErrors = new cv.Mat();
    const criteria = new cv.TermCriteria(cv.TermCriteria_COUNT + cv.TermCriteria_EPS, 30, .01);
    cv.calcOpticalFlowPyrLK(prevGray, gray, allPoints, forwardPts, forwardStatus, forwardErrors, new cv.Size(41, 41), 4, criteria);
    cv.calcOpticalFlowPyrLK(gray, prevGray, forwardPts, backPts, backStatus, backErrors, new cv.Size(41, 41), 4, criteria);
    const grouped = new Map<TrackInstance, Array<{ prev: XY; next: XY; error: number; forwardBackward: number }>>();
    active.forEach((instance) => grouped.set(instance, []));
    for (let i = 0; i < forwardStatus.rows; i++) {
      const prev = inputPoints[i];
      const next = { x: forwardPts.data32F[i * 2], y: forwardPts.data32F[i * 2 + 1] };
      const back = { x: backPts.data32F[i * 2], y: backPts.data32F[i * 2 + 1] };
      const error = forwardErrors.data32F[i] ?? 999;
      const forwardBackward = Math.hypot(back.x - prev.x, back.y - prev.y);
      if (forwardStatus.data[i] === 1 && backStatus.data[i] === 1 && Number.isFinite(next.x) && Number.isFinite(next.y) && error < 70 && forwardBackward < 2.8 && Math.hypot(next.x - prev.x, next.y - prev.y) < 65) {
        grouped.get(owners[i])!.push({ prev, next, error, forwardBackward });
      }
    }
    allPoints.delete(); forwardPts.delete(); forwardStatus.delete(); forwardErrors.delete(); backPts.delete(); backStatus.delete(); backErrors.delete();
    for (const instance of active) {
      const samples = grouped.get(instance)!;
      const mdx = median(samples.map((sample) => sample.next.x - sample.prev.x));
      const mdy = median(samples.map((sample) => sample.next.y - sample.prev.y));
      const accepted = samples.filter((sample) => Math.hypot((sample.next.x - sample.prev.x) - mdx, (sample.next.y - sample.prev.y) - mdy) < 7.5);
      if (accepted.length < 3) {
        instance.valid = false;
        instance.quality = 0;
        instance.lostFrames += 1;
        continue;
      }
      instance.anchor.x += median(accepted.map((sample) => sample.next.x - sample.prev.x));
      instance.anchor.y += median(accepted.map((sample) => sample.next.y - sample.prev.y));
      const avgError = accepted.reduce((sum, sample) => sum + sample.error + sample.forwardBackward * 8, 0) / accepted.length;
      instance.quality = Math.max(0, Math.min(100, Math.round(Math.min(1, accepted.length / 8) * (1 - Math.min(avgError, 70) / 90) * 100)));
      instance.lostFrames = 0;
      instance.points.delete();
      instance.points = buildPointMat(cv, accepted.map((sample) => sample.next));
    }
  };

  const trackFrame = (gray: any) => {
    const cv = cvRef.current; const tracker = trackerRef.current;
    if (!cv || !tracker) return;
    trackInstances(cv, tracker.prevGray, gray, tracker.instances);
    tracker.frame += 1;

    let earConsensus = consensusFor(tracker, "ear");
    let shoulderConsensus = consensusFor(tracker, "shoulder");
    let bodyConsensus = consensusFor(tracker, "body");
    if (!earConsensus || !shoulderConsensus || !bodyConsensus) {
      tryRecoverTracking(gray, tracker);
      return;
    }
    tracker.ear = earConsensus.point;
    tracker.shoulder = shoulderConsensus.point;
    tracker.body = bodyConsensus.point;

    // 光流只给出短时预测；Transformer 选择候选区域，原始模板负责像素级重锚定。
    const supervised = applyVisionSignal(gray, tracker);
    let absoluteConfidence = supervised ?? (referenceModelsRef.current.length >= 2 ? .35 : .5);
    const localizationInterval = visionStateRef.current === "ready" ? 24 : 6;
    if (supervised === null && tracker.frame % localizationInterval === 0 && referenceModelsRef.current.length >= 2) {
      const localized = localizeFromReferences(gray, tracker);
      if (localized !== null) {
        absoluteConfidence = localized;
        tracker.referenceMisses = 0;
      } else {
        absoluteConfidence = .1;
        tracker.referenceMisses += 1;
      }
      if (tracker.referenceMisses > 18) {
        disposeTracker();
        autoSearchingRef.current = true;
        setAutoSearching(true);
        setState("lost");
        return;
      }
    }

    // 每隔数帧使用最初保存且从不更新的模板核验位置，阻止缓慢累积漂移。
    if (tracker.frame % 10 === 0 && referenceModelsRef.current.length < 2) {
      tracker.instances.forEach((instance) => {
        if (instance.valid) verifyInstanceTemplate(gray, instance);
      });
      earConsensus = consensusFor(tracker, "ear");
      shoulderConsensus = consensusFor(tracker, "shoulder");
      bodyConsensus = consensusFor(tracker, "body");
      if (!earConsensus || !shoulderConsensus || !bodyConsensus) {
        tryRecoverTracking(gray, tracker);
        return;
      }
      tracker.ear = earConsensus.point;
      tracker.shoulder = shoulderConsensus.point;
      tracker.body = bodyConsensus.point;
    }

    // 只重建偏离多数共识的实例，其余实例继续工作。
    for (const instance of tracker.instances) {
      const consensus = instance.target === "ear" ? tracker.ear : instance.target === "shoulder" ? tracker.shoulder : tracker.body;
      if (!instance.valid || Math.hypot(instance.anchor.x - consensus.x, instance.anchor.y - consensus.y) > Math.max(14, tracker.scale * .14)) {
        rebuildInstance(gray, instance, consensus, true);
      }
    }

    const active = tracker.instances.filter((instance) => instance.valid);
    const averageQuality = active.reduce((sum, instance) => sum + instance.quality, 0) / Math.max(1, active.length);
    const agreementQuality = Math.min(earConsensus.agreement, shoulderConsensus.agreement, bodyConsensus.agreement);
    const templateQuality = median(active.map((instance) => Math.max(0, Math.min(1, instance.templateScore)))) || .5;
    const quality = Math.max(0, Math.min(100, Math.round(averageQuality * (.5 + agreementQuality * .28 + templateQuality * .12 + absoluteConfidence * .1))));
    setTrackingQuality(quality);
    requestVisionSupervision(tracker, quality);
    if (quality < 35) {
      tryRecoverTracking(gray, tracker);
      return;
    }
    tracker.lostFrames = 0;
    tracker.prevGray.delete(); tracker.prevGray = gray.clone();
    const nextState = updatePosture(tracker, quality, gray);
    drawTracking(tracker, nextState, quality);
  };

  const runFrame = useCallback(() => {
    const video = videoRef.current; const cv = cvRef.current;
    if (!video || !cv || video.readyState < 2) { animationRef.current = requestAnimationFrame(runFrame); return; }
    if (performance.now() - lastFrameRef.current >= 55) {
      lastFrameRef.current = performance.now();
      const gray = captureGray(cv);
      if (gray) {
        if (needsInitRef.current) {
          needsInitRef.current = false;
          if (!initializeTracker(gray)) { setError("选择区域纹理不足，请点在耳朵、眼角、鼻尖、嘴角、衣服肩线或领口等纹理清晰的位置。"); setState("lost"); }
        } else if (trackerRef.current && !selectionRef.current) {
          trackFrame(gray);
        } else if (autoSearchingRef.current && !selectionRef.current) {
          tryGlobalReacquire(gray);
        }
        gray.delete();
      }
    }
    animationRef.current = requestAnimationFrame(runFrame);
  }, []);

  const beginSelection = () => {
    disposeTracker();
    disposeRecovery();
    selectedEarRef.current = null; selectedShoulderRef.current = null; selectedBodyRef.current = null;
    disposeReferenceModels();
    visionWorkerRef.current?.postMessage({ type: "reset" });
    setVisionReferenceCount(0); setVisionSimilarity(0);
    baselineRef.current = null; calibrationRef.current = []; needsInitRef.current = false;
    setCalibrationProgress(0); setTrackingQuality(0); setOffset(0); setError("");
    setSelectionStep("ear"); setState("selecting");
  };

  const calibrate = () => {
    if (!trackerRef.current) return;
    disposeReferenceModels();
    visionWorkerRef.current?.postMessage({ type: "reset" });
    setVisionReferenceCount(0); setVisionSimilarity(0);
    baselineRef.current = null; calibrationRef.current = []; badSinceRef.current = null;
    setCalibrationProgress(0); setOffset(0); setState("calibrating");
  };

  const clickToWorkPoint = (event: MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current; const work = workCanvasRef.current;
    if (!canvas || !work) return null;
    const rect = canvas.getBoundingClientRect();
    const coverScale = Math.max(rect.width / canvas.width, rect.height / canvas.height);
    const croppedX = (canvas.width * coverScale - rect.width) / 2;
    const croppedY = (canvas.height * coverScale - rect.height) / 2;
    const rawX = 1 - ((event.clientX - rect.left + croppedX) / coverScale) / canvas.width;
    const rawY = ((event.clientY - rect.top + croppedY) / coverScale) / canvas.height;
    return { x: Math.max(0, Math.min(work.width - 1, rawX * work.width)), y: Math.max(0, Math.min(work.height - 1, rawY * work.height)) };
  };

  const handleCanvasClick = (event: MouseEvent<HTMLCanvasElement>) => {
    const point = clickToWorkPoint(event); if (!point) return;
    if (selectionRef.current === "ear") { selectedEarRef.current = point; setSelectionStep("shoulder"); return; }
    if (selectionRef.current === "shoulder") {
      selectedShoulderRef.current = point; setSelectionStep("body"); return;
    }
    if (selectionRef.current === "body") {
      selectedBodyRef.current = point; setSelectionStep(null); needsInitRef.current = true;
    }
  };

  const startMonitor = async () => {
    setError(""); setState("loading");
    try {
      const [cv, stream] = await Promise.all([
        loadOpenCv(),
        navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" }, audio: false }),
      ]);
      cvRef.current = cv; streamRef.current = stream;
      const video = videoRef.current; if (!video) throw new Error("视频组件未就绪");
      video.srcObject = stream; await video.play(); setCameraReady(true);
      startedAtRef.current = Date.now(); goodFramesRef.current = 0; totalFramesRef.current = 0;
      setSessionSeconds(0); setGoodPercent(100);
      const overlay = canvasRef.current;
      if (overlay) { overlay.width = video.videoWidth; overlay.height = video.videoHeight; }
      captureGray(cv)?.delete();
      ensureVisionSupervisor();
      beginSelection();
      animationRef.current = requestAnimationFrame(runFrame);
    } catch (cause) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      const message = cause instanceof Error && cause.name === "NotAllowedError" ? "摄像头权限被拒绝，请允许后重试。" : "无法启动本地光流追踪，请确认摄像头可用后重试。";
      setError(message); setState("error");
    }
  };

  const statusText = state === "warning" ? "头部前伸了" : state === "selecting" ? selectionStep === "ear" ? "请选择头部参考点" : selectionStep === "shoulder" ? "请选择肩膀" : "请选择身体参考点" : state === "calibrating" ? "正在建立多参考模型" : state === "lost" ? autoSearching ? "正在自动找回" : "正在恢复追踪" : state === "loading" ? "正在加载光流引擎" : state === "good" ? "坐姿很棒" : "等待开始";
  const statusHint = state === "warning" ? "轻收下巴，让头部参考点回到基准位置" : state === "selecting" ? "按提示依次点击头部、肩膀和上胸/领口" : state === "calibrating" ? "保持自然好坐姿约 8 秒，可以有轻微自然活动" : state === "lost" ? autoSearching ? "正在匹配保存的头部、肩膀和身体模板，无需操作" : "正在当前位置自动补点，请稍候" : state === "good" ? "光流预测与原点定位一致" : "画面与计算全部留在本机";

  return (
    <main className={`app ${state === "warning" ? "is-warning" : ""}`}>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="救救脖子首页"><span className="brand-mark">救</span><span>救救脖子</span></a>
        <div className="privacy"><span className="privacy-dot" /> 光流 + 本地视觉 Transformer · 画面不上传</div>
        <button className="sound-button" onClick={() => setSound(!sound)} aria-label={sound ? "关闭声音提醒" : "开启声音提醒"}>{sound ? "◖))" : "◖×"}<span>{sound ? "声音开启" : "已静音"}</span></button>
      </header>
      <section className="hero" id="top">
        <div className="eyebrow">LOCAL OPTICAL FLOW</div>
        <h1>你来选位置，<em>我来盯住变化。</em></h1>
        <p className="intro">依次点击一个清晰的头部参考点、同侧肩膀和上胸参考点。头部可选择耳朵、眼角、鼻尖或嘴角；浏览器会以你的实际点击位置作为永久原点。</p>
      </section>
      <section className="workspace">
        <div className="camera-card">
          <div className="camera-stage">
            <video ref={videoRef} playsInline muted className={cameraReady ? "visible" : ""} />
            <canvas ref={canvasRef} className={selectionStep ? "adjusting" : ""} onClick={handleCanvasClick} />
            {!cameraReady && <div className="camera-empty"><div className="camera-orbit"><span>●</span></div><strong>准备好就开始吧</strong><p>固定左上方摄像头<br />确保头部参考点和同侧肩膀清晰</p></div>}
            <div className={`status-pill status-${state}`}><span />{statusText}</div>
            {state === "selecting" && <div className="ear-adjust-message"><b>{selectionStep === "ear" ? "① 点击头部参考点" : selectionStep === "shoulder" ? "② 点击同侧肩膀的衣服肩线" : "③ 点击上胸、领口或后颈衣领"}</b><span>{selectionStep === "ear" ? "耳朵、眼角、鼻尖或嘴角都可以，选择清晰且不易遮挡的位置" : selectionStep === "shoulder" ? "不要点椅背，选择会随身体移动的位置" : "选择稳定、清晰且不会被手臂遮挡的衣服纹理"}</span></div>}
            {state === "calibrating" && <div className="calibration"><b>多参考坐姿采样中</b><div><i style={{ width: `${calibrationProgress}%` }} /></div><small>{calibrationProgress}% · {referenceModelsRef.current.length}/8</small></div>}
            {state === "warning" && <div className="warning-message"><b>头向前伸了</b><span>轻收下巴，回到校准位置</span></div>}
          </div>
          <div className="camera-footer">
            <div><span className="live-dot" />{cameraReady ? `追踪质量 ${trackingQuality}%` : "摄像头尚未开启"}</div>
            <div className={`vision-health vision-${visionState}`}>{visionState === "loading" ? `视觉模型 ${visionProgress}%` : visionState === "ready" ? `${visionBackend} 监工 ${visionSimilarity || "—"}% · 参考 ${visionReferenceCount}` : visionState === "error" ? "视觉模型不可用 · 已回退" : "视觉监工待命"}</div>
            <div className="confidence">前移量 <strong>{offset > 0 ? "+" : ""}{offset}</strong></div>
          </div>
        </div>
        <aside className="side-panel">
          <div className={`posture-card ${state === "warning" ? "bad" : ""}`}><div className="posture-icon">{state === "warning" ? "↙" : state === "lost" ? "!" : "✓"}</div><div><span>当前状态</span><h2>{statusText}</h2><p>{statusHint}</p></div></div>
          <div className="stats-card"><div className="card-title"><span>本次专注</span><small>SESSION</small></div><div className="stats"><div><strong>{formatTime(sessionSeconds)}</strong><span>已监测</span></div><div><strong>{goodPercent}%</strong><span>良好坐姿</span></div></div><div className="progress"><i style={{ width: `${goodPercent}%` }} /></div></div>
          <div className="settings-card">
            <div className="card-title"><span>追踪设置</span><small>ADJUST</small></div>
            <label><span>你在画面中的朝向</span><select value={forwardDirection} onChange={(e) => { const value = Number(e.target.value); forwardDirectionRef.current = value; setForwardDirection(value); calibrate(); }}><option value="1">面朝画面右侧 →</option><option value="-1">← 面朝画面左侧</option></select></label>
            <label><span>检测灵敏度 <b>{sensitivity < 40 ? "宽松" : sensitivity > 70 ? "敏锐" : "适中"}</b></span><input type="range" min="10" max="90" value={sensitivity} onChange={(e) => setSensitivity(Number(e.target.value))} /></label>
            <label><span>持续多久后提醒</span><select value={delay} onChange={(e) => setDelay(Number(e.target.value))}><option value="1">1 秒</option><option value="3">3 秒</option><option value="5">5 秒</option><option value="8">8 秒</option></select></label>
            <div className="adjust-buttons"><button className="ear-button" disabled={!cameraReady} onClick={beginSelection}>⌖ 重选三个参考点</button><button className="calibrate-button" disabled={!trackerRef.current || state === "calibrating"} onClick={calibrate}>◎ 重建多参考模型</button></div>
          </div>
          {state === "idle" || state === "error" ? <button className="start-button" onClick={startMonitor}><span>开启本地追踪</span><i>→</i></button> : <button className="stop-button" onClick={stopMonitor}>结束本次监测</button>}
          {error && <p className="error-text">{error}</p>}
        </aside>
      </section>
      <section className="setup-guide"><div><small>01</small><b>三个解剖参考点</b><span>头部可选耳朵、眼角、鼻尖或嘴角，再选择肩膀和上胸</span></div><div><small>02</small><b>八个标准关键帧</b><span>约 8 秒记录自然好坐姿的轻微变化</span></div><div><small>03</small><b>绝对原点防漂移</b><span>模板回到初始坐标系，光流只负责短时预测</span></div></section>
      <footer>离开画面或发生遮挡后，回到接近初始姿态即可自动恢复追踪。<span>全部计算在此设备完成</span></footer>
    </main>
  );
}
