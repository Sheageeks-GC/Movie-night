// Phone notifications (Web Push). The server makes its own keys the first time
// and keeps them in mn_setting, which only the server can read.
// deno-lint-ignore-file no-explicit-any
import webpush from "npm:web-push@3.6.7";

const SUBJECT = "https://sheageeks-gc.github.io/Movie-night/";

export function makePush(db: any) {
  let keys: { publicKey: string; privateKey: string } | null = null;

  async function vapid() {
    if (keys) return keys;
    const { data } = await db.from("mn_setting").select("value").eq("key", "vapid").maybeSingle();
    if (data?.value?.publicKey) keys = data.value;
    else {
      const k = webpush.generateVAPIDKeys();
      // Only the first writer wins, so two cold starts can't end up with different keys.
      await db.from("mn_setting").insert({ key: "vapid", value: k });
      const { data: again } = await db.from("mn_setting").select("value").eq("key", "vapid").single();
      keys = again.value;
    }
    webpush.setVapidDetails(SUBJECT, keys!.publicKey, keys!.privateKey);
    return keys!;
  }

  // Send to these people. Drops phones that unsubscribed. Never throws.
  async function send(personIds: string[], msg: { title: string; body: string; url?: string; tag?: string }) {
    if (!personIds.length) return 0;
    try {
      await vapid();
      const { data: subs } = await db.from("mn_push_sub").select("endpoint, sub").in("person_id", personIds);
      let sent = 0;
      await Promise.all((subs ?? []).map(async (s: any) => {
        try {
          const d = webpush.generateRequestDetails(s.sub, JSON.stringify({ ...msg, url: msg.url ?? "./" }), { TTL: 6 * 3600 });
          const res = await fetch(d.endpoint, { method: "POST", headers: d.headers as Record<string, string>, body: d.body });
          if (res.status === 404 || res.status === 410) await db.from("mn_push_sub").delete().eq("endpoint", s.endpoint);
          else if (res.ok) sent++;
          await res.body?.cancel();
        } catch (_) { /* one bad phone shouldn't stop the rest */ }
      }));
      return sent;
    } catch (e) {
      console.error("push failed", e);
      return 0;
    }
  }

  // Send once per key (for reminders the timer might hit twice).
  async function once(key: string, personIds: string[], msg: { title: string; body: string; url?: string; tag?: string }) {
    const { error } = await db.from("mn_push_log").insert({ key });
    if (error) return 0; // already sent
    return await send(personIds, msg);
  }

  return { vapid, send, once };
}
