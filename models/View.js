import mongoose from "mongoose";

/**
 * One row per (series, episode, viewer) that has already been counted.
 *
 * Why this exists: the view counter used to rely on an in-memory rate limiter,
 * which is wiped on every deploy/restart and is not shared between server
 * instances. So the same person was counted again after each restart — the
 * "it counts me every time I open" complaint. This collection is persistent, so
 * a view is counted once per person per episode no matter how many times they
 * reload, or how many times the site redeploys.
 *
 * `key` is a salted hash of the visitor's address + browser (lib/client-ip.js),
 * never the raw IP. `expiresAt` lets Mongo delete old rows automatically, so the
 * collection cannot grow forever.
 */
const ViewSchema = new mongoose.Schema(
  {
    slug: { type: String, required: true, index: true },
    ep: { type: Number, default: 0 },
    key: { type: String, required: true },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true }
);

// A unique (slug, ep, key) is what makes "count once" atomic: two tabs opening
// at the same moment cannot both insert.
ViewSchema.index({ slug: 1, ep: 1, key: 1 }, { unique: true });
// TTL: rows disappear on their own once they no longer matter.
ViewSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export default mongoose.models.View || mongoose.model("View", ViewSchema);
