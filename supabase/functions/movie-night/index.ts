// Shea Movie Night — the one server function the app talks to.
// Holds the TMDB key, checks PIN sessions, and reads/writes the mn_* tables.
import { createClient } from "npm:@supabase/supabase-js@2";
import { makeWeekend } from "./weekend.ts";
import { makeSide } from "./side.ts";
import { makePush } from "./push.ts";

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);
const TMDB = "https://api.themoviedb.org/3";
const TMDB_KEY = Deno.env.get("TMDB_TOKEN") ?? "";
const CACHE_DAYS = 7;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

class HttpError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}
const fail = (status: number, msg: string): never => { throw new HttpError(status, msg); };

// ---------- TMDB ----------
async function tmdb(path: string, params: Record<string, string | number | undefined> = {}) {
  if (!TMDB_KEY) fail(503, "The movie database key isn't set up yet.");
  const url = new URL(TMDB + path);
  url.searchParams.set("language", "en-US");
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  const headers: Record<string, string> = { accept: "application/json" };
  if (TMDB_KEY.startsWith("eyJ")) headers.authorization = `Bearer ${TMDB_KEY}`;
  else url.searchParams.set("api_key", TMDB_KEY);
  const res = await fetch(url, { headers });
  if (!res.ok) fail(502, `Movie database error ${res.status}`);
  return await res.json();
}

const FAMILY_SERVICES: [RegExp, string][] = [
  [/^netflix$/i, "Netflix"],
  [/^disney plus$/i, "Disney+"],
  [/^hulu$/i, "Hulu"],
  [/^amazon prime video$/i, "Prime Video"],
  [/^(max|hbo max)$/i, "HBO Max"],
];
const FANDANGO = /fandango|vudu/i;
const PROVIDER_IDS = "8|337|15|9|1899|384|7"; // Netflix, Disney+, Hulu, Prime, Max, HBO Max, Fandango at Home

function whereToWatch(prov: { stream: string[]; rent: string[] }) {
  for (const name of prov.stream) for (const [re, label] of FAMILY_SERVICES) if (re.test(name)) return { label, ours: true };
  if (prov.rent.some((n) => FANDANGO.test(n))) return { label: "Rent on Fandango", ours: true };
  if (prov.rent.length) return { label: `Rent on ${prov.rent[0]}`, ours: false };
  if (prov.stream.length) return { label: prov.stream[0], ours: false };
  return { label: "Not streaming right now", ours: false };
}

// deno-lint-ignore no-explicit-any
function normalize(m: any) {
  const us = (m.release_dates?.results ?? []).find((r: any) => r.iso_3166_1 === "US");
  const certs = (us?.release_dates ?? []).filter((d: any) => d.certification);
  const cert = (certs.find((d: any) => d.type === 3) ?? certs[0])?.certification ?? "";
  const pUS = m["watch/providers"]?.results?.US ?? {};
  const prov = {
    stream: (pUS.flatrate ?? []).map((p: any) => p.provider_name),
    rent: [...(pUS.rent ?? []), ...(pUS.buy ?? [])].map((p: any) => p.provider_name),
  };
  const vids = (m.videos?.results ?? []).filter((v: any) => v.site === "YouTube");
  const trailer = vids.find((v: any) => v.type === "Trailer" && v.official) ?? vids.find((v: any) => v.type === "Trailer") ?? vids[0];
  return {
    id: m.id,
    title: m.title,
    year: (m.release_date ?? "").slice(0, 4),
    release_date: m.release_date ?? "",
    overview: m.overview ?? "",
    poster: m.poster_path ?? null,
    runtime: m.runtime ?? null,
    genres: (m.genres ?? []).map((g: any) => ({ id: g.id, name: g.name })),
    cert,
    vote: m.vote_average ?? 0,
    popularity: m.popularity ?? 0,
    directors: (m.credits?.crew ?? []).filter((c: any) => c.job === "Director").map((c: any) => ({ id: c.id, name: c.name })),
    cast: (m.credits?.cast ?? []).slice(0, 8).map((c: any) => ({ id: c.id, name: c.name, character: c.character })),
    companies: (m.production_companies ?? []).map((c: any) => ({ id: c.id, name: c.name })),
    trailer: trailer ? trailer.key : null,
    providers: prov,
    where: whereToWatch(prov),
  };
}
type Movie = ReturnType<typeof normalize>;

async function getMovie(id: number): Promise<Movie & { recs: number[] }> {
  const { data } = await db.from("mn_movie").select("data, recs, fetched_at").eq("tmdb_id", id).maybeSingle();
  if (data && Date.now() - new Date(data.fetched_at).getTime() < CACHE_DAYS * 864e5) return { ...data.data, recs: data.recs };
  const m = await tmdb(`/movie/${id}`, { append_to_response: "credits,videos,release_dates,watch/providers,recommendations" });
  const norm = normalize(m);
  const recs = (m.recommendations?.results ?? []).slice(0, 20).map((r: any) => r.id as number);
  await db.from("mn_movie").upsert({ tmdb_id: id, data: norm, recs, fetched_at: new Date().toISOString() });
  return { ...norm, recs };
}

async function getMovies(ids: number[]) {
  const uniq = [...new Set(ids)];
  const out = new Map<number, Movie & { recs: number[] }>();
  const { data } = await db.from("mn_movie").select("tmdb_id, data, recs, fetched_at").in("tmdb_id", uniq.length ? uniq : [0]);
  const fresh = new Set<number>();
  for (const r of data ?? []) {
    if (Date.now() - new Date(r.fetched_at).getTime() < CACHE_DAYS * 864e5) { out.set(r.tmdb_id, { ...r.data, recs: r.recs }); fresh.add(r.tmdb_id); }
  }
  const missing = uniq.filter((i) => !fresh.has(i));
  for (let i = 0; i < missing.length; i += 6) {
    await Promise.all(missing.slice(i, i + 6).map(async (id) => {
      try { out.set(id, await getMovie(id)); } catch (_) { /* skip a movie TMDB can't return */ }
    }));
  }
  return out;
}

async function kidMap(ids: number[]) {
  const { data } = await db.from("mn_kid_override").select("tmdb_id, kid_friendly").in("tmdb_id", ids.length ? ids : [0]);
  return new Map((data ?? []).map((r) => [r.tmdb_id as number, r.kid_friendly as boolean]));
}
function kidDefault(cert: string) {
  if (["G", "PG", "PG-13"].includes(cert)) return true;
  if (cert) return false;
  return null;
}

// A compact card the app shows in lists and results.
function card(m: Movie, kid: Map<number, boolean>, extra: Record<string, unknown> = {}) {
  const k = kid.has(m.id) ? kid.get(m.id)! : kidDefault(m.cert);
  return {
    id: m.id, title: m.title, year: m.year, cert: m.cert || "Not rated", runtime: m.runtime,
    poster: m.poster, where: m.where.label, on_our_services: m.where.ours, kid_friendly: k, ...extra,
  };
}

// ---------- PINs and sessions ----------
const enc = new TextEncoder();
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
async function hashPin(pin: string, saltHex?: string) {
  const salt = saltHex ? new Uint8Array(saltHex.match(/../g)!.map((h) => parseInt(h, 16))) : crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey("raw", enc.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: 100_000, hash: "SHA-256" }, key, 256);
  return `${hex(salt.buffer)}:${hex(bits)}`;
}
async function checkPin(pin: string, stored: string) {
  const [salt] = stored.split(":");
  return (await hashPin(pin, salt)) === stored;
}

type Me = { id: string; name: string; is_admin: boolean; is_kid: boolean };
async function auth(req: Request): Promise<Me> {
  const token = req.headers.get("x-session");
  if (!token) fail(401, "Please sign in.");
  const { data } = await db.from("mn_session").select("person_id, mn_person(id, name, is_admin, is_kid, approved)").eq("token", token!).maybeSingle();
  // deno-lint-ignore no-explicit-any
  const p = (data as any)?.mn_person;
  if (!p || !p.approved) fail(401, "Please sign in.");
  await db.from("mn_session").update({ last_seen: new Date().toISOString() }).eq("token", token!);
  return { id: p.id, name: p.name, is_admin: p.is_admin, is_kid: p.is_kid };
}

async function people() {
  const { data } = await db.from("mn_person").select("id, name, is_admin, is_kid, approved, rotation_order").eq("approved", true).order("rotation_order", { nullsFirst: false });
  return data ?? [];
}
async function nameMap() {
  return new Map((await people()).map((p) => [p.id as string, p.name as string]));
}

async function ensureDefaultLists(me: Me) {
  const { data } = await db.from("mn_list").select("id").eq("owner_id", me.id).limit(1);
  if (data && data.length) return;
  await db.from("mn_list").insert([
    { owner_id: me.id, name: "Family night", is_family: true, watching_with: [] },
    { owner_id: me.id, name: "Just me", is_family: false, watching_with: [] },
  ]);
}

// ---------- lists ----------
async function canSeeList(me: Me, listId: string) {
  const { data } = await db.from("mn_list").select("*").eq("id", listId).maybeSingle();
  if (!data) fail(404, "That list is gone.");
  if (data!.owner_id !== me.id && !(data!.watching_with ?? []).includes(me.id)) fail(403, "That list isn't shared with you.");
  return data!;
}

async function myLists(me: Me) {
  const names = await nameMap();
  const { data: own } = await db.from("mn_list").select("*").eq("owner_id", me.id).order("created_at");
  const { data: shared } = await db.from("mn_list").select("*").contains("watching_with", [me.id]).order("created_at");
  const all = [...(own ?? []), ...(shared ?? [])];
  const ids = all.map((l) => l.id);
  const { data: items } = await db.from("mn_list_item").select("list_id").in("list_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]);
  const counts = new Map<string, number>();
  for (const i of items ?? []) counts.set(i.list_id, (counts.get(i.list_id) ?? 0) + 1);
  return all.map((l) => ({
    id: l.id, name: l.name, is_family: l.is_family, mine: l.owner_id === me.id,
    owner: names.get(l.owner_id) ?? "", watching_with: (l.watching_with ?? []).map((id: string) => ({ id, name: names.get(id) ?? "" })),
    lean_after: l.lean_after, lean_before: l.lean_before, lean_genres: l.lean_genres, count: counts.get(l.id) ?? 0,
  }));
}

async function seenBy(personIds: string[]) {
  const { data } = await db.from("mn_seen").select("tmdb_id").in("person_id", personIds);
  return new Set((data ?? []).map((r) => r.tmdb_id as number));
}

async function seenNames(ids: number[]) {
  const names = await nameMap();
  const { data } = await db.from("mn_seen").select("tmdb_id, person_id").in("tmdb_id", ids.length ? ids : [0]);
  const out = new Map<number, string[]>();
  for (const r of data ?? []) out.set(r.tmdb_id, [...(out.get(r.tmdb_id) ?? []), names.get(r.person_id) ?? ""].filter(Boolean));
  return out;
}

function leanMatches(m: Movie, l: { lean_after: number | null; lean_before: number | null; lean_genres: number[] }) {
  const y = parseInt(m.year || "0");
  if (l.lean_after && y && y < l.lean_after) return false;
  if (l.lean_before && y && y >= l.lean_before) return false;
  if (l.lean_genres?.length && !m.genres.some((g) => l.lean_genres.includes(g.id))) return false;
  return true;
}

async function listSuggest(me: Me, listId: string) {
  const l = await canSeeList(me, listId);
  const audience: string[] = [l.owner_id, ...(l.watching_with ?? [])];
  const names = await nameMap();
  const { data: ppl } = await db.from("mn_person").select("id, is_kid").in("id", audience);
  const kidInAudience = (ppl ?? []).some((p) => p.is_kid);
  const { data: items } = await db.from("mn_list_item").select("tmdb_id").eq("list_id", listId).order("added_at", { ascending: false });
  const onList = new Set((items ?? []).map((i) => i.tmdb_id as number));
  const { data: rated } = await db.from("mn_rating").select("person_id, tmdb_id, stars").in("person_id", audience).order("updated_at", { ascending: false });
  const seen = await seenBy(audience);
  for (const r of rated ?? []) seen.add(r.tmdb_id);

  const seeds: { id: number; why: (t: string) => string }[] = [];
  for (const i of (items ?? []).slice(0, 10)) seeds.push({ id: i.tmdb_id, why: (t) => `Like ${t} on this list` });
  for (const r of (rated ?? []).filter((r) => r.stars >= 4).slice(0, 10)) {
    const who = r.person_id === me.id ? "You" : names.get(r.person_id) ?? "Someone";
    seeds.push({ id: r.tmdb_id, why: (t) => `${who} gave ${t} ${r.stars} stars` });
  }

  const kid = new Map<number, boolean>();
  const scores = new Map<number, { score: number; why: string }>();
  if (seeds.length) {
    const seedMovies = await getMovies(seeds.map((s) => s.id));
    for (const s of seeds) {
      const sm = seedMovies.get(s.id);
      if (!sm) continue;
      sm.recs.forEach((rid, idx) => {
        if (onList.has(rid)) return;
        const cur = scores.get(rid);
        // Seen movies stay in (rewatches are fine); they just rank lower.
        const add = (1 + (20 - idx) / 20) * (seen.has(rid) ? 0.4 : 1);
        if (cur) cur.score += add; else scores.set(rid, { score: add, why: s.why(sm.title) });
      });
    }
  }
  let ranked = [...scores.entries()].sort((a, b) => b[1].score - a[1].score).slice(0, 30).map(([id, v]) => ({ id, why: v.why }));
  let fallback = false;
  if (ranked.length < 4) {
    fallback = true;
    const d = await tmdb("/discover/movie", {
      sort_by: "vote_average.desc", "vote_count.gte": 800, region: "US",
      "primary_release_date.gte": l.lean_after ? `${l.lean_after}-01-01` : undefined,
      "primary_release_date.lte": l.lean_before ? `${l.lean_before - 1}-12-31` : undefined,
      with_genres: l.lean_genres?.length ? l.lean_genres.join("|") : undefined,
      certification_country: kidInAudience ? "US" : undefined, "certification.lte": kidInAudience ? "PG-13" : undefined,
    });
    const why = l.lean_after || l.lean_before || l.lean_genres?.length ? "Fits what this list leans toward" : "A well-loved pick";
    const fresh = (d.results ?? []).filter((r: any) => !onList.has(r.id));
    fresh.sort((a: any, b: any) => Number(seen.has(a.id)) - Number(seen.has(b.id)));
    ranked = ranked.concat(fresh.slice(0, 20).map((r: any) => ({ id: r.id, why })));
  }
  const movies = await getMovies(ranked.map((r) => r.id));
  const sn = await seenNames(ranked.map((r) => r.id));
  const km = await kidMap(ranked.map((r) => r.id));
  km.forEach((v, k) => kid.set(k, v));
  const out: ReturnType<typeof card>[] = [];
  for (const r of ranked) {
    const m = movies.get(r.id);
    if (!m) continue;
    if (!fallback && !leanMatches(m, l)) continue;
    const c = card(m, kid, { reason: r.why, seen_by: sn.get(m.id) ?? [] });
    if (kidInAudience && c.kid_friendly !== true) continue;
    out.push(c);
    if (out.length >= 10) break;
  }
  return { suggestions: out, kid_only: kidInAudience };
}

// ---------- favorites ----------
async function favSuggest(me: Me, kidOnly: boolean) {
  const { data: follows } = await db.from("mn_follow").select("*").eq("person_id", me.id);
  if (!follows?.length) return [];
  const seen = await seenBy([me.id]);
  const { data: rated } = await db.from("mn_rating").select("tmdb_id").eq("person_id", me.id);
  for (const r of rated ?? []) seen.add(r.tmdb_id);
  const pool: { id: number; why: string; pop: number }[] = [];
  await Promise.all(follows.map(async (f) => {
    try {
      if (f.kind === "studio") {
        const d = await tmdb("/discover/movie", { with_companies: f.ref_id, sort_by: "popularity.desc", "vote_count.gte": 50 });
        for (const r of (d.results ?? []).slice(0, 10)) pool.push({ id: r.id, why: f.name, pop: r.popularity });
      } else {
        const c = await tmdb(`/person/${f.ref_id}/movie_credits`);
        const rows = f.kind === "director" ? (c.crew ?? []).filter((x: any) => x.job === "Director") : (c.cast ?? []);
        for (const r of rows.filter((x: any) => x.vote_count > 100).sort((a: any, b: any) => b.popularity - a.popularity).slice(0, 10)) {
          pool.push({ id: r.id, why: f.name, pop: r.popularity });
        }
      }
    } catch (_) { /* skip a follow TMDB can't return */ }
  }));
  const best = new Map<number, { why: string; pop: number }>();
  for (const p of pool) if (!best.has(p.id)) best.set(p.id, { why: p.why, pop: seen.has(p.id) ? p.pop * 0.3 : p.pop });
  const ids = [...best.entries()].sort((a, b) => b[1].pop - a[1].pop).slice(0, 24).map(([id]) => id);
  const movies = await getMovies(ids);
  const kid = await kidMap(ids);
  const sn = await seenNames(ids);
  const out: ReturnType<typeof card>[] = [];
  for (const id of ids) {
    const m = movies.get(id);
    if (!m) continue;
    const c = card(m, kid, { reason: `You like ${best.get(id)!.why}`, seen_by: sn.get(id) ?? [] });
    if (kidOnly && c.kid_friendly !== true) continue;
    out.push(c);
    if (out.length >= 12) break;
  }
  return out;
}

// ---------- discover / find ----------
const MOODS: Record<string, { genres: string; keyword?: string; kidCap?: boolean }> = {
  laugh: { genres: "35" },
  adventure: { genres: "12" },
  edge: { genres: "53|28" },
  feelgood: { genres: "10751|10749|10402" },
  spooky: { genres: "27|9648", kidCap: true },
  heads: { genres: "878|9648" },
};
const GENRES: Record<string, { genres?: string; keyword?: string }> = {
  space: { genres: "878", keyword: "space" },
  animated: { genres: "16" },
  fantasy: { genres: "14" },
  superhero: { keyword: "superhero" },
  mystery: { genres: "9648" },
  sports: { keyword: "sports" },
  musical: { keyword: "musical" },
  western: { genres: "37" },
  documentary: { genres: "99" },
};
async function keywordId(word: string) {
  const key = `kw_${word}`;
  const { data } = await db.from("mn_setting").select("value").eq("key", key).maybeSingle();
  if (data) return data.value as number;
  const r = await tmdb("/search/keyword", { query: word });
  const hit = (r.results ?? []).find((k: any) => k.name.toLowerCase() === word) ?? r.results?.[0];
  if (!hit) return null;
  await db.from("mn_setting").upsert({ key, value: hit.id });
  return hit.id as number;
}

async function reasonsFor(me: Me, movies: Movie[]) {
  const ids = movies.map((m) => m.id);
  const { data: follows } = await db.from("mn_follow").select("kind, ref_id, name").eq("person_id", me.id);
  const { data: ratings } = await db.from("mn_rating").select("tmdb_id, stars").in("tmdb_id", ids.length ? ids : [0]);
  const avg = new Map<number, number[]>();
  for (const r of ratings ?? []) avg.set(r.tmdb_id, [...(avg.get(r.tmdb_id) ?? []), r.stars]);
  const out = new Map<number, string>();
  for (const m of movies) {
    const f = (follows ?? []).find((f) =>
      (f.kind === "director" && m.directors.some((d) => d.id === f.ref_id)) ||
      (f.kind === "actor" && m.cast.some((c) => c.id === f.ref_id)) ||
      (f.kind === "studio" && m.companies.some((c) => c.id === f.ref_id)));
    if (f) { out.set(m.id, `You like ${f.name}`); continue; }
    const s = avg.get(m.id);
    if (s) out.set(m.id, `Family rated it ${(s.reduce((a, b) => a + b, 0) / s.length).toFixed(1)}`);
  }
  return out;
}

async function cardsFromIds(me: Me, ids: number[], opts: { kid?: boolean; unseen?: boolean; services?: boolean; short?: boolean } = {}, limit = 20) {
  const movies = await getMovies(ids);
  const kid = await kidMap(ids);
  const seen = opts.unseen ? await seenBy([me.id]) : new Set<number>();
  const list = ids.map((id) => movies.get(id)).filter(Boolean) as Movie[];
  const reasons = await reasonsFor(me, list);
  const seenMap = await seenNames(ids);
  const { data: mine } = await db.from("mn_list_item").select("tmdb_id, list_id, mn_list!inner(owner_id, watching_with)").in("tmdb_id", ids.length ? ids : [0]);
  const onMy = new Set<number>();
  // deno-lint-ignore no-explicit-any
  for (const r of (mine ?? []) as any[]) if (r.mn_list.owner_id === me.id || (r.mn_list.watching_with ?? []).includes(me.id)) onMy.add(r.tmdb_id);
  const out: ReturnType<typeof card>[] = [];
  for (const m of list) {
    if (opts.unseen && seen.has(m.id)) continue;
    if (opts.services && !m.where.ours) continue;
    if (opts.short && m.runtime && m.runtime > 120) continue;
    const c = card(m, kid, { reason: reasons.get(m.id) ?? null, on_list: onMy.has(m.id), seen_by: seenMap.get(m.id) ?? [] });
    if (opts.kid && c.kid_friendly !== true) continue;
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}

async function discover(me: Me, body: any) {
  const f = body.filters ?? {};
  const params: Record<string, string | number | undefined> = {
    sort_by: "popularity.desc", "vote_count.gte": 150, page: body.page ?? 1, region: "US",
  };
  let spec: { genres?: string; keyword?: string; kidCap?: boolean } | undefined;
  if (body.mood) spec = MOODS[body.mood];
  if (body.genre) spec = GENRES[body.genre];
  if (!spec) fail(400, "Pick a mood or a genre.");
  if (spec!.genres) params.with_genres = spec!.genres;
  if (spec!.keyword) { const k = await keywordId(spec!.keyword); if (k) params.with_keywords = k; }
  if (f.kid || spec!.kidCap) { params.certification_country = "US"; params["certification.lte"] = "PG-13"; }
  if (f.short) params["with_runtime.lte"] = 120;
  if (f.services) { params.with_watch_providers = PROVIDER_IDS; params.watch_region = "US"; params.with_watch_monetization_types = "flatrate|rent"; }
  const d = await tmdb("/discover/movie", params);
  const ids = (d.results ?? []).map((r: any) => r.id as number);
  return { results: await cardsFromIds(me, ids, f), page: d.page, total_pages: d.total_pages, total: d.total_results };
}

async function studio(me: Me, body: any) {
  const f = body.filters ?? {};
  const info = await tmdb(`/company/${body.id}`);
  const params: Record<string, string | number | undefined> = {
    with_companies: body.id, page: body.page ?? 1, region: "US",
    sort_by: body.sort === "release" ? "primary_release_date.asc" : "primary_release_date.desc",
    "primary_release_date.lte": new Date().toISOString().slice(0, 10), "vote_count.gte": 5,
  };
  if (f.kid) { params.certification_country = "US"; params["certification.lte"] = "PG-13"; }
  if (f.services) { params.with_watch_providers = PROVIDER_IDS; params.watch_region = "US"; params.with_watch_monetization_types = "flatrate|rent"; }
  const d = await tmdb("/discover/movie", params);
  const ids = (d.results ?? []).map((r: any) => r.id as number);
  const { data: fol } = await db.from("mn_follow").select("ref_id").eq("person_id", me.id).eq("kind", "studio").eq("ref_id", body.id).maybeSingle();
  return { id: info.id, name: info.name, following: !!fol, results: await cardsFromIds(me, ids, f), page: d.page, total_pages: d.total_pages, total: d.total_results };
}

// ---------- one movie ----------
async function movieDetail(me: Me, id: number) {
  const m = await getMovie(id);
  const kid = await kidMap([id]);
  const names = await nameMap();
  const { data: seen } = await db.from("mn_seen").select("person_id").eq("tmdb_id", id);
  const { data: ratings } = await db.from("mn_rating").select("person_id, stars, review, updated_at").eq("tmdb_id", id).order("updated_at", { ascending: false });
  const { data: follows } = await db.from("mn_follow").select("kind, ref_id").eq("person_id", me.id);
  const lists = (await myLists(me));
  const { data: onLists } = await db.from("mn_list_item").select("list_id").eq("tmdb_id", id).in("list_id", lists.map((l) => l.id).length ? lists.map((l) => l.id) : ["00000000-0000-0000-0000-000000000000"]);
  const onSet = new Set((onLists ?? []).map((r) => r.list_id));
  const fset = new Set((follows ?? []).map((f) => `${f.kind}:${f.ref_id}`));
  const stars = (ratings ?? []).map((r) => r.stars);
  return {
    ...card(m, kid),
    kid_override: kid.has(id),
    overview: m.overview, genres: m.genres.map((g) => g.name), trailer: m.trailer,
    directors: m.directors.map((d) => ({ ...d, following: fset.has(`director:${d.id}`) })),
    cast: m.cast.map((c) => ({ ...c, following: fset.has(`actor:${c.id}`) })),
    studios: m.companies.slice(0, 3).map((c) => ({ ...c, following: fset.has(`studio:${c.id}`) })),
    seen_by_me: (seen ?? []).some((s) => s.person_id === me.id),
    seen_by: (seen ?? []).filter((s) => s.person_id !== me.id).map((s) => names.get(s.person_id)).filter(Boolean),
    family_score: stars.length ? +(stars.reduce((a, b) => a + b, 0) / stars.length).toFixed(1) : null,
    my_rating: (ratings ?? []).find((r) => r.person_id === me.id) ?? null,
    reviews: (ratings ?? []).map((r) => ({ name: names.get(r.person_id), stars: r.stars, review: r.review, mine: r.person_id === me.id })),
    lists: lists.map((l) => ({ id: l.id, name: l.name, on: onSet.has(l.id) })),
  };
}

// ---------- reviews ----------
async function reviewsFeed(me: Me, sort: string) {
  const names = await nameMap();
  const { data: ratings } = await db.from("mn_rating").select("person_id, tmdb_id, stars, review, updated_at").order("updated_at", { ascending: false }).limit(400);
  const by = new Map<number, { stars: number[]; latest: string; quote: { text: string; name: string } | null; mine: number | null }>();
  for (const r of ratings ?? []) {
    const e = by.get(r.tmdb_id) ?? { stars: [] as number[], latest: r.updated_at, quote: null, mine: null };
    e.stars.push(r.stars);
    if (!e.quote && r.review) e.quote = { text: r.review, name: names.get(r.person_id) ?? "" };
    if (r.person_id === me.id) e.mine = r.stars;
    by.set(r.tmdb_id, e);
  }
  let ids = [...by.keys()];
  const avg = (id: number) => by.get(id)!.stars.reduce((a, b) => a + b, 0) / by.get(id)!.stars.length;
  if (sort === "top") ids.sort((a, b) => avg(b) - avg(a));
  ids = ids.slice(0, 30);
  const movies = await getMovies(ids);
  const kid = await kidMap(ids);
  return ids.map((id) => movies.get(id) && ({
    ...card(movies.get(id)!, kid), score: +avg(id).toFixed(1), count: by.get(id)!.stars.length,
    latest: by.get(id)!.latest, quote: by.get(id)!.quote, my_stars: by.get(id)!.mine,
  })).filter(Boolean);
}

async function tally() {
  const names = await nameMap();
  const { data } = await db.from("mn_night").select("host_id, kind, winner_tmdb_id, status").eq("kind", "family").eq("status", "done");
  const t = new Map<string, number>();
  for (const n of data ?? []) if (n.host_id && n.winner_tmdb_id) t.set(n.host_id, (t.get(n.host_id) ?? 0) + 1);
  return [...t.entries()].map(([id, count]) => ({ name: names.get(id), count })).sort((a, b) => b.count - a.count);
}

const push = makePush(db);
const weekend = makeWeekend({ db, fail, getMovies, kidMap, card, seenNames, nameMap, people, checkPin, hashPin, push });
const side = makeSide({ db, fail, getMovies, getMovie, kidMap, card, seenNames, nameMap, people, tmdb, cardsFromIds, push });

// The 15-minute timer (pg_cron) calls this with the shared secret.
async function tick(req: Request) {
  const { data } = await db.from("mn_setting").select("value").eq("key", "cron_secret").maybeSingle();
  if (!data?.value || req.headers.get("x-cron") !== data.value) fail(401, "Not allowed.");
  const out: Record<string, string> = {};
  try { await weekend.tick(); out.family = "ok"; } catch (e) { out.family = String(e); }
  try { await side.tick(); out.side = "ok"; } catch (e) { out.side = String(e); }
  return out;
}

// ---------- router ----------
async function handle(req: Request) {
  const body = await req.json().catch(() => ({}));
  const a = body.action as string;

  if (a === "tick") return await tick(req);
  if (a === "people") return { people: (await people()).map((p) => ({ id: p.id, name: p.name })) };

  if (a === "login") {
    const { data: p } = await db.from("mn_person").select("*").eq("id", body.person_id).eq("approved", true).maybeSingle();
    if (!p) fail(404, "We couldn't find that name.");
    if (!/^\d{4}$/.test(String(body.pin ?? ""))) fail(400, "PINs are 4 numbers.");
    if (!p!.pin_hash) {
      if (!body.confirm) return { needs_confirm: true };
      if (body.confirm !== body.pin) fail(400, "Those two PINs didn't match. Try again.");
      await db.from("mn_person").update({ pin_hash: await hashPin(body.pin) }).eq("id", p!.id);
    } else {
      if (p!.locked_until && new Date(p!.locked_until) > new Date()) fail(429, "Too many tries. Wait 5 minutes or ask Dad to reset your PIN.");
      if (!(await checkPin(body.pin, p!.pin_hash))) {
        const n = p!.failed_attempts + 1;
        await db.from("mn_person").update({ failed_attempts: n >= 5 ? 0 : n, locked_until: n >= 5 ? new Date(Date.now() + 5 * 60e3).toISOString() : null }).eq("id", p!.id);
        fail(401, n >= 5 ? "Too many tries. Wait 5 minutes or ask Dad to reset your PIN." : "That PIN didn't match.");
      }
      await db.from("mn_person").update({ failed_attempts: 0, locked_until: null }).eq("id", p!.id);
    }
    const token = hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
    await db.from("mn_session").insert({ token, person_id: p!.id });
    const me = { id: p!.id, name: p!.name, is_admin: p!.is_admin, is_kid: p!.is_kid };
    await ensureDefaultLists(me);
    return { token, me };
  }

  // Is this person signing in for the first time? (the app asks for the PIN twice)
  if (a === "has_pin") {
    const { data: p } = await db.from("mn_person").select("pin_hash").eq("id", body.person_id).maybeSingle();
    return { has_pin: !!p?.pin_hash };
  }

  const me = await auth(req);
  switch (a) {
    case "me": await ensureDefaultLists(me); return { me, people: (await people()).map((p) => ({ id: p.id, name: p.name, is_kid: p.is_kid })) };
    case "logout": await db.from("mn_session").delete().eq("token", req.headers.get("x-session")!); return { ok: true };

    case "home": {
      const lists = await myLists(me);
      const feed = (await reviewsFeed(me, "new")).slice(0, 3);
      const unrated = feed.filter((f: any) => f && f.my_stars == null);
      return { lists: lists.slice(0, 6), recent: feed, unrated_count: unrated.length };
    }

    case "search": {
      const q = String(body.q ?? "").trim();
      if (!q) return { results: [] };
      if (body.kind === "person") {
        const r = await tmdb("/search/person", { query: q });
        return { results: (r.results ?? []).slice(0, 10).map((p: any) => ({ id: p.id, name: p.name, dept: p.known_for_department, known_for: (p.known_for ?? []).map((k: any) => k.title).filter(Boolean).slice(0, 2) })) };
      }
      if (body.kind === "studio") {
        const r = await tmdb("/search/company", { query: q });
        return { results: (r.results ?? []).slice(0, 10).map((c: any) => ({ id: c.id, name: c.name, country: c.origin_country })) };
      }
      const r = await tmdb("/search/movie", { query: q, region: "US" });
      const ids = (r.results ?? []).slice(0, 12).map((m: any) => m.id as number);
      return { results: await cardsFromIds(me, ids, {}, 12) };
    }
    case "discover": return await discover(me, body);
    case "studio": return await studio(me, body);
    case "movie": return await movieDetail(me, Number(body.id));

    case "seen":
      if (body.on) await db.from("mn_seen").upsert({ person_id: me.id, tmdb_id: body.id });
      else await db.from("mn_seen").delete().eq("person_id", me.id).eq("tmdb_id", body.id);
      return { ok: true };

    case "seen_mark": {
      const ids: string[] = Array.isArray(body.person_ids) && body.person_ids.length ? body.person_ids : [me.id];
      const { data: ok } = await db.from("mn_person").select("id").in("id", ids).eq("approved", true);
      const rows = (ok ?? []).map((p) => ({ person_id: p.id, tmdb_id: Number(body.id) }));
      if (rows.length) await db.from("mn_seen").upsert(rows);
      return { ok: true, count: rows.length };
    }

    case "kid_set": {
      if (!me.is_admin) fail(403, "Only Dad can change that.");
      if (body.value === null) await db.from("mn_kid_override").delete().eq("tmdb_id", body.id);
      else await db.from("mn_kid_override").upsert({ tmdb_id: body.id, kid_friendly: !!body.value, set_by: me.id, set_at: new Date().toISOString() });
      // Dad's call also applies to any weekend picks that are still being voted on.
      if (body.value !== null) {
        const { data: live } = await db.from("mn_night").select("id").in("status", ["open", "voting"]);
        const ids = (live ?? []).map((n) => n.id);
        if (ids.length) await db.from("mn_choice").update({ kid_friendly: !!body.value }).eq("tmdb_id", body.id).in("night_id", ids);
      }
      return { ok: true };
    }

    case "lists": return { lists: await myLists(me) };
    case "list": {
      const l = await canSeeList(me, body.id);
      const { data: items } = await db.from("mn_list_item").select("tmdb_id, added_by, added_at").eq("list_id", body.id).order("added_at", { ascending: false });
      const ids = (items ?? []).map((i) => i.tmdb_id);
      const movies = await getMovies(ids);
      const kid = await kidMap(ids);
      const names = await nameMap();
      const seen = await seenBy([l.owner_id, ...(l.watching_with ?? [])]);
      const sn = await seenNames(ids);
      return {
        list: (await myLists(me)).find((x) => x.id === body.id),
        items: (items ?? []).map((i) => movies.get(i.tmdb_id) && card(movies.get(i.tmdb_id)!, kid, {
          added_by: names.get(i.added_by) ?? "", seen: seen.has(i.tmdb_id), seen_by: sn.get(i.tmdb_id) ?? [],
        })).filter(Boolean),
      };
    }
    case "list_create": {
      const name = String(body.name ?? "").trim();
      if (!name) fail(400, "Give the list a name.");
      const { data, error } = await db.from("mn_list").insert({
        owner_id: me.id, name, watching_with: (body.watching_with ?? []).filter((id: string) => id !== me.id),
        lean_after: body.lean_after || null, lean_before: body.lean_before || null, lean_genres: body.lean_genres ?? [],
      }).select("id").single();
      if (error) fail(500, error.message);
      return { id: data!.id };
    }
    case "list_update": {
      const l = await canSeeList(me, body.id);
      if (l.owner_id !== me.id) fail(403, "Only the person who made this list can change it.");
      const patch: Record<string, unknown> = {};
      if (body.name !== undefined && !l.is_family) patch.name = String(body.name).trim() || l.name;
      if (body.watching_with !== undefined && !l.is_family) patch.watching_with = body.watching_with.filter((id: string) => id !== me.id);
      for (const k of ["lean_after", "lean_before"]) if (body[k] !== undefined) patch[k] = body[k] || null;
      if (body.lean_genres !== undefined) patch.lean_genres = body.lean_genres;
      await db.from("mn_list").update(patch).eq("id", body.id);
      return { ok: true };
    }
    case "list_delete": {
      const l = await canSeeList(me, body.id);
      if (l.owner_id !== me.id || l.is_family) fail(403, "This list can't be deleted.");
      await db.from("mn_list").delete().eq("id", body.id);
      return { ok: true };
    }
    case "list_add": await canSeeList(me, body.list_id); await db.from("mn_list_item").upsert({ list_id: body.list_id, tmdb_id: body.tmdb_id, added_by: me.id }); return { ok: true };
    case "list_remove": await canSeeList(me, body.list_id); await db.from("mn_list_item").delete().eq("list_id", body.list_id).eq("tmdb_id", body.tmdb_id); return { ok: true };
    case "list_suggest": return await listSuggest(me, body.id);

    case "follows": {
      const { data } = await db.from("mn_follow").select("kind, ref_id, name").eq("person_id", me.id).order("created_at");
      return { follows: data ?? [] };
    }
    case "follow":
      if (!["director", "actor", "studio"].includes(body.kind)) fail(400, "Unknown follow type.");
      if (body.on === false) await db.from("mn_follow").delete().eq("person_id", me.id).eq("kind", body.kind).eq("ref_id", body.ref_id);
      else await db.from("mn_follow").upsert({ person_id: me.id, kind: body.kind, ref_id: body.ref_id, name: body.name });
      return { ok: true };
    case "fav_suggest": return { results: await favSuggest(me, !!body.kid) };

    case "rate": {
      const stars = Number(body.stars);
      if (!(stars >= 1 && stars <= 5)) fail(400, "Pick 1 to 5 stars.");
      await db.from("mn_rating").upsert({ person_id: me.id, tmdb_id: body.id, stars, review: (body.review ?? "").trim() || null, updated_at: new Date().toISOString() }, { onConflict: "person_id,tmdb_id" });
      await db.from("mn_seen").upsert({ person_id: me.id, tmdb_id: body.id });
      return { ok: true };
    }
    case "reviews": return { results: await reviewsFeed(me, body.sort ?? "new"), tally: await tally() };

    default: {
      const sideOut = await side.handle(a, body, me);
      if (sideOut !== undefined) return sideOut;
      const out = await weekend(a, body, me, req);
      if (out === undefined) fail(400, "Unknown action.");
      return out;
    }
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  try {
    const out = await handle(req);
    return new Response(JSON.stringify(out), { headers: { ...CORS, "content-type": "application/json" } });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    const msg = e instanceof HttpError ? e.message : "Something went wrong on our end.";
    if (!(e instanceof HttpError)) console.error(e);
    return new Response(JSON.stringify({ error: msg }), { status, headers: { ...CORS, "content-type": "application/json" } });
  }
});
