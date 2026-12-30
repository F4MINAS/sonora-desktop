/* The mini player's page. It only draws what the shell tells it and sends back
   button presses; it has no Node and talks to nothing else. */
const $ = (id) => document.getElementById(id);
const els = {
  mini: $("mini"), cover: $("cover"), title: $("title"), artist: $("artist"), fill: $("fill"),
  toggle: $("toggle"), prev: $("prev"), next: $("next"), play: $("icon-play"), pause: $("icon-pause"),
  grip: $("grip"),
};
let state = null;
/* A transparent pixel: the cover box keeps its gradient with no broken-image
   edge while a song has no picture, or while its picture fails to load. */
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const BASE_W = 340;
const BASE_H = 124;

function elapsed(now) {
  if (!state || !(state.duration > 0)) return 0;
  const drift = state.playing ? (now - state.at) / 1000 : 0;
  return Math.max(0, Math.min(state.duration, state.position + drift));
}

function draw() {
  const has = !!state && state.hasTrack;
  els.mini.dataset.empty = String(!has);
  els.title.textContent = state && state.title ? state.title : "Nothing playing";
  els.artist.textContent = state && state.title ? state.artist : "Pick a song in Sonora";
  if (state && state.cover) {
    if (els.cover.getAttribute("src") !== state.cover) els.cover.setAttribute("src", state.cover);
  } else {
    els.cover.setAttribute("src", BLANK);
  }
  els.toggle.disabled = !has;
  els.prev.disabled = !has || !state.many;
  els.next.disabled = !has || !state.many;
  els.play.toggleAttribute("hidden", !!(state && state.playing));
  els.pause.toggleAttribute("hidden", !(state && state.playing));
  els.toggle.setAttribute("aria-label", state && state.playing ? "Pause" : "Play");
}

function tick() {
  const total = state && state.duration > 0 ? state.duration : 0;
  els.fill.style.width = total ? `${(elapsed(Date.now()) / total) * 100}%` : "0";
}

els.cover.addEventListener("error", () => {
  if (els.cover.getAttribute("src") !== BLANK) els.cover.setAttribute("src", BLANK);
});
window.sonoraMini.onState((next) => {
  state = next ? { ...next, at: Date.now() } : null;
  draw();
  tick();
});
els.toggle.addEventListener("click", () => window.sonoraMini.command("toggle"));
els.prev.addEventListener("click", () => window.sonoraMini.command("prev"));
els.next.addEventListener("click", () => window.sonoraMini.command("next"));
$("close").addEventListener("click", () => window.sonoraMini.close());

// Resize handle: the window keeps the card's 340:124 shape; the page's CSS
// grows the whole card to fill it (no separate scale step in this script).
let startMouse = null;

const sizeFor = (dx, startWidth) => {
  const width = Math.max(170, Math.min(680, startWidth + dx));
  return { width, height: Math.round((width * BASE_H) / BASE_W) };
};

els.grip.addEventListener("pointerdown", (e) => {
  startMouse = { x: e.screenX, width: window.innerWidth };
  els.grip.setPointerCapture(e.pointerId);
  e.preventDefault();
});

window.addEventListener("pointermove", (e) => {
  if (!startMouse) return;
  window.sonoraMini.resize(sizeFor(e.screenX - startMouse.x, startMouse.width));
});

window.addEventListener("pointerup", (e) => {
  if (!startMouse) return;
  const size = sizeFor(e.screenX - startMouse.x, startMouse.width);
  startMouse = null;
  window.sonoraMini.resizeEnd(size);
});

window.setInterval(tick, 500);
draw();
