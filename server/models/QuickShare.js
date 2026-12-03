import mongoose from "mongoose";

// A file shared with a short code, no account needed (like codeshare.io).
// Anyone with the code can download it until it expires.
const quickShareSchema = new mongoose.Schema({
  code: { type: String, required: true, unique: true }, // e.g. "K7MP2Q"
  gridfsId: { type: mongoose.Schema.Types.ObjectId, required: true },
  originalName: { type: String, required: true },
  size: { type: Number, required: true },
  mimeType: { type: String, required: true },
  fileCategory: { type: String },
  isFolder: { type: Boolean, default: false },
  sha256: { type: String },

  // SHA-256 of the secret the sender got back; lets that sender delete the share early
  deleteKeyHash: { type: String, required: true },
  // Set when a logged-in user created it (optional)
  ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },

  downloads: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now },
  expiresAt: { type: Date, required: true }
});

quickShareSchema.index({ expiresAt: 1 });

export default mongoose.model("QuickShare", quickShareSchema);
