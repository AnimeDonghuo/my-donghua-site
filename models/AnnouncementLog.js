import mongoose from "mongoose";

const AnnouncementLogSchema = new mongoose.Schema(
  {
    title: { type: String, required: true },
    contentType: { type: String, default: "series" }, // series, movie, episode
    seriesSlug: { type: String, default: "" },
    episodeNumber: { type: Number, default: null },
    season: { type: Number, default: 1 },
    channelId: { type: String, required: true },
    messageId: { type: String, default: "" },
    status: { type: String, enum: ["success", "failed", "pending"], default: "pending" },
    errorMessage: { type: String, default: "" },
    payloadPreview: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.models.AnnouncementLog || mongoose.model("AnnouncementLog", AnnouncementLogSchema);
