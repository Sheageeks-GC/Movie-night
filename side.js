// Shea Movie Night — side nights, groups, theater trips, and phone notifications.
// Loaded before app.js; uses helpers from app.js and weekend.js at call time.

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const CADENCE = { weekly: "Every week", biweekly: "Every other week", monthly: "Once a month", none: "No set schedule" };

// ---------- small helpers ----------
function nyParts(iso) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, stamp: `${p.year}${p.month}${p.day}T${p.hour}${p.minute}00` };
}
function nextWeekday(wd, fromToday = true) {
  const t = nyToday();
  const d = new Date(`${t}T12:00:00Z`).getUTCDay();
  let add = (wd - d + 7) % 7;
  if (!fromToday && add === 0) add = 7;
  return plusDays(t, add);
}
function cadenceLine(g) {
  const day = g.weekday != null ? WEEKDAYS[g.weekday] : "";
  const when = g.cadence === "weekly" ? `Every ${day}` : g.cadence === "biweekly" ? `Every other ${day}` : g.cadence === "monthly" ? `First ${day} of the month` : "No set schedule";
  return [when, g.cadence !== "none" ? fmtTime(g.time) : null, g.pick_mode === "turns" ? "take turns picking" : "anyone can post"].filter(Boolean).join(" · ");
}
function fmtTime(hhmm) {
  if (!hhmm) return "";
  const [h, m] = hhmm.split(":").map(Number);
  if (h === 12 && !m) return "noon";
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}
function peopleChips(selected, opts = {}) {
  return `<div class="wrap">${S.people.filter((p) => p.id !== S.me.id).map((p) => { const on = selected.has(p.id); return `<button class="chip ${on ? "on" : ""}" data-person="${p.id}" aria-pressed="${on}">${on ? "✓ " : ""}${esc(p.name)}</button>`; }).join("")}</div>`;
}

// Calendar file. Uses New York local time so repeating events land on the right day.
function downloadIcs({ title, start, minutes = 150, rrule, location, url }) {
  const s = nyParts(start);
  const e = nyParts(new Date(new Date(start).getTime() + minutes * 60000).toISOString());
  const now = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Shea Movie Night//EN", "BEGIN:VEVENT",
    `UID:${Math.random().toString(36).slice(2)}@shea-movie-night`, `DTSTAMP:${now}`,
    `DTSTART;TZID=${TZ}:${s.stamp}`, `DTEND;TZID=${TZ}:${e.stamp}`, `SUMMARY:${title.replace(/[,;]/g, " ")}`,
    rrule ? `RRULE:${rrule}` : null, location ? `LOCATION:${location.replace(/[,;]/g, " ")}` : null, `URL:${url ?? APP_URL}`,
    "END:VEVENT", "END:VCALENDAR"].filter(Boolean);
  const blob = new Blob([lines.join("\r\n")], { type: "text/calendar" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = `${title.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.ics`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function groupRrule(g) {
  if (g.cadence === "weekly") return "FREQ=WEEKLY;INTERVAL=1";
  if (g.cadence === "biweekly") return "FREQ=WEEKLY;INTERVAL=2";
  if (g.cadence === "monthly") return `FREQ=MONTHLY;BYDAY=1${["SU", "MO", "TU", "WE", "TH", "FR", "SA"][g.weekday]}`;
  return null;
}

// ---------- phone notifications ----------
function pushSupport() {
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = window.matchMedia?.("(display-mode: standalone)").matches || navigator.standalone === true;
  if (!("serviceWorker" in navigator)) return { ok: false, why: "This browser can't do notifications." };
  if (ios && !standalone) return { ok: false, ios: true, why: "On iPhone or iPad, add the app to your Home Screen first: tap Share, then Add to Home Screen. Open it from there and turn notifications on." };
  if (!("PushManager" in window) || !("Notification" in window)) return { ok: false, why: "This browser can't do notifications." };
  return { ok: true };
}
async function pushState() {
  const s = pushSupport();
  if (!s.ok) return { ...s, on: false };
  try {
    // Don't let Home wait on a service worker that never starts.
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error("slow")), 1500))]);
    const sub = await reg.pushManager.getSubscription();
    return { ok: true, on: !!sub && Notification.permission === "granted" };
  } catch { return { ok: true, on: false }; }
}
function b64ToBytes(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
async function turnOnPush() {
  const s = pushSupport();
  if (!s.ok) { toast(s.why); return false; }
  const perm = await Notification.requestPermission();
  if (perm !== "granted") { toast("Notifications are blocked. You can allow them in your phone's settings for this app."); return false; }
  try {
    const reg = await navigator.serviceWorker.ready;
    const { key } = await api("push_key");
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await api("push_subscribe", { sub: sub.toJSON() });
    safeSet("mn_push_dismissed", null);
    return true;
  } catch (e) { showError(e); return false; }
}
async function turnOffPush() {
  try {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await api("push_unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    toast("Notifications off on this phone");
  } catch (e) { showError(e); }
}
function pushCard(ps) {
  if (ps.on || safeGet("mn_push_dismissed")) return "";
  if (!ps.ok && !ps.ios) return "";
  return `<div class="panel" data-pushcard><h2>Phone notifications</h2>
    <p class="sub" style="font-size:14px">${ps.ok ? "Get a heads-up when picks go up, voting's about to close, or someone plans a night." : esc(ps.why)}</p>
    <div class="grid2">${ps.ok ? `<button class="btn gold-outline" data-pushon>Turn them on</button>` : ""}<button class="btn" data-pushdismiss>Not now</button></div></div>`;
}
async function viewSettings() {
  page(`<div class="top">${back("Home")}</div><div class="loading">Loading…</div>`);
  const draw = async () => {
    const ps = await pushState();
    page(`<div class="top">${back("Home")}</div><h1>Settings</h1>
      <section class="panel"><h2>Phone notifications</h2>
        ${ps.ok ? `<p class="sub" style="font-size:14px">${ps.on ? "On for this phone." : "Off for this phone."}</p><button class="btn ${ps.on ? "" : "gold-outline"}" data-toggle-push>${ps.on ? "Turn off" : "Turn on"}</button>` : `<p class="sub" style="font-size:14px">${esc(ps.why)}</p>`}
      </section>
      <section class="panel"><h2>Signed in as ${esc(S.me.name)}</h2><a class="btn" href="#/signin">Switch person</a></section>`);
  };
  await draw();
  app.onclick = async (e) => {
    if (!e.target.closest("[data-toggle-push]")) return;
    const ps = await pushState();
    if (ps.on) await turnOffPush(); else if (await turnOnPush()) toast("Notifications on");
    draw();
  };
}

// ---------- Home: coming up ----------
function comingSection(sh) {
  if (!sh) return "";
  const kindLabel = { theater: "Theater trip", oneoff: "Movie night", group: "" };
  return `<section class="stack" style="gap:6px">
    <div class="row" style="justify-content:space-between"><h2>Coming up</h2><a class="btn link" href="#/plan">+ Plan a night</a></div>
    ${sh.coming.length ? sh.coming.map((c) => `<a class="btn" style="justify-content:space-between;text-align:left;min-height:56px;padding:6px 14px" href="#/night/${c.id}"><span style="display:flex;flex-direction:column"><span style="font-weight:700">${esc(c.kind === "group" ? c.title : kindLabel[c.kind])} · ${esc(whenShort(c.starts_at))}</span><span class="sub" style="font-size:14px">${esc(c.line)}</span></span><span style="color:var(--gold);font-weight:700">›</span></a>`).join("")
      : `<div class="empty">Nothing else planned. Want a date night, a night with one of the kids, or a theater trip? Tap “Plan a night.”</div>`}
    ${sh.groups.length ? `<div class="scroll">${sh.groups.map((g) => `<a class="chip" style="display:inline-flex;align-items:center" href="#/group/${g.id}">${esc(g.name)}</a>`).join("")}<a class="chip" style="display:inline-flex;align-items:center;border-style:dashed;color:var(--gold);font-weight:700" href="#/group/new">+ Start a group</a></div>` : ""}
  </section>`;
}

// ---------- picking choices from your lists ----------
// Shared by "plan a night" and "post the choices" for a group night.
function makeChooser(max = 5) {
  const st = { lists: [], listId: safeGet("mn_last_list"), items: [], results: null, picks: new Map(), max };
  st.load = async () => {
    st.lists = (await api("lists")).lists;
    if (!st.lists.some((l) => l.id === st.listId)) st.listId = st.lists[0]?.id;
    st.items = st.listId ? (await api("list", { id: st.listId })).items : [];
  };
  st.html = () => `
    <section class="stack"><div class="row" style="justify-content:space-between"><h2>Choices · ${st.picks.size} of up to ${st.max}</h2></div>
      <label class="field" for="fromlist">FROM</label>
      <select id="fromlist" class="input" data-fromlist>${st.lists.map((l) => `<option value="${l.id}" ${l.id === st.listId ? "selected" : ""}>${esc(l.name)}${l.mine ? "" : ` (${esc(l.owner)}'s)`}</option>`).join("")}</select>
      ${[...st.picks.entries()].filter(([id]) => !st.items.some((i) => i.id === id)).map(([id, p]) => chooserRow({ id, title: p.title, year: "", cert: "", where: "" }, st)).join("")}
      ${st.items.map((c) => chooserRow(c, st)).join("") || `<div class="empty">That list is empty. Search below.</div>`}
      <form class="row" data-csearch><input class="input" name="q" placeholder="Search for a movie" autocomplete="off"><button class="btn">Search</button></form>
      ${st.results ? st.results.map((c) => chooserRow(c, st)).join("") || `<div class="empty">Nothing found.</div>` : ""}
    </section>`;
  st.click = async (e) => {
    const t = e.target.closest("[data-cpick]");
    if (!t) return false;
    const id = Number(t.dataset.cpick);
    if (st.picks.has(id)) st.picks.delete(id);
    else if (st.picks.size >= st.max) { toast(`That's ${st.max}. Unpick one first.`); return true; }
    else st.picks.set(id, { title: t.dataset.title, why: "" });
    return true;
  };
  st.change = async (e) => {
    const s = e.target.closest("[data-fromlist]");
    if (!s) return false;
    st.listId = s.value; safeSet("mn_last_list", st.listId);
    st.items = (await api("list", { id: st.listId })).items; st.results = null;
    return true;
  };
  st.submit = async (e) => {
    const f = e.target.closest("[data-csearch]");
    if (!f) return false;
    e.preventDefault();
    const q = f.q.value.trim();
    if (q) st.results = (await api("search", { q })).results.slice(0, 8);
    return true;
  };
  st.input = (e) => { const w = e.target.closest("[data-cwhy]"); if (w) st.picks.get(Number(w.dataset.cwhy)).why = w.value; };
  st.payload = () => [...st.picks.entries()].map(([id, p]) => ({ id, why: p.why }));
  return st;
}
function chooserRow(c, st) {
  const p = st.picks.get(c.id);
  return `<div class="panel" style="padding:10px 12px;gap:6px;${p ? "outline:2px solid var(--gold)" : ""}">
    <button class="btn ${p ? "on" : ""}" style="justify-content:flex-start;text-align:left" data-cpick="${c.id}" data-title="${esc(c.title)}" aria-pressed="${!!p}">${p ? "✓ " : ""}${esc(c.title)}</button>
    ${c.year || c.where ? `<div class="sub" style="font-size:14px">${esc([c.year, c.cert, c.where].filter(Boolean).join(" · "))}${c.seen_by?.length ? ` · ${esc(seenText(c.seen_by))}` : ""}</div>` : ""}
    ${p ? `<input class="input" data-cwhy="${c.id}" placeholder="Say why (optional)" maxlength="140" value="${esc(p.why)}">` : ""}</div>`;
}

// ---------- plan a night ----------
async function viewPlan() {
  page(`<div class="top">${back("Home")}</div><div class="loading">Loading…</div>`);
  const ch = makeChooser(5);
  try { await ch.load(); } catch (e) { return showError(e); }
  let mode = "home";
  const invited = new Set();
  let date = nextWeekday(5), time = "19:00";
  // theater
  let tq = "", tres = null, movie = null, theater = safeGet("mn_theater") || "", tday = null, tdate = nextWeekday(2), ttime = "19:00";
  const keep = () => {
    const g = (id) => document.getElementById(id);
    if (g("pdate")) date = g("pdate").value; if (g("ptime")) time = g("ptime").value;
    if (g("ttheater")) theater = g("ttheater").value; if (g("tdate")) tdate = g("tdate").value; if (g("ttime")) ttime = g("ttime").value;
  };
  const loadNow = async () => { try { tres = (await api("now_playing", { q: tq })).results; } catch (e) { tres = []; showError(e); } draw(); };
  const draw = () => {
    const tabsHtml = `<div class="grid2" role="tablist">${[["home", "At home"], ["theater", "At the theater"]].map(([k, l]) => `<button class="btn ${mode === k ? "on" : ""}" role="tab" aria-selected="${mode === k}" data-mode="${k}">${l}</button>`).join("")}</div>`;
    if (mode === "home") {
      const names = S.people.filter((p) => invited.has(p.id)).map((p) => p.name);
      page(`<div class="top">${back("Home")}</div><h1>Plan a movie night</h1>${tabsHtml}
        <section class="stack"><h2>Who's invited · you're in</h2>${peopleChips(invited)}</section>
        <div class="grid2"><label class="field">DAY<input id="pdate" class="input" type="date" value="${date}" min="${nyToday()}"></label><label class="field">TIME<input id="ptime" class="input" type="time" value="${time}"></label></div>
        ${ch.html()}
        <a class="btn" style="justify-content:space-between" href="#/group/new" data-regular><span>Make it a regular thing: start a group</span><span style="color:var(--gold)">›</span></a>
        <button class="btn primary" data-send ${invited.size && ch.picks.size >= 2 ? "" : "disabled"}>${!invited.size ? "INVITE SOMEONE" : ch.picks.size < 2 ? `PICK ${2 - ch.picks.size} MORE` : `SEND TO ${esc(andList(names).toUpperCase())}`}</button>`);
    } else {
      const tue = nextWeekday(2), wed = nextWeekday(3);
      page(`<div class="top">${back("Home")}</div><h1>Plan a movie night</h1>${tabsHtml}
        <section class="stack"><h2>Movie</h2>
          <form class="row" data-tsearch><input class="input" name="q" placeholder="Search what's in theaters" value="${esc(tq)}" autocomplete="off"><button class="btn">Search</button></form>
          ${movie ? `<div class="ticket"><div class="body" style="padding:10px 14px"><span class="t">${esc(movie.title)}</span><span class="m">${esc([movie.cert, movie.kid_friendly ? "Kid-friendly" : "Not kid-friendly"].join(" · "))}</span></div><button class="stub on" data-tmovie="">✓ Picked</button></div>` : ""}
          ${!movie ? (tres === null ? `<div class="loading">Loading what's playing…</div>` : tres.map((c) => `<button class="btn" style="justify-content:space-between;text-align:left" data-tmovie="${c.id}"><span>${esc(c.title)} <span class="sub" style="font-size:13px">${esc(c.cert)}</span></span><span style="color:var(--gold)">Pick</span></button>`).join("") || `<div class="empty">Nothing found.</div>`) : ""}
        </section>
        <label class="field">THEATER<input id="ttheater" class="input" placeholder="Your AMC" value="${esc(theater)}" maxlength="80"></label>
        <section class="stack"><h2>Day</h2>
          <div class="grid3">
            <button class="btn ${tday === "tue" ? "on" : ""}" style="flex-direction:column;gap:0;min-height:56px" data-tday="tue"><span>${dayLabel(tue)}</span><span style="font-size:12px;font-weight:500">half-price</span></button>
            <button class="btn ${tday === "wed" ? "on" : ""}" style="flex-direction:column;gap:0;min-height:56px" data-tday="wed"><span>${dayLabel(wed)}</span><span style="font-size:12px;font-weight:500">half-price</span></button>
            <button class="btn ${tday === "other" ? "on" : ""}" data-tday="other">Other day</button></div>
          ${tday === "other" ? `<input id="tdate" class="input" type="date" value="${tdate}" min="${nyToday()}">` : ""}
        </section>
        <label class="field">SHOWTIME<input id="ttime" class="input" type="time" value="${ttime}"></label>
        <p class="sub" style="font-size:14px">Open to everyone. Each person buys their own ticket.</p>
        <button class="btn primary" data-post-trip ${movie && tday ? "" : "disabled"}>POST THE TRIP</button>`);
      if (tres === null) { tres = []; loadNow(); }
    }
  };
  draw();
  app.oninput = (e) => ch.input(e);
  app.onchange = async (e) => { keep(); try { if (await ch.change(e)) draw(); } catch (err) { showError(err); } };
  app.onsubmit = async (e) => {
    keep();
    const f = e.target.closest("[data-tsearch]");
    if (f) { e.preventDefault(); tq = f.q.value.trim(); movie = null; tres = null; draw(); return; }
    try { if (await ch.submit(e)) draw(); } catch (err) { showError(err); }
  };
  app.onclick = async (e) => {
    keep();
    const m = e.target.closest("[data-mode]");
    if (m) { mode = m.dataset.mode; return draw(); }
    const p = e.target.closest("[data-person]");
    if (p) { invited.has(p.dataset.person) ? invited.delete(p.dataset.person) : invited.add(p.dataset.person); return draw(); }
    if (e.target.closest("[data-regular]")) { try { sessionStorage.setItem("mn_new_group", JSON.stringify([...invited])); } catch { /* fine */ } return; }
    if (await ch.click(e)) return draw();
    const tm = e.target.closest("[data-tmovie]");
    if (tm) { movie = tm.dataset.tmovie ? tres.find((c) => c.id === Number(tm.dataset.tmovie)) : null; return draw(); }
    const td = e.target.closest("[data-tday]");
    if (td) { tday = td.dataset.tday; return draw(); }
    if (e.target.closest("[data-send]")) {
      try {
        const r = await api("plan_oneoff", { invitees: [...invited], date, time, picks: ch.payload() });
        toast("Sent. They can vote now."); location.hash = `#/night/${r.id}`;
      } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-post-trip]")) {
      const d = tday === "tue" ? nextWeekday(2) : tday === "wed" ? nextWeekday(3) : tdate;
      try {
        safeSet("mn_theater", theater);
        const r = await api("plan_trip", { tmdb_id: movie.id, theater, date: d, time: ttime });
        toast("Posted. Everyone can see it."); location.hash = `#/night/${r.id}`;
      } catch (err) { showError(err); }
    }
  };
}

// ---------- one side night (group night, one-off, or theater trip) ----------
async function viewNight(id) {
  page(`<div class="top">${back()}</div><div class="loading">Loading…</div>`);
  let n; try { n = await api("night", { id }); } catch (e) { return showError(e); }
  const title = () => n.winner?.title ?? (n.kind === "group" ? n.group?.name : "Movie night");
  const chat = () => n.kind === "theater"
    ? `Theater trip: ${n.winner.title}, ${whenLong(n.starts_at)} at ${n.theater}. Anyone can come, just get your own ticket. Tap I'm in: ${APP_URL}#/night/${n.id}`
    : `Movie night ${whenLong(n.starts_at)}. ${n.winner ? `We're watching ${n.winner.title}.` : `Vote on the choices: ${APP_URL}#/night/${n.id}`}`;
  const draw = () => {
    const label = n.kind === "theater" ? `THEATER TRIP · POSTED BY ${esc((n.created_by ?? "").toUpperCase())}`
      : n.kind === "group" ? `${esc((n.group?.name ?? "GROUP").toUpperCase())}${n.host ? ` · ${n.host.id === S.me.id ? "YOUR" : esc(poss(n.host.name).toUpperCase())} PICK` : ""}`
      : `MOVIE NIGHT · PLANNED BY ${esc((n.created_by ?? "").toUpperCase())}`;
    let body = "";
    if (n.kind === "theater") {
      const going = n.rsvps.filter((r) => r.going);
      const mine = n.my_rsvp;
      body = `
        ${n.winner.trailer ? `<button class="trailer" data-trailer aria-label="Play the trailer"><span class="play"><svg width="24" height="24" viewBox="0 0 24 24" fill="#0E0D0B" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg></span><span style="font-weight:600">Watch the trailer</span></button>` : ""}
        <div class="grid2"><div class="tag cream" style="justify-content:center;text-align:center">${esc(n.theater ?? "")}</div><div class="tag" style="justify-content:center">${n.winner.kid_friendly ? "✓ Kid-friendly" : "Not kid-friendly"}</div></div>
        <section class="panel"><h2>Who's in · ${going.length}</h2><div>${esc(going.map((r) => r.name).join(", ") || "Nobody yet")}</div>
          ${going.filter((r) => r.note).map((r) => `<div class="sub" style="font-size:14px">${esc(r.name)}: ${esc(r.note)}</div>`).join("")}</section>
        <div class="grid2"><button class="btn ${mine?.going ? "primary" : ""}" style="${mine?.going ? "font-size:18px" : ""}" data-rsvp="1">${mine?.going ? "✓ I'M IN" : "I'm in"}</button><button class="btn ${mine && !mine.going ? "on" : ""}" data-rsvp="0">Can't make it</button></div>
        ${mine?.going ? `<form class="row" data-note><input class="input" name="note" placeholder="Your seat, or a note" value="${esc(mine.note ?? "")}" maxlength="80"><button class="btn">Save</button></form>` : ""}
        <p class="sub" style="font-size:14px">Anyone can come. Get your own ticket in the AMC app.</p>`;
    } else if (n.status === "open") {
      body = n.can_post
        ? `<div class="panel"><p style="margin:0;font-weight:600">It's your pick. Post 2 to 5 choices and everyone votes.</p><a class="btn primary" href="#/night/${n.id}/post">POST THE CHOICES</a></div>`
        : `<div class="empty">${n.host ? `Waiting on ${esc(n.host.name)} to post the choices.` : "Anyone in the group can post the choices."}</div>${!n.host ? `<a class="btn primary" href="#/night/${n.id}/post">POST THE CHOICES</a>` : ""}`;
    } else if (n.status === "voting") {
      body = `<p class="sub">Vote until it starts. You can change your vote.</p>
        <div class="stack">${n.choices.map((c) => sideChoice(c, n, true)).join("")}</div>
        ${n.not_voted.length ? `<div class="row" style="justify-content:space-between"><span class="sub" style="font-size:14px">${esc(andList(n.not_voted))} ${n.not_voted.length === 1 ? "hasn't" : "haven't"} voted.</span><button class="btn" style="flex:none;font-size:14px" data-nudge>Nudge</button></div>` : ""}
        ${n.can_post ? `<a class="btn" href="#/night/${n.id}/post">Change the choices</a>` : ""}`;
    } else {
      body = `${n.winner ? ticket(n.winner, { stub: false, reason: "This is the one" }) : ""}
        ${n.choices.length ? `<details><summary class="sub" style="cursor:pointer;min-height:44px;display:flex;align-items:center">How the vote went</summary><div class="stack">${n.choices.map((c) => sideChoice(c, n, false)).join("")}</div></details>` : ""}`;
    }
    page(`<div class="top">${back()}${who()}</div>
      <h2>${label}</h2><h1>${esc(title())}</h1>
      <div style="font-size:16px;font-weight:600;color:var(--gold)">${esc(whenLong(n.starts_at))}</div>
      ${n.kind !== "theater" ? `<div class="sub" style="font-size:14px">With ${esc(andList(n.people.filter((p) => p.id !== S.me.id).map((p) => p.name)))}</div>` : ""}
      ${body}
      <div class="grid2"><button class="btn" data-ics>Add to my calendar</button><button class="btn" data-copy>Copy for the chat</button></div>
      ${n.can_skip ? `<button class="btn" data-skip>Skip this one</button>` : ""}
      ${n.can_cancel && n.kind !== "group" && ["open", "voting", "closed"].includes(n.status) ? `<button class="btn link" data-cancel style="align-self:flex-start">Cancel this ${n.kind === "theater" ? "trip" : "night"}</button>` : ""}
      ${n.group ? `<a class="btn" style="justify-content:space-between" href="#/group/${n.group.id}"><span>${esc(n.group.name)}</span><span style="color:var(--gold)">›</span></a>` : ""}`);
  };
  const reload = async () => { n = await api("night", { id }); draw(); };
  draw();
  app.onsubmit = async (e) => {
    const f = e.target.closest("[data-note]");
    if (!f) return;
    e.preventDefault();
    try { await api("rsvp", { night_id: n.id, going: true, note: f.note.value }); toast("Saved"); await reload(); } catch (err) { showError(err); }
  };
  app.onclick = async (e) => {
    if (e.target.closest("[data-trailer]")) {
      e.target.closest("[data-trailer]").outerHTML = `<div class="trailer"><iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(n.winner.trailer)}?autoplay=1&rel=0" title="Trailer" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>`;
      return;
    }
    const r = e.target.closest("[data-rsvp]");
    if (r) { try { await api("rsvp", { night_id: n.id, going: r.dataset.rsvp === "1", note: n.my_rsvp?.note }); await reload(); } catch (err) { showError(err); } return; }
    const v = e.target.closest("[data-svote]");
    if (v) { try { await api("side_vote", { night_id: n.id, tmdb_id: Number(v.dataset.svote) }); toast("Vote saved"); await reload(); } catch (err) { showError(err); } return; }
    const s = e.target.closest("[data-sseen]");
    if (s) {
      const c = n.choices.find((x) => x.id === Number(s.dataset.sseen));
      const on = !(c.seen_by ?? []).includes(S.me.name);
      try { await api("seen", { id: c.id, on }); c.seen_by = on ? [...c.seen_by, S.me.name] : c.seen_by.filter((x) => x !== S.me.name); draw(); } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-nudge]")) {
      try {
        const res = await api("night_nudge", { night_id: n.id });
        if (res.sent) toast(`Nudged ${andList(n.not_voted)}`);
        else copyText(`${andList(n.not_voted)}, vote for movie night ${whenLong(n.starts_at)}: ${APP_URL}#/night/${n.id}`);
      } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-ics]")) return downloadIcs({ title: n.kind === "theater" ? `${n.winner.title} (theater)` : n.group?.name ?? "Movie night", start: n.starts_at, location: n.theater, url: `${APP_URL}#/night/${n.id}` });
    if (e.target.closest("[data-copy]")) return copyText(chat());
    if (e.target.closest("[data-skip]")) {
      if (!confirmBox("Skip this one? Whoever's turn it was keeps it for the next night.")) return;
      try { await api("night_skip", { night_id: n.id }); toast("Skipped"); location.hash = n.group ? `#/group/${n.group.id}` : "#/"; } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-cancel]")) {
      if (!confirmBox("Cancel it? Everyone invited gets told.")) return;
      try { await api("night_cancel", { night_id: n.id }); toast("Cancelled"); location.hash = "#/"; } catch (err) { showError(err); }
    }
  };
}
function sideChoice(c, n, open) {
  const mine = n.my_vote === c.id, seenMine = (c.seen_by ?? []).includes(S.me.name), win = n.winner?.id === c.id;
  return `<div class="ticket">
    <a class="poster" href="#/movie/${c.id}" aria-hidden="true" tabindex="-1">${c.poster ? `<img src="${poster(c.poster, "w154")}" alt="" loading="lazy">` : `<span class="noposter"></span>`}</a>
    <a class="body" href="#/movie/${c.id}"><span class="t">${esc(c.title)}</span>
      <span class="m">${esc([c.cert, c.where].filter(Boolean).join(" · "))}</span>
      <span class="m" style="color:#7A5B00;font-weight:600">${c.seen_by?.length ? esc(seenText(c.seen_by)) : "Nobody's seen it yet"}</span>
      ${c.why ? `<span class="r">${esc(n.host?.name ?? "")}: ${esc(c.why)}</span>` : ""}
      <span class="r" style="font-weight:700">${c.votes} vote${c.votes === 1 ? "" : "s"}</span></a>
    <div class="stub stub2">${open ? `<button class="stub-btn ${mine ? "on" : ""}" data-svote="${c.id}" aria-pressed="${mine}">${mine ? "✓ Voted" : "Vote"}</button>` : `<span class="stub-btn" style="display:flex;align-items:center;justify-content:center">${win ? "★ Won" : ""}</span>`}
      <button class="stub-btn ${seenMine ? "on" : ""}" data-sseen="${c.id}" aria-pressed="${seenMine}">${seenMine ? "✓ Seen" : "I've seen it"}</button></div></div>`;
}

async function viewNightPost(id) {
  page(`<div class="top">${back()}</div><div class="loading">Loading…</div>`);
  let n; const ch = makeChooser(5);
  try { n = await api("night", { id }); await ch.load(); } catch (e) { return showError(e); }
  for (const c of n.choices) ch.picks.set(c.id, { title: c.title, why: c.why ?? "" });
  const draw = () => page(`<div class="top">${back()}</div>
    <h2>${esc((n.group?.name ?? "Movie night").toUpperCase())} · ${esc(whenLong(n.starts_at).toUpperCase())}</h2>
    <h1>Post the choices</h1><p class="sub">Pick 2 to 5. ${n.group ? "Everyone in the group" : "Everyone invited"} votes until it starts.</p>
    ${ch.html()}
    <button class="btn primary" style="position:sticky;bottom:12px" data-post ${ch.picks.size >= 2 ? "" : "disabled"}>${ch.picks.size >= 2 ? `POST ${ch.picks.size}` : `PICK ${2 - ch.picks.size} MORE`}</button>`);
  draw();
  app.oninput = (e) => ch.input(e);
  app.onchange = async (e) => { try { if (await ch.change(e)) draw(); } catch (err) { showError(err); } };
  app.onsubmit = async (e) => { try { if (await ch.submit(e)) draw(); } catch (err) { showError(err); } };
  app.onclick = async (e) => {
    if (await ch.click(e)) return draw();
    if (e.target.closest("[data-post]")) {
      try { await api("side_post", { night_id: n.id, picks: ch.payload() }); toast("Posted. Voting's open."); location.hash = `#/night/${n.id}`; } catch (err) { showError(err); }
    }
  };
}

// ---------- groups ----------
async function viewGroup(id) {
  page(`<div class="top">${back("Home")}</div><div class="loading">Loading…</div>`);
  let g; try { g = await api("group", { id }); } catch (e) { return showError(e); }
  const draw = () => {
    const nx = g.next;
    const others = g.members.filter((m) => m.id !== S.me.id).map((m) => m.name);
    let nextHtml = `<div class="empty">${g.cadence === "none" ? "No night planned. Add one below." : "Nothing on the calendar yet."}</div>`;
    if (nx) {
      const mine = nx.host?.id === S.me.id;
      const waiting = nx.not_voted.filter((x) => x !== S.me.name);
      const line = nx.status === "open" ? (mine ? "Your turn to post the choices." : nx.host ? `Waiting on ${esc(nx.host.name)} to post the choices.` : "Anyone can post the choices.")
        : nx.status === "voting" ? `${mine ? "You posted" : `${esc(nx.host?.name ?? "Someone")} posted`} ${nx.count} choices.${waiting.length ? ` ${esc(andList(waiting))} ${waiting.length === 1 ? "hasn't" : "haven't"} voted yet.` : " Everyone's voted."}`
        : "The movie's picked.";
      nextHtml = `<div class="panel"><h2>Next · ${esc(whenLong(nx.starts_at).toUpperCase())}${nx.host ? ` · ${mine ? "YOUR" : esc(poss(nx.host.name).toUpperCase())} PICK` : ""}</h2>
        <p style="margin:0">${line}</p>
        <a class="btn primary" href="#/night/${nx.id}${nx.status === "open" && (mine || !nx.host) ? "/post" : ""}">${nx.status === "open" ? (mine || !nx.host ? "POST THE CHOICES" : "OPEN IT") : nx.status === "voting" ? `SEE THE ${nx.count}` : "SEE THE MOVIE"}</a></div>`;
    }
    page(`<div class="top">${back("Home")}${g.can_edit ? `<a class="btn" style="font-size:14px" href="#/group/${g.id}/edit">Group settings</a>` : ""}</div>
      <h2>GROUP · ${esc(andList(g.members.map((m) => (m.id === S.me.id ? "you" : m.name))).toUpperCase())}</h2>
      <h1>${esc(g.name)}</h1><p class="sub">${esc(cadenceLine(g))}</p>
      ${nextHtml}
      ${g.upcoming.length ? `<section class="stack" style="gap:0"><h2>Coming up</h2>${g.upcoming.map((u) => `<div class="line"><a class="grow" href="#/night/${u.id}"><span class="name">${esc(whenLong(u.starts_at))}</span><span class="meta">${u.host ? (u.mine ? "Your pick" : `${esc(poss(u.host))} pick`) : "Anyone can pick"}</span></a><button class="btn" style="font-size:14px" data-skipn="${u.id}">Skip</button></div>`).join("")}</section>` : ""}
      ${g.last ? `<section class="panel"><h2>Last time</h2><a href="#/movie/${g.last.id}" style="color:var(--cream);font-weight:700">${esc(g.last.title)}</a>
        <div class="sub" style="font-size:14px">${esc(whenLong(g.last.starts_at))}${g.last.ratings.length ? ` · ${esc(g.last.ratings.map((r) => `${r.mine ? "you" : r.name} ${r.stars}★`).join(", "))}` : " · nobody's rated it yet"}</div>
        ${g.last.ratings.some((r) => r.mine) ? "" : `<a class="btn" href="#/rate/${g.last.id}">Rate it</a>`}</section>` : ""}
      <div class="grid2"><button class="btn" data-extra>+ Extra night</button><button class="btn" data-gics ${g.cadence === "none" && !nx ? "disabled" : ""}>Add to my calendar</button></div>
      <p class="sub" style="font-size:14px">Only ${esc(andList(others))} and you see this group. It never changes the family weekend order.</p>`);
  };
  draw();
  app.onclick = async (e) => {
    const sk = e.target.closest("[data-skipn]");
    if (sk) {
      if (!confirmBox("Skip that night? Whoever's turn it was keeps it for the next one.")) return;
      try { await api("night_skip", { night_id: sk.dataset.skipn }); toast("Skipped"); g = await api("group", { id }); draw(); } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-gics]")) {
      const start = g.next?.starts_at;
      if (!start) return;
      return downloadIcs({ title: g.name, start, rrule: groupRrule(g), url: `${APP_URL}#/group/${g.id}` });
    }
    if (e.target.closest("[data-extra]")) {
      let date = nextWeekday(g.weekday ?? 5), time = g.time ?? "19:00";
      sheet(`<h2>Extra night</h2>
        <div class="grid2"><label class="field">DAY<input id="xdate" class="input" type="date" value="${date}" min="${nyToday()}"></label><label class="field">TIME<input id="xtime" class="input" type="time" value="${time}"></label></div>
        <p class="sub" style="font-size:14px">You pick the choices for this one.</p>
        <button class="btn primary" data-xadd>ADD IT</button><button class="btn" data-close>Cancel</button>`, async (ev, bg) => {
        if (!ev.target.closest("[data-xadd]")) return;
        try {
          const r = await api("group_extra", { id: g.id, date: bg.querySelector("#xdate").value, time: bg.querySelector("#xtime").value });
          bg.remove(); location.hash = `#/night/${r.id}/post`;
        } catch (err) { showError(err); }
      });
    }
  };
}

async function viewGroupEdit(id) {
  page(`<div class="top">${back()}</div><div class="loading">Loading…</div>`);
  let g = null;
  if (id) { try { g = await api("group", { id }); } catch (e) { return showError(e); } }
  let pre = [];
  if (!g) { try { pre = JSON.parse(sessionStorage.getItem("mn_new_group") || "[]"); sessionStorage.removeItem("mn_new_group"); } catch { /* fine */ } }
  const st = {
    name: g?.name ?? "", members: new Set(g ? g.members.map((m) => m.id).filter((x) => x !== S.me.id) : pre),
    cadence: g?.cadence ?? "biweekly", weekday: g?.weekday ?? 5, time: g?.time ?? "20:00", pick: g?.pick_mode ?? "turns",
  };
  const keep = () => { const n = document.getElementById("gname"); if (n) st.name = n.value; const t = document.getElementById("gtime"); if (t) st.time = t.value; };
  const draw = () => page(`<div class="top">${back()}</div>
    <h1>${g ? "Group settings" : "Start a group"}</h1>
    <label class="field">NAME<input id="gname" class="input" placeholder="Date night, Dad & Francis, Horror club..." value="${esc(st.name)}" maxlength="40"></label>
    <section class="stack"><h2>Who's in · you're in</h2>${peopleChips(st.members)}</section>
    <section class="stack"><h2>How often</h2><div class="grid2">${Object.entries(CADENCE).map(([k, l]) => `<button class="btn ${st.cadence === k ? "on" : ""}" data-cad="${k}" aria-pressed="${st.cadence === k}">${l}</button>`).join("")}</div></section>
    ${st.cadence !== "none" ? `<section class="stack"><h2>Day</h2><div class="wrap">${WEEKDAYS.map((d, i) => `<button class="chip ${st.weekday === i ? "on" : ""}" data-wd="${i}" aria-pressed="${st.weekday === i}">${d.slice(0, 3)}</button>`).join("")}</div>
      ${st.cadence === "monthly" ? `<p class="sub" style="font-size:14px">The first ${WEEKDAYS[st.weekday]} of each month.</p>` : ""}
      <label class="field">TIME<input id="gtime" class="input" type="time" value="${st.time}"></label></section>` : ""}
    <section class="stack"><h2>Who picks the choices</h2><div class="grid2">${[["turns", "Take turns"], ["anyone", "Anyone can post"]].map(([k, l]) => `<button class="btn ${st.pick === k ? "on" : ""}" data-pick="${k}" aria-pressed="${st.pick === k}">${l}</button>`).join("")}</div>
      <p class="sub" style="font-size:14px">Whoever picks posts 2 to 5 choices from one of their lists. The rest of the group votes.</p></section>
    <button class="btn primary" data-save ${st.members.size ? "" : "disabled"}>${g ? "SAVE" : `START ${esc((st.name || "THE GROUP").toUpperCase())}`}</button>
    ${g ? `<button class="btn" data-end>End this group</button>` : ""}`);
  draw();
  app.onclick = async (e) => {
    keep();
    const p = e.target.closest("[data-person]");
    if (p) { st.members.has(p.dataset.person) ? st.members.delete(p.dataset.person) : st.members.add(p.dataset.person); return draw(); }
    const c = e.target.closest("[data-cad]"); if (c) { st.cadence = c.dataset.cad; return draw(); }
    const w = e.target.closest("[data-wd]"); if (w) { st.weekday = Number(w.dataset.wd); return draw(); }
    const k = e.target.closest("[data-pick]"); if (k) { st.pick = k.dataset.pick; return draw(); }
    if (e.target.closest("[data-save]")) {
      const body = { name: st.name, members: [...st.members], cadence: st.cadence, weekday: st.weekday, time: st.time, pick_mode: st.pick };
      try {
        if (g) {
          const sched = g.cadence !== st.cadence || g.weekday !== st.weekday || g.time !== st.time;
          await api("group_update", { id: g.id, name: st.name, members: [...st.members], pick_mode: st.pick, ...(sched ? { cadence: st.cadence, weekday: st.weekday, time: st.time } : {}) });
          toast("Saved"); location.hash = `#/group/${g.id}`;
        } else {
          const r = await api("group_create", body);
          toast(`${st.name || "Group"} started`); location.hash = `#/group/${r.id}`;
        }
      } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-end]")) {
      if (!confirmBox(`End ${g.name}? Upcoming nights get cancelled. Past movies and reviews stay.`)) return;
      try { await api("group_end", { id: g.id }); toast("Group ended"); location.hash = "#/"; } catch (err) { showError(err); }
    }
  };
}
