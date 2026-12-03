# B-Side

Music mode for YouTube. B-Side is a Chrome extension that swaps the video on a YouTube watch page for a music player: cover art, transport controls and an up-next queue.

![B-Side on a YouTube watch page: pressing play slides the record out of its sleeve, the queue hides and returns, then the page switches to the normal video and back](docs/media/demo.gif)

The sound still comes from YouTube's own player, which keeps running underneath. B-Side covers it and drives it, so playlists and autoplay keep working as before.

## What it does

- **Cover art.** The video's thumbnail, cropped square, with a blurred copy as the backdrop.
- **A record that moves.** It slides out of the sleeve while music plays and tucks back in when you pause.
- **Clean track names.** `Rick Astley - Never Gonna Give You Up (Official Video)` becomes *Never Gonna Give You Up* by *Rick Astley*. A title is only split when its first half matches the channel name, so ordinary videos keep their names. A title too long for its line scrolls as a marquee.
- **Up next.** The rest of your playlist, then YouTube's suggestions, as a tracklist. Clicking a row switches track without reloading the page.
- **Two themes.** Sleeve (above), or Y2K Hi-Fi: a late-90s desktop player with a green LCD, a playlist window and a live spectrum analyser.
- **One switch back.** "Show video" (or <kbd>Alt</kbd>+<kbd>M</kbd>) returns the normal page, and a "Listen in B-Side" button brings the player back. The choice is remembered.
- **Private.** No account and no analytics. The only thing it fetches is thumbnails, from YouTube's own image host, and the only permission is `storage`, to remember that switch.

## Screenshots

| The YouTube page | The same page in B-Side |
| --- | --- |
| ![A YouTube watch page playing a music video, with a small "Listen in B-Side" button in the corner](docs/media/youtube.webp) | ![The same page in B-Side: square cover with a record sliding out, track title, seek bar, transport controls and an up-next list](docs/media/player.webp) |

Paused, the record sits back in its sleeve:

![B-Side paused: the record is tucked behind the cover and the play button is showing](docs/media/paused.webp)

## Themes

Pick one from the **Theme** menu in the top bar. The choice is remembered.

![The Y2K Hi-Fi theme: a bevelled grey player with a green LCD showing the time, a spectrum analyser and a scrolling title, above a playlist window in green pixel type](docs/media/y2k.webp)

**Y2K Hi-Fi** has a spectrum analyser that moves to the track's real audio; click it to swap the bars for a waveform. It works by taking a copy of the sound inside the page (`captureStream()`), before the volume control, so the bars keep moving at low volume and YouTube's own playback is left alone. Nothing is recorded or sent anywhere, and the tap is only open while this theme is showing.

## Install

B-Side isn't on the Chrome Web Store, so Chrome loads it from a folder.

1. [Download the ZIP](https://github.com/ImranSefat/b-side/archive/refs/heads/main.zip) and unzip it somewhere you'll keep it, or clone this repository.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the folder. The repository root is the extension folder.
4. Open any YouTube video.

It needs Chrome 111 or newer. Edge, Brave and other Chromium browsers load extensions the same way but haven't been tested.

## Keyboard shortcuts

YouTube's own shortcuts keep working while the player is up.

| Key | Action |
| --- | --- |
| <kbd>Space</kbd> or <kbd>K</kbd> | Play or pause |
| <kbd>←</kbd> / <kbd>→</kbd> | Back or forward 5 seconds |
| <kbd>J</kbd> / <kbd>L</kbd> | Back or forward 10 seconds |
| <kbd>↑</kbd> / <kbd>↓</kbd> | Volume |
| <kbd>M</kbd> | Mute |
| <kbd>Shift</kbd>+<kbd>N</kbd> | Next track |
| <kbd>Shift</kbd>+<kbd>P</kbd> | Previous track |
| <kbd>0</kbd>–<kbd>9</kbd> | Jump to 0–90% |
| <kbd>Alt</kbd>+<kbd>M</kbd> | Switch between the player and the video |

## What it doesn't do

- **Skip ads.** Ads still play. The player shows "Ad playing" and locks the seek bar until the ad ends. To skip a skippable ad, switch to the video first.
- **Find real album covers.** YouTube has no square artwork, so wide thumbnails lose their left and right edges.
- **Save data.** The video keeps streaming underneath. Only the picture is hidden.
- **Survive every YouTube redesign.** The queue is read from YouTube's sidebar markup, so it is the first thing to break when that markup changes.

## How it works

| File | Role |
| --- | --- |
| `manifest.json` | Manifest V3. Two content scripts on `https://www.youtube.com/*`. |
| `content.js` | Builds the player inside a shadow root, reads the page (track, queue, ad state) and handles the keyboard. Plays, pauses and reads time straight from the page's `<video>` element. |
| `bridge.js` | Runs in the page's own JavaScript world, where YouTube's player object lives. Handles volume, mute and seeking through that object and reports the current title and channel. The two scripts talk through DOM events. |
| `player.css` | The player's styles, loaded into the shadow root so nothing leaks into or out of YouTube's page. Each theme is a class on the player's root (`theme-sleeve`, `theme-y2k`). |
| `fonts/` | Archivo and VT323, bundled so the extension makes no font requests. |

YouTube is a single-page app, so `content.js` listens for its navigation events and re-reads the page on each track change. While the player is up, the page underneath is marked `inert` so keyboard focus and screen readers stay in the player.

## Development

There is no build step. Edit the files, then press the reload button on the B-Side card in `chrome://extensions` and refresh the YouTube tab.

## Product page

`docs/` is a static product page with no dependencies, ready for GitHub Pages: **Settings → Pages → Deploy from a branch → `main` / `docs`**.

## Credits

Set in [Archivo](https://github.com/Omnibus-Type/Archivo) and [VT323](https://fonts.google.com/specimen/VT323), both used under the SIL Open Font License (see `fonts/OFL-Archivo.txt` and `fonts/OFL-VT323.txt`).

B-Side is an independent project and is not affiliated with or endorsed by YouTube or Google.
