# Jiddah Stamp

Offline browser app for placing a dated digital school stamp onto PDF, JPG, and PNG files.

- Everything runs locally in your browser — documents and stamp files never leave the device.
- Works fully offline after first load (PWA precaching includes the `pdf.js` legacy worker, cMaps, and standard fonts).
- Word documents (`.doc` / `.docx`) are not supported directly: save them as PDF first, then open the PDF here.

## Run locally

Requirements: Node.js 18+ and npm.

```bash
npm install
npm run dev
```

Run tests and production build:

```bash
npm test
npm run build
```

Preview the production offline PWA locally:

```bash
npm run preview
```

## Deploy to Cloudflare Pages

1. Connect the repository in **Cloudflare Dashboard → Workers & Pages → Create → Pages**.
2. Configure the build settings:
   - **Framework preset:** `None` (or `Vite`)
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
3. Deploy. `public/_headers` is copied into `dist/_headers` with strict CSP, `nosniff`, and service-worker caching headers.

## Install as an offline app

Open the deployed site once while connected to the internet so the browser downloads the offline cache, then install:

### Windows (Microsoft Edge or Google Chrome)
1. Open the app URL in **Edge** or **Chrome**.
2. Click the **Install** icon in the right side of the address bar (or open the browser menu `⋯` / `⋮` → **Apps** → **Install Jiddah Stamp**).
3. Launch **Jiddah Stamp** from the Start Menu or Desktop shortcut. It opens standalone and works with Wi-Fi off.

### Android (Google Chrome)
1. Open the app URL in **Chrome**.
2. Tap **Install app** when prompted, or tap the `⋮` menu → **Add to Home screen** → **Install**.
3. Open **Jiddah Stamp** from your home screen or app drawer.

### iPhone / iPad (Safari)
1. Open the app URL in **Safari** (must be Safari on iOS/iPadOS).
2. Tap the **Share** button (`□↑`) at the bottom/top toolbar.
3. Scroll down and tap **Add to Home Screen**, then tap **Add**.
4. Open **Jiddah Stamp** from the Home Screen icon.

> Note for iPhone/iPad: Imported stamps are stored locally in IndexedDB inside that Home Screen app storage. Re-import your `.stamp.svg` inside the Home Screen app if you previously imported it in a normal Safari tab.

## Importing the stamp (`*.stamp.svg`)

1. Keep your real `*.stamp.svg` outside the public repository (`.gitignore` ignores `*.stamp.svg` except the dummy [`samples/sample.stamp.svg`](samples/sample.stamp.svg)).
2. On first launch, tap **Import stamp** and select your `.stamp.svg` file.
3. The stamp is saved locally on your device in IndexedDB (`Change stamp` replaces it; `Remove stamp` deletes it).
4. Pick the date (defaults to today in local time, formatted e.g. `27 NOV 2026`), open a PDF/JPG/PNG, tap anywhere on a page to stamp, drag to reposition, use the **Size** slider (`25–70 mm` on PDF, `10–50%` on images), and tap **Save** (`<name>-stamped.<ext>`) or **Share**.
