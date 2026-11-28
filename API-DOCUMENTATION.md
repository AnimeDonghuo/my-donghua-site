# Anime Donghuo — Private Publishing API Documentation

The Anime Donghuo Private Publishing API provides secure programmatic access to create, update, manage, and announce series, movies, and episodes without accessing the web UI.

---

## 1. Security & Authentication Requirements

Every request to the Private Publishing API **MUST** fulfill two security criteria:

1. **API Key Authentication**:
   - Sent via header `X-API-Key: <YOUR_PUBLISH_API_KEY>` or `Authorization: Bearer <YOUR_PUBLISH_API_KEY>`.
   - Configured securely on the server via `PUBLISH_API_KEY` in environment variables.
2. **AYU Phrase Verification**:
   - Sent via header `X-AYU-Phrase: AYU` (or `X-AYU: AYU`, or JSON field `"ayuPhrase": "AYU"`).
   - Both factors must be present. A request with only the API key or only the AYU phrase will be rejected with `401` or `403`.
3. **Rate Limiting**:
   - Enforced at 30 requests per minute per IP address. Exceeding requests receive `429 Too Many Requests`.

---

## 2. Base Endpoint

```http
POST /api/publish
Content-Type: application/json
X-API-Key: <PUBLISH_API_KEY>
X-AYU-Phrase: AYU
```

---

## 3. Supported Actions

### A. Create a New Series (`action: "create_series"`)

Creates a new Donghua series entry with full metadata.

#### Request Body
```json
{
  "action": "create_series",
  "title": "Battle Through the Heavens Season 5",
  "altTitle": "Doupo Cangqiong: Nian Fan",
  "slug": "battle-through-the-heavens-season-5",
  "cover": "https://images.unsplash.com/photo-1578632767115-351597cf2477?w=600&q=80",
  "banner": "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=1400&q=80",
  "status": "Ongoing",
  "type": "3D Donghua",
  "releaseYear": 2026,
  "studio": "Motion Magic",
  "genres": ["Action", "Cultivation", "Fantasy"],
  "rating": "9.8",
  "synopsis": "Xiao Yan continues his ascent across the Dou Qi continent...",
  "subtitle": "English",
  "quality": "4K",
  "totalSeasons": 5,
  "featured": true,
  "announce": true
}
```

#### Example cURL
```bash
curl -X POST https://your-domain.com/api/publish \
  -H "Content-Type: application/json" \
  -H "X-API-Key: YOUR_PUBLISH_API_KEY" \
  -H "X-AYU-Phrase: AYU" \
  -d '{
    "action": "create_series",
    "title": "A Will Eternal Season 3",
    "status": "Ongoing",
    "releaseYear": 2026,
    "genres": ["Action", "Comedy", "Cultivation"],
    "rating": "9.5",
    "announce": false
  }'
```

---

### B. Create a Movie (`action: "create_movie"`)

Creates a standalone Donghua feature film with streaming and download servers.

#### Request Body
```json
{
  "action": "create_movie",
  "title": "Shrouding the Heavens: The Origin",
  "altTitle": "Zhe Tian Movie",
  "slug": "shrouding-the-heavens-the-origin",
  "cover": "https://images.unsplash.com/photo-1518709268805-4e9042af9f23?w=600&q=80",
  "banner": "https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1400&q=80",
  "releaseYear": 2025,
  "studio": "Sparkly Key",
  "genres": ["Fantasy", "Action"],
  "rating": "9.3",
  "synopsis": "A cinematic feature film exploring the ancient dragon coffins.",
  "subtitle": "English",
  "quality": "4K",
  "streamingServers": [
    { "name": "Movie Server 1 (4K Ultra)", "embedUrl": "https://www.youtube.com/embed/dQw4w9WgXcQ" }
  ],
  "downloadServers": [
    {
      "name": "Telegram 4K Movie File",
      "url": "https://t.me/AnimeDonghuo",
      "quality": "4K",
      "type": "telegram",
      "format": "MKV"
    }
  ],
  "announce": true
}
```

---

### C. Add / Update an Episode (`action: "add_episode"`)

Appends a new episode or updates an existing episode by number. Supports unlimited player servers and download servers.

#### Request Body
```json
{
  "action": "add_episode",
  "seriesSlug": "battle-through-the-heavens-season-5",
  "number": 105,
  "season": 5,
  "title": "The Heavenly Flame Climax",
  "releasedAt": "Today",
  "subtitle": "English",
  "quality": "4K",
  "servers": [
    { "name": "Server 1 (Fast HD)", "embedUrl": "https://www.youtube.com/embed/dQw4w9WgXcQ" },
    { "name": "Server 2 (VIP Stream)", "embedUrl": "https://player.vimeo.com/video/76979871" }
  ],
  "downloadServers": [
    {
      "name": "Telegram Direct File",
      "url": "https://t.me/AnimeDonghuo",
      "quality": "4K",
      "type": "telegram",
      "format": "MKV",
      "size": "1.2 GB"
    },
    {
      "name": "Direct Download 1080p",
      "url": "https://t.me/AnimeDonghuo",
      "quality": "1080p",
      "type": "direct",
      "format": "MP4",
      "size": "650 MB"
    }
  ],
  "announce": true
}
```

---

### D. Update Content Metadata (`action: "update_content"`)

Updates any field of an existing series or movie.

#### Request Body
```json
{
  "action": "update_content",
  "slug": "battle-through-the-heavens-season-5",
  "rating": "9.9",
  "status": "Ongoing",
  "featured": true
}
```

---

### E. Publish / Unpublish Content (`action: "publish_content"`)

Toggles visibility on the public website.

#### Request Body
```json
{
  "action": "publish_content",
  "slug": "battle-through-the-heavens-season-5",
  "published": true
}
```

---

### F. Trigger Telegram Announcement (`action: "announce_telegram"`)

Manually broadcasts an announcement to the configured Telegram channel using the exact Anime Donghuo format.

#### Request Body
```json
{
  "action": "announce_telegram",
  "slug": "battle-through-the-heavens-season-5",
  "episodeNumber": 105
}
```

---

## 4. Response Codes

- `200 OK`: Request succeeded.
- `201 Created`: Content successfully created.
- `400 Bad Request`: Missing required fields or invalid payload.
- `401 Unauthorized`: Missing API key.
- `403 Forbidden`: Invalid API key or missing AYU phrase.
- `404 Not Found`: Series, movie, or episode does not exist.
- `429 Too Many Requests`: Rate limit reached.
- `500 Internal Server Error`: Server failure.
