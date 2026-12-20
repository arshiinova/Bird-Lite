<p align="center">
  <img src="assets/icon.png" alt="Bird Lite Instagram DM Reels carousel browser extension icon" width="112" />
</p>

# Bird Lite — Instagram DM Reels Carousel Browser Extension

**Browse shared Reels in Instagram Direct like a native slideshow — arrow navigation, sender details, hidden-by-default comments, and one-tap emoji reactions in ~72 KB unpacked.**

[![Release](https://img.shields.io/badge/release-v1.0.0-E1306C?style=flat-square&logo=github)](https://github.com/arshiinova/Bird-Lite/releases/tag/v1.0.0)
[![Manifest V3](https://img.shields.io/badge/Manifest-V3-000000?style=flat-square&logo=googlechrome)](manifest.json)
[![Permissions](https://img.shields.io/badge/extra%20permissions-0-81C784?style=flat-square)](#privacy--security)
[![License: MIT](https://img.shields.io/badge/license-MIT-E1306C?style=flat-square)](LICENSE)

Instagram Direct opens shared Reels one at a time without keyboard arrows or next/previous buttons. **Bird Lite** solves that with zero extra permissions, zero tracking, and zero external network requests — just install once and browse shared Reels inside any DM thread like a native carousel.

---

## Key Features

- **Previous / Next Carousel Navigation:** On-screen `‹` / `›` arrows and keyboard shortcuts (`ArrowLeft` / `ArrowRight`) switch smoothly between shared Reels in the current DM thread, with a subtle dark loading veil between transitions.
- **Clean DM Sidebar Overlay:** Replaces clutter in Instagram's right comments pane while staying focused on your chat:
  - **Sender details:** Displays whether **You** or **`@username`** sent the Reel.
  - **`Comments` toggle button:** Comments stay hidden by default; click **Comments** to view native comments, then click **Back to DM** to return.
- **Quick Emoji Reactions:** Automatically reads your 6 customized quick reaction emojis (with `aria-pressed` active state sync, accurate unreact toggle, and separate **You** / **Friend** reaction boxes) and bridges actions to Instagram's native DM reaction picker without closing the Reel modal.
- **Quoted / Replied-Reel Support:** Clicking a quoted replied-Reel thumbnail inside a DM thread also opens the full Bird Lite overlay instead of Instagram's plain modal.
- **Scoped Strictly to DM Threads:** Saved Reels, Explore, and profile pages remain completely untouched so Instagram's native navigation keeps working normally.
- **Ultra-Lightweight & Private:** 3 core extension files (`manifest.json`, `content.js`, `styles.css`), ~69 KB unpacked, no background service worker, no popup bloat, and no external scripts.

---

## Download & Install (Chrome / Edge / Brave)

### Option A — Release Zip (Recommended)
1. **Download the latest zip:** [Bird-Lite-v1.0.0.zip](https://github.com/arshiinova/Bird-Lite/releases/download/v1.0.0/Bird-Lite-v1.0.0.zip) (or browse the [v1.0.0 Release page](https://github.com/arshiinova/Bird-Lite/releases/tag/v1.0.0)).
2. **Extract the zip** into a permanent folder on your computer.
3. Open `chrome://extensions` (or `edge://extensions` / `brave://extensions`).
4. Toggle **Developer mode** ON (top-right).
5. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
6. Refresh your Instagram tab (`F5`).

### Option B — From Source (`git clone`)
```bash
git clone https://github.com/arshiinova/Bird-Lite.git
```
Then load the cloned `Bird-Lite` folder via **Load unpacked** as shown above.

To update later, replace the files (or run `git pull`), click **Reload (↻)** on the Bird Lite card, and refresh Instagram.

---

## Usage

1. Open any Instagram Direct message thread (`https://www.instagram.com/direct/t/...`).
2. Click any shared Reel card (or a quoted replied-Reel card).
3. Use `‹` / `›` or `ArrowLeft` / `ArrowRight` to jump to the previous or next Reel.
4. Click **Comments** in the top-right bar to show or hide native comments.
5. Tap any emoji in the quick reaction row to react or unreact directly.

---

## Privacy & Security

| Property | Bird Lite |
|---|---|
| **Extra browser permissions** | **None (`0` declared)** |
| **Host scope** | `https://www.instagram.com/*` only |
| **External network requests** | **None** |
| **Analytics / tracking** | **None** |
| **Background service worker** | **None** |
| **Code format** | Plain readable JavaScript & CSS (no obfuscation, no build step) |

---

## Files Included

| File | Role |
|---|---|
| `manifest.json` | Manifest V3 config (`v1.0.0`, Instagram content script) |
| `content.js` | Reel carousel navigation, DM sidebar overlay, reactions, and `MutationObserver` |
| `styles.css` | Minimal dark backdrop cutout, nav arrows, sidebar overlay, loading veil, and toast |
| `icons/` | Circular `#E1306C` bird extension icons (`16`, `48`, `128` px) |

---

## Limitations

- Instagram virtualizes long DM lists, so very large gaps of text messages between Reels may require scrolling closer manually.
- Quick reactions operate via Instagram's native DM emoji picker; if Instagram changes its `aria-label` selectors (`Clip`, `Close`, `Message actions`, `React to message from `), selectors in `content.js` will need updating. Please report selector breakage via [GitHub Issues](https://github.com/arshiinova/Bird-Lite/issues).
- On narrow single-column viewports (`<= ~600px`), Instagram hides the comments sidebar, so the Bird Lite overlay sidebar hides too.

---

## Troubleshooting

- **Arrows or sidebar not appearing?** Refresh the Instagram DM tab (`F5`) after installing or reloading the extension, and confirm the URL starts with `https://www.instagram.com/direct/t/`.
- **Loaded from the wrong folder?** Make sure the folder you select in **Load unpacked** directly contains `manifest.json`.

---

## FAQ

**Does Bird Lite work on Edge, Brave, Opera, and Arc?**
Yes. Any Chromium-based browser supporting Manifest V3 unpacked extensions works using the same install steps.

**Does it affect Instagram profile pages or Saved Reels?**
No. Bird Lite only activates inside Instagram Direct thread URLs (`/direct/t/...`).

**Do I need to build or compile anything?**
No. There is no bundler or `npm install` step — load the extracted folder directly.

---

## License

Released under the [MIT License](LICENSE).
