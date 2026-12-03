// Runs in the page's own JavaScript world so it can reach YouTube's player
// object. The content script cannot see that object, so the two talk through
// DOM events carrying JSON strings.
(() => {
  'use strict';

  const CMD = 'bside:cmd';
  const STATE = 'bside:state';

  const player = () => document.getElementById('movie_player');
  const call = (p, name, ...args) =>
    typeof p[name] === 'function' ? p[name](...args) : undefined;

  function publish() {
    const p = player();
    if (!p || typeof p.getVideoData !== 'function') return;
    const data = p.getVideoData() || {};
    const snapshot = {
      videoId: data.video_id || '',
      title: data.title || '',
      author: data.author || '',
      isLive: Boolean(data.isLive),
      volume: call(p, 'getVolume'),
      muted: call(p, 'isMuted'),
    };
    document.dispatchEvent(
      new CustomEvent(STATE, { detail: JSON.stringify(snapshot) })
    );
  }

  document.addEventListener(CMD, (event) => {
    let message;
    try {
      message = JSON.parse(event.detail);
    } catch {
      return;
    }
    const p = player();
    if (!p) return;

    if (message.cmd === 'volume') {
      const level = Math.max(0, Math.min(100, Number(message.value) || 0));
      if (level > 0) call(p, 'unMute');
      call(p, 'setVolume', level);
    } else if (message.cmd === 'mute') {
      call(p, message.value ? 'mute' : 'unMute');
    } else if (message.cmd === 'seek') {
      // Seek through the player rather than video.currentTime, so its own
      // buffering and UI state stay in step.
      call(p, 'seekTo', Number(message.value) || 0, true);
    }
    publish();
  });
})();
