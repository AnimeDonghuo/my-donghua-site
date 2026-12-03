import mongoose from "mongoose";

const CommentSchema = new mongoose.Schema(
  {
    seriesSlug: {
      type: String,
      required: true,
      index: true,
      trim: true,
      lowercase: true,
    },
    seriesTitle: {
      type: String,
      default: "",
      trim: true,
    },
    episodeNumber: {
      type: Number,
      required: true,
      index: true,
    },
    authorName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 40,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 1000,
    },
    isAdminAuthor: {
      type: Boolean,
      default: false,
    },
  },
  { timestamps: true }
);

CommentSchema.index({ seriesSlug: 1, episodeNumber: 1, createdAt: -1 });

export default mongoose.models.Comment || mongoose.model("Comment", CommentSchema);
