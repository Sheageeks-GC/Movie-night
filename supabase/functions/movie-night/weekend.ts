// Family weekends: rotation, availability, host picks, voting, attendance, admin.
// index.ts passes its helpers in through `ctx` so this file stays self-contained.

// deno-lint-ignore-file no-explicit-any
type Me = { id: string; name: string; is_admin: boolean; is_kid: boolean };

const TZ = "America/New_York";
const DAYS = ["fri", "sat", "sun"] as const;

// ---------- time helpers (all in New York time) ----------
function offsetMin(d: Date) {
  const s = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" }).format(d);
  const m = s.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  if (!m) return 0;
  return (m[1] === "-" ? -1 : 1) * (parseInt(m[2]) * 60 + parseInt(m[3] ?? "0"));
}
export function nyTime(date: string, hhmm: string) {
  const guess = new Date(`${date}T${hhmm}:00Z`);
  return new Date(guess.getTime() - offsetMin(guess) * 60000);
}
export function nyDate(d: Date) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}
export function addDays(date: string, n: number) {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function weekday(date: string) { return new Date(`${date}T12:00:00Z`).getUTCDay(); }
function upcomingFriday() {
  const today = nyDate(new Date());
  return addDays(today, (5 - weekday(today) + 7) % 7);
}
function dayKey(ws: string, startsAt: string | null) {
  if (!startsAt) return null;
  const d = nyDate(new Date(startsAt));
  const i = [ws, addDays(ws, 1), addDays(ws, 2)].indexOf(d);
  return i >= 0 ? DAYS[i] : null;
}
const iso = (d: Date) => d.toISOString();
const later = (a: Date, b: Date) => (a > b ? a : b);
const sooner = (a: Date, b: Date) => (a < b ? a : b);

export function makeWeekend(ctx: any) {
  const { db, fail, getMovies, kidMap, card, seenNames, nameMap, people, checkPin, push } = ctx;
  const APP = "https://sheageeks-gc.github.io/Movie-night/";
  const everyone = async (except?: string) => (await people()).map((p: any) => p.id as string).filter((id: string) => id !== except);
  const whenShort = (isoStr: string) => {
    const d = new Date(isoStr);
    const day = new Intl.DateTimeFormat("en-US", { timeZone: TZ, weekday: "short" }).format(d);
    const t = new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit" }).format(d).replace(":00", "").toLowerCase();
    return `${day} ${t === "12 pm" ? "noon" : t}`;
  };

  async function setting(key: string, fallback: any = null) {
    const { data } = await db.from("mn_setting").select("value").eq("key", key).maybeSingle();
    return data ? data.value : fallback;
  }
  async function saveSetting(key: string, value: any) {
    await db.from("mn_setting").upsert({ key, value });
  }

  // The hosting queue: who's up next, in order. Joseph edits it; it's rebuilt if people change.
  async function queue(): Promise<string[]> {
    const ppl = await people();
    const ids = ppl.map((p: any) => p.id as string);
    let q: string[] = (await setting("queue", [])).filter((id: string) => ids.includes(id));
    for (const id of ids) if (!q.includes(id)) q.push(id);
    return q;
  }

  // Can this person host? They need to have come to someone else's family night since their last turn.
  async function eligibility() {
    const { data: done } = await db.from("mn_night").select("id, host_id, starts_at").eq("kind", "family").eq("status", "done").order("starts_at");
    const nights = done ?? [];
    const ids = nights.map((n: any) => n.id);
    const { data: att } = await db.from("mn_attendance").select("night_id, person_id, status").in("night_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
    const overrides: string[] = await setting("elig_override", []);
    return (pid: string) => {
      if (!nights.length || overrides.includes(pid)) return true;
      const hosted = nights.filter((n: any) => n.host_id === pid);
      const last = hosted.length ? new Date(hosted[hosted.length - 1].starts_at) : null;
      return nights.some((n: any) => n.host_id !== pid && (!last || new Date(n.starts_at) > last) &&
        (att ?? []).some((a: any) => a.night_id === n.id && a.person_id === pid && a.status !== "absent"));
    };
  }

  async function createNight(prev: any | null) {
    let ws = upcomingFriday();
    if (prev?.weekend_start) { const after = addDays(prev.weekend_start, 7); if (after > ws) ws = after; }
    const q = await queue();
    const elig = await eligibility();
    const claim: string | null = await setting("claim_next", null);
    let host: string;
    if (claim && q.includes(claim)) { host = claim; await saveSetting("claim_next", null); }
    else {
      host = q.find((id) => elig(id)) ?? q[0];
      const rest = q.filter((id) => id !== host);
      await saveSetting("queue", [...rest, host]);
    }
    const overrides: string[] = await setting("elig_override", []);
    if (overrides.includes(host)) await saveSetting("elig_override", overrides.filter((id) => id !== host));

    // Last week's winner wasn't kid-friendly? Then this week is kid-friendly only.
    let kidOnly = false;
    if (prev?.winner_tmdb_id && prev.status === "done") {
      const { data: c } = await db.from("mn_choice").select("kid_friendly").eq("night_id", prev.id).eq("tmdb_id", prev.winner_tmdb_id).maybeSingle();
      kidOnly = c?.kid_friendly === false;
    }
    const tue = nyTime(addDays(ws, -3), "20:00");
    const postBy = later(tue, sooner(new Date(Date.now() + 24 * 3600e3), nyTime(ws, "12:00")));
    const { data, error } = await db.from("mn_night").insert({
      kind: "family", host_id: host, created_by: host, weekend_start: ws, post_by: iso(postBy), status: "open", kid_only: kidOnly,
    }).select("*").single();
    if (!error && data) {
      const names = await nameMap();
      await push.send(await everyone(), {
        title: `${names.get(host)}'s weekend is next`,
        body: kidOnly ? "Kid-friendly week. Mark which nights work for you." : "Mark which nights work for you.",
        url: APP, tag: `open-${data.id}`,
      });
    }
    if (error) {
      if (error.code === "23505") {
        const { data: again } = await db.from("mn_night").select("*").eq("kind", "family").eq("weekend_start", ws).neq("status", "cancelled").single();
        return again;
      }
      fail(500, error.message);
    }
    return data;
  }

  function closeTime(startsAt: Date) {
    const noon = nyTime(nyDate(startsAt), "12:00");
    return noon < startsAt ? noon : new Date(startsAt.getTime() - 3600e3);
  }

  async function bestStart(n: any) {
    const { data: av } = await db.from("mn_availability").select("days").eq("night_id", n.id);
    const counts = DAYS.map((k) => (av ?? []).filter((a: any) => (a.days ?? []).includes(k)).length);
    let best = 1; // Saturday wins ties
    for (const i of [0, 2]) if (counts[i] > counts[best]) best = i;
    const t = await setting("default_time", "19:00");
    return nyTime(addDays(n.weekend_start, best), t);
  }

  async function setWinner(n: any, tmdbId: number) {
    await db.from("mn_night").update({ winner_tmdb_id: tmdbId, tie_ids: null, status: "closed" }).eq("id", n.id);
    const wm = (await getMovies([tmdbId])).get(tmdbId);
    if (n.starts_at) await push.once(`won:${n.id}`, await everyone(), { title: "Movie night is set", body: `${wm?.title ?? "The movie's picked"}, ${whenShort(n.starts_at)}.`, url: APP });
    const { data: c } = await db.from("mn_choice").select("kid_friendly").eq("night_id", n.id).eq("tmdb_id", tmdbId).maybeSingle();
    const { data: kids } = await db.from("mn_person").select("id").eq("is_kid", true).eq("approved", true);
    for (const k of kids ?? []) {
      if (c?.kid_friendly === false) await db.from("mn_attendance").upsert({ night_id: n.id, person_id: k.id, status: "excused" });
      else await db.from("mn_attendance").delete().eq("night_id", n.id).eq("person_id", k.id).eq("status", "excused");
    }
  }

  async function prefillAttendance(n: any) {
    const ppl = await people();
    const key = dayKey(n.weekend_start, n.starts_at);
    const { data: av } = await db.from("mn_availability").select("person_id, days").eq("night_id", n.id);
    const { data: abs } = await db.from("mn_absence_request").select("person_id, status").eq("night_id", n.id).eq("status", "approved");
    const { data: att } = await db.from("mn_attendance").select("person_id, status").eq("night_id", n.id);
    return ppl.map((p: any) => {
      const set = (att ?? []).find((a: any) => a.person_id === p.id);
      let status = "absent";
      if (set) status = set.status;
      else if ((abs ?? []).some((a: any) => a.person_id === p.id)) status = "excused";
      else if (p.id === n.host_id || (av ?? []).some((a: any) => a.person_id === p.id && key && (a.days ?? []).includes(key))) status = "present";
      return { id: p.id, name: p.name, status, host: p.id === n.host_id, said_free: (av ?? []).some((a: any) => a.person_id === p.id && key && (a.days ?? []).includes(key)) };
    });
  }

  async function finish(n: any, rows: { id: string; status: string }[]) {
    await db.from("mn_attendance").upsert(rows.map((r) => ({ night_id: n.id, person_id: r.id, status: r.status })));
    await db.from("mn_night").update({ status: "done" }).eq("id", n.id);
  }

  async function autoPost(n: any) {
    const { data: list } = await db.from("mn_list").select("id").eq("owner_id", n.host_id).eq("is_family", true).maybeSingle();
    if (!list) return n;
    const { data: items } = await db.from("mn_list_item").select("tmdb_id").eq("list_id", list.id).order("added_at", { ascending: false });
    let ids = (items ?? []).map((i: any) => i.tmdb_id as number);
    const movies = await getMovies(ids);
    const km = await kidMap(ids);
    const kidOf = (id: number) => { const m = movies.get(id); return m ? card(m, km).kid_friendly === true : false; };
    if (n.kid_only) ids = ids.filter(kidOf);
    ids = ids.slice(0, 5);
    if (ids.length < 2) return n;
    const startsAt = n.starts_at ? new Date(n.starts_at) : await bestStart(n);
    await db.from("mn_choice").insert(ids.map((id) => ({ night_id: n.id, tmdb_id: id, why: null, kid_friendly: kidOf(id), posted_by: n.host_id })));
    const patch = { status: "voting", auto_posted: true, starts_at: iso(startsAt), vote_closes_at: iso(closeTime(startsAt)) };
    await db.from("mn_night").update(patch).eq("id", n.id);
    const names = await nameMap();
    await push.send([n.host_id], { title: "We posted your 5", body: "The deadline passed, so we used your Family night list. You can swap picks until someone votes.", url: `${APP}#/host` });
    await push.send(await everyone(n.host_id), { title: `${names.get(n.host_id)}'s 5 are up`, body: `Movie night ${whenShort(patch.starts_at)}. Vote by ${whenShort(patch.vote_closes_at)}.`, url: `${APP}#/vote` });
    return { ...n, ...patch };
  }

  async function closeVoting(n: any) {
    const { data: votes } = await db.from("mn_vote").select("tmdb_id").eq("night_id", n.id);
    const { data: ch } = await db.from("mn_choice").select("tmdb_id").eq("night_id", n.id);
    const counts = new Map<number, number>();
    for (const v of votes ?? []) counts.set(v.tmdb_id, (counts.get(v.tmdb_id) ?? 0) + 1);
    const top = Math.max(0, ...counts.values());
    const leaders = top === 0 ? (ch ?? []).map((c: any) => c.tmdb_id) : [...counts.entries()].filter(([, c]) => c === top).map(([id]) => id);
    if (leaders.length === 1) await setWinner(n, leaders[0]);
    else {
      await db.from("mn_night").update({ status: "closed", tie_ids: leaders }).eq("id", n.id);
      if (n.host_id) await push.once(`tie:${n.id}`, [n.host_id], { title: top ? "It's a tie" : "Nobody voted", body: "You get to pick the movie.", url: APP });
    }
  }

  // Moves the week along: auto-post after the deadline, close the vote, save attendance the next morning.
  async function current(): Promise<any> {
    for (let guard = 0; guard < 4; guard++) {
      const { data: rows } = await db.from("mn_night").select("*").eq("kind", "family").in("status", ["open", "voting", "closed"]).order("weekend_start", { ascending: false }).limit(1);
      let n = rows?.[0];
      if (!n) {
        const { data: prev } = await db.from("mn_night").select("*").eq("kind", "family").in("status", ["done", "skipped"]).order("weekend_start", { ascending: false }).limit(1);
        n = await createNight(prev?.[0] ?? null);
      }
      const now = new Date();
      await db.from("mn_move").update({ status: "failed" }).eq("night_id", n.id).eq("status", "open").lt("deadline", iso(now));
      if (!["open", "voting"].includes(n.status)) await db.from("mn_move").update({ status: "failed" }).eq("night_id", n.id).eq("status", "open");
      if (n.status === "open" && n.host_id && n.post_by && now > new Date(n.post_by)) {
        const { count } = await db.from("mn_choice").select("tmdb_id", { count: "exact", head: true }).eq("night_id", n.id);
        if (!count) n = await autoPost(n);
      }
      if (n.status === "voting" && n.vote_closes_at && now >= new Date(n.vote_closes_at)) { await closeVoting(n); continue; }
      if (n.status === "closed" && n.winner_tmdb_id && n.starts_at) {
        const morning = nyTime(addDays(nyDate(new Date(n.starts_at)), 1), "09:00");
        if (now >= morning) { await finish(n, await prefillAttendance(n)); continue; }
      }
      return n;
    }
    fail(500, "The weekend got stuck. Ask Dad to check Admin.");
  }

  async function weekendState(me: Me) {
    const n = await current();
    const names = await nameMap();
    const ppl = await people();
    const total = ppl.length;
    const { data: av } = await db.from("mn_availability").select("person_id, days").eq("night_id", n.id);
    const days = DAYS.map((k, i) => ({
      key: k, date: addDays(n.weekend_start, i),
      free: (av ?? []).filter((a: any) => (a.days ?? []).includes(k)).map((a: any) => names.get(a.person_id)).filter(Boolean),
    }));
    const mine = (av ?? []).find((a: any) => a.person_id === me.id);

    const { data: ch } = await db.from("mn_choice").select("tmdb_id, why, kid_friendly").eq("night_id", n.id);
    const choiceIds = (ch ?? []).map((c: any) => c.tmdb_id as number);
    const { data: votes } = await db.from("mn_vote").select("person_id, tmdb_id").eq("night_id", n.id);
    const movies = await getMovies(choiceIds);
    const km = await kidMap(choiceIds);
    const sn = await seenNames(choiceIds);
    const choices = (ch ?? []).map((c: any) => {
      const m = movies.get(c.tmdb_id);
      if (!m) return null;
      const vs = (votes ?? []).filter((v: any) => v.tmdb_id === c.tmdb_id);
      return { ...card(m, km), kid_friendly: c.kid_friendly, why: c.why, votes: vs.length, voters: vs.map((v: any) => names.get(v.person_id)), seen_by: sn.get(c.tmdb_id) ?? [] };
    }).filter(Boolean).sort((a: any, b: any) => b.votes - a.votes);
    const voted = new Set((votes ?? []).map((v: any) => v.person_id));
    const myVote = (votes ?? []).find((v: any) => v.person_id === me.id)?.tmdb_id ?? null;

    const { data: mv } = await db.from("mn_move").select("*").eq("night_id", n.id).eq("status", "open").order("created_at", { ascending: false }).limit(1);
    let move: any = null;
    if (mv?.[0]) {
      const { data: mvv } = await db.from("mn_move_vote").select("person_id, yes").eq("move_id", mv[0].id);
      move = {
        id: mv[0].id, by: names.get(mv[0].proposed_by), mine: mv[0].proposed_by === me.id, starts_at: mv[0].starts_at, deadline: mv[0].deadline,
        yes: (mvv ?? []).filter((v: any) => v.yes).length, no: (mvv ?? []).filter((v: any) => !v.yes).length,
        my: (mvv ?? []).find((v: any) => v.person_id === me.id)?.yes ?? null, needed: Math.floor(total / 2) + 1,
      };
    }
    const { data: absence } = await db.from("mn_absence_request").select("status, reason").eq("night_id", n.id).eq("person_id", me.id).order("created_at", { ascending: false }).limit(1);
    const { data: myAtt } = await db.from("mn_attendance").select("status").eq("night_id", n.id).eq("person_id", me.id).maybeSingle();

    let coming: any[] = [];
    if (n.status === "closed") coming = await prefillAttendance(n);

    // Last finished weekend, for the "rate it" card.
    const { data: last } = await db.from("mn_night").select("id, host_id, winner_tmdb_id").eq("kind", "family").eq("status", "done").not("winner_tmdb_id", "is", null).order("weekend_start", { ascending: false }).limit(1);
    let lastCard: any = null;
    if (last?.[0]) {
      const lm = (await getMovies([last[0].winner_tmdb_id])).get(last[0].winner_tmdb_id);
      const { data: r } = await db.from("mn_rating").select("stars").eq("tmdb_id", last[0].winner_tmdb_id);
      const { data: myR } = await db.from("mn_rating").select("stars").eq("tmdb_id", last[0].winner_tmdb_id).eq("person_id", me.id).maybeSingle();
      if (lm) lastCard = { ...card(lm, await kidMap([lm.id])), host: names.get(last[0].host_id), my_stars: myR?.stars ?? null,
        score: r?.length ? +(r.reduce((a: number, b: any) => a + b.stars, 0) / r.length).toFixed(1) : null };
    }

    const q = await queue();
    const elig = await eligibility();
    let pending = 0;
    if (me.is_admin) {
      const { count } = await db.from("mn_absence_request").select("id", { count: "exact", head: true }).eq("status", "pending");
      pending = (count ?? 0) + (q[0] && !elig(q[0]) ? 1 : 0);
    }

    return {
      night: {
        id: n.id, weekend_start: n.weekend_start, status: n.status, starts_at: n.starts_at, post_by: n.post_by, vote_closes_at: n.vote_closes_at,
        host: n.host_id ? { id: n.host_id, name: names.get(n.host_id) } : null, passed_by: n.passed_by ? names.get(n.passed_by) : null,
        kid_only: n.kid_only, auto_posted: n.auto_posted, tie_ids: n.tie_ids, winner: n.winner_tmdb_id, day: dayKey(n.weekend_start, n.starts_at),
      },
      days, my_days: mine ? mine.days : null, answered: (av ?? []).length, total,
      choices, my_vote: myVote, not_voted: ppl.filter((p: any) => !voted.has(p.id)).map((p: any) => p.name),
      move, my_absence: absence?.[0] ?? null, my_attendance: myAtt?.status ?? null, coming,
      last: lastCard, next_host: names.get(q[0]) ?? null, admin_pending: pending,
    };
  }

  async function nightFor(id: string) {
    const { data } = await db.from("mn_night").select("*").eq("id", id).maybeSingle();
    if (!data) fail(404, "That movie night is gone.");
    return data;
  }
  function hostOrAdmin(me: Me, n: any) {
    if (n.host_id !== me.id && !me.is_admin) fail(403, "Only the host can do that.");
  }

  // ---------- admin unlock ----------
  async function adminGate(me: Me, req: Request) {
    if (!me.is_admin) fail(403, "Only Dad can do that.");
    const { data } = await db.from("mn_session").select("admin_until").eq("token", req.headers.get("x-session")).maybeSingle();
    if (!data?.admin_until || new Date(data.admin_until) < new Date()) fail(423, "Type your PIN to open Admin.");
    await db.from("mn_session").update({ admin_until: iso(new Date(Date.now() + 15 * 60e3)) }).eq("token", req.headers.get("x-session"));
  }

  async function projection() {
    const n = await current();
    const names = await nameMap();
    const q = await queue();
    const elig = await eligibility();
    const out = [{ weekend_start: n.weekend_start, id: n.host_id, name: n.host_id ? names.get(n.host_id) : "Up for grabs", now: true, status: n.status, can_host: true }];
    q.forEach((id, i) => out.push({ weekend_start: addDays(n.weekend_start, 7 * (i + 1)), id, name: names.get(id), now: false, status: "", can_host: elig(id) }));
    return out;
  }

  // Reminders for the 15-minute timer. Also moves the week along without anyone opening the app.
  async function tick() {
    const n = await current();
    const now = Date.now();
    const names = await nameMap();
    if (n.status === "open" && n.host_id && n.post_by) {
      const left = new Date(n.post_by).getTime() - now;
      if (left > 0 && left < 24 * 3600e3) await push.once(`due:${n.id}:${n.host_id}`, [n.host_id], { title: "Your 5 are due tomorrow", body: `Post your movie night picks by ${whenShort(n.post_by)}.`, url: `${APP}#/host` });
    }
    if (n.status === "voting" && n.vote_closes_at) {
      const left = new Date(n.vote_closes_at).getTime() - now;
      if (left > 0 && left < 3 * 3600e3) {
        const { data: v } = await db.from("mn_vote").select("person_id").eq("night_id", n.id);
        const not = (await everyone()).filter((id) => !(v ?? []).some((x: any) => x.person_id === id));
        await push.once(`vote-soon:${n.id}`, not, { title: "Voting closes soon", body: `Pick one of ${names.get(n.host_id)}'s 5 by ${whenShort(n.vote_closes_at)}.`, url: `${APP}#/vote` });
      }
    }
    // The morning after: ask whoever came to rate it.
    const { data: last } = await db.from("mn_night").select("id, winner_tmdb_id, starts_at").eq("kind", "family").eq("status", "done").order("starts_at", { ascending: false }).limit(1);
    const l = last?.[0];
    if (l?.winner_tmdb_id && l.starts_at && now - new Date(l.starts_at).getTime() < 3 * 864e5) {
      const tenAm = nyTime(addDays(nyDate(new Date(l.starts_at)), 1), "10:00").getTime();
      if (now >= tenAm) {
        const { data: att } = await db.from("mn_attendance").select("person_id").eq("night_id", l.id).eq("status", "present");
        const m = (await getMovies([l.winner_tmdb_id])).get(l.winner_tmdb_id);
        await push.once(`rate:${l.id}`, (att ?? []).map((a: any) => a.person_id), { title: `How was ${m?.title ?? "the movie"}?`, body: "Give it some stars while it's fresh.", url: `${APP}#/rate/${l.winner_tmdb_id}` });
      }
    }
  }

  // ---------- actions ----------
  const handle = async function handle(a: string, body: any, me: Me, req: Request): Promise<any> {
    switch (a) {
      case "weekend": return await weekendState(me);

      case "availability": {
        const n = await nightFor(body.night_id);
        const days = (Array.isArray(body.days) ? body.days : []).filter((d: string) => (DAYS as readonly string[]).includes(d));
        await db.from("mn_availability").upsert({ night_id: n.id, person_id: me.id, days });
        return { ok: true };
      }

      case "absence": {
        const n = await nightFor(body.night_id);
        const key = dayKey(n.weekend_start, n.starts_at);
        if (key) {
          const { data: cur } = await db.from("mn_availability").select("days").eq("night_id", n.id).eq("person_id", me.id).maybeSingle();
          await db.from("mn_availability").upsert({ night_id: n.id, person_id: me.id, days: (cur?.days ?? []).filter((d: string) => d !== key) });
        }
        if (body.ask_excuse) {
          await db.from("mn_absence_request").delete().eq("night_id", n.id).eq("person_id", me.id).eq("status", "pending");
          await db.from("mn_absence_request").insert({ night_id: n.id, person_id: me.id, reason: String(body.reason ?? "").trim() || null });
          const { data: admins } = await db.from("mn_person").select("id").eq("is_admin", true);
          await push.send((admins ?? []).map((x: any) => x.id), { title: `${me.name} can't make movie night`, body: String(body.reason ?? "").trim() || "Asked to be excused.", url: `${APP}#/admin` });
        }
        return { ok: true };
      }

      case "host_post": {
        const n = await nightFor(body.night_id);
        hostOrAdmin(me, n);
        if (!["open", "voting"].includes(n.status)) fail(400, "Voting already closed for this weekend.");
        if (n.status === "voting") {
          const { count } = await db.from("mn_vote").select("person_id", { count: "exact", head: true }).eq("night_id", n.id);
          if (count) fail(400, "Someone already voted, so the picks are locked.");
        }
        const picks: { id: number; why?: string; kid?: boolean }[] = body.picks ?? [];
        if (picks.length !== 5) fail(400, "Pick 5 movies.");
        if (n.kid_only && picks.some((p) => !p.kid)) fail(400, "This weekend all 5 need to be kid-friendly.");
        if (!(DAYS as readonly string[]).includes(body.day) || !/^\d{2}:\d{2}$/.test(body.time ?? "")) fail(400, "Pick a night and a start time.");
        const startsAt = nyTime(addDays(n.weekend_start, DAYS.indexOf(body.day)), body.time);
        await db.from("mn_choice").delete().eq("night_id", n.id);
        await db.from("mn_choice").insert(picks.map((p) => ({ night_id: n.id, tmdb_id: Number(p.id), why: (p.why ?? "").trim() || null, kid_friendly: !!p.kid, posted_by: me.id })));
        await db.from("mn_night").update({ status: "voting", starts_at: iso(startsAt), vote_closes_at: iso(closeTime(startsAt)), auto_posted: false }).eq("id", n.id);
        if (n.status === "open") {
          const names = await nameMap();
          await push.send(await everyone(me.id), { title: `${names.get(n.host_id)}'s 5 are up`, body: `Movie night ${whenShort(iso(startsAt))}. Vote by ${whenShort(iso(closeTime(startsAt)))}.`, url: `${APP}#/vote` });
        }
        return { ok: true };
      }

      case "host_pass": {
        const n = await nightFor(body.night_id);
        if (n.host_id !== me.id) fail(403, "Only the host can pass.");
        if (n.status !== "open") fail(400, "You already posted. Ask Dad if you need to back out.");
        await db.from("mn_night").update({ host_id: null, passed_by: me.id }).eq("id", n.id);
        await saveSetting("claim_next", me.id);
        return { ok: true };
      }

      case "host_claim": {
        const n = await nightFor(body.night_id);
        if (n.host_id) fail(400, "Someone already took this weekend.");
        await db.from("mn_night").update({ host_id: me.id }).eq("id", n.id);
        return { ok: true };
      }

      case "vote": {
        const n = await nightFor(body.night_id);
        if (n.status !== "voting" || new Date() >= new Date(n.vote_closes_at)) fail(400, "Voting is closed.");
        const { data: c } = await db.from("mn_choice").select("tmdb_id").eq("night_id", n.id).eq("tmdb_id", body.tmdb_id).maybeSingle();
        if (!c) fail(400, "That movie isn't one of the picks.");
        await db.from("mn_vote").upsert({ night_id: n.id, person_id: me.id, tmdb_id: body.tmdb_id, voted_at: iso(new Date()) });
        return { ok: true };
      }

      case "host_pick": {
        const n = await nightFor(body.night_id);
        hostOrAdmin(me, n);
        if (n.status !== "closed" || n.winner_tmdb_id) fail(400, "There's nothing to pick right now.");
        if (!(n.tie_ids ?? []).includes(Number(body.tmdb_id))) fail(400, "Pick one of the tied movies.");
        await setWinner(n, Number(body.tmdb_id));
        return { ok: true };
      }

      case "move_propose": {
        const n = await nightFor(body.night_id);
        if (!["open", "voting"].includes(n.status)) fail(400, "It's too late to move this one.");
        if (!(DAYS as readonly string[]).includes(body.day) || !/^\d{2}:\d{2}$/.test(body.time ?? "")) fail(400, "Pick a night and a time.");
        const { count } = await db.from("mn_move").select("id", { count: "exact", head: true }).eq("night_id", n.id).eq("status", "open");
        if (count) fail(400, "Someone already suggested a different night. Vote on that one first.");
        const startsAt = nyTime(addDays(n.weekend_start, DAYS.indexOf(body.day)), body.time);
        const wed = nyTime(addDays(n.weekend_start, -2), "20:00");
        let deadline = n.starts_at ? sooner(wed, new Date(n.starts_at)) : wed;
        if (deadline < new Date()) deadline = sooner(new Date(Date.now() + 24 * 3600e3), n.starts_at ? new Date(n.starts_at) : startsAt);
        const { data: mv } = await db.from("mn_move").insert({ night_id: n.id, proposed_by: me.id, starts_at: iso(startsAt), deadline: iso(deadline) }).select("id").single();
        await db.from("mn_move_vote").insert({ move_id: mv.id, person_id: me.id, yes: true });
        await push.send(await everyone(me.id), { title: "Move movie night?", body: `${me.name} wants to move it to ${whenShort(iso(startsAt))}. Yes or no?`, url: APP });
        return { ok: true };
      }

      case "move_vote": {
        const { data: mv } = await db.from("mn_move").select("*").eq("id", body.id).maybeSingle();
        if (!mv || mv.status !== "open") fail(400, "That vote is over.");
        if (mv.proposed_by === me.id && body.yes === false) {
          await db.from("mn_move").update({ status: "withdrawn" }).eq("id", mv.id);
          return { ok: true, withdrawn: true };
        }
        await db.from("mn_move_vote").upsert({ move_id: mv.id, person_id: me.id, yes: !!body.yes });
        const { data: vs } = await db.from("mn_move_vote").select("yes").eq("move_id", mv.id);
        const need = Math.floor((await people()).length / 2) + 1;
        if ((vs ?? []).filter((v: any) => v.yes).length >= need) {
          const startsAt = new Date(mv.starts_at);
          await db.from("mn_night").update({ starts_at: iso(startsAt), vote_closes_at: iso(closeTime(startsAt)) }).eq("id", mv.night_id);
          await db.from("mn_move").update({ status: "passed" }).eq("id", mv.id);
          await push.send(await everyone(), { title: "Movie night moved", body: `It's now ${whenShort(iso(startsAt))}.`, url: APP });
          return { ok: true, moved: true };
        }
        return { ok: true };
      }

      // ---------- admin ----------
      case "admin_unlock": {
        if (!me.is_admin) fail(403, "Only Dad can open Admin.");
        const { data: p } = await db.from("mn_person").select("pin_hash, failed_attempts, locked_until").eq("id", me.id).single();
        if (p?.locked_until && new Date(p.locked_until) > new Date()) fail(429, "Too many tries. Wait 5 minutes.");
        if (!p?.pin_hash || !(await checkPin(String(body.pin ?? ""), p.pin_hash))) {
          const tries = (p?.failed_attempts ?? 0) + 1;
          await db.from("mn_person").update({ failed_attempts: tries >= 5 ? 0 : tries, locked_until: tries >= 5 ? iso(new Date(Date.now() + 5 * 60e3)) : null }).eq("id", me.id);
          fail(403, tries >= 5 ? "Too many tries. Wait 5 minutes." : "That PIN didn't match.");
        }
        await db.from("mn_person").update({ failed_attempts: 0, locked_until: null }).eq("id", me.id);
        await db.from("mn_session").update({ admin_until: iso(new Date(Date.now() + 15 * 60e3)) }).eq("token", req.headers.get("x-session"));
        return { ok: true };
      }

      case "admin": {
        await adminGate(me, req);
        const names = await nameMap();
        const n = await current();
        const { data: reqs } = await db.from("mn_absence_request").select("id, night_id, person_id, reason, created_at, mn_night(weekend_start, starts_at)").eq("status", "pending").order("created_at");
        const proj = await projection();
        const blocked = proj.find((p) => !p.now && !p.can_host && p === proj[1]);
        const ppl = await people();
        const { data: pins } = await db.from("mn_person").select("id, pin_hash, is_kid").eq("approved", true);
        return {
          requests: (reqs ?? []).map((r: any) => ({ id: r.id, name: names.get(r.person_id), reason: r.reason, starts_at: r.mn_night?.starts_at, weekend_start: r.mn_night?.weekend_start })),
          blocked: blocked ? { id: blocked.id, name: blocked.name, weekend_start: blocked.weekend_start, trades_with: proj.slice(2).find((p) => p.can_host)?.name ?? null } : null,
          night: { id: n.id, status: n.status, starts_at: n.starts_at, weekend_start: n.weekend_start, host: n.host_id ? names.get(n.host_id) : null, winner: n.winner_tmdb_id },
          order: proj,
          people: ppl.map((p: any) => ({ id: p.id, name: p.name, is_kid: p.is_kid, has_pin: !!(pins ?? []).find((x: any) => x.id === p.id)?.pin_hash })),
        };
      }

      case "admin_absence": {
        await adminGate(me, req);
        const { data: r } = await db.from("mn_absence_request").select("*").eq("id", body.id).maybeSingle();
        if (!r) fail(404, "That request is gone.");
        await db.from("mn_absence_request").update({ status: body.approve ? "approved" : "denied" }).eq("id", r.id);
        if (body.approve) await db.from("mn_attendance").upsert({ night_id: r.night_id, person_id: r.person_id, status: "excused" });
        return { ok: true };
      }

      case "admin_let_host": {
        await adminGate(me, req);
        const o: string[] = await setting("elig_override", []);
        if (!o.includes(body.person_id)) await saveSetting("elig_override", [...o, body.person_id]);
        return { ok: true };
      }

      case "attendance": {
        await adminGate(me, req);
        const n = await nightFor(body.night_id);
        const m = n.winner_tmdb_id ? (await getMovies([n.winner_tmdb_id])).get(n.winner_tmdb_id) : null;
        return { night: { id: n.id, starts_at: n.starts_at, status: n.status, title: m?.title ?? null }, people: await prefillAttendance(n) };
      }

      case "attendance_save": {
        await adminGate(me, req);
        const n = await nightFor(body.night_id);
        if (!n.winner_tmdb_id) fail(400, "Pick the movie first.");
        const rows = (body.people ?? []).filter((r: any) => ["present", "absent", "excused"].includes(r.status));
        await finish(n, rows);
        return { ok: true };
      }

      case "admin_order": {
        await adminGate(me, req);
        const ids: string[] = body.queue ?? [];
        const valid = new Set((await people()).map((p: any) => p.id));
        if (!ids.length || ids.some((id) => !valid.has(id))) fail(400, "That order has someone we don't know.");
        await saveSetting("queue", ids);
        return { ok: true };
      }

      case "admin_set_host": {
        await adminGate(me, req);
        const n = await current();
        if (n.status !== "open") fail(400, "Picks are already up, so the host can't change now.");
        await db.from("mn_night").update({ host_id: body.person_id, passed_by: null }).eq("id", n.id);
        return { ok: true };
      }

      case "admin_skip": {
        await adminGate(me, req);
        const n = await current();
        if (n.status === "closed") fail(400, "The movie's already picked. Take attendance instead.");
        await db.from("mn_night").update({ status: "skipped" }).eq("id", n.id);
        // The skipped host keeps their turn: they host the next weekend.
        if (n.host_id) await saveSetting("claim_next", n.host_id);
        return { ok: true };
      }

      case "admin_pin_reset": {
        await adminGate(me, req);
        await db.from("mn_person").update({ pin_hash: null, failed_attempts: 0, locked_until: null }).eq("id", body.person_id);
        await db.from("mn_session").delete().eq("person_id", body.person_id);
        return { ok: true };
      }

      case "admin_add_person": {
        await adminGate(me, req);
        const name = String(body.name ?? "").trim();
        if (!name) fail(400, "Type their name.");
        const { data: max } = await db.from("mn_person").select("rotation_order").order("rotation_order", { ascending: false, nullsFirst: false }).limit(1);
        const { error } = await db.from("mn_person").insert({ name, is_kid: !!body.is_kid, rotation_order: (max?.[0]?.rotation_order ?? 0) + 1 });
        if (error) fail(400, error.code === "23505" ? "Someone already has that name." : error.message);
        return { ok: true };
      }
    }
    return undefined;
  };
  return Object.assign(handle, { tick });
}
