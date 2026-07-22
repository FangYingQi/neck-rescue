"use client";

import { MouseEvent, useCallback, useEffect, useRef, useState } from "react";

type MonitorState = "idle" | "loading" | "selecting" | "calibrating" | "good" | "warning" | "lost" | "error";
type SelectionStep = "ear" | "shoulder" | null;
type XY = { x: number; y: number };
type Cv = any;
type TargetKind = "ear" | "shoulder";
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
  scale: number;
  frame: number;
  lostFrames: number;
};
type RecoveryMemory = {
  earTemplate: any;
  shoulderTemplate: any;
  relative: XY;
};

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
};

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
    recoveryRef.current = null;
    autoSearchingRef.current = false;
    setAutoSearching(false);
  };

  const stopMonitor = useCallback(() => {
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
    disposeTracker();
    disposeRecovery();
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    startedAtRef.current = null;
    baselineRef.current = null;
    selectedEarRef.current = null;
    selectedShoulderRef.current = null;
    needsInitRef.current = false;
    setSelectionStep(null);
    setTrackingQuality(0);
    setCameraReady(false);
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
    if (!cv || !ear || !shoulder) return false;
    disposeTracker();
    const instances = [
      ...INSTANCE_CONFIGS.ear.map((config) => createInstance(cv, gray, "ear", ear, config)),
      ...INSTANCE_CONFIGS.shoulder.map((config) => createInstance(cv, gray, "shoulder", shoulder, config)),
    ];
    if (instances.filter((item) => item.target === "ear" && item.valid).length < 2 || instances.filter((item) => item.target === "shoulder" && item.valid).length < 2) {
      instances.forEach((instance) => { instance.points.delete(); instance.template.delete(); });
      return false;
    }
    trackerRef.current = {
      prevGray: gray.clone(), instances,
      ear: { ...ear }, shoulder: { ...shoulder },
      scale: Math.max(80, Math.hypot(ear.x - shoulder.x, ear.y - shoulder.y)),
      frame: 0, lostFrames: 0,
    };
    if (resetBaseline) {
      disposeRecovery();
      recoveryRef.current = {
        earTemplate: extractTemplate(cv, gray, ear, 48, 48),
        shoulderTemplate: extractTemplate(cv, gray, shoulder, 64, 52),
        relative: { x: shoulder.x - ear.x, y: shoulder.y - ear.y },
      };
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
    selectedEarRef.current = earMatch.point;
    selectedShoulderRef.current = shoulderMatch.point;
    const restored = initializeTracker(gray, false);
    if (restored) setTrackingQuality(Math.round(Math.min(earMatch.score, shoulderMatch.score) * 100));
    return restored;
  };

  const refreshInstances = (gray: any, tracker: Tracker, expanded = false) => {
    for (const target of ["ear", "shoulder"] as TargetKind[]) {
      const anchor = target === "ear" ? tracker.ear : tracker.shoulder;
      const hasConsensus = consensusFor(tracker, target) !== null;
      for (const instance of tracker.instances.filter((item) => item.target === target)) {
        if (!hasConsensus || !instance.valid || instance.quality < 35 || instance.points.rows < 5) rebuildInstance(gray, instance, anchor, expanded);
      }
    }
    return consensusFor(tracker, "ear") !== null && consensusFor(tracker, "shoulder") !== null;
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
    context.beginPath(); context.moveTo(ear.x, ear.y); context.lineTo(shoulder.x, shoulder.y); context.stroke();
    [ear, shoulder].forEach((point, index) => {
      context.beginPath(); context.arc(point.x, point.y, Math.max(8, canvas.width / 95), 0, Math.PI * 2); context.fill();
      context.shadowBlur = 0; context.fillStyle = "#17251c"; context.font = `700 ${Math.max(11, canvas.width / 100)}px sans-serif`; context.textAlign = "center";
      context.fillText(index === 0 ? "耳" : "肩", point.x, point.y - 16); context.fillStyle = "#fff"; context.shadowBlur = 12;
    });
    context.shadowBlur = 0;
  };

  const updatePosture = (tracker: Tracker, quality: number) => {
    // 画面是镜像显示：显示坐标向右，对应原始视频坐标向左。
    const score = ((tracker.shoulder.x - tracker.ear.x) * forwardDirectionRef.current) / tracker.scale;
    if (stateRef.current === "calibrating") {
      calibrationRef.current.push(score);
      setCalibrationProgress(Math.min(100, Math.round(calibrationRef.current.length / 35 * 100)));
      if (calibrationRef.current.length >= 35) {
        baselineRef.current = median(calibrationRef.current);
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
    if (!earConsensus || !shoulderConsensus) {
      tryRecoverTracking(gray, tracker);
      return;
    }
    tracker.ear = earConsensus.point;
    tracker.shoulder = shoulderConsensus.point;

    // 每隔数帧使用最初保存且从不更新的模板核验位置，阻止缓慢累积漂移。
    if (tracker.frame % 10 === 0) {
      tracker.instances.forEach((instance) => {
        if (instance.valid) verifyInstanceTemplate(gray, instance);
      });
      earConsensus = consensusFor(tracker, "ear");
      shoulderConsensus = consensusFor(tracker, "shoulder");
      if (!earConsensus || !shoulderConsensus) {
        tryRecoverTracking(gray, tracker);
        return;
      }
      tracker.ear = earConsensus.point;
      tracker.shoulder = shoulderConsensus.point;
    }

    // 只重建偏离多数共识的实例，其余实例继续工作。
    for (const instance of tracker.instances) {
      const consensus = instance.target === "ear" ? tracker.ear : tracker.shoulder;
      if (!instance.valid || Math.hypot(instance.anchor.x - consensus.x, instance.anchor.y - consensus.y) > Math.max(14, tracker.scale * .14)) {
        rebuildInstance(gray, instance, consensus, true);
      }
    }

    const active = tracker.instances.filter((instance) => instance.valid);
    const averageQuality = active.reduce((sum, instance) => sum + instance.quality, 0) / Math.max(1, active.length);
    const agreementQuality = Math.min(earConsensus.agreement, shoulderConsensus.agreement);
    const templateQuality = median(active.map((instance) => Math.max(0, Math.min(1, instance.templateScore)))) || .5;
    const quality = Math.max(0, Math.min(100, Math.round(averageQuality * (.55 + agreementQuality * .3 + templateQuality * .15))));
    setTrackingQuality(quality);
    if (quality < 35) {
      tryRecoverTracking(gray, tracker);
      return;
    }
    tracker.lostFrames = 0;
    tracker.prevGray.delete(); tracker.prevGray = gray.clone();
    const nextState = updatePosture(tracker, quality);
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
          if (!initializeTracker(gray)) { setError("选择区域纹理不足，请点在耳朵轮廓和衣服肩线等纹理清晰的位置。"); setState("lost"); }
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
    selectedEarRef.current = null; selectedShoulderRef.current = null;
    baselineRef.current = null; calibrationRef.current = []; needsInitRef.current = false;
    setCalibrationProgress(0); setTrackingQuality(0); setOffset(0); setError("");
    setSelectionStep("ear"); setState("selecting");
  };

  const calibrate = () => {
    if (!trackerRef.current) return;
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
      selectedShoulderRef.current = point; setSelectionStep(null); needsInitRef.current = true;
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
      beginSelection();
      animationRef.current = requestAnimationFrame(runFrame);
    } catch (cause) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      const message = cause instanceof Error && cause.name === "NotAllowedError" ? "摄像头权限被拒绝，请允许后重试。" : "无法启动本地光流追踪，请确认摄像头可用后重试。";
      setError(message); setState("error");
    }
  };

  const statusText = state === "warning" ? "头部前伸了" : state === "selecting" ? selectionStep === "ear" ? "请选择耳朵" : "请选择肩膀" : state === "calibrating" ? "正在校准" : state === "lost" ? autoSearching ? "正在自动找回" : "正在恢复追踪" : state === "loading" ? "正在加载光流引擎" : state === "good" ? "坐姿很棒" : "等待开始";
  const statusHint = state === "warning" ? "轻收下巴，让耳朵回到基准位置" : state === "selecting" ? "按提示在画面中点击两个位置" : state === "calibrating" ? "保持自然好坐姿，目视屏幕" : state === "lost" ? autoSearching ? "正在匹配保存的耳朵和肩膀模板，无需操作" : "正在当前位置自动补点，请稍候" : state === "good" ? "追踪稳定，继续保持" : "画面与计算全部留在本机";

  return (
    <main className={`app ${state === "warning" ? "is-warning" : ""}`}>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="正坐首页"><span className="brand-mark">正</span><span>正坐</span></a>
        <div className="privacy"><span className="privacy-dot" /> 本地光流追踪 · 画面不上传</div>
        <button className="sound-button" onClick={() => setSound(!sound)} aria-label={sound ? "关闭声音提醒" : "开启声音提醒"}>{sound ? "◖))" : "◖×"}<span>{sound ? "声音开启" : "已静音"}</span></button>
      </header>
      <section className="hero" id="top">
        <div className="eyebrow">LOCAL OPTICAL FLOW</div>
        <h1>你来选位置，<em>我来盯住变化。</em></h1>
        <p className="intro">不用通用模型猜耳朵。点击可见耳朵和同侧肩膀后，浏览器会用六个独立实例交叉核验两处真实纹理，只在可靠且持续前移时提醒。</p>
      </section>
      <section className="workspace">
        <div className="camera-card">
          <div className="camera-stage">
            <video ref={videoRef} playsInline muted className={cameraReady ? "visible" : ""} />
            <canvas ref={canvasRef} className={selectionStep ? "adjusting" : ""} onClick={handleCanvasClick} />
            {!cameraReady && <div className="camera-empty"><div className="camera-orbit"><span>●</span></div><strong>准备好就开始吧</strong><p>固定左上方摄像头<br />确保可见耳朵和同侧肩膀清晰</p></div>}
            <div className={`status-pill status-${state}`}><span />{statusText}</div>
            {state === "selecting" && <div className="ear-adjust-message"><b>{selectionStep === "ear" ? "① 点击可见耳朵的耳屏中心" : "② 点击同侧肩膀的衣服肩线"}</b><span>{selectionStep === "ear" ? "尽量选轮廓或纹理清晰的位置" : "不要点椅背，选择会随身体移动的位置"}</span></div>}
            {state === "calibrating" && <div className="calibration"><b>标准坐姿采样中</b><div><i style={{ width: `${calibrationProgress}%` }} /></div><small>{calibrationProgress}%</small></div>}
            {state === "warning" && <div className="warning-message"><b>头向前伸了</b><span>轻收下巴，回到校准位置</span></div>}
          </div>
          <div className="camera-footer">
            <div><span className="live-dot" />{cameraReady ? `追踪质量 ${trackingQuality}%` : "摄像头尚未开启"}</div>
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
            <div className="adjust-buttons"><button className="ear-button" disabled={!cameraReady} onClick={beginSelection}>⌖ 重选耳朵与肩膀</button><button className="calibrate-button" disabled={!trackerRef.current || state === "calibrating"} onClick={calibrate}>◎ 重采标准坐姿</button></div>
          </div>
          {state === "idle" || state === "error" ? <button className="start-button" onClick={startMonitor}><span>开启本地追踪</span><i>→</i></button> : <button className="stop-button" onClick={stopMonitor}>结束本次监测</button>}
          {error && <p className="error-text">{error}</p>}
        </aside>
      </section>
      <section className="setup-guide"><div><small>01</small><b>点击真实耳位</b><span>选可见耳朵的耳屏或清晰轮廓</span></div><div><small>02</small><b>六实例交叉核验</b><span>耳朵与肩膀各用小、中、大三种尺度追踪</span></div><div><small>03</small><b>漂移与丢失自愈</b><span>单实例偏移就地重建，全组丢失后自动找回</span></div></section>
      <footer>离开画面或发生遮挡后，回到接近初始姿态即可自动恢复追踪。<span>全部计算在此设备完成</span></footer>
    </main>
  );
}
