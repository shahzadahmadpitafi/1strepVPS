/**
 * Import our customers into Klaviyo.
 *   npx tsx server/tools/klaviyoImport.ts            -> DRY RUN (reads only, prints what would happen)
 *   npx tsx server/tools/klaviyoImport.ts --apply    -> does it
 *
 * Who: everyone getWeeklyRecipients() returns (paid buyers + active newsletter subscribers, minus unsubscribes).
 * What: creates/updates the Klaviyo profile (name + a few facts) and adds it to the list "1stRep customers".
 *   Adding to a list does NOT give email-marketing consent. Only people who ticked our newsletter box (explicit consent)
 *   are subscribed. Buyers who never signed up stay "no marketing consent" until the team decides otherwise.
 * Never touches anyone who is already unsubscribed/suppressed in Klaviyo. Safe to run again (upserts).
 */
import "dotenv/config";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { getWeeklyRecipients } from "../weeklyEmailService";

const BASE = "https://a.klaviyo.com";
const H: Record<string, string> = {
  Authorization: `Klaviyo-API-Key ${process.env.KLAVIYO_PRIVATE_API_KEY}`,
  revision: "2024-10-15", accept: "application/vnd.api+json", "content-type": "application/vnd.api+json",
};
const LIST_NAME = "1stRep customers";
const APPLY = process.argv.includes("--apply");

async function kl(method: string, path: string, body?: unknown, attempt = 0): Promise<{ status: number; json: any; text: string }> {
  const res = await fetch(BASE + path, { method, headers: H, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
  if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, (Number(res.headers.get("retry-after")) || 3 + attempt * 3) * 1000)); return kl(method, path, body, attempt + 1); }
  const text = await res.text(); let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* */ }
  return { status: res.status, json, text: text.slice(0, 400) };
}

async function allKlaviyoProfiles() {
  const out = new Map<string, { id: string; consent: string; suppressed: boolean }>();
  let next: string | null = "/api/profiles/?page%5Bsize%5D=100&additional-fields%5Bprofile%5D=subscriptions&fields%5Bprofile%5D=email,subscriptions";
  while (next) {
    const r: any = await kl("GET", next.startsWith("http") ? next.replace(BASE, "") : next);
    if (r.status !== 200) throw new Error("profiles read failed: " + r.text);
    for (const p of r.json.data) {
      const em = p.attributes.email?.toLowerCase(); if (!em) continue;
      const mk = p.attributes.subscriptions?.email?.marketing;
      out.set(em, { id: p.id, consent: mk?.consent || "NEVER_SUBSCRIBED", suppressed: !!(mk?.suppression?.length) || mk?.consent === "UNSUBSCRIBED" });
    }
    next = r.json.links?.next || null;
  }
  return out;
}

(async () => {
  if (!process.env.KLAVIYO_PRIVATE_API_KEY) throw new Error("no Klaviyo key");
  const recipients = await getWeeklyRecipients();
  const facts: any = {};
  for (const r of (await db.execute(sql`SELECT lower(trim(customer_email)) e, count(*)::int n, max(order_date) last_at, round(sum(total_amount)::numeric,2) spent
      FROM customer_orders WHERE is_paid = true AND status NOT IN ('cancelled','refunded') GROUP BY 1`)).rows as any[]) facts[r.e] = r;
  const explicit = new Set(((await db.execute(sql`SELECT lower(trim(email)) e FROM newsletter_subscriptions WHERE is_active = true AND unsubscribed_at IS NULL`)).rows as any[]).map((r) => r.e));
  const existing = await allKlaviyoProfiles();

  const todo = recipients.filter((r) => !existing.get(r.email.toLowerCase())?.suppressed);
  const skippedSuppressed = recipients.length - todo.length;
  const toSubscribe = todo.filter((r) => explicit.has(r.email.toLowerCase()) && existing.get(r.email.toLowerCase())?.consent !== "SUBSCRIBED");
  const alreadyThere = todo.filter((r) => existing.has(r.email.toLowerCase())).length;
  console.log(`our audience: ${recipients.length} | already in Klaviyo: ${alreadyThere} | new: ${todo.length - alreadyThere} | skipped (unsubscribed/suppressed in Klaviyo): ${skippedSuppressed}`);
  console.log(`explicit newsletter consent, to subscribe: ${toSubscribe.length} | buyers without marketing consent: ${todo.length - todo.filter((r) => explicit.has(r.email.toLowerCase())).length}`);
  console.log(`Klaviyo profiles today: ${existing.size}; after import ~${existing.size + todo.length - alreadyThere}`);
  if (!APPLY) { console.log("\nDRY RUN - nothing written. Add --apply to import."); process.exit(0); }

  // the list
  let listId: string | undefined;
  const lists = await kl("GET", "/api/lists/");
  listId = lists.json?.data?.find((l: any) => l.attributes.name === LIST_NAME)?.id;
  if (!listId) {
    const c = await kl("POST", "/api/lists/", { data: { type: "list", attributes: { name: LIST_NAME } } });
    if (c.status !== 201) throw new Error("list create failed: " + c.text);
    listId = c.json.data.id;
  }
  console.log("list", LIST_NAME, listId);

  // profiles (upsert)
  const ids: string[] = []; let failed = 0;
  for (const r of todo) {
    const em = r.email.toLowerCase(); const f = facts[em];
    const props: any = { source: explicit.has(em) ? "newsletter" : "purchase", imported_from: "1strep-crm", imported_at: new Date().toISOString().slice(0, 10) };
    if (f) { props.orders_count = f.n; props.last_order_at = f.last_at; props.total_spent_gbp = Number(f.spent); }
    const attrs: any = { email: em, properties: props };
    if (r.firstName) attrs.first_name = r.firstName;
    const p = await kl("POST", "/api/profile-import/", { data: { type: "profile", attributes: attrs } });
    if (p.status === 200 || p.status === 201) ids.push(p.json.data.id); else { failed++; console.log("FAIL", em, p.status, p.text.slice(0, 120)); }
    await new Promise((x) => setTimeout(x, 120));
  }
  console.log(`profiles upserted: ${ids.length}, failed: ${failed}`);

  for (let i = 0; i < ids.length; i += 500) {
    const a = await kl("POST", `/api/lists/${listId}/relationships/profiles/`, { data: ids.slice(i, i + 500).map((id) => ({ type: "profile", id })) });
    if (a.status >= 300) throw new Error("add to list failed: " + a.text);
  }
  console.log("added to list:", ids.length);

  // explicit newsletter consent only
  for (let i = 0; i < toSubscribe.length; i += 100) {
    const chunk = toSubscribe.slice(i, i + 100);
    const s = await kl("POST", "/api/profile-subscription-bulk-create-jobs/", { data: { type: "profile-subscription-bulk-create-job", attributes: {
      profiles: { data: chunk.map((r) => ({ type: "profile", attributes: { email: r.email.toLowerCase(), subscriptions: { email: { marketing: { consent: "SUBSCRIBED" } } } } })) },
      historical_import: false }, relationships: { list: { data: { type: "list", id: listId } } } } });
    if (s.status >= 300) console.log("subscribe chunk failed", s.status, s.text); else console.log("subscribe job accepted for", chunk.length);
  }
  console.log("DONE");
  process.exit(0);
})().catch((e) => { console.error("ERROR:", e?.message || e); process.exit(2); });
