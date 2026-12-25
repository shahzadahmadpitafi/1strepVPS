/**
 * Where did this order come from? (Instagram, email, an influencer link, an ad, ...)
 *
 * The browser keeps a small first-party cookie ("onr_attr") with the campaign tags from the link the visitor arrived on
 * (utm_source / utm_medium / utm_campaign / utm_content), but ONLY if the visitor accepted analytics cookies in the cookie
 * banner (see client/src/lib/attribution.ts). When an order is saved the tags are copied onto the order. Orders with no
 * cookie show as "unknown". Recording is best-effort: it can never delay, change or block an order.
 */
import type { Express, Request, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";

export async function ensureAttributionColumns() {
  await db.execute(sql`ALTER TABLE customer_orders ADD COLUMN IF NOT EXISTS marketing_source TEXT, ADD COLUMN IF NOT EXISTS marketing_medium TEXT, ADD COLUMN IF NOT EXISTS marketing_campaign TEXT, ADD COLUMN IF NOT EXISTS marketing_content TEXT`);
}

const clean = (v: any) => String(v ?? "").toLowerCase().replace(/[^a-z0-9 _.:\/\-]/g, "").trim().slice(0, 60);

export function readAttribution(req: Request): { source: string; medium: string; campaign: string; content: string } | null {
  try {
    const header = String(req.headers.cookie || "");
    const part = header.split(";").map((p) => p.trim()).find((p) => p.startsWith("onr_attr="));
    if (!part) return null;
    const j = JSON.parse(decodeURIComponent(part.slice("onr_attr=".length)));
    const source = clean(j.s);
    if (!source) return null;
    return { source, medium: clean(j.m), campaign: clean(j.c), content: clean(j.x) };
  } catch { return null; }
}

/** Copies the campaign tags onto an order. Never throws. */
export async function recordOrderAttribution(orderId: string, req: Request): Promise<void> {
  try {
    const a = readAttribution(req);
    if (!a) return;
    await db.execute(sql`UPDATE customer_orders SET marketing_source = ${a.source}, marketing_medium = ${a.medium}, marketing_campaign = ${a.campaign}, marketing_content = ${a.content} WHERE id = ${orderId}`);
  } catch (e: any) { console.warn("[Attribution] could not record:", e?.message || e); }
}

export function registerAttributionRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  // Admin: website orders and sales by where they came from. ?days=7 (default) or ?from=2026-12-26&to=2027-01-01
  app.get("/api/admin/marketing/sources", auth, admin, async (req, res) => {
    try {
      const days = Math.min(365, Math.max(1, parseInt(String(req.query.days || "7")) || 7));
      const from = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - days * 86400000);
      const to = req.query.to ? new Date(String(req.query.to)) : new Date(Date.now() + 86400000);
      if (isNaN(+from) || isNaN(+to)) return res.status(400).json({ error: "Dates are not valid" });
      const rows = (await db.execute(sql`SELECT COALESCE(NULLIF(marketing_source,''),'unknown') AS source, COALESCE(marketing_medium,'') AS medium, COALESCE(marketing_campaign,'') AS campaign, COALESCE(marketing_content,'') AS content,
          count(*)::int AS orders, round(sum(total_amount::numeric),2)::float AS revenue, round(avg(total_amount::numeric),2)::float AS avg_order
        FROM customer_orders WHERE channel = 'website' AND is_paid AND order_date >= ${from.toISOString()} AND order_date < ${to.toISOString()}
        GROUP BY 1,2,3,4 ORDER BY revenue DESC`)).rows as any[];
      const totals = rows.reduce((t, r) => ({ orders: t.orders + r.orders, revenue: Math.round((t.revenue + r.revenue) * 100) / 100 }), { orders: 0, revenue: 0 });
      res.json({ from: from.toISOString(), to: to.toISOString(), totals, rows, note: "Orders from visitors who did not accept analytics cookies show as 'unknown'." });
    } catch (e: any) { res.status(500).json({ error: e?.message || "Could not load" }); }
  });
}
