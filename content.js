// B-Side: covers a YouTube watch page with a music player. The real YouTube
// player keeps running underneath; every control here drives it.
(() => {
  'use strict';
  if (window.top !== window) return;

  const CMD = 'bside:cmd';
  const STATE = 'bside:state';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const store = chrome.storage.local;

  const S = {
    enabled: true,
    theme: 'sleeve',
    queueOpen: window.innerWidth >= 1100,
    active: false,
    cssReady: false,
    href: '',
    videoId: null,
    routeAt: 0,
    remote: null, // latest snapshot from bridge.js
    video: null,
    scrubbing: false,
    pendingSeek: null,
    volumeDragging: false,
    artId: null,
    queue: [],
    queueSig: null,
    ticks: 0,
  };

  let ui = null;

  const THEMES = [
    { id: 'sleeve', name: 'Sleeve' },
    { id: 'y2k', name: 'Y2K Hi-Fi' },
  ];
  const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)');

  /* ---------- small DOM helpers (no innerHTML: YouTube enforces Trusted Types) ---------- */

  function h(tag, props, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(props || {})) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? '' : value);
    }
    el.append(...children.flat().filter((child) => child != null));
    return el;
  }

  // Each part is a path string (filled) or { d, line: true } (stroked).
  function icon(...parts) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const part of parts) {
      const path = document.createElementNS(SVG_NS, 'path');
      const line = typeof part === 'object';
      path.setAttribute('d', line ? part.d : part);
      if (line) path.setAttribute('class', 'line');
      svg.append(path);
    }
    return svg;
  }

  // A line of text that sits still when it fits and scrolls when it does not.
  // The second copy is only filled while scrolling, to make the loop seamless.
  const marquees = new Map();

  function marquee(tag, cls) {
    const first = h('span');
    const second = h('span', { 'aria-hidden': 'true' });
    const track = h('span', { class: 'marquee-track' }, first, second);
    const box = h(tag, { class: `${cls} marquee` }, track);
    marquees.set(box, { track, first, second });
    return box;
  }

  function fitMarquee(box) {
    const { track, first, second } = marquees.get(box);
    box.classList.remove('is-scrolling');
    second.textContent = '';
    const room = box.clientWidth;
    if (!room || first.getBoundingClientRect().width <= room + 1) return;
    second.textContent = first.textContent;
    box.classList.add('is-scrolling');
    const distance = track.getBoundingClientRect().width / 2; // one copy plus its gap
    track.style.setProperty('--marquee', `${Math.max(6, distance / 34).toFixed(1)}s`);
  }

  function setMarquee(box, text) {
    const { first } = marquees.get(box);
    if (first.textContent === text) return;
    first.textContent = text;
    fitMarquee(box);
  }

  const ICON = {
    play: ['M8 5.3v13.4a1 1 0 0 0 1.5.86l11-6.7a1 1 0 0 0 0-1.72l-11-6.7A1 1 0 0 0 8 5.3z'],
    pause: ['M7.5 4.5h2a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zm7 0h2a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z'],
    next: ['M5 6.2v11.6a.8.8 0 0 0 1.22.68L15 13v4.5a1 1 0 0 0 2 0v-11a1 1 0 0 0-2 0V11L6.22 5.52A.8.8 0 0 0 5 6.2z'],
    previous: ['M19 6.2v11.6a.8.8 0 0 1-1.22.68L9 13v4.5a1 1 0 0 1-2 0v-11a1 1 0 0 1 2 0V11l8.78-5.48A.8.8 0 0 1 19 6.2z'],
    repeat: [
      { d: 'M17 3l3.5 3.5L17 10', line: true },
      { d: 'M3.5 11.5V10A3.5 3.5 0 0 1 7 6.5h13', line: true },
      { d: 'M7 21l-3.5-3.5L7 14', line: true },
      { d: 'M20.5 12.5V14a3.5 3.5 0 0 1-3.5 3.5H4', line: true },
    ],
    queue: [
      { d: 'M4 6.5h13M4 11.5h9M4 16.5h6', line: true },
      'M15.5 13.2v6.6a.6.6 0 0 0 .92.5l5.1-3.3a.6.6 0 0 0 0-1l-5.1-3.3a.6.6 0 0 0-.92.5z',
    ],
    volume: [
      'M4 9.5v5a.5.5 0 0 0 .5.5H8l4.2 3.6a.5.5 0 0 0 .8-.4V5.8a.5.5 0 0 0-.8-.4L8 9H4.5a.5.5 0 0 0-.5.5z',
      { d: 'M16 9a4.2 4.2 0 0 1 0 6M18.6 6.5a7.8 7.8 0 0 1 0 11', line: true },
    ],
    muted: [
      'M4 9.5v5a.5.5 0 0 0 .5.5H8l4.2 3.6a.5.5 0 0 0 .8-.4V5.8a.5.5 0 0 0-.8-.4L8 9H4.5a.5.5 0 0 0-.5.5z',
      { d: 'M16.5 9.5l5 5M21.5 9.5l-5 5', line: true },
    ],
    theme: [
      { d: 'M12 3.5a8.5 8.5 0 1 0 0 17 8.5 8.5 0 0 0 0-17z', line: true },
      'M12 3.5a8.5 8.5 0 0 1 0 17z',
    ],
    video: [
      { d: 'M4.5 5.5h15a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17V7a1.5 1.5 0 0 1 1.5-1.5z', line: true },
      'M10 9.3v5.4a.4.4 0 0 0 .6.35l4.6-2.7a.4.4 0 0 0 0-.7l-4.6-2.7a.4.4 0 0 0-.6.35z',
    ],
  };

  /* ---------- formatting ---------- */

  function clock(seconds) {
    const t = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
    const hrs = Math.floor(t / 3600);
    const min = Math.floor((t % 3600) / 60);
    const sec = String(t % 60).padStart(2, '0');
    return hrs ? `${hrs}:${String(min).padStart(2, '0')}:${sec}` : `${min}:${sec}`;
  }

  // "(Official Video)", "[Lyrics]", "(4K)" and friends say nothing about the track.
  const NOISE =
    /\s*[([【][^)\]】]*\b(official|video|audio|lyrics?|visuali[sz]er|m\/?v|hd|hq|4k)\b[^)\]】]*[)\]】]/gi;

  const nameKey = (text) =>
    text
      .toLowerCase()
      .replace(/vevo|official|music|records|channel/g, '')
      .replace(/[^\p{L}\p{N}]/gu, '');

  // Uploads are usually titled "Artist - Track". Only trust that split when the
  // left half matches the channel name, so "Why X - Explained" stays intact.
  function splitTrack(rawTitle, rawAuthor) {
    let artist = (rawAuthor || '').replace(/\s+-\s+Topic$/, '').trim();
    let title = (rawTitle || '').replace(NOISE, '').replace(/\s{2,}/g, ' ').trim() || (rawTitle || '').trim();
    const match = title.match(/^(.{1,80}?)\s+[-–—]\s+(.+)$/);
    if (match) {
      const left = nameKey(match[1]);
      const channel = nameKey(artist);
      if (left && channel && (left.includes(channel) || channel.includes(left))) {
        artist = match[1].trim();
        title = match[2].trim();
      }
    }
    return { title, artist };
  }

  /* ---------- reading the page ---------- */

  const currentId = () =>
    location.pathname === '/watch' ? new URLSearchParams(location.search).get('v') : null;

  const ytPlayer = () => document.getElementById('movie_player');
  const adPlaying = () => Boolean(ytPlayer()?.classList.contains('ad-showing'));

  function pageTitle() {
    const title = document.title.replace(/^\(\d+\+?\)\s*/, '').replace(/\s+-\s+YouTube$/, '').trim();
    return title === 'YouTube' ? '' : title;
  }

  function pageChannel() {
    const el = document.querySelector('ytd-watch-metadata ytd-channel-name a, #owner ytd-channel-name a');
    return el ? el.textContent.trim() : '';
  }

  const CARD = 'ytd-playlist-panel-video-renderer, ytd-compact-video-renderer, yt-lockup-view-model';
  const CARD_TITLE = '#video-title, h3, [class*="lockup-metadata-view-model"][class*="title"]';
  const CARD_BYLINE = '#byline, ytd-channel-name #text, [class*="ContentMetadataViewModelMetadataText"], [class*="content-metadata-view-model"][class*="metadata-text"]';
  const squash = (text) => (text || '').replace(/\s+/g, ' ').trim();

  // Up next = the rest of the playlist (if one is playing), then YouTube's suggestions.
  function readQueue() {
    const now = S.videoId;
    const seen = new Set([now]);
    const items = [];

    const collect = (cards) => {
      for (const card of cards) {
        const anchor = card.querySelector('a[href*="/watch?v="]');
        if (!anchor) continue;
        let id;
        try {
          id = new URL(anchor.href, location.origin).searchParams.get('v');
        } catch {
          continue;
        }
        if (!id || seen.has(id)) continue;
        const titleEl = card.querySelector(CARD_TITLE);
        const title = squash(titleEl?.getAttribute('title') || titleEl?.textContent);
        if (!title) continue;
        seen.add(id);
        const track = splitTrack(title, squash(card.querySelector(CARD_BYLINE)?.textContent));
        items.push({ id, title: track.title, by: track.artist, anchor, href: anchor.href });
      }
    };

    const playlist = [...document.querySelectorAll('ytd-playlist-panel-renderer ytd-playlist-panel-video-renderer')];
    const at = playlist.findIndex((card) => card.hasAttribute('selected'));
    collect(at >= 0 ? playlist.slice(at + 1) : playlist);
    collect(document.querySelectorAll('#related ytd-compact-video-renderer, #related yt-lockup-view-model'));
    return items.slice(0, 30);
  }

  /* ---------- talking to the YouTube player ---------- */

  function send(cmd, value) {
    document.dispatchEvent(new CustomEvent(CMD, { detail: JSON.stringify({ cmd, value }) }));
  }

  function volumeState() {
    if (S.remote && typeof S.remote.volume === 'number') {
      return { level: S.remote.volume, muted: Boolean(S.remote.muted) };
    }
    const v = S.video;
    return v ? { level: Math.round(v.volume * 100), muted: v.muted } : { level: 100, muted: false };
  }

  const act = {
    toggle() {
      const v = S.video;
      if (!v) return;
      if (v.paused || v.ended) v.play().catch(() => {});
      else v.pause();
    },
    seekTo(seconds) {
      const v = S.video;
      if (!v || !Number.isFinite(v.duration) || adPlaying()) return;
      const target = Math.max(0, Math.min(v.duration - 0.25, seconds));
      S.pendingSeek = { time: target, at: performance.now() };
      if (S.remote) send('seek', target);
      else v.currentTime = target;
    },
    // The player applies a seek a moment after it is asked, so quick repeated
    // presses build on the last requested time rather than the stale one.
    seekBy(delta) {
      const v = S.video;
      if (!v) return;
      const pending = S.pendingSeek && performance.now() - S.pendingSeek.at < 1000;
      act.seekTo((pending ? S.pendingSeek.time : v.currentTime) + delta);
    },
    next() {
      const button = document.querySelector('#movie_player .ytp-next-button');
      if (button && getComputedStyle(button).display !== 'none') button.click();
      else if (S.queue[0]) act.open(S.queue[0]);
    },
    previous() {
      const v = S.video;
      const button = document.querySelector('#movie_player .ytp-prev-button');
      const inPlaylist = button && getComputedStyle(button).display !== 'none';
      if (inPlaylist && (!v || v.currentTime < 3)) button.click();
      else act.seekTo(0);
    },
    open(item) {
      if (item.anchor && item.anchor.isConnected) item.anchor.click();
      else location.assign(item.href);
    },
    setVolume(level) {
      const value = Math.max(0, Math.min(100, Math.round(level)));
      if (S.remote) {
        S.remote.volume = value;
        if (value > 0) S.remote.muted = false;
        send('volume', value);
      } else if (S.video) {
        S.video.volume = value / 100;
        S.video.muted = false;
      }
      renderVolume();
    },
    toggleMute() {
      const { muted } = volumeState();
      if (S.remote) {
        S.remote.muted = !muted;
        send('mute', !muted);
      } else if (S.video) {
        S.video.muted = !muted;
      }
      renderVolume();
    },
    toggleRepeat() {
      if (S.video) S.video.loop = !S.video.loop;
      renderPlayback();
    },
    toggleQueue() {
      S.queueOpen = !S.queueOpen;
      store.set({ queueOpen: S.queueOpen });
      renderQueueOpen();
    },
  };

  const VIDEO_EVENTS = [
    'play', 'playing', 'pause', 'waiting', 'timeupdate', 'durationchange',
    'loadedmetadata', 'seeked', 'ended', 'emptied', 'volumechange',
  ];

  function onVideoEvent(event) {
    if (!S.active) return;
    if (event.type === 'volumechange') send('sync');
    if (event.type === 'seeked') S.pendingSeek = null;
    renderPlayback();
  }

  function bindVideo() {
    const v = document.querySelector('#movie_player video');
    if (v === S.video) return;
    if (S.video) VIDEO_EVENTS.forEach((type) => S.video.removeEventListener(type, onVideoEvent));
    S.video = v;
    if (v) VIDEO_EVENTS.forEach((type) => v.addEventListener(type, onVideoEvent));
  }

  /* ---------- building the player ---------- */

  function mount() {
    if (ui) return;

    // @font-face has to live in the page; it is ignored inside a shadow root.
    const font = (file, range) =>
      `@font-face{font-family:"B-Side Archivo";src:url("${chrome.runtime.getURL('fonts/' + file)}") format("woff2");` +
      `font-weight:100 900;font-stretch:62% 125%;font-display:swap;unicode-range:${range}}`;
    const pageStyle = h('style', { id: 'bside-page-style' });
    pageStyle.textContent =
      font('archivo-latin.woff2', 'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+2000-206F,U+20AC,U+2122,U+2212') +
      font('archivo-latin-ext.woff2', 'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+1E00-1E9F,U+1EF2-1EFF,U+20A0-20C4,U+2C60-2C7F,U+A720-A7FF') +
      `@font-face{font-family:"B-Side VT323";src:url("${chrome.runtime.getURL('fonts/vt323-latin.woff2')}") format("woff2");font-display:swap;unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+2000-206F,U+20AC,U+2122}` +
      `@font-face{font-family:"B-Side VT323";src:url("${chrome.runtime.getURL('fonts/vt323-latin-ext.woff2')}") format("woff2");font-display:swap;unicode-range:U+0100-02BA,U+1E00-1E9F,U+20A0-20C4}` +
      'html.bside-on{overflow:hidden!important}';
    (document.head || document.documentElement).append(pageStyle);

    const button = (cls, label, parts, onclick) =>
      h('button', { class: cls, type: 'button', 'aria-label': label, title: label, onclick }, icon(...parts));

    const el = {};

    el.backdrop = h('img', { class: 'backdrop-img', alt: '' });
    el.status = h('span', { class: 'status-text' });
    el.art = h('img', { class: 'art', alt: '' });
    el.label = h('img', { class: 'disc-label', alt: '' });
    el.title = marquee('h1', 'title');
    el.artist = h('p', { class: 'artist' });
    el.scrub = h('input', { class: 'range scrub-range', type: 'range', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Seek' });
    el.elapsed = h('span', {}, '0:00');
    el.remaining = h('span', {}, '0:00');
    el.repeat = button('btn', 'Repeat this track', ICON.repeat, act.toggleRepeat);
    el.play = h('button', { class: 'play', type: 'button', onclick: act.toggle },
      h('span', { class: 'play-icon when-paused' }, icon(...ICON.play)),
      h('span', { class: 'play-icon when-playing' }, icon(...ICON.pause)));
    el.queueToggle = button('btn', 'Up next', ICON.queue, act.toggleQueue);
    el.mute = h('button', { class: 'btn btn-small', type: 'button', onclick: act.toggleMute },
      h('span', { class: 'when-sound' }, icon(...ICON.volume)),
      h('span', { class: 'when-muted' }, icon(...ICON.muted)));
    el.volume = h('input', { class: 'range volume-range', type: 'range', min: '0', max: '100', step: '1', value: '100', 'aria-label': 'Volume' });
    // Y2K theme: an LCD with a clock, a visualizer and a scrolling title.
    el.lcdState = h('span', { class: 'lcd-state' });
    el.lcdTime = h('span', { class: 'lcd-time' }, '0:00');
    el.viz = h('canvas', { class: 'viz' });
    el.lcdLine = marquee('div', 'lcd-marquee');
    el.flagRepeat = h('span', {}, 'Repeat');
    el.flagMute = h('span', {}, 'Mute');
    el.flagVolume = h('span', { class: 'on' }, 'Vol 100');
    el.lcdRemaining = h('span', { class: 'lcd-remaining' }, '-0:00');
    el.lcd = h('div', { class: 'lcd' },
      h('div', { class: 'lcd-clock' }, el.lcdState, el.lcdTime),
      h('button', { class: 'viz-btn', type: 'button', 'aria-label': 'Switch visualizer style', title: 'Switch visualizer style', onclick: switchVizMode }, el.viz),
      el.lcdLine,
      h('div', { class: 'lcd-flags' }, el.flagRepeat, el.flagMute, el.flagVolume, el.lcdRemaining));

    el.themeButton = h('button', { class: 'chip', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', onclick: () => setMenuOpen(el.themeMenu.hidden) },
      icon(...ICON.theme), h('span', {}, 'Theme'));
    el.themeMenu = h('div', { class: 'menu', role: 'menu', hidden: true },
      THEMES.map((theme) => h('button', { class: 'menu-item', type: 'button', role: 'menuitemradio', 'data-theme': theme.id, onclick: () => setTheme(theme.id) }, theme.name)));
    el.themeWrap = h('div', { class: 'menu-wrap' }, el.themeButton, el.themeMenu);

    el.queueList = h('div', { class: 'queue-list' });
    el.queueEmpty = h('p', { class: 'queue-empty' }, 'Nothing lined up yet. YouTube’s suggestions for this track appear here once the page has loaded them.');
    el.queuePanel = h('aside', { class: 'queue', 'aria-label': 'Up next' },
      h('h2', { class: 'eyebrow' }, 'Up next'), el.queueList, el.queueEmpty);

    el.root = h('section', { class: 'root', hidden: true, 'aria-label': 'B-Side music player' },
      h('div', { class: 'backdrop' }, el.backdrop),
      h('header', { class: 'bar' },
        h('div', { class: 'brand' }, h('span', { class: 'brand-disc' }), h('span', { class: 'brand-name' }, 'B-Side')),
        h('div', { class: 'status' }, h('span', { class: 'eq' }, h('i'), h('i'), h('i')), el.status),
        h('div', { class: 'bar-actions' },
          el.themeWrap,
          h('button', { class: 'chip exit', type: 'button', title: 'Show video (Alt+M)', onclick: () => setEnabled(false) },
            icon(...ICON.video), h('span', {}, 'Show video')))),
      h('main', { class: 'stage' },
        h('div', { class: 'deck' },
          h('div', { class: 'unit-bar', 'aria-hidden': 'true' }, h('span', {}, 'B-Side Hi-Fi'), h('span', { class: 'unit-grip' })),
          h('div', { class: 'sleeve-wrap' },
            h('div', { class: 'disc' }, el.label),
            h('div', { class: 'sleeve' }, el.art)),
          el.lcd,
          h('div', { class: 'meta' }, el.title, el.artist),
          h('div', { class: 'scrub' }, el.scrub, h('div', { class: 'times' }, el.elapsed, el.remaining)),
          h('div', { class: 'transport' },
            el.repeat,
            button('btn btn-skip', 'Previous', ICON.previous, act.previous),
            el.play,
            button('btn btn-skip', 'Next', ICON.next, act.next),
            el.queueToggle),
          h('div', { class: 'volume' }, el.mute, el.volume))),
      el.queuePanel);

    el.pill = h('button', { class: 'pill', type: 'button', hidden: true, title: 'Listen in B-Side (Alt+M)', onclick: () => setEnabled(true) },
      h('span', { class: 'brand-disc' }), h('span', {}, 'Listen in B-Side'));

    // Scrubbing previews the time and seeks once, on release.
    el.scrub.addEventListener('input', () => {
      S.scrubbing = true;
      renderPlayback();
    });
    el.scrub.addEventListener('change', () => {
      const v = S.video;
      if (v && Number.isFinite(v.duration)) act.seekTo((el.scrub.value / 1000) * v.duration);
      S.scrubbing = false;
      renderPlayback();
    });
    el.volume.addEventListener('input', () => {
      S.volumeDragging = true;
      act.setVolume(Number(el.volume.value));
    });
    el.volume.addEventListener('change', () => {
      S.volumeDragging = false;
    });
    // Clicking anywhere else closes the theme menu.
    el.root.addEventListener('click', (event) => {
      if (!el.themeMenu.hidden && !event.composedPath().includes(el.themeWrap)) setMenuOpen(false);
    });

    const host = h('div', { id: 'bside-host' });
    const shadow = host.attachShadow({ mode: 'open' });
    const sheet = h('link', { rel: 'stylesheet', href: chrome.runtime.getURL('player.css') });
    sheet.addEventListener('load', () => {
      S.cssReady = true;
      applyVisibility();
    });
    shadow.append(sheet, el.root, el.pill);
    document.documentElement.append(host);

    // Whether a line fits changes with the window, the theme and font loading.
    const refit = new ResizeObserver((entries) => entries.forEach((entry) => fitMarquee(entry.target)));
    for (const box of marquees.keys()) refit.observe(box);
    document.fonts.addEventListener('loadingdone', () => marquees.forEach((_, box) => fitMarquee(box)));

    el.shadow = shadow;
    ui = el;
  }

  /* ---------- rendering ---------- */

  function setText(node, text) {
    if (node.textContent !== text) node.textContent = text;
  }

  function renderMeta() {
    let rawTitle = '';
    let rawAuthor = '';
    if (S.remote && S.remote.videoId === S.videoId && S.remote.title) {
      rawTitle = S.remote.title;
      rawAuthor = S.remote.author;
    } else if (Date.now() - S.routeAt > 1500) {
      // The player has not answered for this video; fall back to the page.
      rawTitle = pageTitle();
      rawAuthor = pageChannel();
    }
    const track = splitTrack(rawTitle, rawAuthor);
    setMarquee(ui.title, track.title);
    setText(ui.artist, track.artist);
    setMarquee(ui.lcdLine, [track.artist, track.title].filter(Boolean).join(' - '));
    ui.root.classList.toggle('is-loading', !track.title);
  }

  function renderPlayback() {
    const v = S.video;
    const root = ui.root;
    const ad = adPlaying();
    const duration = v ? v.duration : NaN;
    const live = Boolean(v) && !ad && (duration === Infinity || Boolean(S.remote?.videoId === S.videoId && S.remote.isLive));
    const seekable = Boolean(v) && Number.isFinite(duration) && duration > 0 && !ad && !live;
    const playing = Boolean(v) && !v.paused && !v.ended;
    const buffering = playing && v.readyState < 3;

    root.classList.toggle('is-playing', playing);
    root.classList.toggle('is-buffering', buffering);
    root.classList.toggle('is-ad', ad);
    root.classList.toggle('is-live', live);

    ui.play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    ui.play.title = playing ? 'Pause' : 'Play';
    ui.repeat.setAttribute('aria-pressed', String(Boolean(v?.loop)));
    ui.scrub.disabled = !seekable;

    let status = 'Paused';
    if (ad) status = 'Ad playing';
    else if (buffering) status = 'Buffering';
    else if (playing) status = live ? 'Live on YouTube' : 'Playing from YouTube';
    setText(ui.status, status);
    setText(ui.lcdState, ad ? 'Ad' : buffering ? 'Buffer' : playing ? (live ? 'Live' : 'Play') : 'Pause');
    ui.flagRepeat.classList.toggle('on', Boolean(v?.loop));

    if (!seekable) {
      ui.scrub.value = live ? '1000' : '0';
      ui.scrub.style.setProperty('--fill', live ? '100%' : '0%');
      setText(ui.elapsed, v && !ad ? clock(v.currentTime) : '0:00');
      setText(ui.remaining, live ? 'Live' : ad ? 'Ad' : '0:00');
      setText(ui.lcdTime, ui.elapsed.textContent);
      setText(ui.lcdRemaining, live ? 'Live' : '');
      return;
    }
    const shown = S.scrubbing ? (ui.scrub.value / 1000) * duration : v.currentTime;
    if (!S.scrubbing) ui.scrub.value = String(Math.round((shown / duration) * 1000));
    ui.scrub.style.setProperty('--fill', `${(shown / duration) * 100}%`);
    setText(ui.elapsed, clock(shown));
    setText(ui.remaining, `-${clock(duration - shown)}`);
    setText(ui.lcdTime, ui.elapsed.textContent);
    setText(ui.lcdRemaining, ui.remaining.textContent);
  }

  function renderVolume() {
    const { level, muted } = volumeState();
    const shown = muted ? 0 : level;
    if (!S.volumeDragging) ui.volume.value = String(shown);
    ui.volume.style.setProperty('--fill', `${shown}%`);
    ui.root.classList.toggle('is-muted', muted || level === 0);
    const label = muted || level === 0 ? 'Unmute' : 'Mute';
    ui.mute.setAttribute('aria-label', label);
    ui.mute.title = label;
    ui.flagMute.classList.toggle('on', muted || level === 0);
    setText(ui.flagVolume, `Vol ${String(level).padStart(3, '0')}`);
  }

  function renderQueueOpen() {
    ui.root.classList.toggle('queue-open', S.queueOpen);
    ui.queueToggle.setAttribute('aria-pressed', String(S.queueOpen));
  }

  function renderQueue() {
    const items = readQueue();
    const signature = items.map((item) => `${item.id}:${item.by}`).join('|');
    S.queue = items;
    if (signature === S.queueSig) return;
    S.queueSig = signature;
    ui.queueEmpty.hidden = items.length > 0;
    ui.queueList.replaceChildren(
      ...items.map((item) =>
        h('button', { class: 'row', type: 'button', 'data-line': [item.by, item.title].filter(Boolean).join(' - '), onclick: () => act.open(item) },
          h('img', { class: 'row-art', alt: '', loading: 'lazy', src: `https://i.ytimg.com/vi/${encodeURIComponent(item.id)}/mqdefault.jpg` }),
          h('span', { class: 'row-text' },
            h('span', { class: 'row-title' }, item.title),
            item.by ? h('span', { class: 'row-by' }, item.by) : null)))
    );
  }

  // YouTube has no square covers, so use the video thumbnail and crop it.
  // Sizes are tried largest first; a missing size comes back as a 120px stub.
  function loadArt(id) {
    if (S.artId === id) return;
    S.artId = id;
    const sizes = ['maxresdefault', 'hq720', 'mqdefault'];
    const attempt = () => {
      const size = sizes.shift();
      if (!size || S.artId !== id) return;
      const url = `https://i.ytimg.com/vi/${encodeURIComponent(id)}/${size}.jpg`;
      const probe = new Image();
      probe.onload = () => {
        if (S.artId !== id) return;
        if (probe.naturalWidth <= 120) return attempt();
        ui.art.src = url;
        ui.label.src = url;
        ui.backdrop.src = url;
        ui.root.classList.add('has-art');
      };
      probe.onerror = attempt;
      probe.src = url;
    };
    attempt();
  }

  /* ---------- switching on and off ---------- */

  function applyVisibility() {
    if (!ui) return;
    const onWatch = Boolean(S.videoId);
    ui.root.hidden = !(S.active && S.cssReady);
    ui.pill.hidden = !(onWatch && !S.enabled && S.cssReady);
    document.documentElement.classList.toggle('bside-on', S.active);
    shieldPage();
    applyTheme();
  }

  // While the player is up, keep Tab focus and screen readers out of the
  // invisible YouTube page underneath. Playback is unaffected.
  function shieldPage() {
    const app = document.querySelector('ytd-app');
    if (app && app.inert !== S.active) app.inert = S.active;
  }

  function onRoute() {
    S.href = location.href;
    const id = currentId();
    if (id !== S.videoId) {
      S.videoId = id;
      S.routeAt = Date.now();
      S.queueSig = null;
    }
    S.active = Boolean(id) && S.enabled;
    if (id) mount();
    applyVisibility();
    if (!S.active) return;
    bindVideo();
    loadArt(id);
    send('sync');
    renderMeta();
    renderPlayback();
    renderVolume();
    renderQueueOpen();
    renderQueue();
  }

  function setEnabled(value) {
    S.enabled = value;
    store.set({ enabled: value });
    onRoute();
  }

  function tick() {
    if (location.href !== S.href) onRoute();
    if (!S.active) return;
    shieldPage();
    bindVideo();
    vizCheck();
    send('sync');
    renderMeta();
    renderPlayback();
    if (++S.ticks % 3 === 0) renderQueue();
  }

  /* ---------- themes ---------- */

  function applyTheme() {
    if (!ui) return;
    for (const theme of THEMES) ui.root.classList.toggle(`theme-${theme.id}`, theme.id === S.theme);
    for (const item of ui.themeMenu.children) item.setAttribute('aria-checked', String(item.dataset.theme === S.theme));
    if (S.active && S.theme === 'y2k') vizStart();
    else vizStop();
  }

  function setTheme(id) {
    S.theme = THEMES.some((theme) => theme.id === id) ? id : 'sleeve';
    store.set({ theme: S.theme });
    setMenuOpen(false);
    applyTheme();
  }

  function setMenuOpen(open) {
    ui.themeMenu.hidden = !open;
    ui.themeButton.setAttribute('aria-expanded', String(open));
  }

  /* ---------- visualizer (Y2K theme) ----------
     Taps a copy of the track's audio with captureStream(). Unlike routing the
     <video> through Web Audio, this leaves YouTube's own playback untouched,
     and the copy is taken before the volume control, so the bars keep moving
     when the volume is low. Nothing is recorded or sent anywhere. */

  const BARS = 26;
  const viz = {
    context: null, analyser: null, source: null, stream: null, video: null,
    freq: null, wave: null, mode: 'bars', levels: new Float32Array(BARS), peaks: new Float32Array(BARS),
    frame: 0, drawnAt: 0, silentTicks: 0,
  };

  function vizConnect() {
    if (!viz.stream || !viz.context) return;
    viz.stream.getVideoTracks().forEach((track) => track.stop()); // only the sound is needed
    // A new video adds a new track to the same stream; the newest live one is the one playing.
    const track = viz.stream.getAudioTracks().findLast((t) => t.readyState === 'live');
    if (!track) return;
    if (viz.source) viz.source.disconnect();
    viz.source = viz.context.createMediaStreamSource(new MediaStream([track]));
    viz.source.connect(viz.analyser); // deliberately not connected to the speakers
  }

  function vizRelease() {
    if (viz.stream) {
      viz.stream.removeEventListener('addtrack', vizConnect);
      viz.stream.getTracks().forEach((track) => track.stop());
    }
    if (viz.source) viz.source.disconnect();
    viz.source = viz.stream = viz.video = null;
  }

  function vizAttach() {
    const v = S.video;
    if (!v || typeof v.captureStream !== 'function') return;
    try {
      if (!viz.context) {
        viz.context = new AudioContext();
        viz.analyser = viz.context.createAnalyser();
        viz.analyser.fftSize = 2048;
        viz.analyser.smoothingTimeConstant = 0.7;
        viz.freq = new Uint8Array(viz.analyser.frequencyBinCount);
        viz.wave = new Uint8Array(viz.analyser.fftSize);
      }
      if (viz.context.state === 'suspended') viz.context.resume().catch(() => {});
      vizRelease();
      viz.stream = v.captureStream();
      viz.video = v;
      viz.stream.addEventListener('addtrack', vizConnect); // a new track arrives with each new video
      vizConnect();
    } catch {
      vizRelease(); // protected or unsupported media: the display just stays flat
    }
  }

  // Called on every tick while the Y2K theme is up: re-taps if the element or its audio track changed.
  function vizCheck() {
    if (!viz.frame) return;
    const tapped = viz.video === S.video && viz.source && viz.stream?.getAudioTracks().some((t) => t.readyState === 'live');
    if (!tapped) return vizAttach();
    if (viz.context.state === 'suspended') viz.context.resume().catch(() => {});

    // Playing but hearing nothing for three seconds usually means the tap went
    // stale on a track change. Take a fresh one, then wait a while before retrying.
    const playing = S.video && !S.video.paused && S.video.readyState >= 3 && !adPlaying();
    viz.analyser.getByteFrequencyData(viz.freq);
    const silent = playing && !viz.freq.some((value) => value > 0);
    viz.silentTicks = silent ? viz.silentTicks + 1 : Math.min(viz.silentTicks, 0);
    if (viz.silentTicks >= 6) {
      viz.silentTicks = -10;
      vizAttach();
    }
  }

  function vizStart() {
    if (viz.frame) return;
    viz.frame = requestAnimationFrame(vizDraw);
    vizAttach();
  }

  function vizStop() {
    if (!viz.frame) return;
    cancelAnimationFrame(viz.frame);
    viz.frame = 0;
    vizRelease();
  }

  function switchVizMode() {
    viz.mode = viz.mode === 'bars' ? 'scope' : 'bars';
    store.set({ vizMode: viz.mode });
  }

  function vizDraw(now) {
    viz.frame = requestAnimationFrame(vizDraw);
    if (now - viz.drawnAt < (REDUCED_MOTION.matches ? 250 : 30)) return;
    viz.drawnAt = now;

    const canvas = ui.viz;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.round(canvas.clientWidth * scale);
    const height = Math.round(canvas.clientHeight * scale);
    if (!width || !height) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, width, height);
    const hearing = Boolean(viz.source) && Boolean(S.video) && !S.video.paused;

    if (viz.mode === 'scope') {
      g.lineWidth = 1.6 * scale;
      g.strokeStyle = '#62ffa1';
      g.shadowColor = 'rgba(98, 255, 161, 0.6)';
      g.shadowBlur = 6 * scale;
      g.beginPath();
      if (hearing) {
        viz.analyser.getByteTimeDomainData(viz.wave);
        const step = viz.wave.length / width;
        for (let x = 0; x < width; x++) {
          const y = height / 2 + ((viz.wave[Math.floor(x * step)] - 128) / 128) * (height / 2) * 1.6;
          if (x === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
      } else {
        g.moveTo(0, height / 2);
        g.lineTo(width, height / 2);
      }
      g.stroke();
      g.shadowBlur = 0;
      return;
    }

    // Spectrum: log-spaced bands from 50 Hz to 16 kHz, drawn as LED segments with falling peak caps.
    if (hearing) viz.analyser.getByteFrequencyData(viz.freq);
    const hzPerBin = viz.context ? viz.context.sampleRate / viz.analyser.fftSize : 23;
    const gap = Math.max(1, Math.round(scale));
    const segment = Math.max(2, Math.round(3 * scale));
    const rows = Math.max(4, Math.floor((height + gap) / (segment + gap)));
    const barWidth = (width - gap * (BARS - 1)) / BARS;

    for (let i = 0; i < BARS; i++) {
      let target = 0;
      if (hearing) {
        const from = Math.floor((50 * 320 ** (i / BARS)) / hzPerBin);
        const to = Math.max(from + 1, Math.floor((50 * 320 ** ((i + 1) / BARS)) / hzPerBin));
        let loudest = 0;
        for (let bin = from; bin < to && bin < viz.freq.length; bin++) loudest = Math.max(loudest, viz.freq[bin]);
        target = Math.min(1, (loudest / 255) ** 1.5 * (1 + (i / BARS) * 0.7)); // lift the quieter highs
      }
      viz.levels[i] = Math.max(target, viz.levels[i] - 0.07);
      viz.peaks[i] = viz.levels[i] >= viz.peaks[i] ? viz.levels[i] : Math.max(0, viz.peaks[i] - 0.014);

      const lit = Math.round(viz.levels[i] * rows);
      const cap = Math.round(viz.peaks[i] * rows);
      const x = Math.round(i * (barWidth + gap));
      for (let row = 0; row < rows; row++) {
        const y = height - (row + 1) * (segment + gap) + gap;
        const at = row / rows;
        if (row < lit) g.fillStyle = at > 0.86 ? '#ff5a4d' : at > 0.62 ? '#ffc64a' : '#62ffa1';
        else if (row === cap - 1 && cap > 0) g.fillStyle = '#d9ffe8';
        else g.fillStyle = 'rgba(98, 255, 161, 0.09)';
        g.fillRect(x, y, Math.max(1, Math.round(barWidth)), segment);
      }
    }
  }

  /* ---------- keyboard ---------- */

  const isTextEntry = (node) =>
    node instanceof HTMLElement &&
    (node.isContentEditable || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' ||
      (node.tagName === 'INPUT' && node.type !== 'range'));

  function keyAction(event) {
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (event.shiftKey) {
      if (key === 'n') return act.next;
      if (key === 'p') return act.previous;
      return null;
    }
    if (key === ' ' || key === 'k') return act.toggle;
    if (key === 'ArrowLeft') return () => act.seekBy(-5);
    if (key === 'ArrowRight') return () => act.seekBy(5);
    if (key === 'j') return () => act.seekBy(-10);
    if (key === 'l') return () => act.seekBy(10);
    if (key === 'ArrowUp') return () => act.setVolume(volumeState().level + 5);
    if (key === 'ArrowDown') return () => act.setVolume(volumeState().level - 5);
    if (key === 'm') return act.toggleMute;
    if (key === 'Home') return () => act.seekTo(0);
    if (/^[0-9]$/.test(key)) return () => S.video && act.seekTo((Number(key) / 10) * S.video.duration);
    return null;
  }

  // Registered at document_start in the capture phase, so this runs before
  // YouTube's own shortcuts. While the player is up, it owns the keyboard:
  // the page underneath is invisible and should not react.
  function onKey(event) {
    const down = event.type === 'keydown';
    if (event.altKey && !event.ctrlKey && !event.metaKey && event.code === 'KeyM' && S.videoId) {
      event.stopImmediatePropagation();
      event.preventDefault();
      if (down && !event.repeat) setEnabled(!S.enabled);
      return;
    }
    if (!S.active || !ui || event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === 'Escape' && !ui.themeMenu.hidden) {
      event.stopImmediatePropagation();
      if (down) setMenuOpen(false);
      return;
    }

    const target = event.composedPath()[0];
    const ours = target instanceof Node && ui.shadow.contains(target);
    if (!ours && isTextEntry(target)) return;

    // Focused controls of ours keep their native keys (Space on a button,
    // arrows on a slider); just keep YouTube from reacting too.
    const nativeKey =
      ours && target instanceof HTMLElement &&
      ((target.tagName === 'BUTTON' && (event.key === ' ' || event.key === 'Enter')) ||
        (target.tagName === 'INPUT' && /^(Arrow|Home|End|Page)/.test(event.key)));
    if (nativeKey) {
      event.stopImmediatePropagation();
      return;
    }

    const action = keyAction(event);
    if (action) {
      event.stopImmediatePropagation();
      event.preventDefault();
      if (down) action();
    } else if (event.key.length === 1) {
      event.stopImmediatePropagation();
    }
  }

  /* ---------- start ---------- */

  window.addEventListener('keydown', onKey, true);
  window.addEventListener('keyup', onKey, true);

  document.addEventListener(STATE, (event) => {
    try {
      S.remote = JSON.parse(event.detail);
    } catch {
      return;
    }
    if (S.active) {
      renderMeta();
      renderVolume();
    }
  });

  document.addEventListener('yt-navigate-finish', onRoute);
  window.addEventListener('popstate', onRoute);

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.theme && changes.theme.newValue !== S.theme) {
      S.theme = changes.theme.newValue || 'sleeve';
      applyTheme();
    }
    if (!changes.enabled) return;
    const value = changes.enabled.newValue !== false;
    if (value !== S.enabled) {
      S.enabled = value;
      onRoute();
    }
  });

  store.get({ enabled: true, queueOpen: S.queueOpen, theme: 'sleeve', vizMode: 'bars' }).then((saved) => {
    S.enabled = saved.enabled !== false;
    S.theme = THEMES.some((theme) => theme.id === saved.theme) ? saved.theme : 'sleeve';
    viz.mode = saved.vizMode === 'scope' ? 'scope' : 'bars';
    S.queueOpen = Boolean(saved.queueOpen);
    onRoute();
    setInterval(tick, 500);
  });
})();
