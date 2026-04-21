"use client";

import React, { useState, useRef, useCallback, useEffect, useMemo } from "react";
import { Camera, CheckCircle2, SendHorizonal, AlertTriangle } from "lucide-react";

type QualityLevel = "poor" | "fair" | "good";
type Sender = "patient" | "dentist";

type Message = {
  id: string;
  content: string;
  sender: Sender;
  createdAt: string;
};

type CaptureMeta = {
  step: number;
  qualityLevel: QualityLevel;
  guardrailMessage: string;
  /** 0–1 best-effort heuristic: bright + contrast in mouth band (not true dental vision). */
  teethVisibleScore?: number;
  capturedAt: string;
};

type Point = {
  x: number;
  y: number;
};

const VIEWS = [
  { label: "Front View", instruction: "Smile and look straight at the camera." },
  { label: "Left View", instruction: "Turn your head to the left." },
  { label: "Right View", instruction: "Turn your head to the right." },
  { label: "Upper Teeth", instruction: "Tilt your head back and open wide." },
  { label: "Lower Teeth", instruction: "Tilt your head down and open wide." },
];

const QUALITY_STYLES: Record<QualityLevel, string> = {
  poor: "border-red-400 bg-red-500/10 text-red-300",
  fair: "border-amber-400 bg-amber-500/10 text-amber-200",
  good: "border-emerald-400 bg-emerald-500/10 text-emerald-200",
};

export default function ScanningFlow() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const scanIdRef = useRef(`scan-${Date.now()}`);
  const hasSentNotification = useRef(false);

  const [camReady, setCamReady] = useState(false);
  const [capturedImages, setCapturedImages] = useState<string[]>([]);
  const [captureMeta, setCaptureMeta] = useState<CaptureMeta[]>([]);
  const [currentStep, setCurrentStep] = useState(0);
  const [qualityLevel, setQualityLevel] = useState<QualityLevel>("poor");
  const [nextGuardrailMessage, setNextGuardrailMessage] = useState("Align your mouth with the guide.");
  const [guardrailMessage, setGuardrailMessage] = useState("Align your mouth with the guide.");
  const [isStable, setIsStable] = useState(false);
  const [threadId, setThreadId] = useState("");
  const [messages, setMessages] = useState<Message[]>([]);
  const [messageInput, setMessageInput] = useState("");
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sendingMessage, setSendingMessage] = useState(false);
  const [captureStatus, setCaptureStatus] = useState<string | null>(null);
  const [mouthPoint, setMouthPoint] = useState<Point | null>(null);
  // Heuristic mouth centroid in normalized % coords tends to sit *below* mid-frame;
  // a target y that is too high (small %) causes endless “move up” even when the user
  // is already aligned with the on-screen mouth guide.
  const targetPoint = useMemo<Point>(() => ({ x: 50, y: 70 }), []);
  const [movementScore, setMovementScore] = useState(0);
  const [teethVisibleScore, setTeethVisibleScore] = useState(0);

  const analysisCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const previousFrameRef = useRef<Uint8Array | null>(null);
  const previousPointRef = useRef<Point | null>(null);
  const lastMovementAtRef = useRef<number>(Date.now());
  const teethVisibleScoreRef = useRef(0);

  const isScanComplete = currentStep >= VIEWS.length;
  const canCaptureNormally = qualityLevel === "good" && isStable;
  const captureWarning = canCaptureNormally
    ? null
    : "Quality is not ideal yet. You can still capture manually if needed.";

  useEffect(() => {
    async function startCamera() {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" } });
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          setCamReady(true);
        }
      } catch (err) {
        console.error("Camera access denied", err);
      }
    }
    startCamera();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const fromQuery = url.searchParams.get("threadId");
    if (fromQuery?.trim()) {
      setThreadId(fromQuery.trim());
    } else {
      setThreadId(`thread-${scanIdRef.current}`);
    }
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (isScanComplete || !camReady) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2) return;

      if (!analysisCanvasRef.current) {
        analysisCanvasRef.current = document.createElement("canvas");
      }

      const canvas = analysisCanvasRef.current;
      const sampleWidth = 96;
      const sampleHeight = 72;
      canvas.width = sampleWidth;
      canvas.height = sampleHeight;

      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, sampleWidth, sampleHeight);

      const imageData = ctx.getImageData(0, 0, sampleWidth, sampleHeight).data;
      const frame = new Uint8Array(sampleWidth * sampleHeight);
      let mouthWeightSum = 0;
      let mouthX = 0;
      let mouthY = 0;
      let mouthSpreadNumerator = 0;

      for (let y = 0; y < sampleHeight; y += 1) {
        for (let x = 0; x < sampleWidth; x += 1) {
          const idx = (y * sampleWidth + x) * 4;
          const luma = Math.round(
            imageData[idx] * 0.299 + imageData[idx + 1] * 0.587 + imageData[idx + 2] * 0.114
          );
          frame[y * sampleWidth + x] = luma;

          // Focus on likely mouth area: center-ish and lower half.
          if (y > sampleHeight * 0.4 && x > sampleWidth * 0.2 && x < sampleWidth * 0.8) {
            const darkness = Math.max(0, 170 - luma);
            mouthWeightSum += darkness;
            mouthX += x * darkness;
            mouthY += y * darkness;
          }
        }
      }

      let nextPoint: Point | null = null;
      let mouthSpread = 0;
      if (mouthWeightSum > 3500) {
        const avgX = mouthX / mouthWeightSum;
        const avgY = mouthY / mouthWeightSum;
        for (let y = Math.floor(sampleHeight * 0.4); y < sampleHeight; y += 1) {
          for (let x = Math.floor(sampleWidth * 0.2); x < Math.floor(sampleWidth * 0.8); x += 1) {
            const idx = (y * sampleWidth + x) * 4;
            const luma = Math.round(
              imageData[idx] * 0.299 + imageData[idx + 1] * 0.587 + imageData[idx + 2] * 0.114
            );
            const darkness = Math.max(0, 170 - luma);
            if (darkness > 0) {
              const dx = x - avgX;
              const dy = y - avgY;
              mouthSpreadNumerator += (dx * dx + dy * dy) * darkness;
            }
          }
        }
        mouthSpread = Math.sqrt(mouthSpreadNumerator / mouthWeightSum);
        nextPoint = {
          x: (avgX / sampleWidth) * 100,
          y: (avgY / sampleHeight) * 100,
        };

        // Teeth visibility (heuristic, browser-only): bright enamel + luma contrast in a band
        // near the dark-region centroid. Not medical-grade; lighting dependent.
        const cx = Math.round(avgX);
        const yTeeth = Math.max(0, Math.min(sampleHeight - 1, Math.round(avgY) - 2));
        const x0b = Math.max(0, cx - 12);
        const x1b = Math.min(sampleWidth - 1, cx + 12);
        const y0b = Math.max(0, yTeeth - 4);
        const y1b = Math.min(sampleHeight - 1, yTeeth + 4);
        let nB = 0;
        let sumL = 0;
        let sumL2 = 0;
        let br = 0;
        let vDark = 0;
        for (let yb = y0b; yb <= y1b; yb += 1) {
          for (let xb = x0b; xb <= x1b; xb += 1) {
            const id = (yb * sampleWidth + xb) * 4;
            const l = Math.round(
              imageData[id] * 0.299 + imageData[id + 1] * 0.587 + imageData[id + 2] * 0.114
            );
            nB += 1;
            sumL += l;
            sumL2 += l * l;
            if (l > 130) br += 1;
            if (l < 88) vDark += 1;
          }
        }
        if (nB > 0) {
          const meanL = sumL / nB;
          const stdev = Math.sqrt(Math.max(0, sumL2 / nB - meanL * meanL));
          const brightRatio = br / nB;
          const darkRatio = vDark / nB;
          // Both specular (bright) and shadow (back of mouth) support “open, teeth visible”
          const bimodalHint = Math.min(1, (brightRatio * darkRatio) * 5);
          const score = Math.min(
            1,
            0.45 * brightRatio + 0.4 * Math.min(1, stdev / 48) + 0.15 * bimodalHint
          );
          teethVisibleScoreRef.current = score;
        }
      } else {
        teethVisibleScoreRef.current = 0;
      }

      // Normalized spread (0–1-ish): comparable across devices; raw pixel spread
      // often false-triggers "too close" on shadows, beards, or diffuse mouth ROIs.
      const spreadNorm = mouthWeightSum > 0 ? mouthSpread / sampleWidth : 0;
      const mouthRoiPixels =
        (sampleHeight - Math.floor(sampleHeight * 0.4)) *
        (Math.floor(sampleWidth * 0.8) - Math.floor(sampleWidth * 0.2));
      const mouthDensity = mouthWeightSum / Math.max(1, mouthRoiPixels);

      const previousFrame = previousFrameRef.current;
      let frameDiff = 0;
      if (previousFrame) {
        for (let i = 0; i < frame.length; i += 23) {
          frameDiff += Math.abs(frame[i] - previousFrame[i]);
        }
      }
      previousFrameRef.current = frame;

      const previousPoint = previousPointRef.current;
      let mouthMovement = 0;
      if (previousPoint && nextPoint) {
        const dx = nextPoint.x - previousPoint.x;
        const dy = nextPoint.y - previousPoint.y;
        mouthMovement = Math.sqrt(dx * dx + dy * dy);
      }
      if (nextPoint) {
        previousPointRef.current = nextPoint;
        setMouthPoint(nextPoint);
      }

      const movingNow = frameDiff > 550 || mouthMovement > 1.5;
      if (movingNow) {
        lastMovementAtRef.current = Date.now();
      }
      const isUserActive = Date.now() - lastMovementAtRef.current < 1800;
      setMovementScore(Math.min(1, (frameDiff + mouthMovement * 120) / 1800));

      let nextQuality: QualityLevel = "poor";
      let nextMessage = "Align face in outer guide and mouth in inner guide.";
      let nextStable = false;

      if (!isUserActive) {
        nextMessage = "Move slightly so we can calibrate your position.";
      } else if (!nextPoint) {
        nextMessage = "Open your mouth slightly so we can locate teeth.";
      } else {
        const dx = nextPoint.x - targetPoint.x;
        const dy = nextPoint.y - targetPoint.y;
        const distance = Math.sqrt(dx * dx + dy * dy);
        // Distance hints only when spread + density agree — avoids "move farther" when
        // already far (large diffuse ROI inflates raw mouthSpread).
        const tooClose =
          spreadNorm > 0.26 && mouthDensity > 2.8 && mouthWeightSum > 9000;
        const tooFar =
          spreadNorm > 0 &&
          spreadNorm < 0.07 &&
          mouthDensity < 1.2 &&
          mouthWeightSum > 3500;

        if (tooClose) {
          nextMessage = "Move slightly farther from the camera.";
          nextQuality = "poor";
        } else if (tooFar) {
          nextMessage = "Move a little closer to the camera.";
          nextQuality = "poor";
        } else if (distance > 12) {
          // Ignore small tracking jitter so we do not over-nag one axis (esp. vertical).
          const effDx = Math.abs(dx) < 3.5 ? 0 : dx;
          const effDy = Math.abs(dy) < 6.5 ? 0 : dy;
          const absEffDx = Math.abs(effDx);
          const absEffDy = Math.abs(effDy);
          const horizontal = dx > 0 ? "left" : "right";
          const vertical = dy > 0 ? "up" : "down";
          const bias = 1.45;
          if (absEffDx < 0.1 && absEffDy < 0.1) {
            nextMessage = "You are close — nudge a tiny bit or hold steady.";
          } else if (absEffDx > absEffDy * bias) {
            nextMessage = `Move ${horizontal} to center your mouth.`;
          } else if (absEffDy > absEffDx * bias) {
            nextMessage = `Move ${vertical} to center your mouth.`;
          } else {
            nextMessage = `Move ${horizontal} and ${vertical} slightly.`;
          }
          nextQuality = "poor";
        } else if (distance > 6) {
          nextMessage = "Almost centered. Tiny adjustment and hold.";
          nextQuality = "fair";
        } else {
          nextMessage = "Great alignment. Hold steady and capture.";
          nextQuality = "good";
          nextStable = true;
        }
      }

      // Upper / lower arch steps: use best-effort teeth signal (heuristic, not a dental model).
      const teethS = teethVisibleScoreRef.current;
      if (isUserActive && nextPoint && currentStep >= 3) {
        if (teethS < 0.2) {
          nextQuality = "poor";
          nextMessage = "Open wider so we can see your teeth in frame.";
          nextStable = false;
        } else if (teethS < 0.32) {
          if (nextQuality === "good") {
            nextQuality = "fair";
            nextMessage = "A clearer view of your teeth will help this angle—open a bit more.";
            nextStable = false;
          }
        }
      }

      setTeethVisibleScore(teethS);
      setQualityLevel(nextQuality);
      setIsStable(nextStable);
      setNextGuardrailMessage(nextMessage);
    }, 320);

    return () => window.clearInterval(interval);
  }, [camReady, isScanComplete, currentStep, targetPoint.x, targetPoint.y]);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      setGuardrailMessage(nextGuardrailMessage);
    }, 420);
    return () => window.clearTimeout(timeout);
  }, [nextGuardrailMessage]);

  const handleCapture = useCallback(
    (override = false) => {
      if (!override && !canCaptureNormally) return;
      const video = videoRef.current;
      if (!video) {
        setCaptureStatus("Camera is not ready yet. Please try again.");
        return;
      }

      if (video.readyState < 2 && !override) {
        setCaptureStatus("Waiting for camera frame... tap capture again.");
        return;
      }

      const canvas = document.createElement("canvas");
      const safeWidth = video.videoWidth || 720;
      const safeHeight = video.videoHeight || 960;
      canvas.width = safeWidth;
      canvas.height = safeHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        setCaptureStatus("Could not capture image. Please retry.");
        return;
      }

      if (video.readyState >= 2) {
        ctx.drawImage(video, 0, 0, safeWidth, safeHeight);
      } else {
        ctx.fillStyle = "#111827";
        ctx.fillRect(0, 0, safeWidth, safeHeight);
        ctx.fillStyle = "#e5e7eb";
        ctx.font = "20px sans-serif";
        ctx.fillText("Camera frame unavailable", 32, 56);
      }

      const dataUrl = canvas.toDataURL("image/jpeg", 0.9);
      setCapturedImages((prev) => [...prev, dataUrl]);
      setCaptureMeta((prev) => [
        ...prev,
        {
          step: currentStep,
          qualityLevel,
          guardrailMessage,
          teethVisibleScore: teethVisibleScoreRef.current,
          capturedAt: new Date().toISOString(),
        },
      ]);
      setCurrentStep((prev) => prev + 1);
      setCaptureStatus(override ? "Captured with manual override." : "Captured successfully.");
    },
    [canCaptureNormally, currentStep, guardrailMessage, qualityLevel]
  );

  useEffect(() => {
    if (!captureStatus) return;
    const timeout = window.setTimeout(() => setCaptureStatus(null), 1700);
    return () => window.clearTimeout(timeout);
  }, [captureStatus]);

  const fetchMessages = useCallback(async () => {
    if (!threadId) return;
    setLoadingMessages(true);
    try {
      const response = await fetch(`/api/messaging?threadId=${encodeURIComponent(threadId)}`);
      const data = await response.json();
      if (response.ok) {
        setMessages(data.messages ?? []);
      }
    } finally {
      setLoadingMessages(false);
    }
  }, [threadId]);

  useEffect(() => {
    if (!isScanComplete || hasSentNotification.current) return;
    hasSentNotification.current = true;

    void fetch("/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        scanId: scanIdRef.current,
        status: "completed",
        userId: "clinic-demo-1",
      }),
    });
  }, [isScanComplete]);

  useEffect(() => {
    if (isScanComplete) {
      void fetchMessages();
    }
  }, [fetchMessages, isScanComplete]);

  const sendMessage = useCallback(async () => {
    const content = messageInput.trim();
    if (!content || !threadId) return;
    setSendingMessage(true);
    try {
      const response = await fetch("/api/messaging", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          threadId,
          sender: "patient",
          content,
        }),
      });
      if (response.ok) {
        await fetchMessages();
        setMessageInput("");
      }
    } finally {
      setSendingMessage(false);
    }
  }, [fetchMessages, messageInput, threadId]);

  const qualityLabel = useMemo(() => {
    if (qualityLevel === "good") return "High Quality";
    if (qualityLevel === "fair") return "Medium Quality";
    return "Low Quality";
  }, [qualityLevel]);

  return (
    <div className="flex flex-col items-center bg-black min-h-screen text-white">
      <div className="p-4 w-full bg-zinc-900 border-b border-zinc-800 flex justify-between">
        <h1 className="font-bold text-blue-400">DentalScan AI</h1>
        <span className="text-xs text-zinc-500">
          Step {Math.min(currentStep + 1, VIEWS.length)}/{VIEWS.length}
        </span>
      </div>

      <div className="relative w-full max-w-md aspect-[3/4] bg-zinc-950 overflow-hidden flex items-center justify-center">
        {!isScanComplete ? (
          <>
            <video ref={videoRef} autoPlay playsInline className="w-full h-full object-cover" />

            <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
              <div
                className={`w-[76%] h-[62%] rounded-[999px] border-[5px] shadow-2xl transition-colors duration-300 ${QUALITY_STYLES[qualityLevel]}`}
              />
              <div className="absolute left-1/2 top-[57%] -translate-x-1/2 w-[40%] h-[14%] rounded-[999px] border-[3px] border-white/90 shadow-[0_0_18px_rgba(255,255,255,0.35)]" />
              <span className="absolute top-[22%] text-[10px] uppercase tracking-widest text-white/80">Face guide</span>
              <span className="absolute top-[62%] text-[10px] uppercase tracking-widest text-white/90">Mouth guide</span>
            </div>

            <div className="absolute top-3 left-3 right-3 flex items-start justify-between gap-2">
              <div className="rounded-full bg-black/60 border border-zinc-700 px-3 py-1 text-xs">
                {VIEWS[currentStep].label}
              </div>
              <div className={`rounded-full border px-3 py-1 text-xs ${QUALITY_STYLES[qualityLevel]}`}>
                {qualityLabel}
              </div>
            </div>

            <div className="absolute bottom-0 left-0 right-0 p-5 bg-gradient-to-t from-black via-black/85 to-transparent text-center">
              <p className="text-sm font-semibold">{VIEWS[currentStep].instruction}</p>
              <p className="text-xs text-zinc-300 mt-2">{guardrailMessage}</p>
              <p className="text-[11px] text-zinc-400 mt-1">
                Tracking: {Math.round(movementScore * 100)}% — Teeth signal (heuristic):{" "}
                {Math.round(teethVisibleScore * 100)}%
              </p>
              <p className="text-[10px] text-zinc-500 mt-0.5">
                Best-effort camera check, not a clinical tooth detector.
              </p>
              {captureStatus && <p className="text-xs text-blue-300 mt-2">{captureStatus}</p>}
            </div>
          </>
        ) : (
          <div className="w-full h-full p-4 md:p-5 grid grid-cols-1 md:grid-cols-[1.1fr_1fr] gap-3">
            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
              <CheckCircle2 size={42} className="text-green-500 mb-3" />
              <h2 className="text-lg font-semibold">Scan Complete</h2>
              <p className="text-zinc-400 mt-1 text-sm">Your images were saved and clinic notification was triggered.</p>
              <div className="mt-4 space-y-2 text-xs text-zinc-300">
                {captureMeta.map((item, index) => (
                  <div key={`${item.step}-${item.capturedAt}`} className="flex flex-wrap items-baseline justify-between gap-2 border-b border-zinc-800 pb-1">
                    <span>
                      {index + 1}. {VIEWS[item.step]?.label}
                    </span>
                    <span className="text-zinc-500">
                      {item.qualityLevel}
                      {item.teethVisibleScore != null && (
                        <span className="ml-1"> / teeth {Math.round(item.teethVisibleScore * 100)}%</span>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-3 flex flex-col">
              <div className="flex items-center justify-between mb-2">
                <h3 className="font-medium text-sm">Quick Message</h3>
                <span className="text-[10px] text-zinc-500">Thread: {threadId}</span>
              </div>
              <div className="flex-1 overflow-y-auto rounded border border-zinc-800 bg-black/40 p-2 space-y-2 min-h-[160px]">
                {loadingMessages ? (
                  <p className="text-xs text-zinc-500">Loading messages...</p>
                ) : messages.length === 0 ? (
                  <p className="text-xs text-zinc-500">No messages yet. Send one to the clinic.</p>
                ) : (
                  messages.map((message) => (
                    <div
                      key={message.id}
                      className={`text-xs rounded px-2 py-1 max-w-[90%] ${
                        message.sender === "patient" ? "bg-blue-600/20 ml-auto" : "bg-zinc-700/40"
                      }`}
                    >
                      {message.content}
                    </div>
                  ))
                )}
              </div>
              <div className="mt-2 flex gap-2">
                <input
                  value={messageInput}
                  onChange={(event) => setMessageInput(event.target.value)}
                  placeholder="Type your message..."
                  className="flex-1 rounded bg-zinc-950 border border-zinc-700 px-3 py-2 text-sm outline-none focus:border-blue-500"
                />
                <button
                  onClick={sendMessage}
                  disabled={sendingMessage || !messageInput.trim()}
                  className="rounded bg-blue-600 px-3 disabled:opacity-50"
                >
                  <SendHorizonal size={16} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="p-10 w-full flex justify-center">
        {!isScanComplete && (
          <div className="flex flex-col items-center gap-3">
            <button
              onClick={() => handleCapture(false)}
              disabled={!camReady || !canCaptureNormally}
              className="w-20 h-20 rounded-full border-4 border-white disabled:border-zinc-600 flex items-center justify-center active:scale-90 transition-transform disabled:active:scale-100"
            >
              <div className="w-16 h-16 rounded-full bg-white flex items-center justify-center">
                <Camera className="text-black" />
              </div>
            </button>
            {captureWarning && (
              <>
                <p className="text-xs text-amber-300 flex items-center gap-1">
                  <AlertTriangle size={14} />
                  {captureWarning}
                </p>
                <button
                  onClick={() => handleCapture(true)}
                  className="text-xs px-3 py-2 rounded border border-amber-500 text-amber-200 hover:bg-amber-500/10"
                >
                  Capture Anyway
                </button>
              </>
            )}
          </div>
        )}
      </div>

      <div className="flex gap-2 p-4 overflow-x-auto w-full">
        {VIEWS.map((view, i) => (
          <div
            key={view.label}
            className={`w-16 h-20 rounded border-2 shrink-0 ${i === currentStep ? "border-blue-500 bg-blue-500/10" : "border-zinc-800"}`}
          >
            {capturedImages[i] ? (
              <img src={capturedImages[i]} alt={view.label} className="w-full h-full object-cover rounded-[2px]" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-[10px] text-zinc-700">{i + 1}</div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
