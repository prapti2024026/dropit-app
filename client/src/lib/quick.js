import axios from "axios";
import { API_URL, authHeaders } from "./api";

// Quick Share: send with a 6-letter code, no account needed (see server/quickshare.js)
export const CODE_LENGTH = 6;
const ALLOWED = /[ABCDEFGHJKMNPQRSTUVWXYZ23456789]/g;

// Keep only characters a code can contain; typing is forgiving about case, spaces and dashes
export const cleanCode = (value = "") => (String(value).toUpperCase().match(ALLOWED) || []).join("").slice(0, CODE_LENGTH);

export const shareLink = (code) => `${window.location.origin}/quick/${code}`;

// Shown before the server answers; replaced by the real limits from /api/quick/config
export const DEFAULT_LIMITS = { maxFileBytes: 50 * 1024 * 1024, keepHours: 24 };

export const quickConfig = async () => {
  const { data } = await axios.get(`${API_URL}/api/quick/config`);
  return data;
};

export const createShare = ({ file, sha256, isFolder, signal, onProgress }) => {
  const form = new FormData();
  if (sha256) form.append("sha256", sha256);
  form.append("isFolder", isFolder ? "true" : "false");
  form.append("file", file); // last, so the fields above arrive before the file bytes
  return axios
    .post(`${API_URL}/api/quick`, form, { headers: authHeaders(), signal, onUploadProgress: onProgress })
    .then((response) => response.data);
};

export const findShare = async (code) => {
  const { data } = await axios.get(`${API_URL}/api/quick/${cleanCode(code)}`);
  return data.share;
};

export const downloadShare = (code, { onProgress, signal } = {}) =>
  axios.get(`${API_URL}/api/quick/${cleanCode(code)}/file`, {
    responseType: "blob",
    signal,
    onDownloadProgress: onProgress
  });

export const stopShare = (code, deleteKey) =>
  axios.delete(`${API_URL}/api/quick/${cleanCode(code)}`, { headers: { "X-Delete-Key": deleteKey } });

// "in 23 h" / "in 40 min"
export const timeLeft = (iso) => {
  const ms = new Date(iso).getTime() - Date.now();
  if (ms <= 0) return "now";
  const minutes = Math.round(ms / 60000);
  return minutes >= 90 ? `in ${Math.round(minutes / 60)} h` : `in ${Math.max(1, minutes)} min`;
};
