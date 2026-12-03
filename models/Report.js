import mongoose from "mongoose";

/**
 * A stream/player issue reported by a visitor from the "⚠️ Report" button.
 * These show up in Admin -> 🚩 Reports so broken players can actually be fixed.
 */
const ReportSchema = new mongoose.Schema(
  {
    seriesSlug: { type: String, required: true, index: true },
    seriesTitle: { type: String, default: "" },
    episodeNumber: { type: Number, default: null },
    contentType: { type: String, default: "series" }, // series | movie
    reason: { type: String, required: true },
    message: { type: String, default: "" },
    serverName: { type: String, default: "" },
    pageUrl: { type: String, default: "" },
    userAgent: { type: String, default: "" },
    ipHash: { type: String, default: "", index: true },
    status: {
      type: String,
      enum: ["open", "fixed", "dismissed"],
      default: "open",
      index: true,
    },
    handledAt: { type: Date, default: null },
    adminNote: { type: String, default: "" },
  },
  { timestamps: true }
);

ReportSchema.index({ status: 1, createdAt: -1 });

export default mongoose.models.Report || mongoose.model("Report", ReportSchema);
