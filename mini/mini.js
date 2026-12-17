/* The mini player's page. It only draws what the shell tells it and sends back
   button presses; it has no Node and talks to nothing else. */
const $ = (id) => document.getElementById(id);
const els = {
  mini: $("mini"), cover: $("cover"), title: $("title"), artist: $("artist"), fill: $("fill"),
  toggle: $("toggle"), prev: $("prev"), next: $("next"), play: $("icon-play"), pause: $("icon-pause"),
};
let state = null;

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
    els.cover.removeAttribute("src");
  }
  els.toggle.disabled = !has;
  els.prev.disabled = !has || !state.many;
  els.next.disabled = !has || !state.many;
  els.play.hidden = !!(state && state.playing);
  els.pause.hidden = !(state && state.playing);
  els.toggle.setAttribute("aria-label", state && state.playing ? "Pause" : "Play");
}

function tick() {
  const total = state && state.duration > 0 ? state.duration : 0;
  els.fill.style.width = total ? `${(elapsed(Date.now()) / total) * 100}%` : "0";
}

window.sonoraMini.onState((next) => {
  state = next ? { ...next, at: Date.now() } : null;
  draw();
  tick();
});
els.toggle.addEventListener("click", () => window.sonoraMini.command("toggle"));
els.prev.addEventListener("click", () => window.sonoraMini.command("prev"));
els.next.addEventListener("click", () => window.sonoraMini.command("next"));
$("open").addEventListener("click", () => window.sonoraMini.showMain());
$("close").addEventListener("click", () => window.sonoraMini.close());
window.setInterval(tick, 500);
draw();
