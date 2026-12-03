import mongoose from "mongoose";

const ServerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    embedUrl: { type: String, required: true, trim: true },
    type: { type: String, default: "embed" }, // embed, iframe, direct
  },
  { _id: false }
);

const DownloadServerSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true }, // e.g. "Telegram", "Fast Direct", "Mega Mirror"
    url: { type: String, required: true, trim: true },
    quality: { type: String, default: "1080p" }, // "480p", "720p", "1080p", "2K", "4K"
    type: { type: String, default: "telegram" }, // "telegram", "direct", "external"
    format: { type: String, default: "MKV" }, // "MKV", "MP4"
    size: { type: String, default: "" }, // e.g. "450 MB"
  },
  { _id: false }
);

const EpisodeSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true },
    season: { type: Number, default: 1 },
    title: { type: String, default: "", trim: true },
    releasedAt: { type: String, default: "" },
    subtitle: { type: String, default: "English" }, // "English", "Indonesian", "Both"
    quality: { type: String, default: "4K" }, // "480p", "720p", "1080p", "4K"
    synopsis: { type: String, default: "" },
    views: { type: Number, default: 0 },
    servers: { type: [ServerSchema], default: [] },
    downloadServers: { type: [DownloadServerSchema], default: [] },
    telegramAnnounced: { type: Boolean, default: false },
    telegramMessageId: { type: String, default: "" },
    addedAt: { type: Date, default: Date.now },
    // Episodes imported in bulk (mass batch / backfill) are old content: they are
    // kept out of "Latest Releases" so an old show never jumps back to the top.
    hiddenFromLatest: { type: Boolean, default: false },
  },
  { _id: false }
);

const SeriesSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      index: true,
      trim: true,
      lowercase: true,
    },
    title: { type: String, required: true, trim: true, index: true },
    altTitle: { type: String, default: "", trim: true },
    contentType: {
      type: String,
      enum: ["series", "movie"],
      default: "series",
      index: true,
    },
    cover: { type: String, default: "", trim: true }, // poster image URL
    banner: { type: String, default: "", trim: true }, // hero banner image URL
    status: {
      type: String,
      enum: ["Ongoing", "Completed", "Upcoming"],
      default: "Ongoing",
      index: true,
    },
    type: { type: String, default: "3D Donghua" }, // "3D Donghua", "2D Donghua", "Movie", etc.
    releaseYear: { type: Number, default: () => new Date().getFullYear(), index: true },
    studio: { type: String, default: "", trim: true },
    genres: { type: [String], default: [], index: true },
    rating: { type: String, default: "9.0" },
    featured: { type: Boolean, default: false, index: true },
    synopsis: { type: String, default: "" },
    subtitle: { type: String, default: "English" }, // Subtitle info for movie or default
    quality: { type: String, default: "4K" }, // Default quality
    published: { type: Boolean, default: true, index: true },
    totalSeasons: { type: Number, default: 1 },
    views: { type: Number, default: 0 },
    // For series:
    episodes: { type: [EpisodeSchema], default: [] },
    // For standalone movies:
    streamingServers: { type: [ServerSchema], default: [] },
    downloadServers: { type: [DownloadServerSchema], default: [] },
    telegramAnnounced: { type: Boolean, default: false },
    telegramMessageId: { type: String, default: "" },
  },
  { timestamps: true }
);

// Helpful text search index
SeriesSchema.index({ title: "text", altTitle: "text", synopsis: "text" });

export default mongoose.models.Series || mongoose.model("Series", SeriesSchema);
