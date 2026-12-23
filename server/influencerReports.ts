/**
 * Full sales detail for influencers (what they see) and for admin (everything): orders made with a code, the products in each,
 * what the buyer saved, what the influencer earned, and where it is in the payout process. Plus CSV statements.
 */
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { rowsFor, sumRows, itemsForOrders } from "./influencerProgram";

const csvCell = (x: any) => { const s = String(x ?? ""); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (cols: string[], rows: any[][]) => [cols.join(","), ...rows.map((r) => r.map(csvCell).join(","))].join("\r\n");
const day = (d: any) => (d ? new Date(d).toISOString().slice(0, 10) : "");
const STATE_LABEL: Record<string, string> = { pending: "Pending", available: "Available", requested: "Cash-out requested", paid: "Paid", reversed: "Cancelled / refunded", review: "Under review" };
const itemsText = (items: any[]) => (items || []).map((i) => `${i.quantity} x ${i.name}${[i.size, i.color].filter(Boolean).length ? ` (${[i.size, i.color].filter(Boolean).join(", ")})` : ""}`).join("; ");

/** Every influencer-code order (optionally one influencer / one state / a date range), with products and customer details for admin. */
export async function adminSales(f: { influencerId?: string; state?: string; from?: string; to?: string } = {}) {
  const ids = f.influencerId ? [f.influencerId] : ((await db.execute(sql`SELECT id FROM athlete_profiles`)).rows as any[]).map((r) => r.id);
  let rows = await rowsFor(ids);
  if (f.state) rows = rows.filter((r) => r.state === f.state);
  if (f.from) rows = rows.filter((r) => new Date(r.order_date) >= new Date(f.from!));
  if (f.to) rows = rows.filter((r) => new Date(r.order_date) <= new Date(f.to + "T23:59:59"));
  const items = await itemsForOrders(rows.map((r) => r.order_id));
  const names: Record<string, any> = {};
  for (const r of (await db.execute(sql`SELECT ap.id, ap.tracking_link, u.first_name, u.last_name, u.email FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id`)).rows as any[]) names[r.id] = r;
  const out = rows.map((r) => ({
    id: r.id, influencerId: r.athlete_profile_id, influencer: `${names[r.athlete_profile_id]?.first_name || ""} ${names[r.athlete_profile_id]?.last_name || ""}`.trim(), influencerEmail: names[r.athlete_profile_id]?.email, code: r.code,
    orderId: r.order_id, orderNumber: r.order_number, date: r.order_date, orderStatus: r.order_status, paymentMethod: r.payment_method,
    customerName: `${r.customer_first_name || ""} ${r.customer_last_name || ""}`.trim(), customerEmail: r.customer_email,
    orderValue: Number(r.order_subtotal), orderTotal: Number(r.total_amount), customerPct: r.customer_pct, commissionPct: r.commission_pct, discount: Number(r.customer_discount), commission: Number(r.commission_amount),
    state: r.state, payoutId: r.payout_id, paidOn: r.payout_status === "paid" ? r.payout_paid_at : null, availableOn: r.available_on, items: items[r.order_id] || [],
  }));
  return { totals: sumRows(rows), rows: out };
}

export function registerInfluencerReportRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  // influencer's own statement (their own data only; buyers shown as first name + initial)
  app.get("/api/influencer/statement.csv", auth, async (req: any, res) => {
    try {
      const p: any = (await db.execute(sql`SELECT id FROM athlete_profiles WHERE user_id = ${req.user.id} AND is_active = TRUE`)).rows[0];
      if (!p) return res.status(404).send("Not an influencer");
      const rows = await rowsFor(p.id);
      const items = await itemsForOrders(rows.map((r) => r.order_id));
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="1strep-influencer-statement-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send("﻿" + csv(["Date", "Order", "Customer", "Products", "Order value (GBP)", "Customer saved (GBP)", "Customer discount %", "You earn %", "You earn (GBP)", "Status", "Cash-out no.", "Paid on"],
        rows.map((r) => [day(r.order_date), r.order_number, r.customer_name, itemsText(items[r.order_id]), Number(r.order_subtotal).toFixed(2), Number(r.customer_discount).toFixed(2), r.customer_pct, r.commission_pct, Number(r.commission_amount).toFixed(2), STATE_LABEL[r.state] || r.state, r.payout_id || "", r.payout_status === "paid" ? day(r.payout_paid_at) : ""])));
    } catch (e: any) { console.error("[Influencer] statement error:", e?.message || e); res.status(500).send("Could not make the statement"); }
  });

  app.get("/api/admin/influencer-sales", auth, admin, async (req, res) => {
    try { res.json(await adminSales({ influencerId: req.query.influencerId as string, state: req.query.state as string, from: req.query.from as string, to: req.query.to as string })); }
    catch (e: any) { console.error("[Influencer] admin sales error:", e?.message || e); res.status(500).json({ error: "Could not load the sales" }); }
  });
  app.get("/api/admin/influencer-sales.csv", auth, admin, async (req, res) => {
    try {
      const { rows } = await adminSales({ influencerId: req.query.influencerId as string, state: req.query.state as string, from: req.query.from as string, to: req.query.to as string });
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="influencer-sales-${new Date().toISOString().slice(0, 10)}.csv"`);
      res.send("﻿" + csv(["Date", "Influencer", "Code", "Order", "Order status", "Customer", "Customer email", "Products", "Goods value (GBP)", "Order total paid (GBP)", "Customer discount %", "Customer saved (GBP)", "Influencer %", "Influencer earns (GBP)", "Status", "Cash-out no.", "Paid on"],
        rows.map((r) => [day(r.date), r.influencer, r.code, r.orderNumber, r.orderStatus, r.customerName, r.customerEmail, itemsText(r.items), r.orderValue.toFixed(2), r.orderTotal.toFixed(2), r.customerPct, r.discount.toFixed(2), r.commissionPct, r.commission.toFixed(2), STATE_LABEL[r.state] || r.state, r.payoutId || "", day(r.paidOn)])));
    } catch { res.status(500).send("Could not make the CSV"); }
  });
  // one influencer in full: totals, every order with products, and their cash-out history
  app.get("/api/admin/influencers/:id/earnings", auth, admin, async (req, res) => {
    try {
      const s = await adminSales({ influencerId: req.params.id });
      const payouts = (await db.execute(sql`SELECT p.id, p.amount, p.status, p.method, p.payout_details AS "payoutDetails", p.paypal_email AS "paypalEmail", p.paypal_message AS "paypalMessage", p.requested_at AS "requestedAt", p.processed_at AS "processedAt", p.reference, p.admin_note AS "adminNote", p.paid_via AS "paidVia",
        (SELECT COUNT(*) FROM influencer_commissions c WHERE c.payout_id = p.id)::int AS orders FROM influencer_payouts p WHERE p.athlete_profile_id = ${req.params.id} ORDER BY p.id DESC`)).rows;
      res.json({ totals: s.totals, rows: s.rows, payouts });
    } catch (e: any) { console.error("[Influencer] earnings error:", e?.message || e); res.status(500).json({ error: "Could not load earnings" }); }
  });
}
