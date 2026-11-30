// Run with:  node --test src/lib/experiment.test.mjs
// Checks how Experiment mode scores attempts, misses and false triggers.
import { test } from "node:test";
import assert from "node:assert/strict";

// Minimal browser stand-ins
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
globalThis.window = { addEventListener() {} };
Object.defineProperty(globalThis, "navigator", { value: { userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/130" }, configurable: true });
globalThis.location = { pathname: "/home" };

const xp = await import("./experiment.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("nothing is recorded while Experiment mode is off", () => {
  xp.log("gesture", { gesture: "grab" });
  assert.equal(xp.getRows().length, 0);
});

test("an attempt followed by the right gesture is a success with timings", () => {
  xp.setExperimentOn(true);
  xp.updateSession({ participant: "P07", lighting: "dim", distance: "1m" });
  xp.markAttempt({ page: "send", target: "grab" });
  xp.logGesture({ type: "grab", page: "send", target: "grab", armed: true, gestureMs: 640, fps: 24, inferenceMs: 18, votes: 0.83 });
  const result = xp.getRows().find((r) => r.event === "attempt_result");
  assert.equal(result.success, 1);
  assert.equal(result.gesture_ms, 640);
  assert.ok(result.reaction_ms >= 0);
  assert.equal(result.participant, "P07");
  assert.equal(result.lighting, "dim");
  assert.equal(result.device, "Android Chrome");
});

test("a new attempt closes an unanswered one as a miss", () => {
  xp.markAttempt({ page: "send", target: "grab" });
  xp.markAttempt({ page: "send", target: "grab" });
  const misses = xp.getRows().filter((r) => r.event === "attempt_result" && r.success === 0);
  assert.equal(misses.length, 1);
  assert.equal(misses[0].reason, "next attempt started");
});

test("an attempt with no gesture times out as a miss", async () => {
  xp.clearLog();
  const realWindow = xp.ATTEMPT_WINDOW_MS;
  assert.equal(realWindow, 6000);
  xp.markAttempt({ page: "receive", target: "drop" });
  await sleep(6100);
  const r = xp.getRows().find((row) => row.event === "attempt_result");
  assert.equal(r.success, 0);
  assert.equal(r.reason, "timed out");
});

test("gestures during a non-gesture period are false triggers", () => {
  xp.clearLog();
  xp.toggleDistractor();
  xp.logGesture({ type: "grab", page: "send", target: "grab", armed: false, gestureMs: 300, fps: 20, inferenceMs: 20, votes: 0.7 });
  xp.toggleDistractor();
  const s = xp.summarize();
  assert.equal(s.falseTriggers, 1);
  assert.equal(s.attempts, 0);
});

test("summary and CSV export", () => {
  xp.clearLog();
  xp.markAttempt({ page: "send", target: "grab" });
  xp.logGesture({ type: "grab", page: "send", target: "grab", armed: true, gestureMs: 500, fps: 30, inferenceMs: 15, votes: 0.9 });
  xp.markAttempt({ page: "send", target: "grab" });
  xp.markAttempt({ page: "send", target: "grab" }); // previous one missed
  xp.log("transfer_done", { direction: "send", route: "server", bytes: 1048576, transfer_ms: 500, mb_per_s: 2, sha256_ok: 1 });
  const s = xp.summarize();
  assert.equal(s.attempts, 2);
  assert.equal(s.successes, 1);
  assert.equal(s.successRate, 0.5);
  assert.equal(s.meanGestureMs, 500);
  assert.equal(s.transfers, 1);
  assert.equal(s.verified, 1);
  const csv = xp.toCSV();
  const [header, ...lines] = csv.split("\r\n");
  assert.ok(header.startsWith("time,t_ms,participant,lighting,distance,device,page,event"));
  assert.ok(header.includes("gesture_ms") && header.includes("mb_per_s") && header.includes("success"));
  assert.equal(lines.length, xp.getRows().length);
  // values with commas are quoted
  xp.log("transfer_error", { message: 'Failed, "bad" network' });
  assert.ok(xp.toCSV().includes('"Failed, ""bad"" network"'));
});
