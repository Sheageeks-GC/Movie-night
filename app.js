// Shea Movie Night — the web app. Plain JavaScript, no build step.
const FN = "https://nikjtlwntmrcjxffttsz.supabase.co/functions/v1/movie-night";
const IMG = "https://image.tmdb.org/t/p/";
const app = document.getElementById("app");

const S = {
  token: safeGet("mn_token"),
  me: null,
  people: [],
};

function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function safeSet(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } }
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

async function api(action, data = {}) {
  const res = await fetch(FN, {
    method: "POST",
    headers: { "content-type": "application/json", ...(S.token ? { "x-session": S.token } : {}) },
    body: JSON.stringify({ action, ...data }),
  });
  const out = await res.json().catch(() => ({ error: "Couldn't reach the server." }));
  if (res.status === 401 && action !== "login") { signOut(); throw new Error(out.error || "Please sign in."); }
  if (!res.ok) throw new Error(out.error || "Something went wrong.");
  return out;
}

function toast(msg) {
  const t = document.createElement("div");
  t.className = "toast"; t.setAttribute("role", "status"); t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2600);
}
function showError(e) { toast(e.message || String(e)); }

// ---------- shared bits ----------
const TABS = [["#/", "HOME"], ["#/find", "FIND"], ["#/lists", "MY LISTS"], ["#/reviews", "REVIEWS"]];
function tabs(active) {
  return `<nav class="tabs" aria-label="Main">${TABS.map(([h, l]) => `<a href="${h}" ${active === h ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</nav>`;
}
function page(html, active) {
  app.innerHTML = `<main>${html}</main>${active !== undefined ? tabs(active) : ""}`;
  window.scrollTo(0, 0);
}
function who() {
  return `<a class="btn" href="#/signin" style="font-size:14px;padding:0 10px">${esc(S.me?.name)} · switch</a>`;
}
function back(label = "Back") {
  return `<button class="back btn link" style="color:var(--gold);font-weight:600" data-back>‹ ${esc(label)}</button>`;
}
function meta(c) {
  const bits = [c.year, c.cert, c.runtime ? `${Math.floor(c.runtime / 60)}h ${c.runtime % 60}m` : null].filter(Boolean);
  return bits.join(" · ");
}
function kidLabel(c) { return c.kid_friendly === true ? "Kid-friendly" : c.kid_friendly === false ? "Not kid-friendly" : "Kid-friendly? Check first"; }
function poster(p, size = "w185") { return p ? `${IMG}${size}${p}` : ""; }

function ticket(c, opts = {}) {
  const reason = opts.reason ?? c.reason;
  const addBtn = opts.addHtml ?? `<button class="stub-btn ${c.on_list ? "on" : ""}" data-addlist="${c.id}" data-title="${esc(c.title)}">${c.on_list ? "✓ On list" : "+ List"}</button>`;
  const stub = opts.stub === false ? "" : opts.stubHtml ?? `<div class="stub stub2">${addBtn}${seenButton(c)}</div>`;
  return `<div class="ticket" data-ticket="${c.id}">
    <a class="poster" href="#/movie/${c.id}" aria-hidden="true" tabindex="-1">${c.poster ? `<img src="${poster(c.poster, "w154")}" alt="" loading="lazy">` : `<span class="noposter"></span>`}</a>
    <a class="body" href="#/movie/${c.id}">
      <span class="t">${esc(c.title)}</span>
      <span class="m">${esc(meta(c))}</span>
      <span class="m">${esc(c.where)}${c.kid_friendly ? " · Kid-friendly" : ""}${opts.extraMeta ? ` · ${esc(opts.extraMeta)}` : ""}</span>
      <span class="m seenline">${esc(seenText(c.seen_by))}</span>
      ${reason ? `<span class="r">${esc(reason)}</span>` : ""}
    </a>${stub}</div>`;
}
function seenText(list) {
  if (!list?.length) return "";
  const names = list.map((n) => (n === S.me?.name ? "you" : n));
  return `Seen by ${names.join(", ")}`;
}
function seenButton(c) {
  const mine = (c.seen_by ?? []).includes(S.me?.name);
  return `<button class="stub-btn ${mine ? "on" : ""}" data-seenit="${c.id}" data-title="${esc(c.title)}">${mine ? "✓ Seen" : "Seen it"}</button>`;
}

// "Who's seen it?" sheet. Marks the movie seen for everyone picked.
function openSeenSheet(tmdbId, title, already = [], onDone) {
  const picked = new Set([S.me.id]);
  for (const p of S.people) if (already.includes(p.name)) picked.add(p.id);
  const bg = document.createElement("div");
  bg.className = "sheet-bg";
  const render = () => {
    const all = S.people.every((p) => picked.has(p.id));
    bg.innerHTML = `<div class="sheet" role="dialog" aria-label="Who's seen it">
      <h2>Who's seen “${esc(title)}”?</h2>
      <p class="sub" style="font-size:14px">It stops showing up as a suggestion for them, and everyone can see who's watched it.</p>
      <div class="wrap">${S.people.map((p) => `<button class="chip ${picked.has(p.id) ? "on" : ""}" data-pp="${p.id}" aria-pressed="${picked.has(p.id)}">${picked.has(p.id) ? "✓ " : ""}${esc(p.id === S.me.id ? "Me" : p.name)}</button>`).join("")}</div>
      <button class="btn" data-all>${all ? "Just me" : "Everyone's seen it"}</button>
      <button class="btn primary" data-save>SAVE</button>
      <button class="btn" data-close>Cancel</button></div>`;
  };
  render();
  document.body.appendChild(bg);
  bg.addEventListener("click", async (e) => {
    const pp = e.target.closest("[data-pp]");
    if (pp) { picked.has(pp.dataset.pp) ? picked.delete(pp.dataset.pp) : picked.add(pp.dataset.pp); return render(); }
    if (e.target.closest("[data-all]")) {
      const all = S.people.every((p) => picked.has(p.id));
      picked.clear(); if (all) picked.add(S.me.id); else S.people.forEach((p) => picked.add(p.id));
      return render();
    }
    if (e.target.closest("[data-save]")) {
      try {
        await api("seen_mark", { id: tmdbId, person_ids: [...picked] });
        const names = S.people.filter((p) => picked.has(p.id)).map((p) => p.name);
        bg.remove(); toast("Marked as seen"); onDone?.([...new Set([...already, ...names])]);
      } catch (err) { showError(err); }
      return;
    }
    if (e.target === bg || e.target.closest("[data-close]")) bg.remove();
  });
}

// List picker: which list should this movie go on?
async function openListPicker(tmdbId, title, onDone) {
  let lists;
  try { lists = (await api("movie", { id: tmdbId })).lists; } catch (e) { return showError(e); }
  const bg = document.createElement("div");
  bg.className = "sheet-bg";
  const render = () => {
    bg.innerHTML = `<div class="sheet" role="dialog" aria-label="Add to a list">
      <h2>Add “${esc(title)}” to</h2>
      ${lists.map((l) => `<button class="btn ${l.on ? "on" : ""}" style="justify-content:space-between" data-pick="${l.id}" aria-pressed="${l.on}"><span>${esc(l.name)}</span><span>${l.on ? "✓ On it" : "+ Add"}</span></button>`).join("")}
      <a class="btn" href="#/lists/new">+ New list</a>
      <button class="btn primary" data-close>DONE</button></div>`;
  };
  render();
  document.body.appendChild(bg);
  bg.addEventListener("click", async (e) => {
    const pick = e.target.closest("[data-pick]");
    if (pick) {
      const l = lists.find((x) => x.id === pick.dataset.pick);
      try {
        await api(l.on ? "list_remove" : "list_add", { list_id: l.id, tmdb_id: tmdbId });
        l.on = !l.on; safeSet("mn_last_list", l.id); render();
      } catch (err) { showError(err); }
      return;
    }
    if (e.target === bg || e.target.closest("[data-close]") || e.target.closest("a")) {
      bg.remove(); onDone?.(lists.some((l) => l.on));
    }
  });
}

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-back]");
  if (b) { e.preventDefault(); history.length > 1 ? history.back() : (location.hash = "#/"); return; }
  const seen = e.target.closest("[data-seenit]");
  if (seen) {
    e.preventDefault();
    const t = seen.closest("[data-ticket]");
    const line = t?.querySelector(".seenline");
    const already = (line?.textContent || "").replace(/^Seen by /, "").split(", ").filter(Boolean).map((n) => (n === "you" ? S.me.name : n));
    openSeenSheet(Number(seen.dataset.seenit), seen.dataset.title, already, (names) => {
      if (t && t.closest("[data-hide-seen]")) { t.remove(); return; }
      if (line) line.textContent = seenText(names);
      if (names.includes(S.me.name)) { seen.classList.add("on"); seen.textContent = "✓ Seen"; }
    });
    return;
  }
  const add = e.target.closest("[data-addlist]");
  if (add) {
    e.preventDefault();
    openListPicker(Number(add.dataset.addlist), add.dataset.title, (on) => {
      add.classList.toggle("on", on); add.textContent = on ? "✓ On list" : "+ List";
    });
  }
});

// ---------- sign in ----------
async function viewSignIn() {
  let people = S.people;
  if (!people.length) {
    page(`<div class="loading">Loading…</div>`);
    try { people = S.people = (await api("people")).people; } catch (e) { return page(`<div class="empty">${esc(e.message)}</div>`); }
  }
  let chosen = null, pin = "", first = null, firstTime = false;
  const draw = () => {
    const label = !chosen ? "" : firstTime ? (first ? "TYPE IT AGAIN" : "PICK 4 NUMBERS YOU'LL REMEMBER") : `${chosen.name.toUpperCase()}'S PIN`;
    page(`
      <div class="brand">SHEA MOVIE NIGHT</div>
      <h1>Who's watching?</h1>
      <div class="grid2">${people.map((p) => `<button class="btn ${chosen?.id === p.id ? "primary" : ""}" style="${chosen?.id === p.id ? "font-family:var(--body);font-size:16px;font-weight:700;min-height:50px;letter-spacing:0" : "min-height:50px;font-size:16px"}" data-who="${p.id}" aria-pressed="${chosen?.id === p.id}">${esc(p.name)}</button>`).join("")}</div>
      ${chosen ? `
        <div class="stack" style="align-items:center"><h2>${label}</h2>
          <div class="dots" role="img" aria-label="${pin.length} of 4 numbers entered">${[0, 1, 2, 3].map((i) => `<span class="${i < pin.length ? "f" : ""}"></span>`).join("")}</div></div>
        <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button data-k="${n}">${n}</button>`).join("")}<span></span><button data-k="0">0</button><button data-k="del" aria-label="Delete last number" style="font-family:var(--body);font-size:18px">⌫</button></div>
        <p class="sub">${firstTime ? "First time here. Pick a PIN only you know." : "Forgot it? Dad can reset it."} This phone keeps you signed in.</p>` : `<p class="sub">Tap your name. First time? You'll pick a 4-number PIN.</p>`}
    `);
  };
  draw();
  app.onclick = async (e) => {
    const w = e.target.closest("[data-who]");
    if (w) {
      chosen = people.find((p) => p.id === w.dataset.who); pin = ""; first = null;
      try { firstTime = !(await api("has_pin", { person_id: chosen.id })).has_pin; } catch (err) { showError(err); }
      return draw();
    }
    const k = e.target.closest("[data-k]");
    if (!k || !chosen) return;
    if (k.dataset.k === "del") pin = pin.slice(0, -1); else if (pin.length < 4) pin += k.dataset.k;
    draw();
    if (pin.length < 4) return;
    if (firstTime && !first) { first = pin; pin = ""; return draw(); }
    try {
      const r = await api("login", { person_id: chosen.id, pin: firstTime ? first : pin, confirm: firstTime ? pin : undefined });
      S.token = r.token; S.me = r.me; safeSet("mn_token", r.token);
      app.onclick = null;
      location.hash = "#/";
    } catch (err) { showError(err); pin = ""; first = null; draw(); }
  };
}
function signOut() { S.token = null; S.me = null; safeSet("mn_token", null); location.hash = "#/signin"; }

// ---------- home ----------
async function viewHome() {
  page(`<div class="top"><div class="brand">MOVIE NIGHT</div>${who()}</div><div class="loading">Loading…</div>`, "#/");
  let d; try { d = await api("home"); } catch (e) { return showError(e); }
  page(`
    <div class="top"><div class="brand">MOVIE NIGHT</div>${who()}</div>
    <div class="marquee"><div>
      <h2>THE SHEA FAMILY</h2>
      <div class="big">Movie Night</div>
      <div style="color:var(--gold);font-weight:600">Weekend hosting and voting come next</div>
    </div></div>
    <div class="grid2">
      <a class="btn primary" href="#/find" style="font-size:18px">FIND A MOVIE</a>
      <a class="btn" href="#/lists" style="min-height:52px">My lists</a>
    </div>
    <section class="stack">
      <div class="row" style="justify-content:space-between"><h2>Your lists</h2><a class="btn link" href="#/lists/new">+ New list</a></div>
      <div class="scroll">${d.lists.map((l) => `<a class="chip" style="display:inline-flex;align-items:center" href="#/lists/${l.id}">${esc(l.name)} · ${l.count}</a>`).join("")}</div>
    </section>
    <section class="stack">
      <h2>Lately in the family</h2>
      ${d.recent.length ? d.recent.map((r) => ticket(r, { reason: r.quote ? `“${r.quote.text}” ${r.quote.name}` : `Family score ${r.score} of 5`, stubHtml: r.my_stars == null ? `<a class="stub" style="display:flex;align-items:center;justify-content:center" href="#/rate/${r.id}">Rate it</a>` : `<span class="score">${r.score}</span>` })).join("") : `<div class="empty">No reviews yet. After you watch something together, open it and tap “Rate it.”</div>`}
    </section>
  `, "#/");
}

// ---------- find ----------
const MOODS = [["laugh", "Make us laugh"], ["adventure", "Big adventure"], ["edge", "Edge of our seats"], ["feelgood", "Feel-good"], ["spooky", "Spooky, not too scary"], ["heads", "Mess with our heads"]];
const GENRES = [["space", "Space sci-fi"], ["animated", "Animated"], ["fantasy", "Fantasy"], ["superhero", "Superhero"], ["mystery", "Mystery"], ["sports", "Sports"], ["musical", "Musical"], ["western", "Western"], ["documentary", "Documentary"]];
const FILTERS = [["kid", "Kid-friendly"], ["services", "On our services"], ["short", "Under 2 hours"], ["unseen", "Not seen yet"]];
function getFilters() { try { return JSON.parse(safeGet("mn_filters") || "null") ?? { services: true }; } catch { return { services: true }; } }
function filterChips(f) {
  return `<div class="wrap">${FILTERS.map(([k, l]) => `<button class="chip ${f[k] ? "on" : ""}" data-filter="${k}" aria-pressed="${!!f[k]}">${f[k] ? "✓ " : ""}${l}</button>`).join("")}</div>`;
}

function viewFind() {
  const f = getFilters();
  page(`
    <form data-search><label class="sr" for="q">Search movies</label><input id="q" class="input" type="search" placeholder="Search a title" autocomplete="off"></form>
    <h1>What are we in the mood for?</h1>
    <div class="grid2">${MOODS.map(([k, l]) => `<a class="mood" style="display:flex;align-items:center;justify-content:center;text-align:center;padding:0 6px" href="#/find/mood/${k}">${l.toUpperCase()}</a>`).join("")}</div>
    <section class="stack"><h2>Or a genre</h2><div class="scroll">${GENRES.map(([k, l]) => `<a class="chip" style="display:inline-flex;align-items:center" href="#/find/genre/${k}">${l}</a>`).join("")}</div></section>
    <section class="stack"><h2>Only show</h2>${filterChips(f)}</section>
    <a class="btn" href="#/favorites">Directors, actors &amp; studios you like ›</a>
    <p class="credit">Movie info from TMDB. This app uses the TMDB API but isn't endorsed or certified by TMDB.</p>
  `, "#/find");
  app.onsubmit = (e) => {
    if (!e.target.matches("[data-search]")) return;
    e.preventDefault();
    const q = document.getElementById("q").value.trim();
    if (q) location.hash = `#/search/${encodeURIComponent(q)}`;
  };
  app.onclick = (e) => {
    const b = e.target.closest("[data-filter]");
    if (!b) return;
    const ff = getFilters(); ff[b.dataset.filter] = !ff[b.dataset.filter]; safeSet("mn_filters", JSON.stringify(ff));
    viewFind();
  };
}

async function viewResults(kind, key) {
  const label = (kind === "mood" ? MOODS : GENRES).find(([k]) => k === key)?.[1] ?? "Movies";
  let pageNo = 1, items = [], total = 0, totalPages = 1;
  const draw = (loading) => {
    const f = getFilters();
    page(`
      <div class="top">${back("Change mood")}<span class="sub">${total ? `${total.toLocaleString()} matches` : ""}</span></div>
      <h1>${esc(label)}</h1>
      ${filterChips(f)}
      <div class="stack">${items.map((c) => ticket(c)).join("")}</div>
      ${loading ? `<div class="loading">Finding movies…</div>` : !items.length ? `<div class="empty">Nothing matches all those filters. Try turning one off.</div>` : pageNo < totalPages ? `<button class="btn" data-more>Show more</button>` : ""}
    `, "#/find");
  };
  const load = async () => {
    draw(true);
    try {
      const d = await api("discover", { [kind]: key, filters: getFilters(), page: pageNo });
      items = items.concat(d.results); total = d.total; totalPages = d.total_pages;
    } catch (e) { showError(e); }
    draw(false);
  };
  app.onclick = (e) => {
    const b = e.target.closest("[data-filter]");
    if (b) { const ff = getFilters(); ff[b.dataset.filter] = !ff[b.dataset.filter]; safeSet("mn_filters", JSON.stringify(ff)); pageNo = 1; items = []; load(); return; }
    if (e.target.closest("[data-more]")) { pageNo++; load(); }
  };
  load();
}

async function viewSearch(q) {
  page(`<div class="top">${back()}</div><h1>“${esc(q)}”</h1><div class="loading">Searching…</div>`, "#/find");
  try {
    const d = await api("search", { q });
    page(`<div class="top">${back()}</div><h1>“${esc(q)}”</h1>
      <div class="stack">${d.results.map((c) => ticket(c)).join("") || `<div class="empty">No movies by that name. Check the spelling, or try fewer words.</div>`}</div>`, "#/find");
  } catch (e) { showError(e); }
}

// ---------- one movie ----------
async function viewMovie(id) {
  page(`<div class="top">${back()}</div><div class="loading">Loading…</div>`);
  let m; try { m = await api("movie", { id }); } catch (e) { return showError(e); }
  const draw = () => {
    const kid = m.kid_friendly === true ? "✓ Kid-friendly" : m.kid_friendly === false ? "Not kid-friendly" : "Kid-friendly? Check first";
    page(`
      <div class="top">${back()}${who()}</div>
      ${m.trailer ? `<button class="trailer" data-trailer aria-label="Play the trailer"><span class="play"><svg width="24" height="24" viewBox="0 0 24 24" fill="#0E0D0B" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span><span style="font-weight:600">Watch the trailer</span></button>` : ""}
      <div class="hero">
        ${m.poster ? `<img src="${poster(m.poster, "w342")}" alt="">` : ""}
        <div class="stack" style="gap:4px"><h1 style="font-size:30px">${esc(m.title)}</h1>
        <div class="sub">${esc(meta(m))}${m.genres.length ? ` · ${esc(m.genres.slice(0, 2).join(", "))}` : ""}</div>
        ${m.family_score ? `<div style="font-weight:700">Family score ${m.family_score} of 5</div>` : ""}</div>
      </div>
      <div class="grid2">
        <div class="tag cream" style="justify-content:center;text-align:center">${esc(m.where)}</div>
        ${S.me.is_admin ? `<button class="btn" data-kid title="Dad can change this">${kid}</button>` : `<div class="tag" style="justify-content:center">${kid}</div>`}
      </div>
      <div class="grid2">
        <button class="btn ${m.seen_by_me ? "on" : ""}" data-seen aria-pressed="${m.seen_by_me}">${m.seen_by_me ? "✓ I've seen it" : "I've seen it"}</button>
        <button class="btn" data-addlist="${m.id}" data-title="${esc(m.title)}">${m.lists.some((l) => l.on) ? "✓ On a list" : "+ Add to a list"}</button>
      </div>
      <div class="row" style="justify-content:space-between;margin-top:-6px"><span class="sub">${m.seen_by.length ? `Also seen it: ${esc(m.seen_by.join(", "))}` : "Nobody else has marked it seen."}</span><button class="btn link" data-seen-others>Who else?</button></div>
      <a class="btn primary" href="#/rate/${m.id}">${m.my_rating ? `YOU GAVE IT ${m.my_rating.stars} ★ · EDIT` : "RATE IT"}</a>
      ${m.overview ? `<p style="margin:0;line-height:1.5">${esc(m.overview)}</p>` : ""}
      <section class="stack" style="gap:0">
        ${m.directors.map((d) => personRow("director", d, "Director")).join("")}
        ${m.cast.slice(0, 6).map((c) => personRow("actor", c, c.character || "Cast")).join("")}
        ${m.studios.map((s) => `<div class="line"><a class="grow" href="#/studio/${s.id}"><span class="meta">Studio</span><span class="name">${esc(s.name)} ›</span></a><button class="btn ${s.following ? "on" : ""}" data-follow="studio" data-ref="${s.id}" data-name="${esc(s.name)}" aria-pressed="${s.following}">${s.following ? "✓ Following" : "Follow"}</button></div>`).join("")}
      </section>
      ${m.reviews.length ? `<section class="stack"><h2>The family said</h2>${m.reviews.map((r) => `<div class="line" style="align-items:flex-start;padding:8px 0"><div class="grow"><span class="name">${esc(r.name)} <span style="color:var(--gold)">${"★".repeat(r.stars)}</span><span style="color:var(--outline)">${"☆".repeat(5 - r.stars)}</span></span>${r.review ? `<span>${esc(r.review)}</span>` : `<span class="meta">Rated, no review</span>`}</div></div>`).join("")}</section>` : ""}
    `);
  };
  draw();
  app.onclick = async (e) => {
    if (e.target.closest("[data-trailer]")) {
      const box = e.target.closest("[data-trailer]");
      box.outerHTML = `<div class="trailer"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(m.trailer)}?autoplay=1&rel=0" title="Trailer for ${esc(m.title)}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>`;
      return;
    }
    if (e.target.closest("[data-seen-others]")) {
      const already = [...m.seen_by, ...(m.seen_by_me ? [S.me.name] : [])];
      openSeenSheet(m.id, m.title, already, (names) => { m.seen_by = names.filter((n) => n !== S.me.name); m.seen_by_me = names.includes(S.me.name); draw(); });
      return;
    }
    if (e.target.closest("[data-seen]")) {
      try { await api("seen", { id: m.id, on: !m.seen_by_me }); m.seen_by_me = !m.seen_by_me; draw(); } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-kid]")) {
      const next = m.kid_friendly === true ? false : true;
      try { await api("kid_set", { id: m.id, value: next }); m.kid_friendly = next; toast(next ? "Marked kid-friendly" : "Marked not kid-friendly"); draw(); } catch (err) { showError(err); }
      return;
    }
    const f = e.target.closest("[data-follow]");
    if (f) {
      const on = f.getAttribute("aria-pressed") !== "true";
      try {
        await api("follow", { kind: f.dataset.follow, ref_id: Number(f.dataset.ref), name: f.dataset.name, on });
        for (const arr of [m.directors, m.cast, m.studios]) for (const x of arr) if (String(x.id) === f.dataset.ref) x.following = on;
        draw(); toast(on ? `Following ${f.dataset.name}` : `Unfollowed ${f.dataset.name}`);
      } catch (err) { showError(err); }
    }
  };
}
function personRow(kind, p, label) {
  return `<div class="line"><div class="grow"><span class="meta">${esc(label)}</span><span class="name">${esc(p.name)}</span></div><button class="btn ${p.following ? "on" : ""}" data-follow="${kind}" data-ref="${p.id}" data-name="${esc(p.name)}" aria-pressed="${p.following}">${p.following ? "✓ Following" : "Follow"}</button></div>`;
}

// ---------- rate ----------
async function viewRate(id) {
  page(`<div class="top">${back()}</div><div class="loading">Loading…</div>`);
  let m; try { m = await api("movie", { id }); } catch (e) { return showError(e); }
  let stars = m.my_rating?.stars ?? 0;
  const draw = () => {
    const text = document.getElementById("rv")?.value ?? m.my_rating?.review ?? "";
    page(`
      <div class="top">${back()}${who()}</div>
      <h1>${esc(m.title)}</h1>
      <div class="panel">
        <h2>Your rating</h2>
        <div class="stars" role="group" aria-label="Your rating">${[1, 2, 3, 4, 5].map((n) => `<button class="${n <= stars ? "on" : ""}" data-star="${n}" aria-label="${n} star${n > 1 ? "s" : ""}" aria-pressed="${n === stars}">${n <= stars ? "★" : "☆"}</button>`).join("")}</div>
        <label class="field" for="rv">YOUR REVIEW (OPTIONAL)</label>
        <textarea id="rv" class="input" placeholder="What did you think? No spoilers.">${esc(text)}</textarea>
        <button class="btn primary" data-post ${stars ? "" : "disabled"}>POST</button>
      </div>
    `);
  };
  draw();
  app.onclick = async (e) => {
    const s = e.target.closest("[data-star]");
    if (s) { stars = Number(s.dataset.star); draw(); return; }
    if (e.target.closest("[data-post]") && stars) {
      try { await api("rate", { id: m.id, stars, review: document.getElementById("rv").value }); toast("Posted. Thanks!"); history.back(); } catch (err) { showError(err); }
    }
  };
}

// ---------- lists ----------
async function viewLists(listId) {
  page(`<div class="top"><h2>Your lists</h2>${who()}</div><div class="loading">Loading…</div>`, "#/lists");
  let lists; try { lists = (await api("lists")).lists; } catch (e) { return showError(e); }
  if (!listId) listId = safeGet("mn_last_list") && lists.some((l) => l.id === safeGet("mn_last_list")) ? safeGet("mn_last_list") : lists[0]?.id;
  const cur = lists.find((l) => l.id === listId) ?? lists[0];
  if (!cur) return page(`<h1>My lists</h1><div class="empty">No lists yet.</div><a class="btn primary" href="#/lists/new">+ NEW LIST</a>`, "#/lists");
  safeSet("mn_last_list", cur.id);
  let items = [], suggest = null, results = [];
  const leanText = (l) => {
    const parts = [];
    if (l.lean_after && l.lean_before) parts.push(`${l.lean_after}–${l.lean_before - 1}`);
    else if (l.lean_before) parts.push(`before ${l.lean_before}`);
    else if (l.lean_after) parts.push(`${l.lean_after} or newer`);
    if (l.lean_genres?.length) parts.push(l.lean_genres.map((g) => GENRE_NAMES[g]).filter(Boolean).join(", ").toLowerCase());
    return parts.join(", ");
  };
  const draw = () => {
    const withNames = cur.is_family ? "the whole family" : cur.watching_with.length ? cur.watching_with.map((w) => w.name).join(", ") : "just you";
    page(`
      <div class="top"><h1>My lists</h1>${who()}</div>
      <p class="sub" style="font-size:14px;margin-top:-8px">${cur.mine ? "A list is seen only by you and the people you watch it with." : `${esc(cur.owner)} shared this list with you.`}</p>
      <div class="scroll" role="tablist" aria-label="Lists">
        ${lists.map((l) => `<a role="tab" aria-selected="${l.id === cur.id}" class="chip ${l.id === cur.id ? "on" : ""}" style="display:inline-flex;align-items:center${l.id === cur.id ? ";background:var(--gold);border-color:var(--gold);color:var(--bg)" : ""}" href="#/lists/${l.id}">${esc(l.name)}${l.mine ? "" : ` · ${esc(l.owner)}'s`}</a>`).join("")}
        <a class="chip" style="display:inline-flex;align-items:center;border-style:dashed;color:var(--gold);font-weight:700" href="#/lists/new">+ New list</a>
      </div>
      <div class="panel" style="flex-direction:row;align-items:center">
        <div class="stack" style="flex:1;gap:2px"><span><span class="sub">Watching with</span> <b>${esc(withNames)}</b></span>
          ${leanText(cur) ? `<span class="sub" style="font-size:14px">Leans toward: ${esc(leanText(cur))}</span>` : ""}</div>
        ${cur.mine ? `<a class="btn" href="#/lists/${cur.id}/edit">Edit</a>` : ""}
      </div>
      <a class="btn" href="#/favorites" style="justify-content:space-between"><span>Directors, actors &amp; studios you like</span><span style="color:var(--gold)">›</span></a>
      <form data-add class="stack" style="gap:0"><label class="sr" for="add">Add a movie to this list</label>
        <input id="add" class="input" type="search" placeholder="Add a movie to this list" autocomplete="off">
        ${results.length ? `<div style="border:1px solid var(--outline);border-top:0;background:var(--card)">${results.map((r) => `<button type="button" class="line" style="width:100%;padding:0 14px;background:transparent;border:0;border-bottom:1px solid var(--line);text-align:left" data-add-id="${r.id}" ${items.some((i) => i.id === r.id) ? "disabled" : ""}><span class="grow"><span class="name">${esc(r.title)}</span><span class="meta">${esc(meta(r))}</span></span><span style="color:var(--gold);font-weight:700">${items.some((i) => i.id === r.id) ? "✓ On list" : "+ Add"}</span></button>`).join("")}</div>` : ""}
      </form>
      <section class="stack" style="gap:0">
        <h2 style="margin-bottom:4px">On this list · ${items.length}</h2>
        ${items.length ? items.map((c) => `<div class="line"><a class="grow" href="#/movie/${c.id}"><span class="name">${esc(c.title)}</span><span class="meta">${esc([c.year, c.cert, c.where].filter(Boolean).join(" · "))}${c.added_by && c.added_by !== S.me.name ? ` · added by ${esc(c.added_by)}` : ""}</span>${c.seen_by?.length ? `<span class="meta" style="color:var(--gold)">${esc(seenText(c.seen_by))}</span>` : ""}</a><button class="btn" style="min-height:40px;padding:0 10px;font-size:14px" data-item-seen="${c.id}" data-title="${esc(c.title)}">${(c.seen_by ?? []).includes(S.me.name) ? "✓ Seen" : "Seen it"}</button><button class="x" data-remove="${c.id}" aria-label="Remove ${esc(c.title)}"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>`).join("") : `<div class="empty">Nothing here yet. Search above, or add from the suggestions below.</div>`}
      </section>
      <section class="stack">
        <h2>Suggested for ${esc(cur.is_family || !cur.watching_with.length ? "this list" : `you and ${cur.watching_with.map((w) => w.name).join(" & ")}`)}</h2>
        ${suggest === null ? `<div class="loading">Finding suggestions…</div>` : suggest.suggestions.length ? `<div class="stack" data-hide-seen>${suggest.suggestions.map((c) => ticket(c, { addHtml: `<button class="stub-btn" data-suggest-add="${c.id}">+ Add</button>` })).join("")}</div>` : `<div class="empty">Add a few movies you both like, or set what this list leans toward, and suggestions show up here.</div>`}
        ${suggest?.kid_only ? `<p class="sub" style="font-size:14px">Only kid-friendly movies, since a kid is on this list.</p>` : ""}
      </section>
    `, "#/lists");
  };
  const loadItems = async () => { try { items = (await api("list", { id: cur.id })).items; } catch (e) { showError(e); } };
  const loadSuggest = async () => { try { suggest = await api("list_suggest", { id: cur.id }); } catch (e) { suggest = { suggestions: [] }; showError(e); } draw(); };
  await loadItems(); draw(); loadSuggest();

  let timer;
  app.oninput = (e) => {
    if (e.target.id !== "add") return;
    clearTimeout(timer);
    const q = e.target.value.trim();
    timer = setTimeout(async () => {
      if (!q) { results = []; draw(); return; }
      try { results = (await api("search", { q })).results.slice(0, 5); } catch (err) { showError(err); }
      draw();
      const input = document.getElementById("add"); input.focus(); input.value = q;
    }, 350);
  };
  app.onsubmit = (e) => { e.preventDefault(); };
  app.onclick = async (e) => {
    const a = e.target.closest("[data-add-id]") || e.target.closest("[data-suggest-add]");
    if (a) {
      const id = Number(a.dataset.addId || a.dataset.suggestAdd);
      try {
        await api("list_add", { list_id: cur.id, tmdb_id: id });
        results = []; if (suggest) suggest.suggestions = suggest.suggestions.filter((s) => s.id !== id);
        await loadItems(); draw(); toast("Added");
      } catch (err) { showError(err); }
      return;
    }
    const is = e.target.closest("[data-item-seen]");
    if (is) {
      const it = items.find((i) => i.id === Number(is.dataset.itemSeen));
      openSeenSheet(it.id, it.title, it.seen_by ?? [], (names) => { it.seen_by = names; draw(); });
      return;
    }
    const r = e.target.closest("[data-remove]");
    if (r) {
      const id = Number(r.dataset.remove);
      const gone = items.find((i) => i.id === id);
      try {
        await api("list_remove", { list_id: cur.id, tmdb_id: id });
        items = items.filter((i) => i.id !== id); draw();
        undoToast(`Removed ${gone.title}`, async () => { await api("list_add", { list_id: cur.id, tmdb_id: id }); await loadItems(); draw(); });
      } catch (err) { showError(err); }
    }
  };
}
function undoToast(msg, undo) {
  const t = document.createElement("div");
  t.className = "toast"; t.setAttribute("role", "status");
  t.style.cssText += ";display:flex;gap:14px;align-items:center";
  t.innerHTML = `<span>${esc(msg)}</span><button class="btn link" style="color:var(--ink);text-decoration:underline">Undo</button>`;
  t.querySelector("button").onclick = async () => { t.remove(); try { await undo(); } catch (e) { showError(e); } };
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 5000);
}

const GENRE_NAMES = { 28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime", 99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History", 27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance", 878: "Sci-fi", 53: "Thriller", 10752: "War", 37: "Western" };

async function viewListEdit(listId) {
  let l = null;
  if (S.people.length < 2) { try { S.people = (await api("me")).people; } catch (e) { return showError(e); } }
  if (listId) { try { l = (await api("list", { id: listId })).list; } catch (e) { return showError(e); } }
  const st = {
    name: l?.name ?? "", with: new Set((l?.watching_with ?? []).map((w) => w.id)),
    after: l?.lean_after ?? "", before: l?.lean_before ?? "", genres: new Set(l?.lean_genres ?? []),
  };
  const decades = [1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020];
  const draw = () => {
    page(`
      <div class="top">${back()}</div>
      <h1>${l ? "Edit list" : "New list"}</h1>
      ${l?.is_family ? `<p class="sub">Your Family night list is where your 5 picks come from when it's your weekend.</p>` : `
      <label class="field">NAME<input class="input" id="nm" value="${esc(st.name)}" placeholder="With Ellen, Classics with Dad…"></label>
      <section class="stack"><h2>Watching with (they can see and add to it)</h2>
        <div class="wrap">${S.people.filter((p) => p.id !== S.me.id).map((p) => `<button class="chip ${st.with.has(p.id) ? "on" : ""}" data-with="${p.id}" aria-pressed="${st.with.has(p.id)}">${st.with.has(p.id) ? "✓ " : ""}${esc(p.name)}</button>`).join("")}</div>
        <p class="sub" style="font-size:14px">Leave everyone off for a list that's just for you.</p></section>`}
      <section class="stack"><h2>Leans toward (optional)</h2>
        <div class="grid2">
          <label class="field">MADE IN OR AFTER<select class="input" id="af"><option value="">Any year</option>${decades.map((d) => `<option value="${d}" ${String(st.after) === String(d) ? "selected" : ""}>${d}</option>`).join("")}</select></label>
          <label class="field">MADE BEFORE<select class="input" id="bf"><option value="">Any year</option>${decades.slice(1).concat([2030]).map((d) => `<option value="${d}" ${String(st.before) === String(d) ? "selected" : ""}>${d}</option>`).join("")}</select></label>
        </div>
        <div class="wrap">${Object.entries(GENRE_NAMES).map(([id, n]) => `<button class="chip ${st.genres.has(Number(id)) ? "on" : ""}" data-genre="${id}" aria-pressed="${st.genres.has(Number(id))}">${n}</button>`).join("")}</div>
      </section>
      <button class="btn primary" data-save>${l ? "SAVE" : "MAKE THE LIST"}</button>
      ${l && !l.is_family && l.mine ? `<button class="btn" data-del>Delete this list</button>` : ""}
    `, "#/lists");
  };
  const grab = () => {
    st.name = document.getElementById("nm")?.value ?? st.name;
    st.after = document.getElementById("af")?.value ?? st.after;
    st.before = document.getElementById("bf")?.value ?? st.before;
  };
  draw();
  app.onclick = async (e) => {
    const w = e.target.closest("[data-with]");
    if (w) { grab(); st.with.has(w.dataset.with) ? st.with.delete(w.dataset.with) : st.with.add(w.dataset.with); draw(); return; }
    const g = e.target.closest("[data-genre]");
    if (g) { grab(); const id = Number(g.dataset.genre); st.genres.has(id) ? st.genres.delete(id) : st.genres.add(id); draw(); return; }
    if (e.target.closest("[data-save]")) {
      grab();
      const body = { name: st.name, watching_with: [...st.with], lean_after: Number(st.after) || null, lean_before: Number(st.before) || null, lean_genres: [...st.genres] };
      try {
        if (l) { await api("list_update", { id: l.id, ...body }); location.hash = `#/lists/${l.id}`; }
        else { const r = await api("list_create", body); location.hash = `#/lists/${r.id}`; }
      } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-del]") && confirmBox(`Delete “${l.name}”? This can't be undone.`)) {
      try { await api("list_delete", { id: l.id }); safeSet("mn_last_list", null); location.hash = "#/lists"; } catch (err) { showError(err); }
    }
  };
}
function confirmBox(msg) { return window.confirm(msg); }

// ---------- favorites ----------
async function viewFavorites() {
  page(`<div class="top">${back()}</div><h1>Favorites</h1><div class="loading">Loading…</div>`, "#/find");
  let follows = [], sugg = null, results = [], kind = "person", kidOnly = false;
  try { follows = (await api("follows")).follows; } catch (e) { showError(e); }
  const chip = (f) => `<span class="follow-chip">${f.kind === "studio" ? `<a href="#/studio/${f.ref_id}">${esc(f.name)} ›</a>` : `<span>${esc(f.name)}</span>`}<button class="x" data-unfollow="${f.kind}:${f.ref_id}" aria-label="Unfollow ${esc(f.name)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></span>`;
  const group = (k, label) => {
    const fs = follows.filter((f) => f.kind === k);
    return fs.length ? `<section class="stack"><h2>${label}</h2><div class="wrap">${fs.map(chip).join("")}</div></section>` : "";
  };
  const draw = () => {
    page(`
      <div class="top">${back()}${who()}</div>
      <h1>Favorites</h1>
      <p class="sub">Directors, actors and studios you like. Their other movies show up below, skipping anything you've seen.</p>
      <div class="grid2" role="tablist">
        <button class="btn ${kind === "person" ? "on" : ""}" data-kind="person" role="tab" aria-selected="${kind === "person"}">Person</button>
        <button class="btn ${kind === "studio" ? "on" : ""}" data-kind="studio" role="tab" aria-selected="${kind === "studio"}">Studio</button>
      </div>
      <form data-fs class="stack" style="gap:0"><label class="sr" for="fq">Search</label>
        <input id="fq" class="input" type="search" placeholder="${kind === "studio" ? "Search a studio, like A24 or Marvel" : "Search a director or actor"}" autocomplete="off">
        ${results.length ? `<div style="border:1px solid var(--outline);border-top:0;background:var(--card)">${results.map((r) => {
          const k = kind === "studio" ? "studio" : r.dept === "Directing" ? "director" : "actor";
          const on = follows.some((f) => f.kind === k && f.ref_id === r.id);
          return `<div class="line" style="padding:0 14px"><div class="grow"><span class="name">${esc(r.name)}</span><span class="meta">${esc(kind === "studio" ? r.country || "Studio" : `${r.dept || ""}${r.known_for?.length ? " · " + r.known_for.join(", ") : ""}`)}</span></div><button class="btn ${on ? "on" : ""}" data-follow-new="${k}" data-ref="${r.id}" data-name="${esc(r.name)}" ${on ? "disabled" : ""}>${on ? "✓ Following" : "Follow"}</button></div>`;
        }).join("")}</div>` : ""}
      </form>
      ${group("director", "Directors")}${group("actor", "Actors")}${group("studio", "Studios · tap one to see all its movies")}
      ${!follows.length ? `<div class="empty">Nobody yet. Search above, or tap Follow on a director or actor when you open a movie.</div>` : ""}
      ${follows.length ? `<section class="stack">
        <div class="row" style="justify-content:space-between"><h2>Suggested for you</h2><button class="chip ${kidOnly ? "on" : ""}" data-kidonly aria-pressed="${kidOnly}">${kidOnly ? "✓ " : ""}Kid-friendly</button></div>
        ${sugg === null ? `<div class="loading">Finding movies…</div>` : sugg.length ? sugg.map((c) => ticket(c)).join("") : `<div class="empty">You've seen everything we found. Follow a few more people or studios.</div>`}
      </section>` : ""}
    `, "#/find");
  };
  const loadSugg = async () => { sugg = null; draw(); try { sugg = (await api("fav_suggest", { kid: kidOnly })).results; } catch (e) { sugg = []; showError(e); } draw(); };
  draw(); if (follows.length) loadSugg();
  let timer;
  app.onsubmit = (e) => e.preventDefault();
  app.oninput = (e) => {
    if (e.target.id !== "fq") return;
    clearTimeout(timer);
    const q = e.target.value.trim();
    timer = setTimeout(async () => {
      if (!q) { results = []; draw(); return; }
      try { results = (await api("search", { q, kind })).results.slice(0, 6); } catch (err) { showError(err); }
      draw(); const i = document.getElementById("fq"); i.focus(); i.value = q;
    }, 350);
  };
  app.onclick = async (e) => {
    const k = e.target.closest("[data-kind]");
    if (k) { kind = k.dataset.kind; results = []; draw(); return; }
    if (e.target.closest("[data-kidonly]")) { kidOnly = !kidOnly; loadSugg(); return; }
    const n = e.target.closest("[data-follow-new]");
    if (n) {
      try {
        await api("follow", { kind: n.dataset.followNew, ref_id: Number(n.dataset.ref), name: n.dataset.name, on: true });
        follows.push({ kind: n.dataset.followNew, ref_id: Number(n.dataset.ref), name: n.dataset.name });
        results = []; toast(`Following ${n.dataset.name}`); loadSugg();
      } catch (err) { showError(err); }
      return;
    }
    const u = e.target.closest("[data-unfollow]");
    if (u) {
      const [kk, id] = u.dataset.unfollow.split(":");
      const f = follows.find((x) => x.kind === kk && String(x.ref_id) === id);
      try {
        await api("follow", { kind: kk, ref_id: Number(id), on: false });
        follows = follows.filter((x) => x !== f);
        undoToast(`Unfollowed ${f.name}`, async () => { await api("follow", { kind: kk, ref_id: Number(id), name: f.name, on: true }); follows.push(f); loadSugg(); });
        loadSugg();
      } catch (err) { showError(err); }
    }
  };
}

// ---------- studio ----------
async function viewStudio(id) {
  let pageNo = 1, items = [], info = null, sort = "new", totalPages = 1, filters = { unseen: true };
  const draw = (loading) => {
    page(`
      <div class="top">${back()}${who()}</div>
      <div class="row" style="justify-content:space-between;align-items:flex-end">
        <div class="stack" style="gap:2px"><h2>Studio</h2><h1 style="font-size:40px">${esc(info?.name ?? "")}</h1></div>
        ${info ? `<button class="btn ${info.following ? "on" : ""}" data-sfollow aria-pressed="${info.following}">${info.following ? "✓ Following" : "Follow"}</button>` : ""}
      </div>
      <div class="wrap">
        ${[["unseen", "Not seen yet"], ["kid", "Kid-friendly"], ["services", "On our services"]].map(([k, l]) => `<button class="chip ${filters[k] ? "on" : ""}" data-sf="${k}" aria-pressed="${!!filters[k]}">${filters[k] ? "✓ " : ""}${l}</button>`).join("")}
        <button class="chip" data-sort>${sort === "new" ? "Newest first" : "Release order"} ⇅</button>
      </div>
      <p class="sub" style="font-size:14px">${sort === "release" ? "Oldest first, for watching a series straight through." : "Newest first. Switch to release order to watch a series in order."}</p>
      <div class="stack">${items.map((c) => ticket(c)).join("")}</div>
      ${loading ? `<div class="loading">Loading movies…</div>` : !items.length ? `<div class="empty">Nothing matches those filters.</div>` : pageNo < totalPages ? `<button class="btn" data-more>Show more</button>` : ""}
    `, "#/find");
  };
  const load = async () => {
    draw(true);
    try {
      const d = await api("studio", { id: Number(id), page: pageNo, sort, filters });
      info = { name: d.name, following: d.following }; items = items.concat(d.results); totalPages = d.total_pages;
    } catch (e) { showError(e); }
    draw(false);
  };
  app.onclick = async (e) => {
    const f = e.target.closest("[data-sf]");
    if (f) { filters[f.dataset.sf] = !filters[f.dataset.sf]; pageNo = 1; items = []; load(); return; }
    if (e.target.closest("[data-sort]")) { sort = sort === "new" ? "release" : "new"; pageNo = 1; items = []; load(); return; }
    if (e.target.closest("[data-more]")) { pageNo++; load(); return; }
    if (e.target.closest("[data-sfollow]")) {
      try { await api("follow", { kind: "studio", ref_id: Number(id), name: info.name, on: !info.following }); info.following = !info.following; draw(false); } catch (err) { showError(err); }
    }
  };
  load();
}

// ---------- reviews ----------
async function viewReviews() {
  let sort = "new", d = null;
  const draw = () => {
    page(`
      <div class="top"><h2>The Shea family</h2>${who()}</div>
      <h1>Reviews</h1>
      <div class="wrap" role="tablist">${[["new", "Newest"], ["top", "Top rated"]].map(([k, l]) => `<button class="chip ${sort === k ? "on" : ""}" data-sort="${k}" role="tab" aria-selected="${sort === k}">${l}</button>`).join("")}</div>
      ${d === null ? `<div class="loading">Loading…</div>` : d.results.length ? d.results.map((r) => ticket(r, {
        reason: r.quote ? `“${r.quote.text}” ${r.quote.name}` : `${r.count} rating${r.count > 1 ? "s" : ""}`,
        extraMeta: `${r.count} rating${r.count > 1 ? "s" : ""}`,
        stubHtml: `<span class="score" aria-label="Family score ${r.score} of 5">${r.score}</span>`,
      })).join("") : `<div class="empty">No reviews yet. Open any movie you've watched and tap “Rate it.”</div>`}
      ${d?.tally?.length ? `<section class="panel"><h2>Who's been picking</h2><p class="sub" style="font-size:14px">Whose movie won on family nights.</p>
        ${d.tally.map((t) => `<div class="row" style="font-size:15px"><span style="width:72px;font-weight:600">${esc(t.name)}</span><span class="bar"><span style="width:${Math.round(100 * t.count / d.tally[0].count)}%"></span></span><span style="width:20px;text-align:right;font-weight:700">${t.count}</span></div>`).join("")}</section>` : ""}
    `, "#/reviews");
  };
  const load = async () => { d = null; draw(); try { d = await api("reviews", { sort }); } catch (e) { d = { results: [] }; showError(e); } draw(); };
  app.onclick = (e) => { const s = e.target.closest("[data-sort]"); if (s) { sort = s.dataset.sort; load(); } };
  load();
}

// ---------- router ----------
async function route() {
  app.onclick = null; app.oninput = null; app.onsubmit = null;
  const h = location.hash || "#/";
  if (!S.token || h === "#/signin") return viewSignIn();
  if (!S.me) {
    try { const r = await api("me"); S.me = r.me; S.people = r.people; } catch (e) { return; }
  }
  const parts = h.slice(2).split("/").map(decodeURIComponent);
  try {
    switch (parts[0]) {
      case "": return viewHome();
      case "find": return parts[1] ? viewResults(parts[1], parts[2]) : viewFind();
      case "search": return viewSearch(parts[1] ?? "");
      case "movie": return viewMovie(Number(parts[1]));
      case "rate": return viewRate(Number(parts[1]));
      case "lists":
        if (parts[1] === "new") return viewListEdit(null);
        if (parts[2] === "edit") return viewListEdit(parts[1]);
        return viewLists(parts[1]);
      case "favorites": return viewFavorites();
      case "studio": return viewStudio(parts[1]);
      case "reviews": return viewReviews();
      default: location.hash = "#/";
    }
  } catch (e) { showError(e); }
}
window.addEventListener("hashchange", route);
route();

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
