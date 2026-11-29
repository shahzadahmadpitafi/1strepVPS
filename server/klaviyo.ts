/**
 * Klaviyo connection for the admin "Marketing & CRM" screen.
 *
 * Klaviyo is the engine (templates, sending, scheduling, segments, unsubscribes, reporting); our CRM is the control
 * panel: pick a Klaviyo template + audience, write the subject, send now or schedule, and see the results.
 * Anything sent here also shows up in Klaviyo itself, and Klaviyo can still be used directly at any time.
 *
 * The private API key lives only in the server environment (KLAVIYO_PRIVATE_API_KEY) and is never logged or returned.
 */
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";

const BASE = "https://a.klaviyo.com";
const REVISION = "2024-10-15";
const PLACED_ORDER_METRIC = "TmTpGa"; // "Placed Order" in 1stRep's Klaviyo account (used for revenue in reports)

export const klaviyoConfigured = () => !!process.env.KLAVIYO_PRIVATE_API_KEY;

type KlResult = { status: number; json: any; text: string };

async function kl(method: string, path: string, body?: unknown, attempt = 0): Promise<KlResult> {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      Authorization: `Klaviyo-API-Key ${process.env.KLAVIYO_PRIVATE_API_KEY}`,
      revision: REVISION,
      accept: "application/vnd.api+json",
      "content-type": "application/vnd.api+json",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 429 && attempt < 3) {
    const wait = Math.min(15, Number(res.headers.get("retry-after")) || 2 + attempt * 3);
    await new Promise((r) => setTimeout(r, wait * 1000));
    return kl(method, path, body, attempt + 1);
  }
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  return { status: res.status, json, text: text.slice(0, 600) };
}

const errorText = (r: KlResult) => r.json?.errors?.[0]?.detail || r.json?.errors?.[0]?.title || `Klaviyo replied ${r.status}`;

async function pagedGet(path: string, maxPages = 10): Promise<any[]> {
  const out: any[] = [];
  let next: string | null = path;
  let n = 0;
  while (next && n++ < maxPages) {
    const r: KlResult = await kl("GET", next.startsWith("http") ? next.replace(BASE, "") : next);
    if (r.status !== 200 || !r.json) throw new Error(errorText(r));
    out.push(...(r.json.data || []));
    next = r.json.links?.next || null;
  }
  return out;
}

export async function ensureKlaviyoTables() {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS klaviyo_campaigns (
    id SERIAL PRIMARY KEY, klaviyo_campaign_id TEXT UNIQUE, name TEXT NOT NULL, subject TEXT, preview_text TEXT,
    template_id TEXT, template_name TEXT, audiences JSONB, audience_key TEXT, audience_size INTEGER, schedule_at TIMESTAMPTZ,
    status TEXT, created_by VARCHAR, created_by_label TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    stats JSONB, stats_at TIMESTAMPTZ)`);
}

export async function getKlaviyoStatus() {
  if (!klaviyoConfigured()) return { connected: false as const };
  const r = await kl("GET", "/api/accounts/");
  if (r.status !== 200) return { connected: false as const, error: errorText(r) };
  const a = r.json?.data?.[0]?.attributes || {};
  return {
    connected: true as const,
    account: a.contact_information?.organization_name || "Klaviyo",
    timezone: a.timezone,
    senderEmail: a.contact_information?.default_sender_email,
    senderName: a.contact_information?.default_sender_name,
  };
}

export async function listTemplates() {
  const rows = await pagedGet("/api/templates/?fields%5Btemplate%5D=name,editor_type,updated&sort=-updated", 10);
  return rows.map((t) => ({ id: t.id, name: t.attributes.name as string, editorType: t.attributes.editor_type as string, updated: t.attributes.updated as string }));
}

export async function listAudiences() {
  const lists = await pagedGet("/api/lists/", 10);
  // the list overview has no counts; a single list does
  const listCount = async (id: string) => {
    const r = await kl("GET", `/api/lists/${id}/?additional-fields%5Blist%5D=profile_count`);
    return Number(r.json?.data?.attributes?.profile_count ?? 0);
  };
  const listCounts = await Promise.all(lists.map((l) => listCount(l.id)));
  const segments = await pagedGet("/api/segments/", 10);
  // segments have no ready-made count in this API version, so count the members (fine at our size, capped at 1,000)
  const segCount = async (id: string) => {
    try { return (await pagedGet(`/api/segments/${id}/profiles/?page%5Bsize%5D=100&fields%5Bprofile%5D=email`, 10)).length; } catch { return 0; }
  };
  const segCounts = await Promise.all(segments.map((x) => segCount(x.id)));
  return [
    ...lists.map((l, i) => ({ id: l.id, name: l.attributes.name as string, kind: "list" as const, profiles: listCounts[i] })),
    ...segments.map((x, i) => ({ id: x.id, name: x.attributes.name as string, kind: "segment" as const, profiles: segCounts[i] })),
  ];
}

/** "2026-12-01T09:30" typed as UK time -> UTC ISO string (handles GMT/BST). */
export function ukLocalToUtcIso(local: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(local || "");
  if (!m) throw new Error("Invalid date and time");
  const [Y, M, D, h, mi] = m.slice(1).map(Number);
  const wall = Date.UTC(Y, M - 1, D, h, mi);
  const offsetAt = (ts: number) => {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(ts));
    const g = (k: string) => Number(parts.find((p) => p.type === k)!.value);
    return Date.UTC(g("year"), g("month") - 1, g("day"), g("hour") % 24, g("minute")) - ts;
  };
  let ts = wall - offsetAt(wall);
  ts = wall - offsetAt(ts);
  return new Date(ts).toISOString().replace(/\.\d{3}Z$/, "+00:00");
}

export interface LaunchInput {
  name?: string; subject: string; previewText?: string; templateId: string; audienceIds: string[];
  fromEmail?: string; fromLabel?: string; scheduleLocalUk?: string | null; force?: boolean;
  userId?: string; userLabel?: string;
}

export async function launchCampaign(p: LaunchInput): Promise<{ ok: boolean; status: number; error?: string; campaignId?: string; size?: number; warning?: string }> {
  if (!klaviyoConfigured()) return { ok: false, status: 400, error: "Klaviyo is not connected" };
  const subject = (p.subject || "").trim();
  if (!subject) return { ok: false, status: 400, error: "Please write a subject line" };
  if (subject.length > 150) return { ok: false, status: 400, error: "The subject line is too long (150 characters max)" };
  if (!p.templateId) return { ok: false, status: 400, error: "Please choose a template" };
  if (!p.audienceIds?.length) return { ok: false, status: 400, error: "Please choose who it goes to" };

  const [templates, audiences, status] = await Promise.all([listTemplates(), listAudiences(), getKlaviyoStatus()]);
  const tpl = templates.find((t) => t.id === p.templateId);
  if (!tpl) return { ok: false, status: 400, error: "That template was not found in Klaviyo" };
  const chosen = p.audienceIds.map((id) => audiences.find((a) => a.id === id));
  if (chosen.some((a) => !a)) return { ok: false, status: 400, error: "One of the chosen audiences was not found in Klaviyo" };
  const picked = chosen as NonNullable<(typeof chosen)[number]>[];
  const size = picked.reduce((n, a) => n + a.profiles, 0);
  if (size === 0) return { ok: false, status: 400, error: "That audience has nobody in it yet" };

  let scheduleIso: string | null = null;
  if (p.scheduleLocalUk) {
    scheduleIso = ukLocalToUtcIso(p.scheduleLocalUk);
    if (new Date(scheduleIso).getTime() < Date.now() + 10 * 60 * 1000) return { ok: false, status: 400, error: "Pick a time at least 10 minutes from now (UK time)" };
  }

  // never send the same template to the same audience twice by accident
  const audienceKey = picked.map((a) => a.id).sort().join(",");
  if (!p.force) {
    const dup: any = (await db.execute(sql`SELECT name, created_at FROM klaviyo_campaigns WHERE template_id = ${p.templateId} AND audience_key = ${audienceKey}
      AND status NOT IN ('Cancelled','Draft') AND created_at > NOW() - INTERVAL '12 hours' ORDER BY created_at DESC LIMIT 1`)).rows[0];
    if (dup) return { ok: false, status: 409, error: `This template was already sent to this audience recently ("${dup.name}"). If you really want to send it again, tick "send again".` };
  }

  const name = (p.name || "").trim() || `${tpl.name} - ${new Date().toISOString().slice(0, 16).replace("T", " ")}`;
  const created = await kl("POST", "/api/campaigns/", {
    data: { type: "campaign", attributes: {
      name,
      audiences: { included: picked.map((a) => a.id), excluded: [] },
      send_strategy: scheduleIso ? { method: "static", options_static: { datetime: scheduleIso, is_local: false } } : { method: "immediate" },
      "campaign-messages": { data: [{ type: "campaign-message", attributes: { channel: "email", label: name.slice(0, 80), content: {
        subject, preview_text: (p.previewText || "").trim(), from_email: p.fromEmail || (status as any).senderEmail || "info@1strep.com", from_label: p.fromLabel || (status as any).senderName || "1stRep" } } }] },
    } },
  });
  if (created.status !== 201) return { ok: false, status: 502, error: errorText(created) };
  const campaignId: string = created.json.data.id;
  const messageId: string = created.json.data.relationships?.["campaign-messages"]?.data?.[0]?.id;

  const cleanup = async () => { await kl("DELETE", `/api/campaigns/${campaignId}/`).catch(() => {}); };
  const assigned = await kl("POST", "/api/campaign-message-assign-template/", { data: { type: "campaign-message", id: messageId, relationships: { template: { data: { type: "template", id: p.templateId } } } } });
  if (assigned.status >= 300) { await cleanup(); return { ok: false, status: 502, error: "Could not attach the template: " + errorText(assigned) }; }

  const job = await kl("POST", "/api/campaign-send-jobs/", { data: { type: "campaign-send-job", id: campaignId } });
  if (job.status >= 300) { await cleanup(); return { ok: false, status: 502, error: "Klaviyo would not start the send: " + errorText(job) }; }

  await db.execute(sql`INSERT INTO klaviyo_campaigns (klaviyo_campaign_id, name, subject, preview_text, template_id, template_name, audiences, audience_key, audience_size, schedule_at, status, created_by, created_by_label)
    VALUES (${campaignId}, ${name}, ${subject}, ${p.previewText || null}, ${p.templateId}, ${tpl.name}, ${JSON.stringify(picked.map((a) => ({ id: a.id, name: a.name, kind: a.kind, profiles: a.profiles })))}::jsonb,
            ${audienceKey}, ${size}, ${scheduleIso}, ${scheduleIso ? "Scheduled" : "Sending"}, ${p.userId || null}, ${p.userLabel || null})`);
  console.log(`[Klaviyo] ${p.userLabel || "admin"} launched "${name}" to ${size} profiles (${scheduleIso ? "scheduled " + scheduleIso : "now"})`);
  return { ok: true, status: 200, campaignId, size };
}

export async function cancelCampaign(klaviyoCampaignId: string): Promise<{ ok: boolean; error?: string }> {
  const r = await kl("PATCH", `/api/campaign-send-jobs/${klaviyoCampaignId}/`, { data: { type: "campaign-send-job", id: klaviyoCampaignId, attributes: { action: "cancel" } } });
  if (r.status >= 300) return { ok: false, error: errorText(r) };
  await db.execute(sql`UPDATE klaviyo_campaigns SET status = 'Cancelled' WHERE klaviyo_campaign_id = ${klaviyoCampaignId}`);
  return { ok: true };
}

const FINAL = new Set(["Sent", "Cancelled", "Variations Sent"]);
let statsBusy = false;

async function refreshStatuses() {
  const rows = (await db.execute(sql`SELECT klaviyo_campaign_id FROM klaviyo_campaigns WHERE klaviyo_campaign_id IS NOT NULL AND (status IS NULL OR status NOT IN ('Sent','Cancelled','Variations Sent')) ORDER BY id DESC LIMIT 20`)).rows as any[];
  for (const r of rows) {
    const c = await kl("GET", `/api/campaigns/${r.klaviyo_campaign_id}/`);
    if (c.status === 200) await db.execute(sql`UPDATE klaviyo_campaigns SET status = ${c.json.data.attributes.status} WHERE klaviyo_campaign_id = ${r.klaviyo_campaign_id}`);
    else if (c.status === 404) await db.execute(sql`UPDATE klaviyo_campaigns SET status = 'Deleted in Klaviyo' WHERE klaviyo_campaign_id = ${r.klaviyo_campaign_id}`);
  }
}

/** One report call for all campaigns, at most every 10 minutes (Klaviyo rate-limits this endpoint hard). */
async function refreshStats() {
  if (statsBusy) return;
  const need: any = (await db.execute(sql`SELECT count(*)::int n FROM klaviyo_campaigns WHERE status IN ('Sent','Sending','Variations Sent') AND (stats_at IS NULL OR stats_at < NOW() - INTERVAL '10 minutes')`)).rows[0];
  if (!need?.n) return;
  statsBusy = true;
  try {
    const r = await kl("POST", "/api/campaign-values-reports/", { data: { type: "campaign-values-report", attributes: {
      timeframe: { key: "last_365_days" }, conversion_metric_id: PLACED_ORDER_METRIC,
      statistics: ["recipients", "delivered", "opens_unique", "clicks_unique", "unsubscribes", "bounced", "conversion_uniques", "conversion_value"],
    } } });
    if (r.status !== 200) { console.warn("[Klaviyo] stats not available right now:", errorText(r)); return; }
    const byCampaign = new Map<string, any>();
    for (const row of r.json?.data?.attributes?.results || []) {
      const cid = row.groupings?.campaign_id;
      if (!cid) continue;
      const cur = byCampaign.get(cid) || {};
      for (const [k, v] of Object.entries(row.statistics || {})) cur[k] = (Number(cur[k]) || 0) + (Number(v) || 0);
      byCampaign.set(cid, cur);
    }
    for (const [cid, stats] of Array.from(byCampaign.entries())) await db.execute(sql`UPDATE klaviyo_campaigns SET stats = ${JSON.stringify(stats)}::jsonb, stats_at = NOW() WHERE klaviyo_campaign_id = ${cid}`);
    await db.execute(sql`UPDATE klaviyo_campaigns SET stats_at = NOW() WHERE status IN ('Sent','Sending','Variations Sent') AND (stats_at IS NULL OR stats_at < NOW() - INTERVAL '10 minutes')`);
  } catch (e: any) { console.warn("[Klaviyo] stats refresh failed:", e?.message || e); }
  finally { statsBusy = false; }
}

export async function listLaunchedCampaigns() {
  await refreshStatuses().catch((e) => console.warn("[Klaviyo] status refresh failed:", e?.message || e));
  refreshStats().catch(() => {}); // in the background; shows on the next refresh
  return (await db.execute(sql`SELECT id, klaviyo_campaign_id AS "klaviyoCampaignId", name, subject, template_name AS "templateName", audiences, audience_size AS "audienceSize",
    schedule_at AS "scheduleAt", status, created_by_label AS "createdBy", created_at AS "createdAt", stats FROM klaviyo_campaigns ORDER BY id DESC LIMIT 50`)).rows;
}

export function isFinalStatus(s: string) { return FINAL.has(s); }

export function registerKlaviyoRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  const guard = (fn: (req: any, res: any) => Promise<any>) => async (req: any, res: any) => {
    if (!klaviyoConfigured()) return res.status(400).json({ error: "Klaviyo is not connected on the server yet" });
    try { await fn(req, res); } catch (e: any) { console.error("[Klaviyo] route error:", e?.message || e); res.status(502).json({ error: e?.message || "Klaviyo did not respond" }); }
  };
  app.get("/api/admin/klaviyo/status", auth, admin, async (_req, res) => {
    try { res.json(await getKlaviyoStatus()); } catch (e: any) { res.json({ connected: false, error: e?.message }); }
  });
  app.get("/api/admin/klaviyo/templates", auth, admin, guard(async (_req, res) => res.json(await listTemplates())));
  app.get("/api/admin/klaviyo/audiences", auth, admin, guard(async (_req, res) => res.json(await listAudiences())));
  app.get("/api/admin/klaviyo/campaigns", auth, admin, guard(async (_req, res) => res.json(await listLaunchedCampaigns())));
  app.post("/api/admin/klaviyo/campaigns", auth, admin, guard(async (req, res) => {
    const u: any = (await db.execute(sql`SELECT first_name, last_name, username FROM users WHERE id = ${req.user.id}`)).rows[0];
    const label = `${u?.first_name || ""} ${u?.last_name || ""}`.trim() || u?.username || req.user.id;
    const b = req.body || {};
    const r = await launchCampaign({ name: b.name, subject: b.subject, previewText: b.previewText, templateId: b.templateId, audienceIds: Array.isArray(b.audienceIds) ? b.audienceIds : [],
      fromEmail: b.fromEmail, fromLabel: b.fromLabel, scheduleLocalUk: b.scheduleLocalUk || null, force: !!b.force, userId: req.user.id, userLabel: label });
    if (!r.ok) return res.status(r.status).json({ error: r.error });
    res.json({ success: true, campaignId: r.campaignId, size: r.size });
  }));
  app.post("/api/admin/klaviyo/campaigns/:id/cancel", auth, admin, guard(async (req, res) => {
    const r = await cancelCampaign(req.params.id);
    if (!r.ok) return res.status(409).json({ error: r.error });
    res.json({ success: true });
  }));
}
