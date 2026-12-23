/* The desktop widget's page. It draws what the shell sends and reports button
   presses and slider moves; it has no Node and talks to nothing else. */
const $ = (id) => document.getElementById(id);
let state = null;
let dragging = false;
/* A transparent pixel, so an empty or failed cover shows the box's gradient
   and never a broken-image edge. */
const BLANK = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const clock = (seconds) => {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};
const fill = (input) => input.style.setProperty("--fill", `${(input.value / input.max) * 100}%`);

function elapsed(now) {
  if (!state || !(state.duration > 0)) return 0;
  const drift = state.playing ? (now - state.at) / 1000 : 0;
  return Math.max(0, Math.min(state.duration, state.position + drift));
}

function draw() {
  const has = !!state && state.hasTrack;
  $("song").textContent = state && state.title ? state.title : "Nothing playing";
  $("artist").textContent = state && state.title ? state.artist : "Pick a song in Sonora";
  if (state && state.cover) {
    if ($("cover").getAttribute("src") !== state.cover) $("cover").setAttribute("src", state.cover);
  } else {
    $("cover").setAttribute("src", BLANK);
  }
  for (const id of ["toggle", "seek"]) $(id).disabled = !has;
  $("prev").disabled = !has || !state.many;
  $("next").disabled = !has || !state.many;
  $("icon-play").toggleAttribute("hidden", !!(state && state.playing));
  $("icon-pause").toggleAttribute("hidden", !(state && state.playing));
  $("toggle").setAttribute("aria-label", state && state.playing ? "Pause" : "Play");
  if (state && !volumeDragging) {
    $("volume").value = String(state.volume ?? 100);
    fill($("volume"));
  }
}

let volumeDragging = false;

function tick() {
  const total = state && state.duration > 0 ? state.duration : 0;
  const at = elapsed(Date.now());
  if (!dragging) {
    $("seek").value = total ? String(Math.round((at / total) * 1000)) : "0";
    fill($("seek"));
    $("elapsed").textContent = clock(at);
  }
  $("remaining").textContent = total ? clock(total) : "0:00";
}

$("cover").addEventListener("error", () => {
  if ($("cover").getAttribute("src") !== BLANK) $("cover").setAttribute("src", BLANK);
});
window.sonoraMini.onState((next) => {
  state = next ? { ...next, at: Date.now() } : null;
  draw();
  tick();
});

$("toggle").addEventListener("click", () => window.sonoraMini.command("toggle"));
$("prev").addEventListener("click", () => window.sonoraMini.command("prev"));
$("next").addEventListener("click", () => window.sonoraMini.command("next"));
$("open").addEventListener("click", () => window.sonoraMini.showMain());

$("seek").addEventListener("input", () => {
  dragging = true;
  fill($("seek"));
  if (state && state.duration > 0) $("elapsed").textContent = clock((Number($("seek").value) / 1000) * state.duration);
});
$("seek").addEventListener("change", () => {
  if (state && state.duration > 0) {
    const seconds = (Number($("seek").value) / 1000) * state.duration;
    window.sonoraMini.control("seek", seconds);
    // The bar holds where it was dropped until the page confirms.
    state = { ...state, position: seconds, at: Date.now() };
  }
  dragging = false;
});

$("volume").addEventListener("input", () => {
  volumeDragging = true;
  fill($("volume"));
  window.sonoraMini.control("volume", Number($("volume").value));
});
$("volume").addEventListener("change", () => {
  volumeDragging = false;
});

window.setInterval(tick, 500);
fill($("volume"));
draw();
