# 🔥 Anime Donghuo

**Anime Donghuo** is a specialized, mobile-first Chinese animation (Donghua) streaming and download platform built with Next.js, React 19, Tailwind CSS, MongoDB, and Mongoose.

---

## ✨ Features

- **Cinematic Dark Theme**: Premium visual styling with fiery orange/red accents, smooth transitions, and high-res backdrops.
- **Complete Home Page**: Dynamic hero banners, latest episode releases, ongoing series, completed Donghua, movies, genre and release year filters, text search, and ranking boards.
- **Series & Movie Management**: Supports multi-season series, standalone feature films, unlimited episodes, custom titles, audio/subtitle information, and multiple video servers.
- **High-Speed Download Panel**: Visually prominent download center with unlimited download sources, Telegram links, direct downloads, and quality selectors (480p, 720p, 1080p, 2K, 4K).
- **Interactive Player Experience**: Multi-server switcher, previous/next episode navigation, autoplay toggle, picture-in-picture mini player, bookmarking (My List), and stream reporting.
- **Complete Visual Admin Dashboard**: No raw JSON editing. Visual form controls, live image previews, episode manager, Telegram broadcast tools, and stats overview.
- **AniList & MyAnimeList Metadata Importer**: Search any Donghua title and auto-fill metadata with one click.
- **Telegram Automatic Announcements**: Format-matched announcements sent via Telegram Bot API with poster images, episode details, download links, and configurable subtitle commands (`/subtitle eng`, `/subtitle indo`, `/subtitle both`).
- **Private Publishing API**: Programmatic publishing protected by API key authentication, rate limiting, and the required `AYU` security phrase check. Documented in `API-DOCUMENTATION.md`.
- **PWA & Android TWA Project**: Installable Progressive Web App with service worker offline caching plus complete Android Trusted Web Activity source code in `android/`.
- **Legal & Compliance Pages**: Dedicated About Us, Contact Us, Privacy Policy, Terms, DMCA Takedown, Disclaimer, Cookie Policy, and Community Guidelines pages.

---

## 🚀 Environment Variables

Configure the following variables in Koyeb or your `.env.local` file:

```env
# Database
MONGODB_URI=mongodb+srv://USERNAME:PASSWORD@cluster.example.mongodb.net/donghua

# Security
JWT_SECRET=at-least-32-random-characters-secret-string
ADMIN_PASSWORD=your-secure-admin-password
PUBLISH_API_KEY=your-secret-publish-api-key

# Telegram
TELEGRAM_BOT_TOKEN=123456789:ABCdefGHIjklMNOpqrSTUvwxYZ
TELEGRAM_CHANNEL_ID=@AnimeDonghuo
TELEGRAM_WEBHOOK_SECRET=optional-webhook-secret

# Public Site
NEXT_PUBLIC_SITE_NAME=Anime Donghuo
NEXT_PUBLIC_SITE_URL=https://animedonghuo.com
NEXT_PUBLIC_CONTACT_EMAIL=contact@animedonghuo.com
NEXT_PUBLIC_APK_URL=https://animedonghuo.com/app
```

---

## 🛠️ Local Development & Deployment

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Create optimized production build
npm run build

# Start production server
npm start
```

### Docker / Koyeb Deployment
The included `Dockerfile` uses a multi-stage Alpine Node.js image with Next.js standalone output for ultra-lightweight, rapid deployment on Koyeb.

---

## 📱 Android App (APK)
See the [android/README.md](android/README.md) file for instructions on building and signing the Android Trusted Web Activity APK.
