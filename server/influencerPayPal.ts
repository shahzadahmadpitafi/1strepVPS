/**
 * Admin one-click PayPal payout for an influencer cash-out, plus the background check that confirms PayPal really paid it.
 * See paypalPayouts.ts for the safety rules. Cash-out states: requested -> processing -> paid | failed.
 */
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { sendPayout, checkBatch, payoutsConfigured } from "./paypalPayouts";
import { emailCashoutResult, itemsForOrders } from "./influencerProgram";

const OPEN = ["requested", "failed", "processing"];

export async function payWithPayPal(id: number, who: string): Promise<{ ok: boolean; error?: string; status?: string; message?: string }> {
  if (!payoutsConfigured()) return { ok: false, error: "PayPal is not connected on the server" };
  // claim it first: only one click can ever win, so the same cash-out can never be sent twice
  const claimed: any = (await db.execute(sql`UPDATE influencer_payouts SET status = 'processing', attempts = attempts + 1, paypal_message = 'Sending to PayPal...', processed_by = ${who}
    WHERE id = ${id} AND status IN ('requested', 'failed') AND method = 'paypal' AND paypal_email IS NOT NULL RETURNING id, amount, paypal_email, attempts`)).rows[0];
  if (!claimed) {
    const cur: any = (await db.execute(sql`SELECT status, method FROM influencer_payouts WHERE id = ${id}`)).rows[0];
    if (!cur) return { ok: false, error: "Cash-out not found" };
    if (cur.method !== "paypal") return { ok: false, error: "This cash-out is by bank transfer, so it has to be paid by hand and then marked paid." };
    return { ok: false, error: cur.status === "processing" ? "This payment is already being sent to PayPal." : `This cash-out is already ${cur.status}.` };
  }
  const r = await sendPayout({ payoutId: id, attempt: Number(claimed.attempts), email: String(claimed.paypal_email), amount: Number(claimed.amount), note: `1stRep influencer cash-out #${id}` });
  if (r.ok) {
    await db.execute(sql`UPDATE influencer_payouts SET paypal_batch_id = ${r.batchId}, paypal_status = ${r.batchStatus}, paypal_message = 'Sent to PayPal' WHERE id = ${id}`);
    const after = await refreshPayout(id);
    console.log(`💸 Influencer cash-out #${id}: £${Number(claimed.amount).toFixed(2)} sent to PayPal (${r.batchId}) by ${who}, now ${after.status}`);
    return { ok: true, status: after.status, message: after.message };
  }
  if (r.kind === "rejected") {
    await db.execute(sql`UPDATE influencer_payouts SET status = 'failed', paypal_status = 'REJECTED', paypal_message = ${r.message} WHERE id = ${id}`);
    return { ok: false, error: r.message, status: "failed" };
  }
  await db.execute(sql`UPDATE influencer_payouts SET paypal_status = 'UNKNOWN', paypal_message = ${r.message} WHERE id = ${id}`);
  return { ok: false, error: r.message, status: "processing" };
}

/** Ask PayPal what happened to a payment we sent, and update the cash-out. */
export async function refreshPayout(id: number): Promise<{ ok: boolean; status: string; message: string }> {
  const cur: any = (await db.execute(sql`SELECT p.*, u.email AS user_email, u.first_name FROM influencer_payouts p JOIN athlete_profiles ap ON ap.id = p.athlete_profile_id JOIN users u ON u.id = ap.user_id WHERE p.id = ${id}`)).rows[0];
  if (!cur) return { ok: false, status: "missing", message: "Cash-out not found" };
  if (cur.status !== "processing" || !cur.paypal_batch_id) return { ok: true, status: cur.status, message: cur.paypal_message || "" };
  const b = await checkBatch(cur.paypal_batch_id);
  if (b.state === "paid") {
    const done: any = (await db.execute(sql`UPDATE influencer_payouts SET status = 'paid', processed_at = NOW(), reference = COALESCE(${b.transactionId || null}, ${cur.paypal_batch_id}), paid_via = 'paypal', paypal_status = 'SUCCESS', paypal_message = ${b.message}
      WHERE id = ${id} AND status = 'processing' RETURNING id`)).rows[0];
    if (done) emailCashoutResult(cur.user_email, cur.first_name || "", "paid", Number(cur.amount), b.transactionId || cur.paypal_batch_id, "Paid to your PayPal account " + cur.paypal_email).catch(() => {});
    return { ok: true, status: "paid", message: b.message };
  }
  if (b.state === "failed") {
    await db.execute(sql`UPDATE influencer_payouts SET status = 'failed', paypal_status = 'FAILED', paypal_message = ${b.message} WHERE id = ${id} AND status = 'processing'`);
    return { ok: true, status: "failed", message: b.message };
  }
  await db.execute(sql`UPDATE influencer_payouts SET paypal_message = ${b.message} WHERE id = ${id} AND status = 'processing'`);
  return { ok: true, status: "processing", message: b.message };
}

/** Admin says "PayPal did not send it" for a payment that never got a PayPal reference: allows a safe retry. */
export async function releaseForRetry(id: number, who: string): Promise<{ ok: boolean; error?: string }> {
  const r: any = (await db.execute(sql`UPDATE influencer_payouts SET status = 'failed', paypal_message = ${"Marked as not sent by " + who + ". It can be tried again."}
    WHERE id = ${id} AND status = 'processing' AND paypal_batch_id IS NULL RETURNING id`)).rows[0];
  return r ? { ok: true } : { ok: false, error: "Only a payment with no PayPal reference can be released for a retry" };
}

export function startPayoutWatcher() {
  let busy = false;
  const tick = async () => {
    if (busy) return; busy = true;
    try {
      const rows = (await db.execute(sql`SELECT id FROM influencer_payouts WHERE status = 'processing' AND paypal_batch_id IS NOT NULL ORDER BY id LIMIT 20`)).rows as any[];
      for (const r of rows) await refreshPayout(r.id);
    } catch (e: any) { console.error("[Influencer] payout watcher:", e?.message || e); } finally { busy = false; }
  };
  setInterval(tick, 2 * 60 * 1000);
  setTimeout(tick, 45 * 1000);
}

export function registerInfluencerPayPalRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  const who = (req: any) => String(req.user?.email || req.user?.id || "admin");
  app.get("/api/admin/paypal-payouts/status", auth, admin, (_req, res) => res.json({ configured: payoutsConfigured() }));
  app.post("/api/admin/influencer-payouts/:id/paypal", auth, admin, async (req: any, res) => {
    try { const r = await payWithPayPal(Number(req.params.id), who(req)); res.status(r.ok ? 200 : r.status === "processing" ? 202 : 400).json(r); }
    catch (e: any) { console.error("[Influencer] paypal pay error:", e?.message || e); res.status(500).json({ ok: false, error: "Something went wrong. Check PayPal before trying again." }); }
  });
  app.post("/api/admin/influencer-payouts/:id/refresh", auth, admin, async (req, res) => {
    try { res.json(await refreshPayout(Number(req.params.id))); } catch { res.status(500).json({ ok: false, error: "Could not check PayPal" }); }
  });
  app.post("/api/admin/influencer-payouts/:id/release", auth, admin, async (req: any, res) => {
    const r = await releaseForRetry(Number(req.params.id), who(req)); res.status(r.ok ? 200 : 400).json(r);
  });
  // the orders (and products) inside one cash-out
  app.get("/api/admin/influencer-payouts/:id/orders", auth, admin, async (req, res) => {
    try {
      const rows = (await db.execute(sql`SELECT c.order_id, c.order_number, c.customer_name, c.commission_amount, c.order_subtotal, o.order_date FROM influencer_commissions c JOIN customer_orders o ON o.id = c.order_id WHERE c.payout_id = ${Number(req.params.id)} ORDER BY o.order_date`)).rows as any[];
      const items = await itemsForOrders(rows.map((r) => r.order_id));
      res.json(rows.map((r) => ({ orderNumber: r.order_number, date: r.order_date, customer: r.customer_name, orderValue: Number(r.order_subtotal), commission: Number(r.commission_amount), items: items[r.order_id] || [] })));
    } catch { res.status(500).json({ error: "Could not load the orders" }); }
  });
}
