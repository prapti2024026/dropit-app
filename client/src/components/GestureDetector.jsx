import { useEffect, useRef, useState } from "react";
import { Camera, Eye, EyeOff, Grab, Hand, Loader2, VideoOff } from "lucide-react";
import { isExperimentOn, log as logExperiment, logGesture } from "../lib/experiment";
import { getRecognizer } from "../lib/recognizer";
import { GestureStateMachine, mapLabel } from "../lib/gestures";
import "./GestureDetector.css";

const LABEL_TEXT = { fist: "Fist", open: "Open hand", none: "No hand" };

// The live video is hidden by default; people can choose to see it, and the choice is remembered
const SHOW_KEY = "dropit-show-camera";
const readShowCamera = () => {
  try {
    return localStorage.getItem(SHOW_KEY) === "1";
  } catch {
    return false;
  }
};

/**
 * Runs the webcam + MediaPipe gesture recognizer and reports:
 *  - onEvent("grab" | "drop")  when a real grab (open -> fist) or release (fist -> open) happens
 *  - onStable(state, votes)    the smoothed hand state, for on-screen feedback
 * `armed` only changes what the preview shows; the pages decide whether an event does anything.
 */
// Steps shown under the camera for the gesture the page is waiting for
const STEPS = {
  grab: [
    { state: "open", text: "Open hand" },
    { state: "fist", text: "Close fist" }
  ],
  drop: [
    { state: "fist", text: "Make a fist" },
    { state: "open", text: "Open hand" }
  ]
};

const GestureDetector = ({ onEvent, onStable, hint, armed, armedText, idleText, target = "grab" }) => {
  const videoRef = useRef(null);
  const onEventRef = useRef(onEvent);
  const onStableRef = useRef(onStable);

  const [status, setStatus] = useState("loading"); // loading | running | error
  const [errorText, setErrorText] = useState("");
  const [stable, setStable] = useState("none");
  const [votes, setVotes] = useState(0);
  const [perf, setPerf] = useState({ fps: 0, ms: 0 });
  const [flash, setFlash] = useState(null);
  const [primed, setPrimed] = useState(null);
  const [showCamera, setShowCamera] = useState(readShowCamera);

  const toggleCamera = () => {
    setShowCamera((value) => {
      try {
        localStorage.setItem(SHOW_KEY, value ? "0" : "1");
      } catch {
        // storage can be blocked; the toggle still works for this visit
      }
      return !value;
    });
  };

  // Latest armed/target for the experiment log (read inside the camera loop)
  const contextRef = useRef({ armed, target });
  useEffect(() => {
    onEventRef.current = onEvent;
    onStableRef.current = onStable;
    contextRef.current = { armed, target };
  }, [onEvent, onStable, armed, target]);

  useEffect(() => {
    let cancelled = false;
    let recognizer = null;
    let stream = null;
    let frameId = null;
    const machine = new GestureStateMachine();
    const startedAt = performance.now();

    const start = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error("Camera is not available. Open DropIt over HTTPS (or localhost) and allow camera access.");
        }

        // Model and camera start together; the model is shared, so after the first page it is ready at once
        const recognizerReady = getRecognizer();
        recognizerReady.catch(() => {}); // handled below; avoids an unhandled-rejection warning
        stream = await navigator.mediaDevices.getUserMedia({
          // A small frame is plenty for one hand and keeps inference fast on phones
          video: { facingMode: "user", width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 30 } },
          audio: false
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }

        const video = videoRef.current;
        video.srcObject = stream;
        await video.play();

        recognizer = await recognizerReady;
        if (cancelled) return;
        setStatus("running");
        logExperiment("camera_ready", { startup_ms: Math.round(performance.now() - startedAt) });

        let lastVideoTime = -1;
        let frames = 0;
        let msTotal = 0;
        let windowStart = performance.now();
        let lastStable = "none";
        let lastPrimed = null;
        let lastPerf = { fps: 0, ms: 0 };

        const loop = () => {
          if (cancelled) return;
          frameId = requestAnimationFrame(loop);

          if (video.readyState < 2 || video.currentTime === lastVideoTime) return;
          lastVideoTime = video.currentTime;

          const t0 = performance.now();
          const result = recognizer.recognizeForVideo(video, t0);
          const t1 = performance.now();

          const top = result.gestures?.[0]?.[0];
          const label = mapLabel(top?.categoryName, top?.score);
          const state = machine.push(label, t1);

          if (state.event) {
            setFlash(state.event);
            setTimeout(() => setFlash(null), 900);
            const { armed: isArmed, target: wanted } = contextRef.current;
            logGesture({
              type: state.event,
              page: wanted === "grab" ? "send" : "receive",
              target: wanted,
              armed: isArmed,
              gestureMs: state.gestureMs,
              fps: lastPerf.fps,
              inferenceMs: lastPerf.ms,
              votes: state.votes
            });
            onEventRef.current?.(state.event);
          }

          if (state.stable !== lastStable) {
            if (isExperimentOn()) {
              logExperiment("hand_state", { from: lastStable, to: state.stable, score: top?.score ? Number(top.score.toFixed(2)) : "" });
            }
            lastStable = state.stable;
            setStable(state.stable);
          }
          if (state.primed !== lastPrimed) {
            lastPrimed = state.primed;
            setPrimed(state.primed);
          }
          onStableRef.current?.(state.stable, state.votes);

          frames += 1;
          msTotal += t1 - t0;
          if (t1 - windowStart >= 1000) {
            setVotes(state.votes);
            lastPerf = { fps: Math.round((frames * 1000) / (t1 - windowStart)), ms: Math.round(msTotal / frames) };
            setPerf(lastPerf);
            frames = 0;
            msTotal = 0;
            windowStart = t1;
          }
        };

        loop();
      } catch (error) {
        if (cancelled) return;
        stream?.getTracks().forEach((track) => track.stop()); // no gestures, so no reason to keep the camera on
        console.error("Gesture detector error:", error);
        setStatus("error");
        setErrorText(
          error?.name === "NotAllowedError"
            ? "Camera permission was denied. Allow camera access in your browser settings and reload."
            : error?.message || "Could not start the gesture camera."
        );
      }
    };

    start();

    return () => {
      cancelled = true;
      if (frameId) cancelAnimationFrame(frameId);
      stream?.getTracks().forEach((track) => track.stop());
      // The recognizer is shared and kept for the next page, so it is not closed here
    };
  }, []);

  const StepIcon = target === "grab" ? Grab : Hand;

  return (
    <section className={`gesture-panel ${target} ${armed ? "armed" : ""}`} aria-label="Gesture camera">
      <header className="gesture-head">
        <span className={`icon-tile ${target}`}>
          <Camera />
        </span>
        <div>
          <h2>Gesture camera</h2>
          <p>{hint}</p>
        </div>
        <span className={`gesture-live ${status}`}>
          {status === "running" ? "Live" : status === "loading" ? "Starting" : "Off"}
        </span>
        <button
          type="button"
          className="gesture-eye"
          onClick={toggleCamera}
          aria-pressed={showCamera}
          title={showCamera ? "Hide camera" : "Show camera"}
        >
          {showCamera ? <EyeOff size={17} /> : <Eye size={17} />}
          <span>{showCamera ? "Hide camera" : "Show camera"}</span>
        </button>
      </header>

      <div className={`gesture-video-wrap ${showCamera ? "" : "hidden-video"}`}>
        {/* The video always runs (gestures are read from it); it is only hidden from view.
            No autoPlay attribute: play() is called directly, so phones don't pause it when it is not visible. */}
        <video ref={videoRef} className="gesture-video" muted playsInline />
        {!showCamera && status === "running" && (
          <div className={`gesture-hand ${stable}`} aria-live="polite">
            <span className="gesture-hand-icon">{stable === "fist" ? <Grab size={46} /> : <Hand size={46} />}</span>
            <strong>{stable === "none" ? "Show your hand to the camera" : LABEL_TEXT[stable]}</strong>
            <small>Camera is on but hidden</small>
          </div>
        )}
        {status === "loading" && (
          <div className="gesture-cover">
            <Loader2 className="spin" size={28} />
            <span>Starting camera and gesture model…</span>
          </div>
        )}
        {status === "error" && (
          <div className="gesture-cover">
            <VideoOff size={28} />
            <span>{errorText}</span>
          </div>
        )}
        {showCamera && status === "running" && (
          <span className={`gesture-pill ${stable}`}>
            {LABEL_TEXT[stable]}
          </span>
        )}
        {flash && (
          <div className={`gesture-flash ${flash}`}>
            <StepIcon size={44} />
            {flash === "grab" ? "GRAB" : "DROP"}
          </div>
        )}
      </div>

      {status === "running" && (
        <>
          {armed ? (
            <ol className="gesture-steps" aria-label="Gesture steps">
              {STEPS[target].map((step, index) => {
                const first = index === 0;
                // Step 1 is done once the first hand state is seen; then step 2 is the one to do
                const done = first && primed === target;
                const active = first ? primed !== target : primed === target;
                return (
                  <li key={step.state} className={`${done ? "done" : ""} ${active ? "active" : ""}`}>
                    <span className="gesture-step-num">{done ? "✓" : index + 1}</span>
                    {step.text}
                  </li>
                );
              })}
            </ol>
          ) : null}
          <p className={`gesture-line ${armed ? "ready" : ""}`}>{armed ? armedText : idleText}</p>
          <div className="gesture-meter">
            <div className="gesture-votes" title="How many recent frames agree">
              <div style={{ width: `${Math.round(votes * 100)}%` }} />
            </div>
            <span>
              {perf.fps} fps · {perf.ms} ms
            </span>
          </div>
        </>
      )}
    </section>
  );
};

export default GestureDetector;
