// Loads the MediaPipe gesture model once and keeps it for the whole visit.
// Before this, every visit to Send or Receive downloaded, compiled and set up
// the ~17 MB model again, which took several seconds on phones.
import { FilesetResolver, GestureRecognizer } from "@mediapipe/tasks-vision";

// WASM files are copied into /public/mediapipe/wasm by `npm install` (see scripts/prepare-mediapipe.mjs).
// If that folder is missing, the CDN copy is used instead.
const LOCAL_WASM = `${import.meta.env.BASE_URL}mediapipe/wasm`;
const CDN_WASM = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.2.3/wasm";

// Built-in MediaPipe gesture model (labels include Closed_Fist, Open_Palm, None).
// `npm install` tries to save a copy in public/models so the app does not depend on Google's server.
// A custom DropIt model trained with MediaPipe Model Maker can be used by setting VITE_GESTURE_MODEL_URL.
const MODEL_URLS = [
  import.meta.env.VITE_GESTURE_MODEL_URL,
  `${import.meta.env.BASE_URL}models/gesture_recognizer.task`,
  "https://storage.googleapis.com/mediapipe-tasks/gesture_recognizer/gesture_recognizer.task",
  "https://storage.googleapis.com/mediapipe-models/gesture_recognizer/gesture_recognizer/float16/1/gesture_recognizer.task"
].filter(Boolean);

const createRecognizer = async () => {
  let lastError;
  for (const wasmBase of [LOCAL_WASM, CDN_WASM]) {
    let vision;
    try {
      vision = await FilesetResolver.forVisionTasks(wasmBase);
    } catch (error) {
      lastError = error;
      continue;
    }
    for (const modelAssetPath of MODEL_URLS) {
      for (const delegate of ["GPU", "CPU"]) {
        try {
          return await GestureRecognizer.createFromOptions(vision, {
            baseOptions: { modelAssetPath, delegate },
            runningMode: "VIDEO",
            numHands: 1
          });
        } catch (error) {
          lastError = error;
        }
      }
    }
  }
  const error = new Error("Could not load the gesture model. Check the internet connection and reload.");
  error.cause = lastError;
  throw error;
};

let pending = null;

// Shared recognizer. The first call loads it; later calls get the same one at once.
export function getRecognizer() {
  if (!pending) {
    pending = createRecognizer().catch((error) => {
      pending = null; // let the next page try again
      throw error;
    });
  }
  return pending;
}

// Start loading in the background (e.g. on the Home page) so the camera is ready instantly later.
export function warmUpRecognizer() {
  if (pending || typeof window === "undefined") return;
  const begin = () => getRecognizer().catch(() => {});
  if ("requestIdleCallback" in window) window.requestIdleCallback(begin, { timeout: 2500 });
  else setTimeout(begin, 800);
}
