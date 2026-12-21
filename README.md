# Jiddah Stamp

Offline browser app for placing a dated digital school stamp onto PDF, JPG, and PNG files.

- Everything runs locally in your browser — documents and stamp files never leave the device.
- Works fully offline after first load (PWA precaching includes `stamp.enc`, the `pdf.js` legacy worker, cMaps, and standard fonts).
- Word documents (`.doc` / `.docx`) are not supported directly: save them as PDF first, then open the PDF here.

## Setup: encrypt the school stamp

Keep your real `*.stamp.svg` outside the repository (`.gitignore` excludes `*.stamp.svg` except [`samples/sample.stamp.svg`](samples/sample.stamp.svg)). Before deploying, encrypt it once into `public/stamp.enc`:

```bash
npm run encrypt-stamp -- /path/to/your.stamp.svg
```

- Prompts for a hidden passphrase (typed twice, minimum 16 characters).
- Encrypts using PBKDF2-SHA256 (600,000 iterations, random 16-byte salt and 12-byte IV) + AES-256-GCM.
- Commit `public/stamp.enc` (never commit the plain `*.stamp.svg` or the passphrase).
- On first launch, staff enter the passphrase once; the stamp is decrypted and saved locally in IndexedDB.

## Run locally

Requirements: Node.js 18+ and npm.

```bash
npm install
npm run dev
```

Run unit tests and production build:

```bash
npm test
npm run build
npm run preview
```

## Deploy to Cloudflare Pages

1. Connect the repository in **Cloudflare Dashboard → Workers & Pages → Create → Pages**.
2. Build settings:
   - **Framework preset:** `None` (or `Vite`)
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Deploy. `public/_headers` is copied into `dist/_headers` with service-worker caching headers.

## Install as an offline app

Open the deployed site once while connected to the internet so the browser caches the app, then install:

### Windows (Microsoft Edge or Google Chrome)
1. Open the app URL in **Edge** or **Chrome**.
2. Click the **Install** icon in the right side of the address bar (or menu `⋯` / `⋮` → **Apps** → **Install Jiddah Stamp**).
3. Launch **Jiddah Stamp** from the Start Menu or Desktop. You can also right-click any PDF, JPG, or PNG in File Explorer → **Open with** → **Jiddah Stamp**.

### Android (Google Chrome)
1. Open the app URL in **Chrome**.
2. Tap **Install app** (or `⋮` → **Add to Home screen** → **Install**).
3. Open **Jiddah Stamp** from your home screen, or share a PDF/photo directly from **WhatsApp** → **Share** → **Jiddah Stamp**.

### iPhone / iPad (Safari)
1. Open the app URL in **Safari**.
2. Tap the **Share** button (`□↑`).
3. Tap **Add to Home Screen** → **Add**.
4. Open **Jiddah Stamp** from the Home Screen icon and unlock once with the school passphrase.

## Everyday use

- **Open document:** tap **Open document**, **Take photo**, drag and drop a file, or paste (`Ctrl+V`).
- **Stamp:** pick **Today**, **Yesterday**, or **Pick** a date, then tap the page. Drag to move, use the **Size** slider (`40–65 mm` on PDF, default true size `53 mm`; `10–50%` on images), or tap **Same place** / **Stamp every page**.
- **Shortcuts:** `Ctrl+O` (open), `Ctrl+S` (save), `Ctrl+Z` (undo), `Delete` (remove selected stamp), arrow keys (`Shift` + arrow for larger steps) to nudge.
- **Settings:** toggle **Natural ink**, **Slight tilt (±1.5°)**, **Remember stamp position**, replace or remove the stamp on the device, or replay the tutorial.
