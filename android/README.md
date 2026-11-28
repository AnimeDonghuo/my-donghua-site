# Anime Donghuo — Android TWA Application Project

This folder contains the complete, ready-to-build Android Trusted Web Activity (TWA) application for **Anime Donghuo**.

A Trusted Web Activity (TWA) displays your full-featured Progressive Web App (PWA) inside a native Android application wrapper with:
- Zero address bar (full immersive native experience)
- Digital Asset Links URL verification
- Picture-in-picture mini-player support
- Shared cookies and localStorage with Chrome
- No admin secrets or API keys stored in client code

---

## Prerequisites to Build APK

1. **Android Studio** (Hedgehog 2023.1.1 or later) OR the standalone **Android SDK Command-line Tools** with JDK 17+.
2. Keystore for signing the release APK.

---

## Build Steps

### Step 1: Generate Release Keystore (if you do not have one)
```bash
keytool -genkey -v -keystore animedonghuo-release-key.jks \
  -keyalg RSA -keysize 2048 -validity 10000 \
  -alias animedonghuo
```

### Step 2: Get SHA-256 Fingerprint for Digital Asset Links
```bash
keytool -list -v -keystore animedonghuo-release-key.jks -alias animedonghuo
```
Copy the **SHA256 Fingerprint** (e.g. `14:6D:E9:...`) and paste it into:
- `public/.well-known/assetlinks.json` in your website root
- `android/app/build.gradle` under `manifestPlaceholders.assetStatements`

### Step 3: Build the Signed APK
Inside this `android/` directory:

```bash
# Using Gradle wrapper or local gradle:
gradle assembleRelease
```

Or open the `android/` folder in **Android Studio**:
1. Click **Build** > **Generate Signed Bundle / APK...**
2. Choose **APK**
3. Select your `animedonghuo-release-key.jks`
4. Choose `release` build type with V1 and V2 signatures checked
5. Click **Finish**

The signed APK will be output at:
`android/app/build/outputs/apk/release/app-release.apk`

---

## Verifying Digital Asset Links
Once your website is deployed with HTTPS, Google Chrome will automatically verify the Digital Asset Links file at:
`https://your-domain.com/.well-known/assetlinks.json`
When verified, the browser URL bar will disappear completely, providing a 100% native app experience.
