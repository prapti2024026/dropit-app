// Quick Share: send a file without an account.
//
// The sender uploads a file and gets a short code (e.g. K7MP2Q) plus a link.
// Anyone who enters the code can download the file until it expires (24 hours by default).
// Limits are smaller than for signed-in transfers so the free database is not filled by strangers.
import express from "express";
import multer from "multer";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";

import QuickShare from "./models/QuickShare.js";
import { deleteStored, openFile, saveFile } from "./storage.js";

// No 0/O, 1/I/L, so codes are easy to read out loud and type on a phone
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const CODE_LENGTH = 6;

const makeCode = () => {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = "";
  for (let i = 0; i < CODE_LENGTH; i += 1) code += ALPHABET[bytes[i] % ALPHABET.length];
  return code;
};

const normalizeCode = (value = "") =>
  String(value)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, CODE_LENGTH);

const sha256 = (text) => crypto.createHash("sha256").update(text).digest("hex");

export function createQuickShareRouter({
  hashFile,
  makeRoomFor,
  getFileCategory,
  contentDisposition,
  createRateLimiter,
  readUserId,
  legacyDir
}) {
  const MAX_MB = Number(process.env.QUICK_MAX_MB) || 50;
  const MAX_BYTES = MAX_MB * 1024 * 1024;
  const KEEP_HOURS = Number(process.env.QUICK_KEEP_HOURS) || 24;
  // Quick shares together may use at most this much of the free database
  const BUDGET_BYTES = (Number(process.env.QUICK_BUDGET_MB) || 150) * 1024 * 1024;

  const router = express.Router();

  // Per visitor (IP): 10 new shares an hour, 40 wrong codes per 10 minutes (stops code guessing)
  const createLimiter = createRateLimiter({ windowMs: 60 * 60 * 1000, max: 10 });
  const guessLimiter = createRateLimiter({ windowMs: 10 * 60 * 1000, max: 40 });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (req, file, cb) => cb(null, os.tmpdir()),
      filename: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, "").slice(0, 16);
        cb(null, `quick-${Date.now()}-${crypto.randomBytes(6).toString("hex")}${ext}`);
      }
    }),
    limits: { fileSize: MAX_BYTES, files: 1 },
    defParamCharset: "utf8"
  });

  const usedBytes = async () => {
    const [row] = await QuickShare.aggregate([
      { $match: { expiresAt: { $gt: new Date() } } },
      { $group: { _id: null, total: { $sum: "$size" } } }
    ]);
    return row?.total || 0;
  };

  const removeShare = async (share) => {
    await deleteStored({ gridfsId: share.gridfsId }, legacyDir);
    await share.deleteOne();
  };

  const cleanup = async () => {
    const old = await QuickShare.find({ expiresAt: { $lte: new Date() } });
    for (const share of old) await removeShare(share);
    if (old.length) console.log(`Quick Share cleanup: removed ${old.length} expired shares`);
  };
  cleanup().catch((error) => console.error("Quick Share cleanup failed:", error.message));
  setInterval(() => {
    cleanup().catch((error) => console.error("Quick Share cleanup failed:", error.message));
  }, 10 * 60 * 1000).unref?.();

  const publicShare = (share) => ({
    code: share.code,
    originalName: share.originalName,
    size: share.size,
    mimeType: share.mimeType,
    fileCategory: share.fileCategory,
    isFolder: share.isFolder,
    sha256: share.sha256 || null,
    downloads: share.downloads,
    createdAt: share.createdAt,
    expiresAt: share.expiresAt
  });

  const findLive = (code) => QuickShare.findOne({ code: normalizeCode(code), expiresAt: { $gt: new Date() } });

  // Limits shown on the page before choosing a file
  router.get("/config", (req, res) => {
    res.json({ maxFileBytes: MAX_BYTES, keepHours: KEEP_HOURS });
  });

  // Create a share
  router.post("/", async (req, res) => {
    const ip = req.ip;
    const wait = createLimiter.check(ip);
    if (wait) {
      return res.status(429).json({ message: `Too many shares from this network. Try again in ${Math.ceil(wait / 60)} min.` });
    }

    const declared = Number(req.headers["content-length"]) || 0;
    if (declared > MAX_BYTES + 1024 * 1024) {
      return res.status(413).json({ message: `Quick Share files can be up to ${MAX_MB} MB. Sign in to send bigger files.` });
    }
    try {
      if ((await usedBytes()) + declared > BUDGET_BYTES || !(await makeRoomFor(declared))) {
        return res.status(507).json({ message: "Quick Share is busy right now. Try again later, or sign in to send." });
      }
    } catch (error) {
      console.error("Quick Share storage check failed:", error.message);
    }

    upload.single("file")(req, res, async (uploadError) => {
      if (uploadError) {
        const tooBig = uploadError.code === "LIMIT_FILE_SIZE";
        return res.status(tooBig ? 413 : 400).json({
          message: tooBig ? `Quick Share files can be up to ${MAX_MB} MB. Sign in to send bigger files.` : uploadError.message
        });
      }
      if (!req.file) return res.status(400).json({ message: "No file uploaded" });

      const tmpPath = req.file.path;
      const discard = () => fs.existsSync(tmpPath) && fs.unlinkSync(tmpPath);

      try {
        const serverHash = await hashFile(tmpPath);
        const clientHash = String(req.body.sha256 || "").toLowerCase();
        if (clientHash && clientHash !== serverHash) {
          discard();
          return res.status(422).json({ message: "The upload was damaged on the way. Please try again." });
        }

        const mimeType = req.file.mimetype || "application/octet-stream";
        const gridfsId = await saveFile(tmpPath, { originalName: req.file.originalname, mimeType, ownerId: "quick" });
        discard();

        const deleteKey = crypto.randomBytes(18).toString("base64url");
        let share = null;
        for (let attempt = 0; attempt < 5 && !share; attempt += 1) {
          try {
            share = await new QuickShare({
              code: makeCode(),
              gridfsId,
              originalName: req.file.originalname,
              size: req.file.size,
              mimeType,
              fileCategory: getFileCategory(mimeType, req.file.originalname),
              isFolder: req.body.isFolder === "true",
              sha256: serverHash,
              deleteKeyHash: sha256(deleteKey),
              ownerId: readUserId(req) || undefined,
              expiresAt: new Date(Date.now() + KEEP_HOURS * 60 * 60 * 1000)
            }).save();
          } catch (error) {
            if (error.code !== 11000) throw error; // 11000 = code already used, pick another
          }
        }
        if (!share) {
          await deleteStored({ gridfsId }, legacyDir);
          return res.status(500).json({ message: "Could not create a code. Please try again." });
        }

        createLimiter.fail(ip); // counts toward the hourly limit
        res.json({ success: true, share: publicShare(share), deleteKey });
      } catch (error) {
        discard();
        res.status(500).json({ message: error.message });
      }
    });
  });

  // Look up a code (file name, size, expiry)
  router.get("/:code", async (req, res) => {
    const ip = req.ip;
    const wait = guessLimiter.check(ip);
    if (wait) return res.status(429).json({ message: `Too many wrong codes. Try again in ${Math.ceil(wait / 60)} min.` });
    try {
      const share = await findLive(req.params.code);
      if (!share) {
        guessLimiter.fail(ip);
        return res.status(404).json({ message: "No file with this code. It may have expired, or the code has a typo." });
      }
      res.json({ share: publicShare(share) });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  });

  // Download the file
  router.get("/:code/file", async (req, res) => {
    const ip = req.ip;
    const wait = guessLimiter.check(ip);
    if (wait) return res.status(429).json({ message: `Too many wrong codes. Try again in ${Math.ceil(wait / 60)} min.` });
    try {
      const share = await findLive(req.params.code);
      if (!share) {
        guessLimiter.fail(ip);
        return res.status(404).json({ message: "No file with this code. It may have expired." });
      }
      const stream = await openFile({ gridfsId: share.gridfsId }, legacyDir);
      if (!stream) return res.status(410).json({ message: "This file is no longer on the server." });

      await QuickShare.updateOne({ _id: share._id }, { $inc: { downloads: 1 } });

      res.setHeader("Content-Type", share.mimeType || "application/octet-stream");
      res.setHeader("Content-Disposition", contentDisposition(share.originalName));
      res.setHeader("Content-Length", share.size);
      res.setHeader("X-File-Name", encodeURIComponent(share.originalName));
      if (share.sha256) res.setHeader("X-File-SHA256", share.sha256);
      stream.on("error", () => {
        if (!res.headersSent) res.status(500).json({ message: "Error reading file" });
      });
      stream.pipe(res);
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  });

  // Sender stops sharing early (needs the secret key returned when the share was made)
  router.delete("/:code", async (req, res) => {
    try {
      const key = String(req.headers["x-delete-key"] || "");
      const share = await QuickShare.findOne({ code: normalizeCode(req.params.code) });
      if (!share || !key || sha256(key) !== share.deleteKeyHash) {
        return res.status(404).json({ message: "Share not found" });
      }
      await removeShare(share);
      res.json({ success: true });
    } catch (error) {
      res.status(500).json({ message: error.message });
    }
  });

  return router;
}

export { normalizeCode };
