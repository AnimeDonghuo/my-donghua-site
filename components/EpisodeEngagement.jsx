"use client";

import { useState, useEffect } from "react";

function formatViews(n) {
  const num = Number(n || 0);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  return String(num);
}

/**
 * Displays live episode/post view count + optional comment jump pill and records 1 view on mount.
 */
export function EpisodeStatsBar({
  slug,
  episodeNumber,
  initialViews = 0,
  initialSeriesViews = 0,
  isMovie = false,
  seriesOnly = false,
  showCommentJump = true,
}) {
  const [views, setViews] = useState(Number(initialViews || 0));
  const [seriesViews, setSeriesViews] = useState(Number(initialSeriesViews || 0));

  useEffect(() => {
    if (!slug) return;
    let cancelled = false;

    // One attempt per browser session, per episode. Scrolling, re-rendering or
    // navigating back to the page in the same tab never sends another view — the
    // server also refuses repeats, so the two together make a count trustworthy.
    const ep = Number(episodeNumber || 1);
    const marker = `view_sent:${slug}:${seriesOnly ? "series" : ep}`;
    let alreadySent = false;
    try {
      alreadySent = sessionStorage.getItem(marker) === "1";
    } catch {
      alreadySent = false;
    }

    const send = async () => {
      try {
        const r = await fetch("/api/episodes/views", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ slug, episodeNumber: ep, seriesOnly: Boolean(seriesOnly) }),
        });
        if (!r.ok) return false;
        const data = await r.json().catch(() => null);
        if (cancelled || !data) return true;
        if (typeof data.views === "number") setViews(data.views);
        if (typeof data.seriesViews === "number") setSeriesViews(data.seriesViews);
        try {
          sessionStorage.setItem(marker, "1");
        } catch {}
        return true;
      } catch {
        return false;
      }
    };

    // Never marked, or a previous attempt failed (nothing to lose by retrying).
    if (!alreadySent) {
      send().then((okCounted) => {
        // A network blip must not cost the view: try once more, quietly.
        if (!okCounted && !cancelled) setTimeout(() => !cancelled && send(), 2500);
      });
    } else {
      // Already counted in this session: read the number, do not add to it.
      fetch(`/api/episodes/views?slug=${encodeURIComponent(slug)}&ep=${ep}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (cancelled || !data) return;
          if (typeof data.views === "number") setViews(data.views);
          if (typeof data.seriesViews === "number") setSeriesViews(data.seriesViews);
        })
        .catch(() => {});
    }

    return () => {
      cancelled = true;
    };
  }, [slug, episodeNumber, seriesOnly]);

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs shrink-0">
      <span
        className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 border border-orange-500/40 px-2.5 py-1 font-bold text-white shadow-sm"
        title={
          !isMovie && !seriesOnly && seriesViews > views
            ? `${views.toLocaleString()} episode views · ${seriesViews.toLocaleString()} total series views`
            : `${views.toLocaleString()} views`
        }
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="h-3.5 w-3.5 text-orange-400 shrink-0"
          aria-hidden="true"
        >
          <path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" />
          <circle cx="12" cy="12" r="3" />
        </svg>
        <span suppressHydrationWarning>{formatViews(views)}</span>
        <span className="text-zinc-300 font-semibold">{views === 1 ? "View" : "Views"}</span>
      </span>

      {showCommentJump && (
        <a
          href="#episode-comments"
          className="inline-flex items-center gap-1.5 rounded-md bg-zinc-900 border border-zinc-700 px-2.5 py-1 font-bold text-zinc-200 hover:border-orange-500 hover:text-orange-400 transition"
        >
          <span>💬</span>
          <span>Comments</span>
        </a>
      )}
    </div>
  );
}

function formatTimeAgo(dateInput) {
  if (!dateInput) return "Just now";
  const ts = new Date(dateInput).getTime();
  if (!Number.isFinite(ts)) return "Recent";
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  const diffMo = Math.floor(diffDay / 30);
  if (diffMo < 12) return `${diffMo}mo ago`;
  return `${Math.floor(diffDay / 365)}y ago`;
}

function avatarColorClass(name = "") {
  const palette = [
    "from-orange-600 to-red-600",
    "from-amber-500 to-orange-600",
    "from-emerald-600 to-teal-600",
    "from-blue-600 to-indigo-600",
    "from-purple-600 to-pink-600",
    "from-rose-600 to-red-700",
  ];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return palette[hash % palette.length];
}

/**
 * Public Episode Comments Section:
 * - Anyone can write & view public comments on every episode/movie
 * - Remembers the user's chosen display name in localStorage for convenience
 * - ONLY the logged-in site admin (`isAdmin === true` verified via HTTP-only JWT cookie)
 *   sees & can trigger the Delete / Remove button
 */
export default function EpisodeEngagement({
  slug,
  seriesTitle,
  episodeNumber,
  isMovie = false,
}) {
  const [comments, setComments] = useState([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [authorName, setAuthorName] = useState("");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState({ text: "", type: "" });
  const [confirmDeleteId, setConfirmDeleteId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);

  // Restore saved nickname from localStorage
  useEffect(() => {
    try {
      const savedName = localStorage.getItem("donghua_comment_name");
      if (savedName) setAuthorName(savedName);
    } catch {
      // ignore storage restrictions
    }
  }, []);

  // Fetch public comments + admin status
  useEffect(() => {
    if (!slug || !episodeNumber) return;
    let cancelled = false;
    setLoading(true);

    fetch(
      `/api/comments?slug=${encodeURIComponent(slug)}&ep=${encodeURIComponent(episodeNumber)}`,
      { cache: "no-store" }
    )
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        setComments(Array.isArray(data?.comments) ? data.comments : []);
        setIsAdmin(Boolean(data?.isAdmin));
      })
      .catch(() => {
        if (!cancelled) setComments([]);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [slug, episodeNumber]);

  async function handlePostComment(e) {
    e.preventDefault();
    const trimmedMsg = message.trim();
    const trimmedName = authorName.trim();
    if (!trimmedMsg) {
      setFeedback({ text: "Please enter a comment first.", type: "error" });
      return;
    }

    setSubmitting(true);
    setFeedback({ text: "", type: "" });

    try {
      if (trimmedName) {
        try {
          localStorage.setItem("donghua_comment_name", trimmedName);
        } catch {}
      }

      const res = await fetch("/api/comments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          seriesSlug: slug,
          seriesTitle,
          episodeNumber: Number(episodeNumber),
          authorName: trimmedName || (isAdmin ? "Admin" : "Donghua Fan"),
          message: trimmedMsg,
        }),
      });

      const data = await res.json();
      setSubmitting(false);

      if (!res.ok) {
        setFeedback({ text: data.error || "Could not post comment.", type: "error" });
        return;
      }

      if (data.comment) {
        setComments((prev) => [data.comment, ...prev]);
      }
      setMessage("");
      setFeedback({ text: "Comment posted!", type: "success" });
      setTimeout(() => setFeedback({ text: "", type: "" }), 3000);
    } catch (err) {
      setSubmitting(false);
      setFeedback({ text: err.message || "Network error posting comment.", type: "error" });
    }
  }

  async function handleAdminDelete(commentId) {
    setDeletingId(commentId);
    try {
      const res = await fetch(`/api/comments?id=${encodeURIComponent(commentId)}`, {
        method: "DELETE",
      });
      const data = await res.json();
      setDeletingId(null);
      setConfirmDeleteId(null);

      if (!res.ok) {
        setFeedback({ text: data.error || "Failed to delete comment.", type: "error" });
        return;
      }

      setComments((prev) => prev.filter((c) => c._id !== commentId));
    } catch (err) {
      setDeletingId(null);
      setFeedback({ text: err.message || "Failed to delete comment.", type: "error" });
    }
  }

  return (
    <section
      id="episode-comments"
      className="rounded-2xl border border-zinc-800 bg-zinc-950 p-5 sm:p-6 shadow-xl space-y-5 scroll-mt-20"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 pb-3">
        <div className="flex items-center gap-2.5">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-r from-orange-600 to-red-600 text-xs font-black text-white shadow">
            💬
          </span>
          <div>
            <h2 className="text-sm sm:text-base font-black uppercase tracking-wider text-white">
              {isMovie ? "Movie Comments" : `Episode ${episodeNumber} Comments`}{" "}
              <span className="text-orange-400">({comments.length})</span>
            </h2>
            <p className="text-[11px] text-zinc-400">
              Share your thoughts with the community — public discussion
            </p>
          </div>
        </div>

        {isAdmin && (
          <span className="rounded-md border border-orange-500/40 bg-orange-950/40 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-orange-300">
            🛡️ Admin Moderation Active
          </span>
        )}
      </div>

      {/* Comment Composer Form */}
      <form onSubmit={handlePostComment} className="space-y-3 rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="sm:col-span-1">
            <label className="mb-1 block text-[11px] font-bold uppercase tracking-wider text-zinc-400">
              Your Name
            </label>
            <input
              type="text"
              maxLength={40}
              placeholder={isAdmin ? "Admin" : "Your nickname (e.g. Xiao Yan)"}
              value={authorName}
              onChange={(e) => setAuthorName(e.target.value)}
              className="w-full rounded-xl border border-zinc-800 bg-zinc-950 px-3 py-2 text-xs text-white placeholder-zinc-500 focus:border-orange-500 focus:outline-none"
            />
          </div>
          <div className="sm:col-span-2 flex items-end">
            <p className="text-[11px] text-zinc-500">
              Be respectful &amp; avoid unmarked major spoilers so everyone can enjoy the episode.
            </p>
          </div>
        </div>

        <div>
          <textarea
            rows={3}
            maxLength={1000}
            required
            placeholder={
              isMovie
                ? `Write your comment about ${seriesTitle}...`
                : `What did you think of Episode ${episodeNumber}?`
            }
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            className="w-full resize-y rounded-xl border border-zinc-800 bg-zinc-950 px-3.5 py-2.5 text-xs sm:text-sm text-white placeholder-zinc-500 focus:border-orange-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-500">{message.length}/1000</span>

          <div className="flex items-center gap-3">
            {feedback.text && (
              <span
                className={`text-xs font-bold ${
                  feedback.type === "error" ? "text-red-400" : "text-emerald-400"
                }`}
              >
                {feedback.text}
              </span>
            )}
            <button
              type="submit"
              disabled={submitting || !message.trim()}
              className="rounded-xl bg-gradient-to-r from-orange-600 to-red-600 px-5 py-2 text-xs font-extrabold text-white shadow-lg shadow-orange-600/25 transition hover:from-orange-500 hover:to-red-500 disabled:opacity-50"
            >
              {submitting ? "Posting..." : "Post Comment"}
            </button>
          </div>
        </div>
      </form>

      {/* Public Comments List */}
      <div className="space-y-3">
        {loading ? (
          <div className="rounded-xl border border-zinc-800/60 bg-zinc-900/30 p-6 text-center text-xs text-zinc-400">
            Loading comments...
          </div>
        ) : comments.length === 0 ? (
          <div className="rounded-xl border border-zinc-800/60 bg-zinc-900/30 p-8 text-center">
            <p className="text-sm font-bold text-zinc-200">No comments yet</p>
            <p className="mt-1 text-xs text-zinc-500">
              Be the first to share your reaction to {isMovie ? seriesTitle : `Episode ${episodeNumber}`}!
            </p>
          </div>
        ) : (
          comments.map((c) => {
            const initial = String(c.authorName || "D").trim().charAt(0).toUpperCase() || "D";
            return (
              <div
                key={c._id}
                className="flex gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-3.5 sm:p-4 transition hover:border-zinc-700/80"
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br ${
                    c.isAdminAuthor
                      ? "from-amber-500 to-red-600 ring-2 ring-amber-400/50"
                      : avatarColorClass(c.authorName)
                  } text-xs font-black text-white shadow`}
                >
                  {initial}
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs sm:text-sm font-bold text-white">
                        {c.authorName || "Donghua Fan"}
                      </span>
                      {c.isAdminAuthor && (
                        <span className="rounded bg-gradient-to-r from-orange-600 to-red-600 px-1.5 py-0.5 text-[9px] font-black uppercase text-white">
                          ADMIN
                        </span>
                      )}
                      <span className="text-[11px] text-zinc-500">
                        {formatTimeAgo(c.createdAt)}
                      </span>
                    </div>

                    {/* Admin-ONLY Delete Controls (Invisible to regular public visitors) */}
                    {isAdmin && (
                      <div className="flex items-center gap-1.5">
                        {confirmDeleteId === c._id ? (
                          <>
                            <button
                              type="button"
                              disabled={deletingId === c._id}
                              onClick={() => handleAdminDelete(c._id)}
                              className="rounded-md bg-red-600 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-red-500 disabled:opacity-50"
                            >
                              {deletingId === c._id ? "Removing..." : "Confirm Remove"}
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-md bg-zinc-800 px-2 py-1 text-[11px] text-zinc-300 hover:text-white"
                            >
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(c._id)}
                            className="rounded-md border border-red-900/60 bg-red-950/60 px-2.5 py-1 text-[11px] font-semibold text-red-300 hover:bg-red-900/70 transition"
                            title="Admin only: remove this public comment"
                          >
                            🗑 Remove
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  <p className="mt-1.5 whitespace-pre-wrap break-words text-xs sm:text-sm leading-relaxed text-zinc-200">
                    {c.message}
                  </p>
                </div>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
