# My Donghua — Original Video Streaming Catalog (Koyeb Ready)

A dark-mode, episodic video catalog built with **Next.js (App Router)** and **Tailwind CSS**, featuring multi-server iframe embeds (YouTube, Vimeo, Dailymotion), live search, genre filtering, series detail pages, and an episode switcher.

## 1. Run Locally
```bash
npm install
npm run dev
```
Open `http://localhost:3000`.

## 2. Add Your Own Videos
Edit `data/catalog.js` to add your series titles, cover image URLs, descriptions, and YouTube/Vimeo/Dailymotion embed URLs.

## 3. Deploy on Koyeb
1. Push this folder to a GitHub repository.
2. Log in to **Koyeb** -> **Create Service** -> **GitHub**.
3. Select your repository.
4. Under **Builder**, choose **Dockerfile** (uses the included `Dockerfile` on port `3000`).
5. Click **Deploy**.
