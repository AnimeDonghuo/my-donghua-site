"use client";

import { useState } from "react";

export default function VideoPlayer({ servers }) {
  const [activeIndex, setActiveIndex] = useState(0);
  const currentServer = servers?.[activeIndex];

  if (!currentServer) {
    return (
      <div className="flex aspect-video w-full items-center justify-center rounded-lg bg-zinc-900 text-zinc-400">
        No video source available for this episode.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="relative aspect-video w-full overflow-hidden rounded-lg border border-zinc-800 bg-black shadow-xl">
        <iframe
          key={currentServer.embedUrl}
          src={currentServer.embedUrl}
          title={currentServer.name}
          className="h-full w-full"
          allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
          allowFullScreen
        />
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-zinc-900/90 p-3">
        <span className="mr-2 text-xs font-bold uppercase tracking-wider text-zinc-400">
          Select Server:
        </span>
        {servers.map((server, idx) => (
          <button
            key={server.name}
            onClick={() => setActiveIndex(idx)}
            className={`rounded px-3 py-1.5 text-xs font-semibold transition ${
              idx === activeIndex
                ? "bg-amber-500 text-zinc-950"
                : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700"
            }`}
          >
            {server.name}
          </button>
        ))}
      </div>
    </div>
  );
}
