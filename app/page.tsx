"use client";

import { MouseEvent, useCallback, useEffect, useRef, useState } from "react";
import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";

type MonitorState = "idle" | "loading" | "calibrating" | "good" | "warning" | "lost" | "error";
type Point = { x: number; y: number; visibility?: number };

const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

type TrackingGeometry = {
  rawEar: Point;
  ear: Point;
  shoulder: Point;
  nose: Point;
  scale: number;
  facing: number;
  side: 0 | 1;
};

function formatTime(total: number) {
  const minutes = Math.floor(total / 60).toString().padStart(2, "0");
  const seconds = Math.floor(total % 60).toString().padStart(2, "0");
  return `${minutes}:${seconds}`;
}

export default function Home() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const animationRef = useRef<number | null>(null);
  const baselineRef = useRef<number | null>(null);
  const calibrationRef = useRef<number[]>([]);
  const badSinceRef = useRef<number | null>(null);
  const lastAlertRef = useRef(0);
  const lastVideoTimeRef = useRef(-1);
  const startedAtRef = useRef<number | null>(null);
  const goodFramesRef = useRef(0);
  const totalFramesRef = useRef(0);
  const trackingSideRef = useRef<0 | 1 | null>(null);
  const earCorrectionRef = useRef<{ dx: number; dy: number } | null>(null);
  const currentGeometryRef = useRef<TrackingGeometry | null>(null);
  const lastPointsRef = useRef<Point[] | null>(null);
  const stateRef = useRef<MonitorState>("idle");
  const soundRef = useRef(true);
  const sensitivityRef = useRef(55);
  const delayRef = useRef(3);

  const [state, setState] = useState<MonitorState>("idle");
  const [sound, setSound] = useState(true);
  const [sensitivity, setSensitivity] = useState(55);
  const [delay, setDelay] = useState(3);
  const [sessionSeconds, setSessionSeconds] = useState(0);
  const [goodPercent, setGoodPercent] = useState(100);
  const [offset, setOffset] = useState(0);
  const [calibrationProgress, setCalibrationProgress] = useState(0);
  const [error, setError] = useState("");
  const [cameraReady, setCameraReady] = useState(false);
  const [earAdjustMode, setEarAdjustMode] = useState(false);
  const [earAdjusted, setEarAdjusted] = useState(false);

  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => { soundRef.current = sound; }, [sound]);
  useEffect(() => { sensitivityRef.current = sensitivity; }, [sensitivity]);
  useEffect(() => { delayRef.current = delay; }, [delay]);

  const stopMonitor = useCallback(() => {
    if (animationRef.current) cancelAnimationFrame(animationRef.current);
    animationRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    startedAtRef.current = null;
    baselineRef.current = null;
    badSinceRef.current = null;
    trackingSideRef.current = null;
    earCorrectionRef.current = null;
    currentGeometryRef.current = null;
    lastPointsRef.current = null;
    setEarAdjustMode(false);
    setEarAdjusted(false);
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
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(520, context.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(760, context.currentTime + 0.18);
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.14, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.3);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.32);
  };

  const getTrackingGeometry = (p: Point[]): TrackingGeometry | null => {
    const candidates = [
      { side: 0 as const, ear: p[7], shoulder: p[11], nose: p[0] },
      { side: 1 as const, ear: p[8], shoulder: p[12], nose: p[0] },
    ].filter(({ ear, shoulder, nose }) => ear && shoulder && nose)
      .map((item) => ({ ...item, confidence: Math.min(item.ear.visibility ?? 1, item.shoulder.visibility ?? 1, item.nose.visibility ?? 1) }))
      .sort((a, b) => b.confidence - a.confidence);
    const locked = trackingSideRef.current;
    const best = locked === null ? candidates[0] : candidates.find((item) => item.side === locked);
    if (!best || best.confidence < .3) return null;
    if (trackingSideRef.current === null) trackingSideRef.current = best.side;
    const leftShoulder = p[11];
    const rightShoulder = p[12];
    const shoulderSpan = leftShoulder && rightShoulder && Math.min(leftShoulder.visibility ?? 1, rightShoulder.visibility ?? 1) >= .3
      ? Math.hypot(leftShoulder.x - rightShoulder.x, leftShoulder.y - rightShoulder.y)
      : 0;
    const faceLength = Math.hypot(best.ear.x - best.nose.x, best.ear.y - best.nose.y);
    const scale = shoulderSpan >= .045 ? shoulderSpan : faceLength >= .045 ? faceLength * 1.15 : 0;
    if (!scale) return null;
    const correction = earCorrectionRef.current;
    const ear = correction
      ? { ...best.ear, x: best.ear.x + correction.dx * scale, y: best.ear.y + correction.dy * scale }
      : best.ear;
    const geometry: TrackingGeometry = {
      rawEar: best.ear,
      ear,
      shoulder: best.shoulder,
      nose: best.nose,
      scale,
      facing: Math.sign(best.nose.x - best.ear.x) || 1,
      side: best.side,
    };
    currentGeometryRef.current = geometry;
    return geometry;
  };

  const drawPose = (points: Point[], status: MonitorState) => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;
    const width = video.videoWidth;
    const height = video.videoHeight;
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    const context = canvas.getContext("2d");
    if (!context) return;
    context.clearRect(0, 0, width, height);
    const color = status === "warning" ? "#ff6b5f" : "#b8f36a";
    context.lineCap = "round";
    context.lineWidth = Math.max(3, width / 180);
    context.strokeStyle = color;
    context.shadowColor = color;
    context.shadowBlur = 12;
    const geometry = getTrackingGeometry(points);
    if (!geometry) return;
    const leftShoulder = points[11];
    const rightShoulder = points[12];
    if (leftShoulder && rightShoulder && Math.min(leftShoulder.visibility ?? 1, rightShoulder.visibility ?? 1) >= .3) {
      context.beginPath();
      context.moveTo(leftShoulder.x * width, leftShoulder.y * height);
      context.lineTo(rightShoulder.x * width, rightShoulder.y * height);
      context.stroke();
    }
    context.beginPath();
    context.moveTo(geometry.ear.x * width, geometry.ear.y * height);
    context.lineTo(geometry.shoulder.x * width, geometry.shoulder.y * height);
    context.stroke();
    [geometry.ear, geometry.shoulder].forEach((point) => {
      context.beginPath();
      context.fillStyle = "#fff";
      context.arc(point.x * width, point.y * height, Math.max(6, width / 95), 0, Math.PI * 2);
      context.fill();
    });
    context.shadowBlur = 0;
  };

  const measureForwardHead = (p: Point[]) => {
    const geometry = getTrackingGeometry(p);
    if (!geometry) return null;
    return ((geometry.ear.x - geometry.shoulder.x) * geometry.facing) / geometry.scale;
  };

  const runFrame = useCallback(() => {
    const video = videoRef.current;
    const landmarker = landmarkerRef.current;
    if (!video || !landmarker || video.readyState < 2) { animationRef.current = requestAnimationFrame(runFrame); return; }
    if (video.currentTime !== lastVideoTimeRef.current) {
      lastVideoTimeRef.current = video.currentTime;
      const result = landmarker.detectForVideo(video, performance.now());
      const points = result.landmarks[0] as Point[] | undefined;
      if (!points) {
        if (stateRef.current !== "calibrating") setState("lost");
        canvasRef.current?.getContext("2d")?.clearRect(0, 0, canvasRef.current.width, canvasRef.current.height);
      } else {
        lastPointsRef.current = points;
        const score = measureForwardHead(points);
        if (score === null) {
          if (stateRef.current !== "calibrating") setState("lost");
        } else if (stateRef.current === "calibrating") {
          calibrationRef.current.push(score);
          setCalibrationProgress(Math.min(100, Math.round(calibrationRef.current.length / 45 * 100)));
          drawPose(points, "good");
          if (calibrationRef.current.length >= 45) {
            const sorted = [...calibrationRef.current].sort((a, b) => a - b);
            baselineRef.current = sorted[Math.floor(sorted.length / 2)];
            calibrationRef.current = [];
            setState("good");
            badSinceRef.current = null;
          }
        } else if (baselineRef.current !== null) {
          const delta = score - baselineRef.current;
          setOffset(Math.round(delta * 100));
          const threshold = .25 - sensitivityRef.current * .002;
          const bad = delta > threshold;
          totalFramesRef.current += 1;
          if (!bad) goodFramesRef.current += 1;
          if (totalFramesRef.current % 10 === 0) setGoodPercent(Math.round(goodFramesRef.current / totalFramesRef.current * 100));
          if (bad) {
            badSinceRef.current ??= performance.now();
            const overdue = performance.now() - badSinceRef.current > delayRef.current * 1000;
            const nextState = overdue ? "warning" : "good";
            setState(nextState);
            if (overdue && performance.now() - lastAlertRef.current > 8000) { beep(); lastAlertRef.current = performance.now(); }
            drawPose(points, nextState);
          } else {
            badSinceRef.current = null;
            setState("good");
            drawPose(points, "good");
          }
        }
      }
    }
    animationRef.current = requestAnimationFrame(runFrame);
  }, []);

  const calibrate = () => {
    calibrationRef.current = [];
    setCalibrationProgress(0);
    setOffset(0);
    setState("calibrating");
  };

  const handleEarClick = (event: MouseEvent<HTMLCanvasElement>) => {
    if (!earAdjustMode) return;
    const canvas = canvasRef.current;
    const points = lastPointsRef.current;
    if (!canvas || !points || !canvas.width || !canvas.height) return;
    const rect = canvas.getBoundingClientRect();
    const coverScale = Math.max(rect.width / canvas.width, rect.height / canvas.height);
    const croppedX = (canvas.width * coverScale - rect.width) / 2;
    const croppedY = (canvas.height * coverScale - rect.height) / 2;
    // 先还原 object-fit: cover 的裁切，再还原预览画面的水平镜像。
    const x = 1 - ((event.clientX - rect.left + croppedX) / coverScale) / canvas.width;
    const y = ((event.clientY - rect.top + croppedY) / coverScale) / canvas.height;
    const nearestSide = ([0, 1] as const)
      .map((side) => ({ side, ear: points[side === 0 ? 7 : 8] }))
      .filter((item) => item.ear)
      .sort((a, b) => Math.hypot(a.ear.x - x, a.ear.y - y) - Math.hypot(b.ear.x - x, b.ear.y - y))[0]?.side;
    if (nearestSide === undefined) return;
    trackingSideRef.current = nearestSide;
    const geometry = getTrackingGeometry(points);
    if (!geometry) return;
    earCorrectionRef.current = {
      dx: (x - geometry.rawEar.x) / geometry.scale,
      dy: (y - geometry.rawEar.y) / geometry.scale,
    };
    setEarAdjusted(true);
    setEarAdjustMode(false);
    calibrate();
  };

  const startMonitor = async () => {
    setError(""); setState("loading");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" }, audio: false });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error("视频组件未就绪");
      video.srcObject = stream;
      await video.play();
      setCameraReady(true);
      const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm");
      landmarkerRef.current = await PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL_URL, delegate: "GPU" },
        runningMode: "VIDEO", numPoses: 1, minPoseDetectionConfidence: .55, minPosePresenceConfidence: .55, minTrackingConfidence: .5,
      });
      startedAtRef.current = Date.now();
      trackingSideRef.current = null;
      earCorrectionRef.current = null;
      currentGeometryRef.current = null;
      lastPointsRef.current = null;
      setEarAdjusted(false);
      setEarAdjustMode(false);
      goodFramesRef.current = 0; totalFramesRef.current = 0; setSessionSeconds(0); setGoodPercent(100);
      calibrate();
      animationRef.current = requestAnimationFrame(runFrame);
    } catch (cause) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      const message = cause instanceof Error && cause.name === "NotAllowedError" ? "摄像头权限被拒绝，请在浏览器地址栏允许后重试。" : "无法启动摄像头或姿态模型，请检查网络与摄像头是否可用。";
      setError(message); setState("error");
    }
  };

  const statusText = state === "warning" ? "头部前伸了" : state === "calibrating" ? "正在校准" : state === "lost" ? "请回到画面中" : state === "loading" ? "正在准备识别" : state === "good" ? "坐姿很棒" : "等待开始";
  const statusHint = state === "warning" ? "轻收下巴，让耳朵回到肩膀上方" : state === "calibrating" ? "保持自然挺直，目视屏幕" : state === "lost" ? "请让侧脸、耳朵和双肩尽量同时入镜" : state === "good" ? "保持放松，继续专注" : "摄像头画面只在你的设备上处理";

  return (
    <main className={`app ${state === "warning" ? "is-warning" : ""}`}>
      <header className="topbar">
        <a className="brand" href="#top" aria-label="正坐首页"><span className="brand-mark">正</span><span>正坐</span></a>
        <div className="privacy"><span className="privacy-dot" /> 本地识别 · 画面不上传</div>
        <button className="sound-button" onClick={() => setSound(!sound)} aria-label={sound ? "关闭声音提醒" : "开启声音提醒"}>{sound ? "◖))" : "◖×"}<span>{sound ? "声音开启" : "已静音"}</span></button>
      </header>

      <section className="hero" id="top">
        <div className="eyebrow">POSTURE MONITOR</div>
        <h1>坐直一点，<em>肩颈轻松一点。</em></h1>
        <p className="intro">利用左上方摄像头实时观察耳朵与肩膀的位置。头部前伸持续数秒，我会温和提醒你。</p>
      </section>

      <section className="workspace">
        <div className="camera-card">
          <div className="camera-stage">
            <video ref={videoRef} playsInline muted className={cameraReady ? "visible" : ""} />
            <canvas ref={canvasRef} className={earAdjustMode ? "adjusting" : ""} onClick={handleEarClick} />
            {!cameraReady && <div className="camera-empty"><div className="camera-orbit"><span>●</span></div><strong>准备好就开始吧</strong><p>请将摄像头放在座位左上方<br />只需确保侧脸、耳朵和双肩在画面内</p></div>}
            <div className={`status-pill status-${state}`}><span />{statusText}</div>
            {state === "calibrating" && <div className="calibration"><b>标准坐姿校准中</b><div><i style={{ width: `${calibrationProgress}%` }} /></div><small>{calibrationProgress}%</small></div>}
            {state === "warning" && <div className="warning-message"><b>轻收下巴</b><span>让耳朵回到肩膀上方</span></div>}
            {earAdjustMode && <div className="ear-adjust-message"><b>点击可见耳朵的中心</b><span>建议点耳洞前方的小凸起位置</span></div>}
          </div>
          <div className="camera-footer">
            <div><span className="live-dot" />{cameraReady ? "实时检测中" : "摄像头尚未开启"}</div>
            <div className="confidence">偏移 <strong>{offset > 0 ? "+" : ""}{offset}</strong></div>
          </div>
        </div>

        <aside className="side-panel">
          <div className={`posture-card ${state === "warning" ? "bad" : ""}`}>
            <div className="posture-icon">{state === "warning" ? "↙" : "✓"}</div>
            <div><span>当前状态</span><h2>{statusText}</h2><p>{statusHint}</p></div>
          </div>
          <div className="stats-card">
            <div className="card-title"><span>本次专注</span><small>SESSION</small></div>
            <div className="stats"><div><strong>{formatTime(sessionSeconds)}</strong><span>已监测</span></div><div><strong>{goodPercent}%</strong><span>良好坐姿</span></div></div>
            <div className="progress"><i style={{ width: `${goodPercent}%` }} /></div>
          </div>
          <div className="settings-card">
            <div className="card-title"><span>提醒设置</span><small>ADJUST</small></div>
            <label><span>检测灵敏度 <b>{sensitivity < 40 ? "宽松" : sensitivity > 70 ? "敏锐" : "适中"}</b></span><input type="range" min="10" max="90" value={sensitivity} onChange={(e) => setSensitivity(Number(e.target.value))} /></label>
            <label><span>持续多久后提醒</span><select value={delay} onChange={(e) => setDelay(Number(e.target.value))}><option value="1">1 秒</option><option value="3">3 秒</option><option value="5">5 秒</option><option value="8">8 秒</option></select></label>
            <div className="adjust-buttons">
              <button className={`ear-button ${earAdjusted ? "done" : ""}`} disabled={!cameraReady} onClick={() => setEarAdjustMode(!earAdjustMode)}>{earAdjustMode ? "取消耳位校正" : earAdjusted ? "✓ 耳位已校正" : "⌖ 校正耳朵位置"}</button>
              <button className="calibrate-button" disabled={!cameraReady || state === "calibrating" || earAdjustMode} onClick={calibrate}>◎ 重新校准坐姿</button>
            </div>
          </div>
          {state === "idle" || state === "error" ? <button className="start-button" onClick={startMonitor}><span>开启坐姿监督</span><i>→</i></button> : <button className="stop-button" onClick={stopMonitor}>结束本次监测</button>}
          {error && <p className="error-text">{error}</p>}
        </aside>
      </section>

      <section className="setup-guide">
        <div><small>01</small><b>摄像头在左上方</b><span>高于眼睛约 20–40 cm，斜向拍摄侧面</span></div>
        <div><small>02</small><b>保持头肩清晰入镜</b><span>侧脸、耳朵和双肩清晰即可，不要求拍到髋部</span></div>
        <div><small>03</small><b>用自然好坐姿校准</b><span>不用刻意挺胸，保持你能长期维持的状态</span></div>
      </section>
      <footer>正坐不是医疗诊断工具。若有持续疼痛或麻木，请咨询专业医护人员。<span>视频始终留在此设备</span></footer>
    </main>
  );
}
