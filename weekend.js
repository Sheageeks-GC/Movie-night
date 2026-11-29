// Shea Movie Night — family weekends: Home, voting, host setup, attendance, Admin.
// Loaded before app.js; uses its helpers (api, page, esc, ticket, toast...) at call time.

const TZ = "America/New_York";
const APP_URL = "https://sheageeks-gc.github.io/Movie-night/";
const DAY_KEYS = ["fri", "sat", "sun"];

// ---------- dates ----------
function tz(iso, opts) { return new Intl.DateTimeFormat("en-US", { timeZone: TZ, ...opts }).format(new Date(iso)); }
function utcDay(date, opts) { return new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...opts }).format(new Date(`${date}T12:00:00Z`)); }
function plusDays(date, n) { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function clock(iso) {
  const h = Number(tz(iso, { hour: "numeric", hourCycle: "h23" })), m = Number(tz(iso, { minute: "numeric" }));
  if (h === 12 && m === 0) return "noon";
  const hh = h % 12 || 12, ap = h < 12 ? "am" : "pm";
  return m ? `${hh}:${String(m).padStart(2, "0")} ${ap}` : `${hh} ${ap}`;
}
function whenLong(iso) { return `${tz(iso, { weekday: "short", month: "short", day: "numeric" })} · ${clock(iso)}`; }
function whenShort(iso) { return `${tz(iso, { weekday: "short" })} ${clock(iso)}`; }
function weekendRange(ws) {
  const end = plusDays(ws, 2);
  const m1 = utcDay(ws, { month: "short" }), m2 = utcDay(end, { month: "short" });
  return m1 === m2 ? `${m1} ${utcDay(ws, { day: "numeric" })}–${utcDay(end, { day: "numeric" })}` : `${m1} ${utcDay(ws, { day: "numeric" })}–${m2} ${utcDay(end, { day: "numeric" })}`;
}
function dayLabel(date) { return `${utcDay(date, { weekday: "short" })} ${utcDay(date, { day: "numeric" })}`; }
function nyToday() { return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date()); }
function isToday(iso) { return new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date(iso)) === nyToday(); }
function timeValue(iso) { return iso ? `${tz(iso, { hour: "2-digit", hourCycle: "h23" }).padStart(2, "0")}:${tz(iso, { minute: "2-digit" }).padStart(2, "0")}` : "19:00"; }
function andList(names) { return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`; }
function poss(name) { return name.endsWith("s") ? `${name}'` : `${name}'s`; }

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const t = document.createElement("textarea"); t.value = text; document.body.appendChild(t); t.select();
    try { document.execCommand("copy"); } catch { /* nothing else to try */ } t.remove();
  }
  toast("Copied. Paste it in the family chat.");
}

// ---------- the messages people paste into the family chat ----------
function chatMessage(w) {
  const n = w.night, host = n.host?.name;
  if (n.status === "open") {
    if (!n.host) return `Movie night ${weekendRange(n.weekend_start)} is up for grabs. Want to host? ${APP_URL}`;
    return `Movie night ${weekendRange(n.weekend_start)} is ${poss(host)} weekend. Mark which nights you're free. ${host}, your 5 picks are due ${whenShort(n.post_by)}. ${APP_URL}`;
  }
  if (n.status === "voting") {
    const waiting = w.not_voted.length ? ` Still waiting on ${andList(w.not_voted)}.` : "";
    return `${poss(host)} 5 are up for movie night, ${whenLong(n.starts_at)}. Vote by ${whenShort(n.vote_closes_at)}.${waiting} ${APP_URL}`;
  }
  const win = w.choices.find((c) => c.id === n.winner);
  if (win) return `Movie night: ${win.title}, ${whenLong(n.starts_at)}. ${win.where}. ${poss(host)} pick.`;
  return `Movie night voting is closed. ${host} is breaking the tie. ${APP_URL}`;
}

// ---------- sheets ----------
function sheet(html, onClick) {
  const bg = document.createElement("div");
  bg.className = "sheet-bg";
  bg.innerHTML = `<div class="sheet" role="dialog">${html}</div>`;
  document.body.appendChild(bg);
  bg.addEventListener("click", (e) => {
    if (e.target === bg || e.target.closest("[data-close]")) { bg.remove(); return; }
    onClick?.(e, bg);
  });
  return bg;
}

function openAbsenceSheet(w, onDone) {
  let ask = true;
  const draw = (bg) => {
    bg.querySelector("[data-ask]").outerHTML = `<button class="btn ${ask ? "on" : ""}" data-ask aria-pressed="${ask}">${ask ? "✓ " : ""}Ask Dad to excuse it</button>`;
  };
  const bg = sheet(`
    <h2>Can't make it?</h2>
    <p class="sub" style="font-size:14px">An excused night still counts as being there, so it won't cost you your turn to host.</p>
    <label class="field" for="why-out">WHY (OPTIONAL)</label>
    <input id="why-out" class="input" placeholder="Work shift, practice, sick..." maxlength="120">
    <button class="btn on" data-ask aria-pressed="true">✓ Ask Dad to excuse it</button>
    <button class="btn primary" data-send>SEND</button>
    <button class="btn" data-close>Never mind</button>`, async (e, bg) => {
    if (e.target.closest("[data-ask]")) { ask = !ask; return draw(bg); }
    if (e.target.closest("[data-send]")) {
      try {
        await api("absence", { night_id: w.night.id, ask_excuse: ask, reason: bg.querySelector("#why-out").value });
        bg.remove(); toast(ask ? "Sent to Dad" : "Got it"); onDone?.();
      } catch (err) { showError(err); }
    }
  });
  bg.querySelector("#why-out").focus();
}

function openMoveSheet(w, onDone) {
  let day = w.night.day === "sat" ? "sun" : "sat";
  const time = timeValue(w.night.starts_at);
  const render = () => `
    <h2>Suggest another night</h2>
    <div class="grid3">${w.days.map((d) => `<button class="btn ${day === d.key ? "on" : ""}" data-mday="${d.key}" aria-pressed="${day === d.key}">${dayLabel(d.date)}</button>`).join("")}</div>
    <label class="field" for="mtime">START TIME</label>
    <input id="mtime" class="input" type="time" value="${time}">
    <p class="sub" style="font-size:14px">Everyone gets a yes/no. It moves if ${Math.floor(w.total / 2) + 1} of ${w.total} say yes.</p>
    <button class="btn primary" data-suggest>SUGGEST IT</button>
    <button class="btn" data-close>Cancel</button>`;
  const bg = sheet(render(), async (e, bg) => {
    const d = e.target.closest("[data-mday]");
    if (d) { day = d.dataset.mday; const t = bg.querySelector("#mtime").value; bg.firstElementChild.innerHTML = render(); bg.querySelector("#mtime").value = t; return; }
    if (e.target.closest("[data-suggest]")) {
      try { await api("move_propose", { night_id: w.night.id, day, time: bg.querySelector("#mtime").value }); bg.remove(); toast("Suggested. Everyone can vote on it."); onDone?.(); }
      catch (err) { showError(err); }
    }
  });
  return bg;
}

// ---------- home ----------
function weekendCard(w) {
  const n = w.night, me = S.me, host = n.host?.name;
  const isHost = n.host?.id === me.id;
  const kids = S.people.filter((p) => p.is_kid).map((p) => p.name);
  const label = n.status === "open" ? `NEXT UP · ${weekendRange(n.weekend_start).toUpperCase()}`
    : n.starts_at && isToday(n.starts_at) ? `TONIGHT · ${clock(n.starts_at).toUpperCase()}` : "THIS WEEKEND";
  const big = isHost ? "YOUR WEEKEND" : host ? `${poss(host).toUpperCase()} WEEKEND` : "UP FOR GRABS";
  let out = `<div class="marquee"><div>
    <h2>${label}</h2><div class="big">${esc(big)}</div>
    <div style="font-size:16px;font-weight:600;color:var(--gold)">${n.starts_at ? esc(whenLong(n.starts_at)) : "Night not set yet"}</div></div></div>`;

  if (n.kid_only && n.status !== "closed") {
    out += `<div class="panel" style="border-left:4px solid var(--gold)"><h2>Kid-friendly week</h2><p class="sub">Last weekend's movie wasn't kid-friendly, so ${esc(andList(kids) || "the kids")} sat out. This weekend, all 5 picks need to be kid-friendly.</p></div>`;
  }

  if (n.status === "open") {
    if (!n.host) {
      out += `<div class="panel"><p style="margin:0;font-weight:600">${n.passed_by ? `${esc(n.passed_by)} passed on ${weekendRange(n.weekend_start)}.` : "Nobody's hosting this weekend yet."} Want to host${n.kid_only ? " a kid-friendly night" : ""}?</p>
        <button class="btn primary" data-claim>I'LL HOST IT</button></div>`;
    } else if (isHost) {
      out += `<div class="stack"><a class="btn primary" href="#/host">PICK YOUR NIGHT AND 5</a>
        <p class="sub">Post by ${esc(whenShort(n.post_by))}. Check who's free below first.</p>
        <button class="btn link" style="align-self:flex-start" data-pass>Pass this weekend</button></div>`;
    }
    const my = w.my_days;
    out += `<div class="panel"><h2>Which nights work for you?</h2>
      <div class="grid3">${w.days.map((d) => { const on = (my ?? []).includes(d.key); return `<button class="btn ${on ? "primary" : ""}" style="${on ? "font-family:var(--body);font-size:16px;font-weight:700;letter-spacing:0" : "min-height:52px"}" data-day="${d.key}" aria-pressed="${on}">${on ? "✓ " : ""}${dayLabel(d.date)}</button>`; }).join("")}</div>
      <button class="btn link" style="align-self:flex-start" data-none>${my && !my.length ? "✓ I can't make any of them" : "I can't make any of them"}</button>
      <div class="sub" style="font-size:14px">${isHost ? "You'll see this when you pick a night." : host ? `${esc(host)} sees this before picking a night.` : "The host sees this before picking a night."} ${w.answered} of ${w.total} have answered.</div></div>`;
    if (n.host && !isHost) {
      out += `<div class="row" style="justify-content:space-between"><div style="font-size:15px"><b>Waiting on ${esc(host)}.</b> <span class="sub">${esc(poss(host))} 5 are due ${esc(whenShort(n.post_by))}.</span></div><button class="btn" style="flex:none;font-size:14px" data-copy>Copy reminder</button></div>`;
    }
  }

  if (n.status === "voting") {
    const totalVotes = w.choices.reduce((a, c) => a + c.votes, 0);
    if (isHost && n.auto_posted && !totalVotes) {
      out += `<div class="panel"><p class="sub">Your deadline passed, so we posted the top 5 from your Family night list. You can swap any of them until the first vote comes in.</p><a class="btn" href="#/host">Swap picks</a></div>`;
    }
    out += `<div class="grid2"><button class="btn" data-out>I can't make it</button><button class="btn" data-move ${w.move ? "disabled" : ""}>Suggest another night</button></div>`;
    out += moveCard(w);
    const voted = w.total - w.not_voted.length;
    const mine = w.choices.find((c) => c.id === w.my_vote);
    const lead = w.choices[0];
    const second = w.choices[1];
    out += `<div class="panel">
      <div class="row" style="justify-content:space-between"><b>${voted} of ${w.total} have voted</b><span class="sub" style="font-size:14px">Closes ${esc(whenShort(n.vote_closes_at))}</span></div>
      ${w.not_voted.length ? `<div class="sub" style="font-size:14px">Still waiting on ${esc(andList(w.not_voted))}</div>` : ""}
      <div style="font-size:15px">${mine ? `Your vote: <b>${esc(mine.title)}</b>${lead && lead.id === mine.id && lead.votes > (second?.votes ?? 0) ? ` · leading ${lead.votes} to ${second?.votes ?? 0}` : ""}` : "You haven't voted yet."}</div>
      <a class="btn primary" href="#/vote">${mine ? `SEE ${esc(poss(host).toUpperCase())} 5 OR CHANGE VOTE` : `SEE ${esc(poss(host).toUpperCase())} 5 AND VOTE`}</a>
      ${isHost && !totalVotes && !n.auto_posted ? `<a class="btn" href="#/host">Change my picks</a>` : ""}
      <button class="btn" data-copy>Copy reminder for the family chat</button></div>`;
  }

  if (n.status === "closed") {
    if (!n.winner) {
      const tied = w.choices.filter((c) => (n.tie_ids ?? []).includes(c.id));
      const nobody = w.choices.every((c) => !c.votes);
      if (isHost || me.is_admin) {
        out += `<div class="panel"><h2>${nobody ? "Nobody voted" : "It's a tie"}</h2>
          <p style="margin:0;font-weight:600">${nobody ? `Nobody voted, so it's your call${isHost ? `, ${esc(me.name)}` : ""}.` : `It's a tie, ${tied[0]?.votes} to ${tied[0]?.votes}. You get to pick${isHost ? `, ${esc(me.name)}` : ""}.`}</p>
          ${tied.map((c) => `<button class="btn" style="justify-content:space-between" data-pick="${c.id}"><span>${esc(c.title)}</span><span style="color:var(--gold)">Pick</span></button>`).join("")}</div>`;
      } else {
        out += `<div class="empty">${nobody ? "Nobody voted" : "It's a tie"}, so ${esc(host)} is picking the movie.</div>`;
      }
    } else {
      const win = w.choices.find((c) => c.id === n.winner);
      const runner = w.choices.find((c) => c.id !== n.winner);
      const iAmKidOut = me.is_kid && win && win.kid_friendly === false;
      if (win) out += ticket(win, { reason: win.votes ? `Won ${win.votes} to ${runner?.votes ?? 0} · ${poss(host)} pick` : `${poss(host)} pick`, extraMeta: win.kid_friendly ? "" : "Not kid-friendly", stub: false });
      if (iAmKidOut) {
        out += `<div class="panel" style="border-left:4px solid var(--gold)"><p style="margin:0;line-height:1.45">Tonight's movie isn't kid-friendly, so you're sitting this one out. It won't cost you your turn, and next weekend's movie will be kid-friendly.</p></div>`;
      }
      const coming = w.coming.filter((p) => p.status === "present").map((p) => p.name);
      const excused = w.coming.filter((p) => p.status === "excused").map((p) => p.name);
      out += `<div class="panel"><h2>Who's coming · ${coming.length}</h2><div>${esc(coming.join(", ") || "Nobody's said yet")}</div>
        ${excused.length ? `<div class="sub" style="font-size:14px">${esc(andList(excused))} ${excused.length > 1 ? "are" : "is"} excused.</div>` : ""}
        ${!iAmKidOut ? `<button class="btn" data-out>I can't make it after all</button>` : ""}
        <button class="btn" data-copy>Copy message for the family chat</button>
        ${me.is_admin ? `<a class="btn gold-outline" href="#/attendance/${n.id}">Take attendance</a>` : ""}</div>
        <p class="sub" style="font-size:14px">The morning after, everyone gets asked to rate it.${w.next_host ? ` Next up: ${esc(poss(w.next_host))} weekend.` : ""}</p>`;
    }
  }
  return out;
}

function moveCard(w) {
  const m = w.move;
  if (!m) return "";
  const head = m.mine ? `You suggested moving it to ${esc(whenLong(m.starts_at))}.` : `${esc(m.by)} wants to move it to ${esc(whenLong(m.starts_at))}.`;
  const curDay = w.night.starts_at ? tz(w.night.starts_at, { weekday: "long" }) : "the plan";
  return `<div class="panel" style="border-left:4px solid var(--gold)"><h2>Move the night?</h2>
    <p style="margin:0;font-weight:600">${head}</p>
    ${m.mine ? `<button class="btn" data-mvote="no">Take it back</button>` : `<div class="grid2">
      <button class="btn ${m.my === true ? "on" : ""}" data-mvote="yes" aria-pressed="${m.my === true}">${m.my === true ? "✓ " : ""}Yes, move it</button>
      <button class="btn ${m.my === false ? "on" : ""}" data-mvote="no" aria-pressed="${m.my === false}">${m.my === false ? "✓ " : ""}Keep ${esc(curDay)}</button></div>`}
    <div class="sub" style="font-size:14px">${m.yes} yes, ${m.no} no so far. It moves if ${m.needed} of ${w.total} say yes by ${esc(whenShort(m.deadline))}.</div></div>`;
}

async function viewHome() {
  page(`<div class="top"><div class="brand">MOVIE NIGHT</div>${who()}</div><div class="loading">Loading…</div>`, "#/");
  let w, d, sh = null, ps = { ok: false, on: false };
  try { [w, d, sh, ps] = await Promise.all([api("weekend"), api("home"), api("side_home").catch(() => null), pushState()]); } catch (e) { return showError(e); }
  const draw = () => {
    const last = w.last && w.last.my_stars == null ? `<div class="ticket"><div class="body" style="padding:12px 14px"><span class="m" style="font-size:12px;font-weight:700;letter-spacing:2px">LAST WEEKEND · ${esc(poss(w.last.host).toUpperCase())} PICK</span><span class="t">${esc(w.last.title)}</span><span class="m">${w.last.score ? `Family score ${w.last.score} of 5 · ` : ""}You haven't rated it yet</span></div><a class="stub" style="display:flex;align-items:center;justify-content:center" href="#/rate/${w.last.id}">Rate it</a></div>` : "";
    page(`
      <div class="top"><div class="brand">MOVIE NIGHT</div><div class="row" style="gap:6px">${S.me.is_admin ? `<a class="btn gold-outline" style="font-size:14px;padding:0 10px" href="#/admin">Admin${w.admin_pending ? ` · ${w.admin_pending}` : ""}</a>` : ""}${who()}</div></div>
      ${weekendCard(w)}
      ${last}
      ${comingSection(sh)}
      ${pushCard(ps)}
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
      <a class="btn link" style="align-self:center" href="#/settings">Settings &amp; notifications</a>`, "#/");
  };
  const reload = async () => { try { w = await api("weekend"); draw(); } catch (e) { showError(e); } };
  draw();
  app.onclick = async (e) => {
    const n = w.night;
    if (e.target.closest("[data-pushon]")) { if (await turnOnPush()) { ps = { ok: true, on: true }; toast("Notifications on"); draw(); } return; }
    if (e.target.closest("[data-pushdismiss]")) { safeSet("mn_push_dismissed", "1"); draw(); return; }
    const day = e.target.closest("[data-day]");
    if (day) {
      const cur = new Set(w.my_days ?? []);
      cur.has(day.dataset.day) ? cur.delete(day.dataset.day) : cur.add(day.dataset.day);
      const days = DAY_KEYS.filter((k) => cur.has(k));
      try { await api("availability", { night_id: n.id, days }); await reload(); } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-none]")) {
      try { await api("availability", { night_id: n.id, days: [] }); await reload(); openAbsenceSheet(w, reload); } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-out]")) return openAbsenceSheet(w, reload);
    if (e.target.closest("[data-move]")) return openMoveSheet(w, reload);
    if (e.target.closest("[data-copy]")) return copyText(chatMessage(w));
    const mv = e.target.closest("[data-mvote]");
    if (mv) {
      try { const r = await api("move_vote", { id: w.move.id, yes: mv.dataset.mvote === "yes" }); if (r.moved) toast("That's enough yeses. The night moved."); await reload(); } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-claim]")) {
      try { await api("host_claim", { night_id: n.id }); toast("It's yours. Pick a night and 5."); location.hash = "#/host"; } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-pass]")) {
      if (!confirmBox("Pass this weekend? Someone else can host, and you get first claim on the weekend after.")) return;
      try { await api("host_pass", { night_id: n.id }); toast("Passed. You're up next weekend."); await reload(); } catch (err) { showError(err); }
      return;
    }
    const pick = e.target.closest("[data-pick]");
    if (pick) {
      try { await api("host_pick", { night_id: n.id, tmdb_id: Number(pick.dataset.pick) }); toast("Picked"); await reload(); } catch (err) { showError(err); }
    }
  };
}

// ---------- vote ----------
async function viewVote() {
  page(`<div class="top"><h2>Vote</h2>${who()}</div><div class="loading">Loading…</div>`, "#/vote");
  let w; try { w = await api("weekend"); } catch (e) { return showError(e); }
  const draw = () => {
    const n = w.night, host = n.host?.name ?? "The host";
    const open = n.status === "voting";
    const head = `<div class="top"><h2>${n.starts_at ? esc(whenLong(n.starts_at).toUpperCase()) : esc(weekendRange(n.weekend_start).toUpperCase())}</h2>${who()}</div>`;
    if (n.status === "open") {
      return page(`${head}<h1>Nothing to vote on yet</h1><div class="empty">${n.host ? `${esc(host)} posts 5 picks by ${esc(whenShort(n.post_by))}. You'll vote here once they're up.` : "Nobody's hosting this weekend yet. Check Home."}</div>`, "#/vote");
    }
    const cards = w.choices.map((c) => {
      const mineVote = w.my_vote === c.id;
      const seenMine = (c.seen_by ?? []).includes(S.me.name);
      const win = n.winner === c.id;
      const seenCount = (c.seen_by ?? []).length;
      const btn = open ? `<button class="stub-btn ${mineVote ? "on" : ""}" data-vote="${c.id}" aria-pressed="${mineVote}">${mineVote ? "✓ Voted" : "Vote"}</button>`
        : `<span class="stub-btn" style="display:flex;align-items:center;justify-content:center">${win ? "★ Won" : ""}</span>`;
      return `<div class="ticket" data-ticket="${c.id}">
        <a class="poster" href="#/movie/${c.id}" aria-hidden="true" tabindex="-1">${c.poster ? `<img src="${poster(c.poster, "w154")}" alt="" loading="lazy">` : `<span class="noposter"></span>`}</a>
        <a class="body" href="#/movie/${c.id}">
          <span class="t">${esc(c.title)}</span>
          <span class="m">${esc([c.cert, c.runtime ? `${Math.floor(c.runtime / 60)}h ${c.runtime % 60}m` : null, c.where].filter(Boolean).join(" · "))}</span>
          <span class="m">${c.kid_friendly ? "Kid-friendly" : "Not kid-friendly"}</span>
          <span class="m" style="color:#7A5B00;font-weight:600">${seenCount ? esc(seenText(c.seen_by)) : "Nobody's seen it yet"}</span>
          ${c.why ? `<span class="r">${esc(host)}: ${esc(c.why)}</span>` : ""}
          <span class="r" style="font-weight:700">${c.votes} vote${c.votes === 1 ? "" : "s"}</span>
        </a>
        <div class="stub stub2">${btn}<button class="stub-btn ${seenMine ? "on" : ""}" data-myseen="${c.id}" aria-pressed="${seenMine}">${seenMine ? "✓ Seen" : "I've seen it"}</button></div></div>`;
    }).join("");
    page(`${head}
      <h1>${esc(poss(host).toUpperCase())} ${w.choices.length === 5 ? "FIVE" : "PICKS"}</h1>
      <p class="sub">${open ? `Vote by ${esc(whenShort(n.vote_closes_at))}. You can change it until then. Mark the ones you've seen so ${esc(host)} knows.` : n.winner ? "Voting's closed." : `Voting's closed. ${esc(host)} is picking from the tie.`}</p>
      <div class="stack">${cards}</div>
      ${open && w.not_voted.length ? `<p class="sub" style="font-size:14px">Tap a title for the trailer. ${esc(andList(w.not_voted))} ${w.not_voted.length === 1 ? "hasn't" : "haven't"} voted.</p>` : `<p class="sub" style="font-size:14px">Tap a title for the trailer.</p>`}
    `, "#/vote");
  };
  draw();
  app.onclick = async (e) => {
    const v = e.target.closest("[data-vote]");
    if (v) {
      try { await api("vote", { night_id: w.night.id, tmdb_id: Number(v.dataset.vote) }); w = await api("weekend"); draw(); toast("Vote saved"); } catch (err) { showError(err); }
      return;
    }
    const s = e.target.closest("[data-myseen]");
    if (s) {
      const c = w.choices.find((x) => x.id === Number(s.dataset.myseen));
      const on = !(c.seen_by ?? []).includes(S.me.name);
      try {
        await api("seen", { id: c.id, on });
        c.seen_by = on ? [...(c.seen_by ?? []), S.me.name] : (c.seen_by ?? []).filter((n) => n !== S.me.name);
        draw();
      } catch (err) { showError(err); }
    }
  };
}

// ---------- host setup ----------
async function viewHost() {
  page(`<div class="top">${back("Home")}</div><div class="loading">Loading…</div>`);
  let w, items = [], listId;
  try {
    w = await api("weekend");
    const fam = (await api("lists")).lists.find((l) => l.is_family && l.mine);
    listId = fam?.id;
    if (listId) items = (await api("list", { id: listId })).items;
  } catch (e) { return showError(e); }
  const n = w.night;
  const isHost = n.host?.id === S.me.id;
  if (!isHost && !S.me.is_admin) return page(`<div class="top">${back("Home")}</div><div class="empty">${n.host ? `It's ${poss(n.host.name)} weekend, so ${esc(n.host.name)} picks.` : "Nobody's hosting yet. Go back to Home to take this weekend."}</div>`);
  if (!["open", "voting"].includes(n.status)) return page(`<div class="top">${back("Home")}</div><div class="empty">Voting's already closed for this weekend.</div>`);

  // Start from what's already posted, so swapping keeps the rest.
  const picks = new Map(w.choices.map((c) => [c.id, { why: c.why ?? "", kid: !!c.kid_friendly }]));
  for (const c of w.choices) if (!items.some((i) => i.id === c.id)) items.push(c);
  const freeCount = (k) => w.days.find((d) => d.key === k).free.length;
  let day = n.day ?? [...DAY_KEYS].sort((a, b) => freeCount(b) - freeCount(a) || (a === "sat" ? -1 : b === "sat" ? 1 : 0))[0];
  let time = timeValue(n.starts_at);
  let results = null, sugg = null;

  const row = (c) => {
    const p = picks.get(c.id);
    return `<div class="panel" style="padding:10px 12px;gap:8px;${p ? "outline:2px solid var(--gold)" : ""}">
      <div class="row"><button class="btn ${p ? "on" : ""}" style="flex:1;justify-content:flex-start;text-align:left" data-toggle="${c.id}" aria-pressed="${!!p}">${p ? "✓ " : ""}${esc(c.title)}</button></div>
      <div class="sub" style="font-size:14px">${esc([c.year, c.cert, c.where].filter(Boolean).join(" · "))}${c.seen_by?.length ? ` · ${esc(seenText(c.seen_by))}` : ""}</div>
      ${p ? `<div class="row"><button class="btn ${p.kid ? "on" : ""}" style="font-size:14px" data-kidt="${c.id}" aria-pressed="${p.kid}">${p.kid ? "✓ Kid-friendly" : "Not kid-friendly"}</button></div>
        <input class="input" data-why="${c.id}" placeholder="Say why (optional)" maxlength="140" value="${esc(p.why)}">` : ""}</div>`;
  };
  const draw = () => {
    const k = picks.size;
    page(`
      <div class="top">${back("Home")}</div>
      <h2>${isHost ? "YOUR" : esc(poss(n.host?.name ?? "THE HOST").toUpperCase())} WEEKEND · POST BY ${esc(whenShort(n.post_by).toUpperCase())}</h2>
      <h1>Pick a night and 5</h1>
      ${n.kid_only ? `<p class="sub">This is a kid-friendly week, so all 5 need the Kid-friendly check.</p>` : ""}
      <section class="panel"><h2>Night and time</h2>
        <div class="grid3">${w.days.map((d) => `<button class="btn ${day === d.key ? "on" : ""}" style="flex-direction:column;gap:0;min-height:60px" data-hday="${d.key}" aria-pressed="${day === d.key}"><span>${dayLabel(d.date)}</span><span style="font-size:13px;font-weight:500">${d.free.length} of ${w.total} free</span></button>`).join("")}</div>
        <label class="field" for="htime">START TIME</label><input id="htime" class="input" type="time" value="${time}">
      </section>
      <section class="stack"><h2>From your Family night list · ${k} of 5</h2>
        ${items.length ? items.map(row).join("") : `<div class="empty">Your Family night list is empty. Search below or tap Suggestions to add some.</div>`}
      </section>
      <section class="stack"><h2>Add more</h2>
        <form class="row" data-hsearch><input class="input" name="q" placeholder="Search for a movie" autocomplete="off"><button class="btn">Search</button></form>
        <button class="btn" data-sugg>Suggestions for your Family night list</button>
        ${results ? (results.length ? results.map((c) => `<button class="btn" style="justify-content:space-between;text-align:left" data-addpick="${c.id}"><span>${esc(c.title)} <span class="sub" style="font-size:13px">${esc(c.year)}</span></span><span style="color:var(--gold)">+ Add</span></button>`).join("") : `<div class="empty">Nothing found.</div>`) : ""}
        ${sugg ? sugg.map((c) => `<button class="btn" style="justify-content:space-between;text-align:left" data-addpick="${c.id}"><span>${esc(c.title)} <span class="sub" style="font-size:13px">${esc(c.reason ?? "")}</span></span><span style="color:var(--gold)">+ Add</span></button>`).join("") : ""}
      </section>
      <button class="btn primary" style="position:sticky;bottom:12px" data-post ${k === 5 ? "" : "disabled"}>${k === 5 ? "POST MY 5" : `PICK ${5 - k} MORE TO POST`}</button>
    `);
  };
  draw();
  const keep = () => { const t = document.getElementById("htime"); if (t) time = t.value; };
  app.oninput = (e) => {
    const wy = e.target.closest("[data-why]");
    if (wy) picks.get(Number(wy.dataset.why)).why = wy.value;
    if (e.target.id === "htime") time = e.target.value;
  };
  app.onsubmit = async (e) => {
    const f = e.target.closest("[data-hsearch]");
    if (!f) return;
    e.preventDefault(); keep();
    const q = f.q.value.trim();
    if (!q) return;
    try { results = (await api("search", { q })).results.slice(0, 8); sugg = null; draw(); } catch (err) { showError(err); }
  };
  app.onclick = async (e) => {
    const t = e.target.closest("[data-toggle]");
    if (t) {
      keep();
      const id = Number(t.dataset.toggle);
      if (picks.has(id)) picks.delete(id);
      else if (picks.size >= 5) return toast("That's 5. Unpick one first.");
      else { const c = items.find((i) => i.id === id); picks.set(id, { why: "", kid: c?.kid_friendly === true }); }
      return draw();
    }
    const kt = e.target.closest("[data-kidt]");
    if (kt) { keep(); const p = picks.get(Number(kt.dataset.kidt)); p.kid = !p.kid; return draw(); }
    const hd = e.target.closest("[data-hday]");
    if (hd) { keep(); day = hd.dataset.hday; return draw(); }
    if (e.target.closest("[data-sugg]")) {
      keep();
      if (!listId) return toast("No Family night list found.");
      try { sugg = (await api("list_suggest", { id: listId })).suggestions.slice(0, 8); results = null; draw(); } catch (err) { showError(err); }
      return;
    }
    const ap = e.target.closest("[data-addpick]");
    if (ap) {
      keep();
      const id = Number(ap.dataset.addpick);
      const c = [...(results ?? []), ...(sugg ?? [])].find((x) => x.id === id);
      try {
        if (listId) await api("list_add", { list_id: listId, tmdb_id: id });
        if (!items.some((i) => i.id === id)) items.unshift(c);
        if (picks.size < 5 && !picks.has(id)) picks.set(id, { why: "", kid: c.kid_friendly === true });
        results = results?.filter((x) => x.id !== id) ?? null; sugg = sugg?.filter((x) => x.id !== id) ?? null;
        draw(); toast(`Added ${c.title}`);
      } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-post]")) {
      keep();
      if (picks.size !== 5) return;
      if (n.kid_only && [...picks.values()].some((p) => !p.kid)) return toast("This week all 5 need to be kid-friendly.");
      try {
        await api("host_post", { night_id: n.id, day, time, picks: [...picks.entries()].map(([id, p]) => ({ id, why: p.why, kid: p.kid })) });
        toast("Posted. Voting is open."); location.hash = "#/";
      } catch (err) { showError(err); }
    }
  };
}

// ---------- admin ----------
// Admin asks for Dad's PIN again every 15 minutes, since Bridget sometimes borrows his phone.
async function adminCall(action, data, retry) {
  try { return await api(action, data); }
  catch (e) {
    if (e.status !== 423) throw e;
    await new Promise((resolve, reject) => adminPin(resolve, reject));
    return retry ? await api(action, data) : await api(action, data);
  }
}
function adminPin(resolve, reject) {
  let pin = "";
  const draw = () => page(`
    <div class="top">${back("Home")}</div>
    <h1>Admin</h1><p class="sub">Type your PIN to make changes.</p>
    <div class="dots" role="img" aria-label="${pin.length} of 4 numbers entered">${[0, 1, 2, 3].map((i) => `<span class="${i < pin.length ? "f" : ""}"></span>`).join("")}</div>
    <div class="keypad">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((x) => `<button data-k="${x}">${x}</button>`).join("")}<span></span><button data-k="0">0</button><button data-k="del" aria-label="Delete last number" style="font-family:var(--body);font-size:18px">⌫</button></div>`);
  draw();
  app.onclick = async (e) => {
    const k = e.target.closest("[data-k]");
    if (!k) return;
    if (k.dataset.k === "del") pin = pin.slice(0, -1); else if (pin.length < 4) pin += k.dataset.k;
    draw();
    if (pin.length < 4) return;
    try { await api("admin_unlock", { pin }); app.onclick = null; resolve(); }
    catch (err) { showError(err); pin = ""; draw(); if (err.status !== 403) reject(err); }
  };
}

async function viewAdmin() {
  if (!S.me.is_admin) { location.hash = "#/"; return; }
  page(`<div class="top">${back("Home")}</div><div class="loading">Loading…</div>`);
  let d; try { d = await adminCall("admin", {}); } catch (e) { return showError(e); }
  const draw = () => {
    const n = d.night;
    const waiting = d.requests.length + (d.blocked ? 1 : 0);
    page(`
      <div class="top">${back("Home")}</div>
      <h1>Admin</h1><p class="sub">Only you see this. It asks for your PIN again after 15 minutes.</p>
      <section class="stack"><h2>Waiting on you · ${waiting}</h2>
        ${d.requests.map((r) => `<div class="panel"><div><b>${esc(r.name)}</b> can't make ${r.starts_at ? esc(whenLong(r.starts_at)) : esc(weekendRange(r.weekend_start))}.${r.reason ? ` ${esc(r.reason)}` : ""}</div>
          <div class="grid2"><button class="btn gold-outline" data-abs="${r.id}" data-ok="1">Excuse it</button><button class="btn" data-abs="${r.id}" data-ok="0">Don't excuse</button></div></div>`).join("")}
        ${d.blocked ? `<div class="panel"><div><b>${esc(d.blocked.name)}, ${esc(weekendRange(d.blocked.weekend_start))}:</b> hasn't been to someone else's movie night since their last turn${d.blocked.trades_with ? `, so ${esc(d.blocked.name)} trades with ${esc(d.blocked.trades_with)}` : ""}.</div>
          <button class="btn gold-outline" data-lethost="${d.blocked.id}">Let ${esc(d.blocked.name)} host anyway</button></div>` : ""}
        ${waiting ? "" : `<div class="empty">Nothing needs you right now.</div>`}
      </section>
      <section class="panel"><h2>This weekend · ${esc(weekendRange(n.weekend_start))}</h2>
        <div>${n.host ? `${esc(poss(n.host))} weekend` : "Nobody's hosting yet"} · ${esc({ open: "waiting on picks", voting: "voting", closed: n.winner ? "movie picked" : "waiting on a tiebreak" }[n.status] ?? n.status)}${n.starts_at ? ` · ${esc(whenLong(n.starts_at))}` : ""}</div>
        ${n.winner ? `<a class="btn primary" href="#/attendance/${n.id}">TAKE ATTENDANCE</a><p class="sub" style="font-size:14px">If you forget, it saves on its own the next morning.</p>` : ""}
        ${n.status === "open" || n.status === "voting" ? `<a class="btn" href="#/host">Post picks for ${esc(n.host ?? "the host")}</a>` : ""}
        <button class="btn" data-skip>Skip this weekend</button>
      </section>
      <a class="btn" style="justify-content:space-between" href="#/admin/order"><span>Hosting order</span><span style="color:var(--gold)">›</span></a>
      <a class="btn" style="justify-content:space-between" href="#/admin/people"><span>People &amp; PINs</span><span style="color:var(--gold)">›</span></a>
    `);
  };
  draw();
  const reload = async () => { d = await adminCall("admin", {}); draw(); };
  app.onclick = async (e) => {
    const a = e.target.closest("[data-abs]");
    if (a) { try { await adminCall("admin_absence", { id: a.dataset.abs, approve: a.dataset.ok === "1" }); toast(a.dataset.ok === "1" ? "Excused" : "Not excused"); await reload(); } catch (err) { showError(err); } return; }
    const lh = e.target.closest("[data-lethost]");
    if (lh) { try { await adminCall("admin_let_host", { person_id: lh.dataset.lethost }); toast("Done"); await reload(); } catch (err) { showError(err); } return; }
    if (e.target.closest("[data-skip]")) {
      if (!confirmBox("Skip this weekend? Nobody hosts, and this weekend's host gets next weekend instead.")) return;
      try { await adminCall("admin_skip", {}); toast("Skipped"); await reload(); } catch (err) { showError(err); }
    }
  };
}

async function viewOrder() {
  if (!S.me.is_admin) { location.hash = "#/"; return; }
  page(`<div class="top">${back("Admin")}</div><div class="loading">Loading…</div>`);
  let d; try { d = await adminCall("admin", {}); } catch (e) { return showError(e); }
  const draw = () => {
    const cur = d.order[0];
    page(`
      <div class="top">${back("Admin")}</div>
      <h1>Hosting order</h1><p class="sub">Only you can change this. Use the arrows to move someone.</p>
      <div class="stack" style="gap:0">
        <div class="line"><div class="grow"><span class="meta">${esc(weekendRange(cur.weekend_start))} · now</span><span class="name">${esc(cur.name ?? "Up for grabs")}${cur.status !== "open" ? " · posted" : ""}</span></div>
          ${cur.status === "open" ? `<select class="input" style="width:auto;min-height:44px" data-sethost aria-label="Change this weekend's host"><option value="">Change…</option>${d.people.map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select>` : ""}</div>
        ${d.order.slice(1).map((p, i) => `<div class="line"><div class="grow"><span class="meta">${esc(weekendRange(p.weekend_start))}</span><span class="name">${esc(p.name)}${p.can_host ? "" : ` <span class="meta" style="color:var(--gold)">· can't host yet</span>`}</span></div>
          <button class="x" data-up="${i}" aria-label="Move ${esc(p.name)} up" ${i === 0 ? "disabled" : ""}>▲</button><button class="x" data-down="${i}" aria-label="Move ${esc(p.name)} down" ${i === d.order.length - 2 ? "disabled" : ""}>▼</button></div>`).join("")}
      </div>
      <p class="sub" style="font-size:14px">Someone who hasn't been to another person's movie night since their last turn trades with the next person who has. You can let them host anyway from Admin.</p>
    `);
  };
  draw();
  const save = async (q) => {
    try { await adminCall("admin_order", { queue: q.map((p) => p.id) }); d = await adminCall("admin", {}); draw(); } catch (err) { showError(err); }
  };
  app.onchange = async (e) => {
    const s = e.target.closest("[data-sethost]");
    if (!s || !s.value) return;
    try { await adminCall("admin_set_host", { person_id: s.value }); toast("Host changed"); d = await adminCall("admin", {}); draw(); } catch (err) { showError(err); }
  };
  app.onclick = (e) => {
    const up = e.target.closest("[data-up]"), dn = e.target.closest("[data-down]");
    if (!up && !dn) return;
    const q = d.order.slice(1);
    const i = Number((up ?? dn).dataset[up ? "up" : "down"]);
    const j = up ? i - 1 : i + 1;
    if (j < 0 || j >= q.length) return;
    [q[i], q[j]] = [q[j], q[i]];
    save(q);
  };
}

async function viewPeople() {
  if (!S.me.is_admin) { location.hash = "#/"; return; }
  page(`<div class="top">${back("Admin")}</div><div class="loading">Loading…</div>`);
  let d; try { d = await adminCall("admin", {}); } catch (e) { return showError(e); }
  let kid = false;
  const draw = () => page(`
    <div class="top">${back("Admin")}</div>
    <h1>People &amp; PINs</h1>
    <div class="stack" style="gap:0">${d.people.map((p) => `<div class="line"><div class="grow"><span class="name">${esc(p.name)}${p.is_kid ? ` <span class="meta">· kid</span>` : ""}</span><span class="meta">${p.has_pin ? "Has a PIN" : "Picks a PIN the first time they sign in"}</span></div>
      ${p.has_pin && p.id !== S.me.id ? `<button class="btn" style="font-size:14px" data-reset="${p.id}" data-name="${esc(p.name)}">Reset PIN</button>` : ""}</div>`).join("")}</div>
    <section class="panel"><h2>Add someone</h2>
      <input id="newname" class="input" placeholder="Their name" maxlength="30">
      <button class="btn ${kid ? "on" : ""}" data-kid aria-pressed="${kid}">${kid ? "✓ " : ""}Kid (suggestions stay kid-friendly)</button>
      <button class="btn primary" data-add>ADD</button>
      <p class="sub" style="font-size:14px">They join the end of the hosting order and pick a PIN the first time they sign in.</p></section>
  `);
  draw();
  app.onclick = async (e) => {
    const r = e.target.closest("[data-reset]");
    if (r) {
      if (!confirmBox(`Reset ${r.dataset.name}'s PIN? They'll pick a new one next time they sign in.`)) return;
      try { await adminCall("admin_pin_reset", { person_id: r.dataset.reset }); toast("PIN reset"); d = await adminCall("admin", {}); draw(); } catch (err) { showError(err); }
      return;
    }
    if (e.target.closest("[data-kid]")) { const v = document.getElementById("newname").value; kid = !kid; draw(); document.getElementById("newname").value = v; return; }
    if (e.target.closest("[data-add]")) {
      try {
        await adminCall("admin_add_person", { name: document.getElementById("newname").value, is_kid: kid });
        toast("Added"); kid = false; d = await adminCall("admin", {}); S.people = (await api("me")).people; draw();
      } catch (err) { showError(err); }
    }
  };
}

async function viewAttendance(nightId) {
  if (!S.me.is_admin) { location.hash = "#/"; return; }
  page(`<div class="top">${back("Admin")}</div><div class="loading">Loading…</div>`);
  let d; try { d = await adminCall("attendance", { night_id: nightId }); } catch (e) { return showError(e); }
  const LABEL = { present: "Here", absent: "Not here", excused: "Excused" };
  const draw = () => page(`
    <div class="top">${back("Admin")}</div>
    <h2>${d.night.starts_at ? esc(whenLong(d.night.starts_at).toUpperCase()) : ""}${d.night.title ? ` · ${esc(d.night.title.toUpperCase())}` : ""}</h2>
    <h1>Who came?</h1>
    <p class="sub">Everyone who said they were free is already marked here. Just change anyone who didn't show. Excused counts as there.</p>
    <div class="stack" style="gap:0">${d.people.map((p) => `<div class="line" style="flex-wrap:wrap;padding:6px 0"><div class="grow"><span class="name">${esc(p.name)}${p.host ? ` <span class="meta">· host</span>` : ""}</span>${p.said_free ? `<span class="meta">Said they\'d come</span>` : ""}</div>
      <div class="row" style="gap:4px">${["present", "absent", "excused"].map((s) => `<button class="btn ${p.status === s ? "on" : ""}" style="font-size:14px;padding:0 10px" data-att="${p.id}" data-s="${s}" aria-pressed="${p.status === s}">${LABEL[s]}</button>`).join("")}</div></div>`).join("")}</div>
    <p class="sub" style="font-size:14px">${d.night.status === "done" ? "Already saved. Changes here update it." : "If you forget, this saves on its own the next morning."}</p>
    <button class="btn primary" data-done>DONE</button>
  `);
  draw();
  app.onclick = async (e) => {
    const a = e.target.closest("[data-att]");
    if (a) { d.people.find((p) => p.id === a.dataset.att).status = a.dataset.s; return draw(); }
    if (e.target.closest("[data-done]")) {
      try { await adminCall("attendance_save", { night_id: d.night.id, people: d.people.map((p) => ({ id: p.id, status: p.status })) }); toast("Saved. Next weekend is open."); location.hash = "#/"; }
      catch (err) { showError(err); }
    }
  };
}
