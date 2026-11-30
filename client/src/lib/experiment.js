// Experiment mode: records what happens during a user study so the paper can report
// gesture success rate, false triggers, timing and transfer speed from real sessions.
//
// Everything stays in this browser (localStorage) until the researcher exports a CSV.
// Nothing is sent to the server, and no camera images are stored: only event timings.
//
// How a session works (see the Experiment panel):
//  - The researcher fills in participant + conditions (lighting, distance, device).
//  - Before each try, press "Attempt" (or the Space key). A gesture event within
//    ATTEMPT_WINDOW_MS counts as a success for that attempt.
//  - "Non-gesture period" start/stop marks a stretch where the participant moves
//    naturally WITHOUT trying to gesture; any grab/drop in it is a false trigger.

const ENABLED_KEY = "dropit-experiment-on";
const SESSION_KEY = "dropit-experiment-session";
const LOG_KEY = "dropit-experiment-log";
const MAX_ROWS = 20000;
export const ATTEMPT_WINDOW_MS = 6000;

const safe = (fn, fallback) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

let rows = safe(() => JSON.parse(localStorage.getItem(LOG_KEY) || "[]"), []);
let session = safe(() => JSON.parse(localStorage.getItem(SESSION_KEY) || "null"), null) || {
  participant: "P01",
  lighting: "normal",
  distance: "50cm",
  device: "",
  notes: ""
};
let enabled = safe(() => localStorage.getItem(ENABLED_KEY) === "1", false);
let openAttempt = null; // { id, at, page, target }
let distractor = null; // { id, at }
let flushTimer = null;
const listeners = new Set();

const notify = () => listeners.forEach((listener) => listener());

const flush = () => {
  flushTimer = null;
  safe(() => localStorage.setItem(LOG_KEY, JSON.stringify(rows)));
};
const scheduleFlush = () => {
  if (!flushTimer) flushTimer = setTimeout(flush, 800);
};
if (typeof window !== "undefined") window.addEventListener("pagehide", flush);

export const deviceLabel = () => {
  const ua = navigator.userAgent || "";
  const kind = /Android/i.test(ua) ? "Android" : /iPhone|iPad/i.test(ua) ? "iOS" : /Windows/i.test(ua) ? "Windows" : /Mac/i.test(ua) ? "Mac" : "Other";
  const browser = /Edg\//.test(ua) ? "Edge" : /SamsungBrowser/.test(ua) ? "Samsung" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : /Firefox\//.test(ua) ? "Firefox" : "Browser";
  return `${kind} ${browser}`;
};

export const isExperimentOn = () => enabled;
export const getSession = () => ({ ...session, device: session.device || deviceLabel() });
export const getRows = () => rows;
export const onExperimentChange = (listener) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const setExperimentOn = (on) => {
  enabled = Boolean(on);
  safe(() => localStorage.setItem(ENABLED_KEY, enabled ? "1" : "0"));
  if (enabled) log("session_start");
  notify();
};

export const updateSession = (patch) => {
  session = { ...session, ...patch };
  safe(() => localStorage.setItem(SESSION_KEY, JSON.stringify(session)));
  notify();
};

// Record one event. Extra fields become CSV columns.
export function log(event, data = {}) {
  if (!enabled) return null;
  const s = getSession();
  const row = {
    time: new Date().toISOString(),
    t_ms: Math.round(performance.now()),
    participant: s.participant,
    lighting: s.lighting,
    distance: s.distance,
    device: s.device,
    page: data.page || (typeof location !== "undefined" ? location.pathname.replace("/", "") || "landing" : ""),
    event,
    ...data
  };
  rows.push(row);
  if (rows.length > MAX_ROWS) rows = rows.slice(-MAX_ROWS);
  scheduleFlush();
  notify();
  return row;
}

// ---------- attempts and non-gesture periods ----------

let attemptCounter = rows.filter((r) => r.event === "attempt").length;

export const markAttempt = ({ page, target }) => {
  if (!enabled) return;
  // An earlier attempt that never got its gesture is closed as a miss
  if (openAttempt) {
    log("attempt_result", { attempt_id: openAttempt.id, page: openAttempt.page, target: openAttempt.target, success: 0, reason: "next attempt started" });
  }
  attemptCounter += 1;
  const id = attemptCounter;
  openAttempt = { id, at: performance.now(), page, target };
  log("attempt", { attempt_id: id, page, target });
  setTimeout(() => {
    if (openAttempt && openAttempt.id === id) {
      log("attempt_result", { attempt_id: openAttempt.id, page, target, success: 0, reason: "timed out" });
      openAttempt = null;
      notify();
    }
  }, ATTEMPT_WINDOW_MS);
};

export const toggleDistractor = () => {
  if (!enabled) return;
  if (distractor) {
    log("non_gesture_end", { period_id: distractor.id, duration_ms: Math.round(performance.now() - distractor.at) });
    distractor = null;
  } else {
    const id = rows.filter((r) => r.event === "non_gesture_start").length + 1;
    distractor = { id, at: performance.now() };
    log("non_gesture_start", { period_id: id });
  }
  notify();
};

export const inDistractor = () => Boolean(distractor);
export const hasOpenAttempt = () => Boolean(openAttempt);

// Called by the gesture camera for every grab/drop it detects
export const logGesture = ({ type, page, target, armed, gestureMs, fps, inferenceMs, votes }) => {
  if (!enabled) return;
  const now = performance.now();
  const base = { gesture: type, target, armed: armed ? 1 : 0, gesture_ms: gestureMs, fps, inference_ms: inferenceMs, votes: Number(votes?.toFixed?.(2) ?? votes) };
  let attemptFields = {};
  if (openAttempt && type === openAttempt.target) {
    attemptFields = { attempt_id: openAttempt.id, reaction_ms: Math.round(now - openAttempt.at) };
    log("gesture", { ...base, ...attemptFields, page });
    log("attempt_result", { attempt_id: openAttempt.id, page, target, success: 1, reaction_ms: attemptFields.reaction_ms, gesture_ms: gestureMs });
    openAttempt = null;
    notify();
    return;
  }
  log("gesture", { ...base, page, false_trigger: distractor ? 1 : 0, period_id: distractor?.id });
};

// ---------- summary for the panel ----------

const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

export const summarize = (list = rows) => {
  const mine = list;
  const results = mine.filter((r) => r.event === "attempt_result");
  const ok = results.filter((r) => Number(r.success) === 1);
  const gestures = mine.filter((r) => r.event === "gesture");
  const falseTriggers = gestures.filter((r) => Number(r.false_trigger) === 1);
  const periods = mine.filter((r) => r.event === "non_gesture_end");
  const transfers = mine.filter((r) => r.event === "transfer_done");
  return {
    attempts: results.length,
    successes: ok.length,
    successRate: results.length ? ok.length / results.length : null,
    meanGestureMs: mean(ok.map((r) => Number(r.gesture_ms)).filter(Number.isFinite)),
    meanReactionMs: mean(ok.map((r) => Number(r.reaction_ms)).filter(Number.isFinite)),
    meanFps: mean(gestures.map((r) => Number(r.fps)).filter(Number.isFinite)),
    falseTriggers: falseTriggers.length,
    nonGestureSeconds: periods.reduce((total, r) => total + Number(r.duration_ms || 0), 0) / 1000,
    transfers: transfers.length,
    meanMBps: mean(transfers.map((r) => Number(r.mb_per_s)).filter(Number.isFinite)),
    verified: transfers.filter((r) => r.sha256_ok === 1 || r.sha256_ok === "1").length
  };
};

// ---------- export ----------

const csvCell = (value) => {
  if (value === null || value === undefined) return "";
  const text = String(value);
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
};

export const toCSV = (list = rows) => {
  const fixed = ["time", "t_ms", "participant", "lighting", "distance", "device", "page", "event"];
  const extra = [];
  for (const row of list) for (const key of Object.keys(row)) if (!fixed.includes(key) && !extra.includes(key)) extra.push(key);
  const columns = [...fixed, ...extra];
  return [columns.join(","), ...list.map((row) => columns.map((c) => csvCell(row[c])).join(","))].join("\r\n");
};

export const exportCSV = () => {
  flush();
  const blob = new Blob(["﻿" + toCSV()], { type: "text/csv;charset=utf-8" }); // BOM so Excel reads UTF-8
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  a.href = url;
  a.download = `dropit-experiment-${stamp}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
};

export const clearLog = () => {
  rows = [];
  attemptCounter = 0;
  openAttempt = null;
  distractor = null;
  flush();
  notify();
};
