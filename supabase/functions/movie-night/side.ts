// Side nights: groups with a schedule, one-off nights, and theater trips.
// None of these touch the family rotation or attendance.
// deno-lint-ignore-file no-explicit-any
import { addDays, nyDate, nyTime, weekday } from "./weekend.ts";

type Me = { id: string; name: string; is_admin: boolean; is_kid: boolean };
const APP = "https://sheageeks-gc.github.io/Movie-night/";

function when(iso: string) {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric" }).format(d);
  const t = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" }).format(d).replace(":00", "").toLowerCase();
  return `${day}, ${t}`;
}

export function makeSide(ctx: any) {
  const { db, fail, getMovies, getMovie, kidMap, card, seenNames, nameMap, people, tmdb, cardsFromIds, push } = ctx;
  const iso = (d: Date) => d.toISOString();

  // ---------- who can see what ----------
  async function memberIds(n: any): Promise<string[]> {
    if (n.kind === "theater" || n.kind === "family") return (await people()).map((p: any) => p.id);
    if (n.kind === "group") {
      const { data } = await db.from("mn_group_member").select("person_id").eq("group_id", n.group_id);
      return (data ?? []).map((r: any) => r.person_id);
    }
    const { data } = await db.from("mn_night_invite").select("person_id").eq("night_id", n.id);
    return (data ?? []).map((r: any) => r.person_id);
  }
  async function nightFor(me: Me, id: string) {
    const { data: n } = await db.from("mn_night").select("*").eq("id", id).maybeSingle();
    if (!n || n.kind === "family") fail(404, "That night is gone.");
    const ids = await memberIds(n);
    if (!ids.includes(me.id) && !me.is_admin) fail(403, "You're not invited to that one.");
    return { n, ids };
  }

  // ---------- moving side nights along ----------
  async function settle(n: any) {
    const now = new Date();
    if (["open", "voting"].includes(n.status) && n.starts_at && now >= new Date(n.starts_at) && n.kind !== "theater") {
      const { data: ch } = await db.from("mn_choice").select("tmdb_id").eq("night_id", n.id);
      if (!ch?.length) { await db.from("mn_night").update({ status: "skipped" }).eq("id", n.id); return { ...n, status: "skipped" }; }
      const { data: votes } = await db.from("mn_vote").select("person_id, tmdb_id").eq("night_id", n.id);
      const counts = new Map<number, number>();
      for (const v of votes ?? []) counts.set(v.tmdb_id, (counts.get(v.tmdb_id) ?? 0) + 1);
      const top = Math.max(0, ...counts.values());
      const tied = ch.map((c: any) => c.tmdb_id).filter((id: number) => (counts.get(id) ?? 0) === top);
      // The picker breaks ties: their own vote wins if it's one of the tied movies.
      const pickerVote = (votes ?? []).find((v: any) => v.person_id === n.host_id)?.tmdb_id;
      const winner = tied.includes(pickerVote) ? pickerVote : tied[0];
      await db.from("mn_night").update({ status: "closed", winner_tmdb_id: winner }).eq("id", n.id);
      return { ...n, status: "closed", winner_tmdb_id: winner };
    }
    if (n.status === "closed" && n.starts_at && now.getTime() >= new Date(n.starts_at).getTime() + 24 * 3600e3) {
      await db.from("mn_night").update({ status: "done" }).eq("id", n.id);
      return { ...n, status: "done" };
    }
    return n;
  }

  // ---------- group schedule ----------
  function nextDate(g: any, after: string) {
    // `after` is a YYYY-MM-DD; returns the next meeting date strictly after it.
    if (g.cadence === "weekly" || g.cadence === "biweekly") {
      const step = g.cadence === "weekly" ? 7 : 14;
      return addDays(after, step);
    }
    // monthly: first <weekday> of the next month
    const [y, m] = after.split("-").map(Number);
    const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
    const first = `${ny}-${String(nm).padStart(2, "0")}-01`;
    return addDays(first, (g.weekday - weekday(first) + 7) % 7);
  }
  function firstDate(g: any) {
    const today = nyDate(new Date());
    const from = g.start_date && g.start_date > today ? g.start_date : today;
    if (g.cadence === "monthly") {
      const first = from.slice(0, 8) + "01";
      let d = addDays(first, (g.weekday - weekday(first) + 7) % 7);
      if (d < from) d = nextDate(g, d);
      return d;
    }
    return addDays(from, (g.weekday - weekday(from) + 7) % 7);
  }
  async function members(groupId: string) {
    const { data } = await db.from("mn_group_member").select("person_id, turn_order").eq("group_id", groupId).order("turn_order");
    return (data ?? []).map((r: any) => r.person_id as string);
  }
  async function nextPicker(g: any) {
    if (g.pick_mode !== "turns") return null;
    const ms = await members(g.id);
    const { data: last } = await db.from("mn_night").select("host_id").eq("group_id", g.id).not("host_id", "is", null).neq("status", "skipped").order("starts_at", { ascending: false }).limit(1);
    const i = last?.[0] ? ms.indexOf(last[0].host_id) : -1;
    return ms[(i + 1) % ms.length] ?? null;
  }
  // Keep the next 3 dates on the calendar.
  async function ensureSchedule(g: any) {
    if (!g.active || g.cadence === "none" || g.weekday == null || !g.time_of_day) return;
    const time = String(g.time_of_day).slice(0, 5);
    for (let guard = 0; guard < 4; guard++) {
      const { data: up } = await db.from("mn_night").select("starts_at").eq("group_id", g.id).in("status", ["open", "voting", "closed"]).gte("starts_at", iso(new Date())).order("starts_at");
      if ((up ?? []).length >= 3) return;
      const { data: last } = await db.from("mn_night").select("starts_at").eq("group_id", g.id).neq("status", "cancelled").order("starts_at", { ascending: false }).limit(1);
      let date = last?.[0] ? nextDate(g, nyDate(new Date(last[0].starts_at))) : firstDate(g);
      while (nyTime(date, time) < new Date()) date = nextDate(g, date);
      const starts = nyTime(date, time);
      await db.from("mn_night").insert({ kind: "group", group_id: g.id, host_id: await nextPicker(g), created_by: g.created_by, starts_at: iso(starts), vote_closes_at: iso(starts), status: "open" });
    }
  }

  // ---------- shaping data for the app ----------
  async function choiceCards(n: any, meId: string) {
    const { data: ch } = await db.from("mn_choice").select("tmdb_id, why, kid_friendly").eq("night_id", n.id);
    const ids = (ch ?? []).map((c: any) => c.tmdb_id);
    const { data: votes } = await db.from("mn_vote").select("person_id, tmdb_id").eq("night_id", n.id);
    const movies = await getMovies(ids);
    const km = await kidMap(ids);
    const sn = await seenNames(ids);
    const names = await nameMap();
    const choices = (ch ?? []).map((c: any) => {
      const m = movies.get(c.tmdb_id);
      if (!m) return null;
      const vs = (votes ?? []).filter((v: any) => v.tmdb_id === c.tmdb_id);
      return { ...card(m, km), kid_friendly: c.kid_friendly, why: c.why, votes: vs.length, voters: vs.map((v: any) => names.get(v.person_id)), seen_by: sn.get(c.tmdb_id) ?? [] };
    }).filter(Boolean);
    return { choices, votes: votes ?? [], my_vote: (votes ?? []).find((v: any) => v.person_id === meId)?.tmdb_id ?? null };
  }

  async function summary(n: any, me: Me, names: Map<string, string>, groups: Map<string, any>) {
    let title = n.kind === "theater" ? "Theater trip" : n.kind === "group" ? groups.get(n.group_id)?.name ?? "Group night" : "Movie night";
    let movie: any = null;
    if (n.winner_tmdb_id) { const m = (await getMovies([n.winner_tmdb_id])).get(n.winner_tmdb_id); movie = m?.title ?? null; }
    let line = "";
    if (n.kind === "theater") {
      const { data: r } = await db.from("mn_rsvp").select("person_id, going").eq("night_id", n.id).eq("going", true);
      line = `${movie ?? ""} · ${(r ?? []).length} going${(r ?? []).some((x: any) => x.person_id === me.id) ? ", you're in" : ""}`;
    } else if (n.status === "open") {
      line = n.host_id ? (n.host_id === me.id ? "Your pick. Post your choices." : `${names.get(n.host_id)}'s pick, not posted yet`) : "Anyone can post the choices";
    } else if (n.status === "voting") {
      const { data: v } = await db.from("mn_vote").select("person_id").eq("night_id", n.id);
      line = (v ?? []).some((x: any) => x.person_id === me.id) ? "You voted" : "Vote on the choices";
    } else if (movie) line = `Watching ${movie}`;
    return { id: n.id, kind: n.kind, title, starts_at: n.starts_at, status: n.status, line, group_id: n.group_id };
  }

  async function myGroups(me: Me) {
    const { data: gm } = await db.from("mn_group_member").select("group_id").eq("person_id", me.id);
    const ids = (gm ?? []).map((r: any) => r.group_id);
    const { data: gs } = await db.from("mn_group").select("*").in("id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]).eq("active", true).order("created_at");
    return gs ?? [];
  }

  async function sideHome(me: Me) {
    const names = await nameMap();
    const gs = await myGroups(me);
    for (const g of gs) await ensureSchedule(g);
    const gmap = new Map<string, any>(gs.map((g: any) => [g.id as string, g]));
    const soon = iso(new Date(Date.now() + 21 * 864e5));
    const since = iso(new Date(Date.now() - 6 * 3600e3));
    const { data: rows } = await db.from("mn_night").select("*").neq("kind", "family").in("status", ["open", "voting", "closed"]).gte("starts_at", since).lte("starts_at", soon).order("starts_at");
    const { data: inv } = await db.from("mn_night_invite").select("night_id").eq("person_id", me.id);
    const invited = new Set((inv ?? []).map((r: any) => r.night_id));
    const out: any[] = [];
    const seenGroup = new Set<string>();
    for (let n of rows ?? []) {
      const mine = n.kind === "theater" || (n.kind === "group" && gmap.has(n.group_id)) || (n.kind === "oneoff" && invited.has(n.id));
      if (!mine) continue;
      n = await settle(n);
      if (!["open", "voting", "closed"].includes(n.status)) continue;
      if (n.kind === "group") { if (seenGroup.has(n.group_id)) continue; seenGroup.add(n.group_id); } // just the next one per group
      out.push(await summary(n, me, names, gmap));
    }
    return { coming: out.slice(0, 6), groups: gs.map((g: any) => ({ id: g.id, name: g.name })) };
  }

  async function nightDetail(me: Me, id: string) {
    let { n, ids } = await nightFor(me, id);
    n = await settle(n);
    const names = await nameMap();
    const { choices, votes, my_vote } = await choiceCards(n, me.id);
    let group: any = null;
    if (n.group_id) {
      const { data: g } = await db.from("mn_group").select("id, name, pick_mode").eq("id", n.group_id).single();
      group = g;
    }
    let winner: any = null;
    if (n.winner_tmdb_id) {
      const m = await getMovie(n.winner_tmdb_id);
      winner = { ...card(m, await kidMap([m.id])), trailer: m.trailer, overview: m.overview };
    }
    const { data: rs } = await db.from("mn_rsvp").select("person_id, going, note").eq("night_id", n.id).order("updated_at");
    const voted = new Set(votes.map((v: any) => v.person_id));
    const isMember = ids.includes(me.id);
    const canPost = ["open", "voting"].includes(n.status) && isMember && n.kind !== "theater" &&
      (n.host_id === me.id || (!n.host_id && group?.pick_mode === "anyone")) && !votes.length;
    return {
      id: n.id, kind: n.kind, status: n.status, starts_at: n.starts_at, theater: n.theater, note: n.note,
      host: n.host_id ? { id: n.host_id, name: names.get(n.host_id) } : null, created_by: names.get(n.created_by),
      group, people: ids.map((i) => ({ id: i, name: names.get(i) })).filter((p) => p.name),
      choices, my_vote, not_voted: n.kind === "theater" ? [] : ids.filter((i) => !voted.has(i)).map((i) => names.get(i)).filter(Boolean),
      winner, rsvps: (rs ?? []).map((r: any) => ({ name: names.get(r.person_id), going: r.going, note: r.note, mine: r.person_id === me.id })),
      my_rsvp: (rs ?? []).find((r: any) => r.person_id === me.id) ?? null,
      can_post: canPost, can_cancel: n.created_by === me.id || me.is_admin, can_skip: n.kind === "group" && isMember && ["open", "voting"].includes(n.status),
    };
  }

  async function groupDetail(me: Me, id: string) {
    const { data: g } = await db.from("mn_group").select("*").eq("id", id).maybeSingle();
    if (!g) fail(404, "That group is gone.");
    const ms = await members(id);
    if (!ms.includes(me.id) && !me.is_admin) fail(403, "You're not in that group.");
    await ensureSchedule(g);
    const names = await nameMap();
    const { data: up } = await db.from("mn_night").select("*").eq("group_id", id).in("status", ["open", "voting", "closed"]).order("starts_at").limit(6);
    const upcoming: any[] = [];
    for (const n of up ?? []) { const s = await settle(n); if (["open", "voting", "closed"].includes(s.status)) upcoming.push(s); }
    const { data: last } = await db.from("mn_night").select("id, starts_at, winner_tmdb_id").eq("group_id", id).eq("status", "done").not("winner_tmdb_id", "is", null).order("starts_at", { ascending: false }).limit(1);
    let lastOut: any = null;
    if (last?.[0]) {
      const m = (await getMovies([last[0].winner_tmdb_id])).get(last[0].winner_tmdb_id);
      const { data: r } = await db.from("mn_rating").select("person_id, stars").eq("tmdb_id", last[0].winner_tmdb_id).in("person_id", ms);
      lastOut = { id: last[0].winner_tmdb_id, title: m?.title, starts_at: last[0].starts_at, ratings: (r ?? []).map((x: any) => ({ name: names.get(x.person_id), stars: x.stars, mine: x.person_id === me.id })) };
    }
    const next = upcoming[0];
    let nextOut: any = null;
    if (next) {
      const { choices, votes } = await choiceCards(next, me.id);
      nextOut = { id: next.id, starts_at: next.starts_at, status: next.status, host: next.host_id ? { id: next.host_id, name: names.get(next.host_id) } : null,
        count: choices.length, not_voted: ms.filter((i) => !votes.some((v: any) => v.person_id === i)).map((i) => names.get(i)) };
    }
    return {
      id: g.id, name: g.name, cadence: g.cadence, weekday: g.weekday, time: g.time_of_day ? String(g.time_of_day).slice(0, 5) : null, pick_mode: g.pick_mode,
      created_by: names.get(g.created_by), can_edit: g.created_by === me.id || me.is_admin,
      members: ms.map((i) => ({ id: i, name: names.get(i) })),
      next: nextOut, upcoming: upcoming.slice(1).map((n) => ({ id: n.id, starts_at: n.starts_at, host: n.host_id ? names.get(n.host_id) : null, mine: n.host_id === me.id })),
      last: lastOut,
    };
  }

  async function postChoices(me: Me, n: any, picks: any[], lo: number, hi: number) {
    if (picks.length < lo || picks.length > hi) fail(400, `Pick ${lo === hi ? lo : `${lo} to ${hi}`} movies.`);
    const ids = picks.map((p) => Number(p.id));
    const movies = await getMovies(ids);
    const km = await kidMap(ids);
    await db.from("mn_choice").delete().eq("night_id", n.id);
    await db.from("mn_choice").insert(picks.map((p) => {
      const m = movies.get(Number(p.id));
      return { night_id: n.id, tmdb_id: Number(p.id), why: String(p.why ?? "").trim() || null, kid_friendly: p.kid ?? (m ? card(m, km).kid_friendly === true : false), posted_by: me.id };
    }));
  }

  function parseWhen(date: string, time: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? "") || !/^\d{2}:\d{2}$/.test(time ?? "")) fail(400, "Pick a day and a time.");
    const t = nyTime(date, time);
    if (t < new Date()) fail(400, "That time already passed.");
    return t;
  }

  // ---------- reminders the 15-minute timer sends ----------
  async function tick() {
    const now = Date.now();
    const { data: rows } = await db.from("mn_night").select("*").neq("kind", "family").in("status", ["open", "voting", "closed"]).lte("starts_at", iso(new Date(now + 3 * 3600e3)));
    for (let n of rows ?? []) {
      const before = n.status;
      n = await settle(n);
      const ids = await memberIds(n);
      if (n.kind === "theater" && n.status === "closed" && new Date(n.starts_at).getTime() > now) {
        const { data: r } = await db.from("mn_rsvp").select("person_id").eq("night_id", n.id).eq("going", true);
        const m = n.winner_tmdb_id ? (await getMovies([n.winner_tmdb_id])).get(n.winner_tmdb_id) : null;
        await push.once(`trip-soon:${n.id}`, (r ?? []).map((x: any) => x.person_id), { title: "Theater trip soon", body: `${m?.title ?? "The movie"} at ${n.theater ?? "the theater"}, ${when(n.starts_at)}.`, url: `${APP}#/night/${n.id}` });
      } else if (n.status === "voting" && new Date(n.starts_at).getTime() > now) {
        const { data: v } = await db.from("mn_vote").select("person_id").eq("night_id", n.id);
        const not = ids.filter((i) => !(v ?? []).some((x: any) => x.person_id === i));
        await push.once(`side-vote:${n.id}`, not, { title: "Vote soon", body: `Movie night is ${when(n.starts_at)}. You haven't voted yet.`, url: `${APP}#/night/${n.id}` });
      } else if (before !== "closed" && n.status === "closed" && n.winner_tmdb_id) {
        const m = (await getMovies([n.winner_tmdb_id])).get(n.winner_tmdb_id);
        await push.once(`side-won:${n.id}`, ids, { title: "Tonight's movie", body: `${m?.title ?? "It's picked"}. ${when(n.starts_at)}.`, url: `${APP}#/night/${n.id}` });
      }
    }
    // Pickers whose group night is in a day and haven't posted.
    const { data: due } = await db.from("mn_night").select("*").eq("kind", "group").eq("status", "open").not("host_id", "is", null).lte("starts_at", iso(new Date(now + 26 * 3600e3))).gte("starts_at", iso(new Date(now)));
    for (const n of due ?? []) {
      await push.once(`pick-due:${n.id}`, [n.host_id], { title: "Your pick", body: `It's your turn to post choices for ${when(n.starts_at)}.`, url: `${APP}#/night/${n.id}` });
    }
  }

  // ---------- actions ----------
  const handle = async function (a: string, body: any, me: Me): Promise<any> {
    switch (a) {
      case "side_home": return await sideHome(me);
      case "night": return await nightDetail(me, body.id);
      case "group": return await groupDetail(me, body.id);
      case "groups": return { groups: (await myGroups(me)).map((g: any) => ({ id: g.id, name: g.name })) };

      case "now_playing": {
        const q = String(body.q ?? "").trim();
        const r = q ? await tmdb("/search/movie", { query: q, region: "US", primary_release_year: new Date().getFullYear() })
          : await tmdb("/movie/now_playing", { region: "US" });
        let ids = (r.results ?? []).map((m: any) => m.id as number);
        if (q && !ids.length) ids = ((await tmdb("/search/movie", { query: q, region: "US" })).results ?? []).map((m: any) => m.id as number);
        return { results: await cardsFromIds(me, ids.slice(0, 12), {}, 12) };
      }

      case "plan_oneoff": {
        const starts = parseWhen(body.date, body.time);
        const ppl = new Set((await people()).map((p: any) => p.id));
        const invitees = [...new Set([me.id, ...(body.invitees ?? [])])].filter((i) => ppl.has(i));
        if (invitees.length < 2) fail(400, "Invite at least one person.");
        const { data: n, error } = await db.from("mn_night").insert({ kind: "oneoff", host_id: me.id, created_by: me.id, starts_at: iso(starts), vote_closes_at: iso(starts), status: "voting", note: String(body.note ?? "").trim() || null }).select("*").single();
        if (error) fail(500, error.message);
        await db.from("mn_night_invite").insert(invitees.map((p) => ({ night_id: n.id, person_id: p })));
        await postChoices(me, n, body.picks ?? [], 2, 5);
        await push.send(invitees.filter((i) => i !== me.id), { title: `${me.name} planned a movie night`, body: `${when(n.starts_at)}. Vote on the choices.`, url: `${APP}#/night/${n.id}` });
        return { id: n.id };
      }

      case "plan_trip": {
        const starts = parseWhen(body.date, body.time);
        if (!body.tmdb_id) fail(400, "Pick the movie.");
        const theater = String(body.theater ?? "").trim();
        if (!theater) fail(400, "Which theater?");
        const m = await getMovie(Number(body.tmdb_id));
        const { data: n, error } = await db.from("mn_night").insert({ kind: "theater", host_id: me.id, created_by: me.id, starts_at: iso(starts), vote_closes_at: iso(starts), status: "closed", winner_tmdb_id: m.id, theater, note: String(body.note ?? "").trim() || null }).select("*").single();
        if (error) fail(500, error.message);
        await db.from("mn_rsvp").upsert({ night_id: n.id, person_id: me.id, going: true, updated_at: iso(new Date()) });
        const everyone = (await people()).map((p: any) => p.id).filter((i: string) => i !== me.id);
        await push.send(everyone, { title: `Theater trip: ${m.title}`, body: `${me.name} is going ${when(n.starts_at)} at ${theater}. Want in?`, url: `${APP}#/night/${n.id}` });
        return { id: n.id };
      }

      case "rsvp": {
        const { n } = await nightFor(me, body.night_id);
        if (n.kind !== "theater") fail(400, "That night doesn't take RSVPs.");
        await db.from("mn_rsvp").upsert({ night_id: n.id, person_id: me.id, going: !!body.going, note: String(body.note ?? "").trim() || null, updated_at: iso(new Date()) });
        return { ok: true };
      }

      case "side_vote": {
        let { n } = await nightFor(me, body.night_id);
        n = await settle(n);
        if (n.status !== "voting") fail(400, "Voting is closed.");
        const { data: c } = await db.from("mn_choice").select("tmdb_id").eq("night_id", n.id).eq("tmdb_id", body.tmdb_id).maybeSingle();
        if (!c) fail(400, "That movie isn't one of the choices.");
        await db.from("mn_vote").upsert({ night_id: n.id, person_id: me.id, tmdb_id: body.tmdb_id, voted_at: iso(new Date()) });
        return { ok: true };
      }

      case "side_post": {
        const { n, ids } = await nightFor(me, body.night_id);
        const { data: g } = n.group_id ? await db.from("mn_group").select("pick_mode, name").eq("id", n.group_id).single() : { data: null };
        if (!["open", "voting"].includes(n.status)) fail(400, "This night is over.");
        if (n.host_id !== me.id && !(n.host_id == null && g?.pick_mode === "anyone") && !me.is_admin) fail(403, "It's not your pick.");
        const { count } = await db.from("mn_vote").select("person_id", { count: "exact", head: true }).eq("night_id", n.id);
        if (count) fail(400, "Someone already voted, so the choices are locked.");
        await postChoices(me, n, body.picks ?? [], 2, 5);
        await db.from("mn_night").update({ status: "voting", host_id: n.host_id ?? me.id }).eq("id", n.id);
        await push.send(ids.filter((i) => i !== me.id), { title: g?.name ?? "Movie night", body: `${me.name} posted the choices for ${when(n.starts_at)}. Vote!`, url: `${APP}#/night/${n.id}` });
        return { ok: true };
      }

      case "night_nudge": {
        const { n, ids } = await nightFor(me, body.night_id);
        const { data: v } = await db.from("mn_vote").select("person_id").eq("night_id", n.id);
        const not = ids.filter((i) => i !== me.id && !(v ?? []).some((x: any) => x.person_id === i));
        const sent = await push.send(not, { title: "Your vote's needed", body: `${me.name} is waiting on your vote for ${when(n.starts_at)}.`, url: `${APP}#/night/${n.id}` });
        return { sent };
      }

      case "night_skip": {
        const { n } = await nightFor(me, body.night_id);
        if (n.kind !== "group" || !["open", "voting"].includes(n.status)) fail(400, "That night can't be skipped.");
        await db.from("mn_night").update({ status: "skipped" }).eq("id", n.id);
        // The skipped picker keeps their turn: later unposted nights each shift back one picker.
        if (n.host_id) {
          const { data: later } = await db.from("mn_night").select("id, host_id").eq("group_id", n.group_id).eq("status", "open").gt("starts_at", n.starts_at).order("starts_at");
          let carry = n.host_id;
          for (const l of later ?? []) { await db.from("mn_night").update({ host_id: carry }).eq("id", l.id); carry = l.host_id; }
        }
        const { data: g } = await db.from("mn_group").select("*").eq("id", n.group_id).single();
        await ensureSchedule(g);
        return { ok: true };
      }

      case "night_cancel": {
        const { n, ids } = await nightFor(me, body.night_id);
        if (n.created_by !== me.id && !me.is_admin) fail(403, "Only the person who planned it can cancel it.");
        await db.from("mn_night").update({ status: "cancelled" }).eq("id", n.id);
        await push.send(ids.filter((i) => i !== me.id), { title: "Movie night cancelled", body: `${me.name} cancelled ${when(n.starts_at)}.` });
        return { ok: true };
      }

      case "group_create": {
        const name = String(body.name ?? "").trim();
        if (!name) fail(400, "Give the group a name.");
        if (!["weekly", "biweekly", "monthly", "none"].includes(body.cadence)) fail(400, "Pick how often.");
        if (body.cadence !== "none" && (!(body.weekday >= 0 && body.weekday <= 6) || !/^\d{2}:\d{2}$/.test(body.time ?? ""))) fail(400, "Pick a day and a time.");
        const ppl = new Set((await people()).map((p: any) => p.id));
        const ms = [...new Set([me.id, ...(body.members ?? [])])].filter((i) => ppl.has(i));
        if (ms.length < 2) fail(400, "Add at least one other person.");
        const { data: g, error } = await db.from("mn_group").insert({
          name, created_by: me.id, cadence: body.cadence, weekday: body.cadence === "none" ? null : body.weekday,
          time_of_day: body.cadence === "none" ? null : body.time, pick_mode: body.pick_mode === "anyone" ? "anyone" : "turns",
          start_date: /^\d{4}-\d{2}-\d{2}$/.test(body.start_date ?? "") ? body.start_date : null,
        }).select("*").single();
        if (error) fail(500, error.message);
        await db.from("mn_group_member").insert(ms.map((p, i) => ({ group_id: g.id, person_id: p, turn_order: i })));
        await ensureSchedule(g);
        await push.send(ms.filter((i) => i !== me.id), { title: `You're in ${name}`, body: `${me.name} started a movie group with you.`, url: `${APP}#/group/${g.id}` });
        return { id: g.id };
      }

      case "group_update": {
        const { data: g } = await db.from("mn_group").select("*").eq("id", body.id).maybeSingle();
        if (!g) fail(404, "That group is gone.");
        if (g.created_by !== me.id && !me.is_admin) fail(403, "Only the person who started the group can change it.");
        const patch: any = {};
        if (body.name !== undefined) patch.name = String(body.name).trim() || g.name;
        if (body.pick_mode) patch.pick_mode = body.pick_mode === "anyone" ? "anyone" : "turns";
        const scheduleChanged = body.cadence !== undefined || body.weekday !== undefined || body.time !== undefined;
        if (body.cadence) patch.cadence = body.cadence;
        if (body.weekday !== undefined) patch.weekday = body.weekday;
        if (body.time !== undefined) patch.time_of_day = body.time;
        await db.from("mn_group").update(patch).eq("id", g.id);
        if (Array.isArray(body.members)) {
          const ppl = new Set((await people()).map((p: any) => p.id));
          const ms = [...new Set([g.created_by, ...body.members])].filter((i) => ppl.has(i));
          await db.from("mn_group_member").delete().eq("group_id", g.id).not("person_id", "in", `(${ms.join(",")})`);
          const cur = await members(g.id);
          const add = ms.filter((i) => !cur.includes(i));
          if (add.length) await db.from("mn_group_member").insert(add.map((p, i) => ({ group_id: g.id, person_id: p, turn_order: cur.length + i })));
        }
        if (scheduleChanged) {
          // Unposted future nights follow the new schedule.
          await db.from("mn_night").update({ status: "cancelled" }).eq("group_id", g.id).eq("status", "open").gte("starts_at", iso(new Date()));
          const { data: g2 } = await db.from("mn_group").select("*").eq("id", g.id).single();
          await ensureSchedule(g2);
        }
        return { ok: true };
      }

      case "group_end": {
        const { data: g } = await db.from("mn_group").select("*").eq("id", body.id).maybeSingle();
        if (!g) fail(404, "That group is gone.");
        if (g.created_by !== me.id && !me.is_admin) fail(403, "Only the person who started it (or Dad) can end it.");
        await db.from("mn_group").update({ active: false }).eq("id", g.id);
        await db.from("mn_night").update({ status: "cancelled" }).eq("group_id", g.id).in("status", ["open", "voting"]);
        return { ok: true };
      }

      case "group_extra": {
        const { data: g } = await db.from("mn_group").select("*").eq("id", body.id).maybeSingle();
        if (!g) fail(404, "That group is gone.");
        if (!(await members(g.id)).includes(me.id)) fail(403, "You're not in that group.");
        const starts = parseWhen(body.date, body.time);
        const { data: n } = await db.from("mn_night").insert({ kind: "group", group_id: g.id, host_id: me.id, created_by: me.id, starts_at: iso(starts), vote_closes_at: iso(starts), status: "open" }).select("id").single();
        return { id: n.id };
      }

      case "push_key": return { key: (await push.vapid()).publicKey };
      case "push_subscribe": {
        const s = body.sub;
        if (!s?.endpoint || !s?.keys?.p256dh || !s?.keys?.auth) fail(400, "That phone didn't give us what we need for notifications.");
        await db.from("mn_push_sub").upsert({ endpoint: s.endpoint, person_id: me.id, sub: s });
        await push.send([me.id], { title: "Notifications are on", body: "You'll hear about picks, votes and movie nights here.", tag: "welcome" });
        return { ok: true };
      }
      case "push_unsubscribe": await db.from("mn_push_sub").delete().eq("endpoint", body.endpoint).eq("person_id", me.id); return { ok: true };
    }
    return undefined;
  };
  return { handle, tick, memberIds };
}
