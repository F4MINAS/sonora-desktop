/* The macOS menu bar panel. It receives the same playback state as the mini
   player and desktop widget, plus lyrics and the queue/playlists lists, and
   sends its buttons and seek bar back through the shell. No Node here. */
const $ = (id) => document.getElementById(id);
const BLANK =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

const els = {
  pop: $("pop"),
  cover: $("cover"),
  title: $("title"),
  artist: $("artist"),
  seek: $("seek"),
  elapsed: $("elapsed"),
  duration: $("duration"),
  like: $("like"),
  prev: $("prev"),
  toggle: $("toggle"),
  next: $("next"),
  controls: $("controls"),
  lyricsToggle: $("lyrics-toggle"),
  queueToggle: $("queue-toggle"),
  queuePanel: $("queue-panel"),
  queueList: $("queue-list"),
  playlistList: $("playlist-list"),
  lyrics: $("lyrics"),
  lyricsView: $("lyrics-view"),
  lyricsTrack: $("lyrics-track"),
  lyricsEmpty: $("lyrics-empty"),
  play: $("icon-play"),
  pause: $("icon-pause"),
};

let state = null;
let dragging = false;
let lastSeek = 0;
let queueOpen = false;
let lyricsOpen = false;
let listSig = "";
let lyricsSig = "";
let lyricsMode = "empty";
let lineEls = [];
let lineTimes = [];
let activeLine = -2;

const clock = (seconds) => {
  const total = Math.max(0, Math.round(seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
};

const fill = (input) => {
  const max = Number(input.max) || 1;
  input.style.setProperty("--fill", `${(Number(input.value) / max) * 100}%`);
};

function elapsed(now) {
  if (!state || !(state.duration > 0)) return 0;
  const drift = state.playing ? (now - (state.at ?? now)) / 1000 : 0;
  return Math.max(0, Math.min(state.duration, state.position + drift));
}

function setPicture(img, src) {
  const next = src || BLANK;
  if (img.getAttribute("src") !== next) img.setAttribute("src", next);
}

function listItem(item, kind) {
  const row = document.createElement("button");
  row.type = "button";
  row.className = "q-item";
  row.title = kind === "queue" ? `Play ${item.title}` : `Play ${item.name}`;
  row.setAttribute("aria-label", row.title);
  row.addEventListener("click", () => {
    if (!item.id) return;
    if (kind === "queue") window.sonoraMini.playQueue(item.id);
    else window.sonoraMini.playPlaylist(item.id);
    window.sonoraMini.close();
  });
  const img = document.createElement("img");
  img.alt = "";
  img.draggable = false;
  img.src = item.cover || BLANK;
  img.addEventListener("error", () => {
    if (img.getAttribute("src") !== BLANK) img.setAttribute("src", BLANK);
  });
  const text = document.createElement("div");
  text.className = "q-text";
  const name = document.createElement("div");
  name.className = "q-name";
  name.textContent = kind === "queue" ? item.title : item.name;
  const sub = document.createElement("div");
  sub.className = "q-artist";
  sub.textContent =
    kind === "queue"
      ? item.artist || "Song"
      : `${item.count || 0} ${item.count === 1 ? "song" : "songs"}`;
  text.append(name, sub);
  row.append(img, text);
  return row;
}

function renderLists() {
  const queue = Array.isArray(state?.queue) ? state.queue : [];
  const playlists = Array.isArray(state?.playlists) ? state.playlists : [];
  const sig = `${queue
    .map((item) => `${item.id}:${item.title}:${item.cover}`)
    .join(",")}|${playlists
    .map((item) => `${item.id}:${item.name}:${item.count}:${item.cover}`)
    .join(",")}`;
  if (sig === listSig) return;
  listSig = sig;
  els.queueList.replaceChildren();
  els.playlistList.replaceChildren();
  if (!queue.length) {
    const empty = document.createElement("div");
    empty.className = "q-empty";
    empty.textContent = "Nothing up next";
    els.queueList.append(empty);
  } else {
    for (const item of queue) els.queueList.append(listItem(item, "queue"));
  }
  if (!playlists.length) {
    const empty = document.createElement("div");
    empty.className = "q-empty";
    empty.textContent = "No playlists yet";
    els.playlistList.append(empty);
  } else {
    for (const item of playlists) els.playlistList.append(listItem(item, "playlist"));
  }
}

function positionLyrics(index) {
  if (lyricsMode !== "synced" || !lineEls.length) return;
  const line = lineEls[Math.max(0, Math.min(lineEls.length - 1, index))];
  if (!line) return;
  const view = els.lyricsView;
  const top = line.offsetTop + line.offsetHeight / 2;
  const target = Math.round(view.clientHeight * 0.36 - top);
  els.lyricsTrack.style.transform = `translateY(${target}px)`;
}

function setActive(index) {
  if (index === activeLine) return;
  activeLine = index;
  lineEls.forEach((line, i) => {
    line.classList.toggle("is-active", i === index);
    line.classList.toggle("is-sung", index >= 0 && i < index);
  });
  positionLyrics(index < 0 ? 0 : index);
}

function setLyricsEmpty(text) {
  lyricsMode = "empty";
  lineEls = [];
  lineTimes = [];
  activeLine = -2;
  els.lyricsView.dataset.mode = "empty";
  els.lyricsTrack.replaceChildren();
  els.lyricsTrack.style.transform = "";
  els.lyricsEmpty.textContent = text;
}

function buildLyrics(lyrics) {
  lineEls = [];
  lineTimes = [];
  activeLine = -2;
  els.lyricsTrack.style.transform = "";
  els.lyricsTrack.replaceChildren();
  if (!state || !state.hasTrack) {
    setLyricsEmpty("Play something in Sonora to see the lyrics.");
    return;
  }
  if (!lyrics) {
    setLyricsEmpty("Looking for lyrics…");
    return;
  }
  if (lyrics.instrumental) {
    setLyricsEmpty("Instrumental");
    return;
  }
  const synced = (Array.isArray(lyrics.synced) ? lyrics.synced : []).filter(
    (line) => line && typeof line.text === "string" && line.text.trim(),
  );
  if (synced.length) {
    lyricsMode = "synced";
    els.lyricsView.dataset.mode = "synced";
    els.lyricsView.scrollTop = 0;
    for (const item of synced) {
      const line = document.createElement("p");
      line.className = "lyric-line";
      line.textContent = item.text;
      els.lyricsTrack.append(line);
      lineEls.push(line);
      lineTimes.push(Number(item.at) || 0);
    }
    requestAnimationFrame(() => positionLyrics(activeLine >= 0 ? activeLine : 0));
    return;
  }
  const plain = String(lyrics.plain || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (plain.length) {
    lyricsMode = "plain";
    els.lyricsView.dataset.mode = "plain";
    els.lyricsView.scrollTop = 0;
    for (const text of plain) {
      const line = document.createElement("p");
      line.className = "lyric-line";
      line.textContent = text;
      els.lyricsTrack.append(line);
    }
    return;
  }
  setLyricsEmpty("No lyrics for this song.");
}

/* "ready": the song has lyrics to show, so the mic appears. "loading": the
   page is still looking, so the mic stays away but an open panel waits.
   "none": no song or no words (an instrumental too), so the mic and the panel
   go away. */
function lyricsAvailability() {
  if (!state || !state.hasTrack) return "none";
  const lyrics = state.lyrics;
  if (!lyrics) return "loading";
  if (lyrics.instrumental) return "none";
  const synced = (Array.isArray(lyrics.synced) ? lyrics.synced : []).filter(
    (line) => line && typeof line.text === "string" && line.text.trim(),
  );
  if (synced.length) return "ready";
  return String(lyrics.plain || "").trim() ? "ready" : "none";
}

function fitWindow() {
  if (!window.sonoraMini || typeof window.sonoraMini.fitPopover !== "function") return;
  if (queueOpen || lyricsOpen) {
    /* The shell caps this to the screen's free height below the menu bar. */
    window.sonoraMini.fitPopover(1000);
    return;
  }
  requestAnimationFrame(() => {
    if (queueOpen || lyricsOpen) return;
    const height = Math.ceil(els.pop.getBoundingClientRect().height) + 24;
    window.sonoraMini.fitPopover(height);
  });
}

/* The chip, the queue panel and the lyrics panel share one stage: only one is
   open at a time, the mic exists only for a song with lyrics, and a song
   without lyrics closes an open lyrics panel. */
function syncStage() {
  const availability = lyricsAvailability();
  if (availability === "none") lyricsOpen = false;
  if (queueOpen) lyricsOpen = false;
  const canShow = availability === "ready";
  els.pop.dataset.queue = queueOpen ? "open" : "closed";
  els.pop.dataset.lyrics = lyricsOpen ? "open" : "closed";
  els.queueToggle.setAttribute("aria-expanded", String(queueOpen));
  els.queuePanel.hidden = !queueOpen;
  els.lyrics.hidden = !lyricsOpen;
  els.lyricsToggle.hidden = !canShow;
  els.lyricsToggle.disabled = !canShow;
  els.lyricsToggle.setAttribute("aria-pressed", String(lyricsOpen));
  els.lyricsToggle.setAttribute("aria-label", lyricsOpen ? "Hide lyrics" : "Show lyrics");
  els.lyricsToggle.title = lyricsOpen ? "Hide lyrics" : "Show lyrics";
  els.controls.dataset.mic = canShow ? "on" : "off";
  fitWindow();
}

function drawLyrics() {
  if (!lyricsOpen) return;
  const lyrics = state && state.hasTrack ? state.lyrics || null : null;
  const sig = !state || !state.hasTrack
    ? "none"
    : lyrics
      ? `lyrics|${state.title || ""}|${lyrics.instrumental ? "i" : ""}|${
          (lyrics.synced || []).length
        }|${lyrics.synced?.[0]?.at ?? ""}|${
          lyrics.synced?.[lyrics.synced.length - 1]?.text ?? ""
        }|${(lyrics.plain || "").length}|${(lyrics.plain || "").slice(0, 42)}`
      : `loading|${state.title || ""}`;
  if (sig !== lyricsSig) {
    lyricsSig = sig;
    buildLyrics(lyrics);
  }
  if (lyricsMode === "synced") {
    const at = elapsed(Date.now());
    let index = -1;
    for (let i = 0; i < lineTimes.length; i += 1) {
      if (lineTimes[i] <= at + 0.2) index = i;
      else break;
    }
    setActive(index);
  }
}

function drawLike() {
  const liked = !!state?.liked;
  els.like.classList.toggle("is-liked", liked);
  els.like.setAttribute("aria-pressed", String(liked));
  els.like.setAttribute("aria-label", liked ? "Unlike song" : "Like song");
  els.like.title = liked ? "Unlike song" : "Like song";
}

function draw() {
  const has = !!state && state.hasTrack;
  els.pop.dataset.empty = String(!has);
  els.title.textContent = has && state.title ? state.title : "Nothing playing";
  els.artist.textContent = has ? state.artist || "" : "Pick a song in Sonora";
  setPicture(els.cover, has ? state.cover : "");
  els.seek.disabled = !has;
  els.like.disabled = !has;
  els.prev.disabled = !has || !state.many;
  els.next.disabled = !has || !state.many;
  els.toggle.disabled = !has;
  els.play.toggleAttribute("hidden", !!(state && state.playing));
  els.pause.toggleAttribute("hidden", !has || !state.playing);
  els.toggle.setAttribute("aria-label", state && state.playing ? "Pause" : "Play");
  els.toggle.title = state && state.playing ? "Pause" : "Play";
  drawLike();
  renderLists();
  syncStage();
  drawLyrics();
}

function tick() {
  const total = state && state.duration > 0 ? state.duration : 0;
  const at = elapsed(Date.now());
  if (!dragging) {
    els.seek.value = total ? String(Math.round((at / total) * 1000)) : "0";
    fill(els.seek);
    els.elapsed.textContent = clock(at);
  }
  els.duration.textContent = total ? clock(total) : "0:00";
  if (lyricsOpen) drawLyrics();
  lastSeek = at;
}

function reflowLyrics() {
  if (lyricsOpen) requestAnimationFrame(() => positionLyrics(activeLine < 0 ? 0 : activeLine));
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
els.like.addEventListener("click", () => {
  if (!state?.hasTrack) return;
  state = { ...state, liked: !state.liked };
  drawLike();
  window.sonoraMini.command("like");
});
els.lyricsToggle.addEventListener("click", () => {
  if (lyricsAvailability() !== "ready") return;
  const next = !lyricsOpen;
  if (next) queueOpen = false;
  lyricsOpen = next;
  syncStage();
  drawLyrics();
  reflowLyrics();
});
els.queueToggle.addEventListener("click", () => {
  const next = !queueOpen;
  if (next) lyricsOpen = false;
  queueOpen = next;
  syncStage();
  if (queueOpen) renderLists();
});
window.addEventListener("resize", reflowLyrics);

els.seek.addEventListener("input", () => {
  dragging = true;
  fill(els.seek);
  if (state && state.duration > 0) {
    els.elapsed.textContent = clock((Number(els.seek.value) / 1000) * state.duration);
  }
});
els.seek.addEventListener("change", () => {
  if (state && state.duration > 0) {
    const seconds = (Number(els.seek.value) / 1000) * state.duration;
    window.sonoraMini.control("seek", seconds);
    state = { ...state, position: seconds, at: Date.now() };
    lastSeek = seconds;
  }
  dragging = false;
  tick();
});

/* Opening the panel gives its window focus, and the browser would pass that to
   the first control and ring the seek bar. The panel takes it instead; Tab
   still walks the controls from the top. */
window.addEventListener("focus", () => els.pop.focus({ preventScroll: true }));

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.sonoraMini.close();
});

window.setInterval(tick, 250);
fill(els.seek);
draw();
