/**
 * The 1stRep Influencer Programme (simple version, Dec 2026).
 *
 *  1. Every approved influencer gets £100 of 1stRep CREDIT. It can only be spent on 1stRep products at checkout (never cashed out).
 *     It is a locked gift-voucher row (kind 'influencer', owner_user_id), so it uses the same tested checkout, partial-use and
 *     put-back-on-cancel machinery as gift vouchers, but only the owner's logged-in account can spend it.
 *  2. 1stRep sets aside 25% of the goods value of every sale made with an influencer's code. The influencer decides the split:
 *     X% off for their audience, and they keep the remaining (25 - X)% as commission. (10% off -> they earn 15%.)
 *  3. Commission is "pending" for 14 days (returns window), then "available". It is "reversed" if the order is cancelled/refunded.
 *     Once £100 or more is available the influencer can ask for a cash-out; admin pays it and marks it paid.
 *
 * Statuses are worked out live from the order itself, so a cancelled or refunded order can never leave money behind.
 */
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";
import { newVoucherCode, adminAdjustBalance } from "./giftVouchers";
import { sendEmail } from "./email";

export const POOL_PCT = 25;
export const MIN_CASHOUT = 100;
export const COOLING_DAYS = 14;
export const STARTER_CREDIT = 100;
export const DEFAULT_CUSTOMER_PCT = 10;
const ADMIN_MAILBOX = "info@1strep.com";

const COOL = sql.raw(`INTERVAL '${COOLING_DAYS} days'`);
const r2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: any) => `£${Number(n || 0).toFixed(2)}`;
const esc = (s: any) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

export async function ensureInfluencerTables() {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS influencer_commissions (
    id SERIAL PRIMARY KEY, athlete_profile_id TEXT NOT NULL, order_id TEXT NOT NULL UNIQUE, order_number TEXT, code TEXT,
    customer_pct INT NOT NULL, commission_pct INT NOT NULL, order_subtotal NUMERIC(10,2) NOT NULL, customer_discount NUMERIC(10,2) NOT NULL DEFAULT 0,
    commission_amount NUMERIC(10,2) NOT NULL, customer_name TEXT, payout_id INT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  await db.execute(sql`ALTER TABLE influencer_commissions ADD COLUMN IF NOT EXISTS customer_key TEXT`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS influencer_commissions_profile_idx ON influencer_commissions (athlete_profile_id)`);
  await db.execute(sql`CREATE TABLE IF NOT EXISTS influencer_payouts (
    id SERIAL PRIMARY KEY, athlete_profile_id TEXT NOT NULL, amount NUMERIC(10,2) NOT NULL, status TEXT NOT NULL DEFAULT 'requested',
    payout_details TEXT, requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), processed_at TIMESTAMPTZ, processed_by TEXT, reference TEXT, admin_note TEXT)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS influencer_payouts_profile_idx ON influencer_payouts (athlete_profile_id)`);
  for (const col of ["method TEXT NOT NULL DEFAULT 'bank'", "paypal_email TEXT", "paypal_batch_id TEXT", "paypal_status TEXT", "paypal_message TEXT", "attempts INT NOT NULL DEFAULT 0", "paid_via TEXT"]) await db.execute(sql.raw(`ALTER TABLE influencer_payouts ADD COLUMN IF NOT EXISTS ${col}`));
  for (const col of ["paypal_email TEXT", "weekly_email_optout BOOLEAN NOT NULL DEFAULT FALSE", "last_weekly_email_at TIMESTAMPTZ"]) await db.execute(sql.raw(`ALTER TABLE athlete_profiles ADD COLUMN IF NOT EXISTS ${col}`));
  await db.execute(sql`ALTER TABLE gift_vouchers ADD COLUMN IF NOT EXISTS owner_user_id TEXT`);
  await db.execute(sql`ALTER TABLE gift_vouchers ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'gift'`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS gift_vouchers_one_influencer_credit ON gift_vouchers (owner_user_id) WHERE kind = 'influencer'`);
}

// ───────────────────────────── credit (the £100) ─────────────────────────────

async function uniqueVoucherCode(): Promise<string> {
  for (let i = 0; i < 20; i++) {
    const c = newVoucherCode();
    const t = (await db.execute(sql`SELECT 1 FROM gift_vouchers WHERE code = ${c}`)).rows[0];
    if (!t) return c;
  }
  throw new Error("could not make a unique voucher code");
}

/** Gives the influencer their credit wallet. Safe to call twice: one wallet per account. */
export async function grantCredit(userId: string, amount: number, note: string, profileId?: string, startBalance?: number): Promise<{ id: string; code: string; created: boolean }> {
  const have: any = (await db.execute(sql`SELECT id, code FROM gift_vouchers WHERE kind = 'influencer' AND owner_user_id = ${userId}`)).rows[0];
  if (have) return { id: have.id, code: have.code, created: false };
  const code = await uniqueVoucherCode();
  const balance = startBalance === undefined ? amount : startBalance;
  const ins: any = (await db.execute(sql`INSERT INTO gift_vouchers (code, initial_amount, balance, status, source, kind, owner_user_id, for_self, no_auto_send, sent_at, paid_at, first_use_notified_at, note, design)
    VALUES (${code}, ${amount}, ${balance}, 'active', 'influencer', 'influencer', ${userId}, TRUE, TRUE, NOW(), NOW(), NOW(), ${note}, 'classic')
    ON CONFLICT DO NOTHING RETURNING id, code`)).rows[0];
  if (!ins) { const again: any = (await db.execute(sql`SELECT id, code FROM gift_vouchers WHERE kind = 'influencer' AND owner_user_id = ${userId}`)).rows[0]; return { id: again.id, code: again.code, created: false }; }
  if (profileId) {
    await db.execute(sql`INSERT INTO influencer_credit_transactions (athlete_profile_id, type, amount, description) VALUES (${profileId}, 'welcome', ${balance}, ${note})`);
    await db.execute(sql`UPDATE athlete_profiles SET welcome_credit_granted = TRUE WHERE id = ${profileId}`);
  }
  return { id: ins.id, code: ins.code, created: true };
}

export async function getCredit(userId: string) {
  const v: any = (await db.execute(sql`SELECT id, code, initial_amount, balance, status FROM gift_vouchers WHERE kind = 'influencer' AND owner_user_id = ${userId}`)).rows[0];
  if (!v) return null;
  return { id: v.id as string, code: v.code as string, balance: v.status === "active" ? Number(v.balance) : 0, initial: Number(v.initial_amount), status: v.status as string };
}

// ───────────────────────────── the code (X% off, you keep the rest) ─────────────────────────────

async function syncCoupon(code: string, pct: number, active: boolean, who: string) {
  const ex: any = (await db.execute(sql`SELECT description FROM coupons WHERE code = ${code}`)).rows[0];
  if (ex && !String(ex.description || "").startsWith("Influencer code")) throw new Error(`The code ${code} is already used for something else`);
  const end = new Date(); end.setFullYear(end.getFullYear() + 10);
  await db.execute(sql`INSERT INTO coupons (id, code, description, type, value, minimum_order_total, max_global_uses, start_date, end_date, is_active)
    VALUES (gen_random_uuid(), ${code}, ${`Influencer code - ${pct}% off (${who})`}, 'percentage', ${String(pct)}, '0', NULL, NOW(), ${end.toISOString()}, ${active})
    ON CONFLICT (code) DO UPDATE SET value = ${String(pct)}, type = 'percentage', is_active = ${active}, end_date = ${end.toISOString()}, description = ${`Influencer code - ${pct}% off (${who})`}`);
}

/** Switches off every discount code an influencer has (deactivated or removed from the programme). */
export async function closeCodes(profileId: string) {
  await db.execute(sql`UPDATE coupons SET is_active = FALSE WHERE UPPER(code) IN (SELECT UPPER(full_code) FROM influencer_discount_variants WHERE athlete_profile_id = ${profileId})`);
  await db.execute(sql`UPDATE influencer_discount_variants SET is_active = FALSE WHERE athlete_profile_id = ${profileId}`);
}

/** Creates (or repairs) the influencer's single main code = their slug, at the given audience %. Also keeps any older active codes of theirs in step. */
export async function setupCode(profileId: string, pct: number, who = "influencer"): Promise<{ code: string; customerPct: number; commissionPct: number }> {
  if (!Number.isInteger(pct) || pct < 1 || pct > POOL_PCT) throw new Error(`Choose a discount between 1% and ${POOL_PCT}%`);
  const p: any = (await db.execute(sql`SELECT tracking_link, discount_code FROM athlete_profiles WHERE id = ${profileId}`)).rows[0];
  if (!p) throw new Error("Influencer not found");
  const slug = String(p.tracking_link || p.discount_code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!slug) throw new Error("This influencer has no code name yet");
  const comm = POOL_PCT - pct;
  const has: any = (await db.execute(sql`SELECT id FROM influencer_discount_variants WHERE full_code = ${slug}`)).rows[0];
  if (!has) {
    await db.execute(sql`INSERT INTO influencer_discount_variants (athlete_profile_id, code_suffix, full_code, customer_discount_pct, influencer_credit_pct, fixed_credits_per_order, is_active)
      VALUES (${profileId}, '', ${slug}, ${pct}, ${comm}, 0, TRUE)`);
  }
  // main code + any older code that is still switched on follow the same %
  await db.execute(sql`UPDATE influencer_discount_variants SET customer_discount_pct = ${pct}, influencer_credit_pct = ${comm}, fixed_credits_per_order = 0, is_active = TRUE WHERE athlete_profile_id = ${profileId} AND full_code = ${slug}`);
  await db.execute(sql`UPDATE influencer_discount_variants SET customer_discount_pct = ${pct}, influencer_credit_pct = ${comm}, fixed_credits_per_order = 0 WHERE athlete_profile_id = ${profileId} AND is_active = TRUE`);
  const active = (await db.execute(sql`SELECT full_code FROM influencer_discount_variants WHERE athlete_profile_id = ${profileId} AND is_active = TRUE`)).rows as any[];
  for (const v of active) await syncCoupon(v.full_code, pct, true, who);
  await db.execute(sql`UPDATE athlete_profiles SET discount_code = ${slug}, discount_percentage = ${pct} WHERE id = ${profileId}`);
  return { code: slug, customerPct: pct, commissionPct: comm };
}

// ───────────────────────────── commission on a sale ─────────────────────────────

export interface CommissionInput { orderId: string; orderNumber: string; couponCode: string | null | undefined; subtotal: number; discountAmount?: number; customerEmail?: string | null; customerName?: string | null; userId?: string | null }

/** Called once when an order that used a code is created. Idempotent per order. Never throws. */
export async function awardInfluencerCommission(i: CommissionInput): Promise<{ awarded: boolean; amount?: number; reason?: string }> {
  try {
    if (!i.couponCode) return { awarded: false, reason: "no code" };
    const v: any = (await db.execute(sql`SELECT idv.id, idv.full_code, idv.customer_discount_pct, ap.id AS profile_id, ap.user_id, u.email AS influencer_email
      FROM influencer_discount_variants idv JOIN athlete_profiles ap ON ap.id = idv.athlete_profile_id JOIN users u ON u.id = ap.user_id
      WHERE UPPER(idv.full_code) = UPPER(${i.couponCode}) AND ap.is_active = TRUE LIMIT 1`)).rows[0];
    if (!v) return { awarded: false, reason: "not an influencer code" };
    // an influencer cannot earn commission on their own purchases
    if ((i.userId && i.userId === v.user_id) || (i.customerEmail && String(i.customerEmail).trim().toLowerCase() === String(v.influencer_email).trim().toLowerCase())) return { awarded: false, reason: "own order" };
    const cust = Math.max(0, Math.min(POOL_PCT, Number(v.customer_discount_pct) || 0));
    const comm = POOL_PCT - cust;
    const subtotal = r2(Number(i.subtotal) || 0);
    if (subtotal <= 0) return { awarded: false, reason: "empty order" };
    const amount = Math.min(r2(subtotal * comm / 100), r2(subtotal * POOL_PCT / 100)); // can never be more than the 25% set aside
    const name = String(i.customerName || "").trim().split(/\s+/).filter(Boolean);
    const display = name.length ? (name.length > 1 ? `${name[0]} ${name[name.length - 1][0].toUpperCase()}.` : name[0]) : "Customer";
    const ins: any = (await db.execute(sql`INSERT INTO influencer_commissions (athlete_profile_id, order_id, order_number, code, customer_pct, commission_pct, order_subtotal, customer_discount, commission_amount, customer_name, customer_key)
      VALUES (${v.profile_id}, ${i.orderId}, ${i.orderNumber}, ${v.full_code}, ${cust}, ${comm}, ${subtotal}, ${r2(subtotal * cust / 100)}, ${amount}, ${display}, ${String(i.customerEmail || "").trim().toLowerCase() || null})
      ON CONFLICT (order_id) DO NOTHING RETURNING id`)).rows[0];
    if (!ins) return { awarded: false, reason: "already recorded" };
    await db.execute(sql`UPDATE influencer_discount_variants SET use_count = use_count + 1 WHERE id = ${v.id}`);
    console.log(`🏆 Influencer ${v.full_code}: ${money(amount)} commission (${comm}% of ${money(subtotal)}) on order ${i.orderNumber}`);
    return { awarded: true, amount };
  } catch (e: any) {
    console.error("Non-fatal: influencer commission failed:", e?.message || e);
    return { awarded: false, reason: "error" };
  }
}

// ───────────────────────────── reporting ─────────────────────────────

const STATE_SQL = sql`CASE
  WHEN o.status IN ('cancelled', 'refunded') THEN 'reversed'
  WHEN p.status = 'paid' THEN 'paid'
  WHEN c.payout_id IS NOT NULL THEN 'requested'
  WHEN c.commission_amount > c.order_subtotal * ${POOL_PCT} / 100.0 + 0.01 THEN 'review'
  WHEN NOT COALESCE(o.is_paid, FALSE) THEN 'pending'
  WHEN o.order_date + ${COOL} > NOW() THEN 'pending'
  ELSE 'available' END`;

async function commissionRows(profileIds: string[] | string) {
  const ids = Array.isArray(profileIds) ? profileIds : [profileIds];
  if (!ids.length) return [];
  const list = sql.join(ids.map((x) => sql`${x}`), sql`, `);
  return (await db.execute(sql`SELECT c.id, c.athlete_profile_id, c.customer_key, c.order_number, c.code, c.customer_pct, c.commission_pct, c.order_subtotal, c.customer_discount, c.commission_amount, c.customer_name, c.payout_id, c.created_at,
      c.order_id, o.status AS order_status, o.payment_method, o.customer_email, o.customer_first_name, o.customer_last_name, o.total_amount, o.shipping_cost,
      p.status AS payout_status, p.processed_at AS payout_paid_at,
      o.order_date, (o.order_date + ${COOL}) AS available_on, ${STATE_SQL} AS state
    FROM influencer_commissions c JOIN customer_orders o ON o.id = c.order_id LEFT JOIN influencer_payouts p ON p.id = c.payout_id
    WHERE c.athlete_profile_id IN (${list}) ORDER BY c.created_at DESC`)).rows as any[];
}

/** The products in each order (name, size, colour, quantity, prices). */
export async function itemsForOrders(orderIds: string[]): Promise<Record<string, any[]>> {
  const out: Record<string, any[]> = {};
  if (!orderIds.length) return out;
  const list = sql.join(orderIds.map((x) => sql`${x}`), sql`, `);
  const rows = (await db.execute(sql`SELECT order_id, product_name, size, color, quantity, unit_price, total_price, image_url, sku FROM customer_order_items WHERE order_id IN (${list}) ORDER BY product_name`)).rows as any[];
  for (const r of rows) (out[r.order_id] ||= []).push({ name: r.product_name, size: r.size || null, color: r.color || null, quantity: Number(r.quantity), unitPrice: Number(r.unit_price), total: Number(r.total_price), image: r.image_url || null, sku: r.sku || null });
  return out;
}

export const rowsFor = commissionRows;
export const sumRows = (rows: any[]) => totals(rows);

function totals(rows: any[]) {
  const t = { pending: 0, available: 0, requested: 0, paid: 0, reversed: 0, review: 0, lifetime: 0, orders: 0, sales: 0, discountGiven: 0 };
  for (const r of rows) {
    const a = Number(r.commission_amount);
    (t as any)[r.state] += a;
    if (r.state !== "reversed" && r.state !== "review") { t.lifetime += a; t.orders += 1; t.sales += Number(r.order_subtotal); t.discountGiven += Number(r.customer_discount); }
  }
  for (const k of ["pending", "available", "requested", "paid", "reversed", "review", "lifetime", "sales", "discountGiven"]) (t as any)[k] = r2((t as any)[k]);
  return t;
}

/** Earnings numbers for the admin list (many influencers at once). */
export async function earningsForMany(profileIds: string[]) {
  const rows = await commissionRows(profileIds);
  const by: Record<string, any[]> = {};
  for (const r of rows) (by[r.athlete_profile_id] ||= []).push(r);
  const out: Record<string, any> = {};
  for (const id of profileIds) out[id] = totals(by[id] || []);
  return out;
}

export async function influencerOverview(userId: string) {
  const prof: any = (await db.execute(sql`SELECT ap.*, u.email, u.first_name, u.last_name FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id WHERE ap.user_id = ${userId} AND ap.is_active = TRUE`)).rows[0];
  if (!prof) return null;
  const code: any = (await db.execute(sql`SELECT full_code, customer_discount_pct FROM influencer_discount_variants WHERE athlete_profile_id = ${prof.id} AND UPPER(full_code) = UPPER(${prof.tracking_link || prof.discount_code}) LIMIT 1`)).rows[0]
    || (await db.execute(sql`SELECT full_code, customer_discount_pct FROM influencer_discount_variants WHERE athlete_profile_id = ${prof.id} AND is_active = TRUE LIMIT 1`)).rows[0];
  const rows = await commissionRows(prof.id);
  const t = totals(rows);
  const credit = await getCredit(userId);
  const creditHistory = credit ? (await db.execute(sql`SELECT r.created_at AS at, r.kind, r.amount, r.balance_after AS "balanceAfter", r.note, o.order_number AS "orderNumber"
    FROM gift_voucher_redemptions r LEFT JOIN customer_orders o ON o.id = r.order_id WHERE r.voucher_id = ${credit.id} ORDER BY r.id DESC LIMIT 30`)).rows : [];
  const payouts: any[] = (await db.execute(sql`SELECT id, amount, status, method, paypal_email AS "paypalEmail", paypal_status AS "paypalStatus", paypal_message AS "paypalMessage", requested_at AS "requestedAt", processed_at AS "processedAt", reference, admin_note AS "adminNote", paid_via AS "paidVia" FROM influencer_payouts WHERE athlete_profile_id = ${prof.id} ORDER BY id DESC LIMIT 50`)).rows as any[];
  const itemMap = await itemsForOrders(rows.map((r) => r.order_id));
  for (const po of payouts) po.orders = rows.filter((r) => r.payout_id === po.id).map((r) => ({ orderNumber: r.order_number, date: r.order_date, commission: Number(r.commission_amount), customer: r.customer_name }));
  const customers = new Set(rows.filter((r) => r.state !== "reversed" && r.state !== "review").map((r) => String(r.customer_key || r.order_number))).size;
  const openPayout = (payouts as any[]).find((p) => ["requested", "processing", "failed"].includes(p.status)) || null;
  const nextRelease: any = rows.filter((r) => r.state === "pending").map((r) => new Date(r.available_on).getTime()).sort((a, b) => a - b)[0];
  const pct = Number(code?.customer_discount_pct ?? DEFAULT_CUSTOMER_PCT);
  return {
    program: { poolPct: POOL_PCT, minCashout: MIN_CASHOUT, coolingDays: COOLING_DAYS, starterCredit: STARTER_CREDIT },
    profile: { id: prof.id, firstName: prof.first_name, lastName: prof.last_name, email: prof.email, sport: prof.sport, bio: prof.bio, instagram: prof.instagram, tiktok: prof.tiktok, youtube: prof.youtube, profileImageUrl: prof.profile_image_url, garmentDropEligible: !!prof.garment_drop_eligible, joinedAt: prof.joined_at, trackingLink: prof.tracking_link, linkClicks: Number(prof.tracking_link_clicks) || 0, paypalEmail: prof.paypal_email || null, weeklyEmail: !prof.weekly_email_optout },
    code: { code: code?.full_code || prof.tracking_link, customerPct: pct, commissionPct: POOL_PCT - pct },
    credit: credit ? { balance: credit.balance, initial: credit.initial, history: creditHistory } : { balance: 0, initial: 0, history: [] },
    earnings: { ...t, nextReleaseAt: nextRelease ? new Date(nextRelease).toISOString() : null },
    stats: { orders: t.orders, customers, sales: t.sales, discountGiven: t.discountGiven, linkClicks: Number(prof.tracking_link_clicks) || 0 },
    canCashOut: t.available >= MIN_CASHOUT && !openPayout,
    openPayout,
    sales: rows.map((r) => ({ id: r.id, date: r.order_date, orderNumber: r.order_number, orderStatus: r.order_status, payoutId: r.payout_id, paidOn: r.payout_status === "paid" ? r.payout_paid_at : null, items: itemMap[r.order_id] || [], customer: r.customer_name, orderValue: Number(r.order_subtotal), discount: Number(r.customer_discount), customerPct: r.customer_pct, commissionPct: r.commission_pct, commission: Number(r.commission_amount), state: r.state, availableOn: r.available_on })),
    payouts,
  };
}

// ───────────────────────────── cash-out ─────────────────────────────

const EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
export type CashoutInput = { method: "paypal" | "bank"; paypalEmail?: string; details?: string };

export async function requestCashout(userId: string, input: CashoutInput | string): Promise<{ ok: boolean; error?: string; amount?: number; payoutId?: number; profileName?: string; email?: string; method?: string; destination?: string }> {
  const inp: CashoutInput = typeof input === "string" ? { method: "bank", details: input } : input;
  const method = inp.method === "paypal" ? "paypal" : "bank";
  let paypalEmail: string | null = null, d = String(inp.details || "").trim();
  if (method === "paypal") {
    paypalEmail = String(inp.paypalEmail || "").trim().toLowerCase();
    if (!EMAIL_OK.test(paypalEmail) || paypalEmail.length > 120) return { ok: false, error: "Please give a valid PayPal email address." };
    d = `PayPal: ${paypalEmail}`;
  } else {
    if (d.length < 5) return { ok: false, error: "Please tell us how to pay you (bank name on account, sort code and account number)." };
    if (d.length > 600) return { ok: false, error: "That is too long. Please keep it short." };
  }
  try {
    return await db.transaction(async (tx) => {
      const prof: any = (await tx.execute(sql`SELECT ap.id, u.first_name, u.last_name, u.email FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id WHERE ap.user_id = ${userId} AND ap.is_active = TRUE FOR UPDATE OF ap`)).rows[0];
      if (!prof) return { ok: false, error: "Influencer account not found" };
      const open: any = (await tx.execute(sql`SELECT id FROM influencer_payouts WHERE athlete_profile_id = ${prof.id} AND status IN ('requested','processing','failed')`)).rows[0];
      if (open) return { ok: false, error: "You already have a cash-out waiting to be paid." };
      const rows = (await tx.execute(sql`SELECT c.id, c.commission_amount FROM influencer_commissions c JOIN customer_orders o ON o.id = c.order_id
        WHERE c.athlete_profile_id = ${prof.id} AND c.payout_id IS NULL AND o.is_paid = TRUE AND o.status NOT IN ('cancelled','refunded')
          AND o.order_date + ${COOL} <= NOW() AND c.commission_amount <= c.order_subtotal * ${POOL_PCT} / 100.0 + 0.01 FOR UPDATE OF c`)).rows as any[];
      const amount = r2(rows.reduce((n, r) => n + Number(r.commission_amount), 0));
      if (amount < MIN_CASHOUT) return { ok: false, error: `You can cash out once £${MIN_CASHOUT} of your earnings is available. You have ${money(amount)} available.` };
      const p: any = (await tx.execute(sql`INSERT INTO influencer_payouts (athlete_profile_id, amount, status, payout_details, method, paypal_email) VALUES (${prof.id}, ${amount}, 'requested', ${d}, ${method}, ${paypalEmail}) RETURNING id`)).rows[0];
      for (const r of rows) await tx.execute(sql`UPDATE influencer_commissions SET payout_id = ${p.id} WHERE id = ${r.id} AND payout_id IS NULL`);
      if (paypalEmail) await tx.execute(sql`UPDATE athlete_profiles SET paypal_email = ${paypalEmail} WHERE id = ${prof.id}`);
      return { ok: true, amount, payoutId: p.id as number, profileName: `${prof.first_name || ""} ${prof.last_name || ""}`.trim(), email: prof.email as string, method, destination: d };
    });
  } catch (e: any) { console.error("[Influencer] cashout failed:", e?.message || e); return { ok: false, error: "Something went wrong. Please try again." }; }
}

export async function adminPayouts() {
  return (await db.execute(sql`SELECT p.id, p.amount, p.status, p.method, p.payout_details AS "payoutDetails", p.paypal_email AS "paypalEmail", p.paypal_batch_id AS "paypalBatchId", p.paypal_status AS "paypalStatus", p.paypal_message AS "paypalMessage", p.attempts, p.paid_via AS "paidVia",
      p.requested_at AS "requestedAt", p.processed_at AS "processedAt", p.reference, p.admin_note AS "adminNote", p.athlete_profile_id AS "profileId",
      u.first_name AS "firstName", u.last_name AS "lastName", u.email, ap.tracking_link AS code,
      (SELECT COUNT(*) FROM influencer_commissions c WHERE c.payout_id = p.id)::int AS orders
    FROM influencer_payouts p JOIN athlete_profiles ap ON ap.id = p.athlete_profile_id JOIN users u ON u.id = ap.user_id ORDER BY (p.status IN ('requested','processing','failed')) DESC, p.id DESC LIMIT 200`)).rows;
}

export async function resolvePayout(id: number, status: "paid" | "rejected", who: string, reference: string | null, note: string | null): Promise<{ ok: boolean; error?: string; email?: string; amount?: number; name?: string }> {
  if (!["paid", "rejected"].includes(status)) return { ok: false, error: "Status must be paid or rejected" };
  return db.transaction(async (tx) => {
    const cur: any = (await tx.execute(sql`SELECT p.*, u.email, u.first_name FROM influencer_payouts p JOIN athlete_profiles ap ON ap.id = p.athlete_profile_id JOIN users u ON u.id = ap.user_id WHERE p.id = ${id} FOR UPDATE OF p`)).rows[0];
    if (!cur) return { ok: false, error: "Cash-out not found" };
    const open = ["requested", "failed", "processing"];
    if (!open.includes(cur.status)) return { ok: false, error: `This cash-out is already marked ${cur.status}` };
    if (status === "rejected" && cur.status === "processing") return { ok: false, error: "This payment is with PayPal. Check its status first, or mark it paid if PayPal has sent it." };
    await tx.execute(sql`UPDATE influencer_payouts SET status = ${status}, processed_at = NOW(), processed_by = ${who}, reference = COALESCE(${reference}, reference), admin_note = ${note}, paid_via = COALESCE(paid_via, ${status === "paid" ? "manual" : null}) WHERE id = ${id}`);
    // declined: the earnings go back to "available" so the influencer can ask again
    if (status === "rejected") await tx.execute(sql`UPDATE influencer_commissions SET payout_id = NULL WHERE payout_id = ${id}`);
    return { ok: true, email: cur.email as string, amount: Number(cur.amount), name: cur.first_name as string };
  });
}

// ───────────────────────────── one-off tidy-up of the old scheme (runs at start, safe to repeat) ─────────────────────────────

export async function migrateToSimpleProgramme() {
  const profiles = (await db.execute(sql`SELECT ap.id, ap.user_id, ap.tracking_link, ap.discount_code, ap.credit_balance FROM athlete_profiles ap WHERE ap.is_active = TRUE`)).rows as any[];
  let moved = 0;
  for (const p of profiles) {
    try {
      // 1. the credit wallet (old credit balance becomes £ balance; nothing is lost)
      const have = (await db.execute(sql`SELECT 1 FROM gift_vouchers WHERE kind = 'influencer' AND owner_user_id = ${p.user_id}`)).rows[0];
      if (!have) {
        const bal = Math.max(0, Number(p.credit_balance) || 0);
        await grantCredit(p.user_id, STARTER_CREDIT, "Influencer programme credit (spend on 1stRep products only)", p.id, bal);
        await db.execute(sql`UPDATE athlete_profiles SET credit_balance = 0 WHERE id = ${p.id}`);
        await db.execute(sql`INSERT INTO influencer_credit_transactions (athlete_profile_id, type, amount, description) VALUES (${p.id}, 'moved_to_wallet', ${-bal}, 'Moved to your 1stRep credit (spend it at checkout)')`);
        moved++;
      }
      // 2. one simple code, same % rule for every code they still have switched on
      const cur: any = (await db.execute(sql`SELECT customer_discount_pct FROM influencer_discount_variants WHERE athlete_profile_id = ${p.id} AND is_active = TRUE ORDER BY created_at LIMIT 1`)).rows[0];
      const pct = Math.max(1, Math.min(POOL_PCT, Number(cur?.customer_discount_pct) || DEFAULT_CUSTOMER_PCT));
      const slug = String(p.tracking_link || p.discount_code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (slug) {
        const main: any = (await db.execute(sql`SELECT v.id, ap.id AS owner FROM influencer_discount_variants v JOIN athlete_profiles ap ON ap.id = v.athlete_profile_id WHERE v.full_code = ${slug}`)).rows[0];
        if (!main || main.owner === p.id) await setupCode(p.id, pct, "migrated");
        // the old personal first-order code is gone (unused ones are switched off)
        await db.execute(sql`UPDATE coupons SET is_active = FALSE WHERE code = ${slug + "50"} AND COALESCE(current_uses, 0) = 0`);
      }
    } catch (e: any) { console.error("[Influencer] migration problem for profile", p.id, e?.message || e); }
  }
  if (moved) console.log(`🏆 Influencer programme: ${moved} account(s) moved to the simple scheme`);
}

// ───────────────────────────── emails ─────────────────────────────

const shell = (title: string, body: string) => `<div style="font-family:Arial,sans-serif;background:#0b0b0b;padding:24px"><div style="max-width:560px;margin:0 auto;background:#151515;border:1px solid #2a2a2a;padding:28px;color:#eee">
  <div style="color:#C9A84C;font-size:11px;letter-spacing:3px;text-transform:uppercase;font-weight:700">1stRep Influencer Programme</div>
  <h2 style="margin:10px 0 16px;color:#fff">${title}</h2>${body}<p style="color:#777;font-size:12px;margin-top:24px">1stRep &middot; 1strep.com</p></div></div>`;

export async function emailCashoutRequested(r: { amount: number; profileName?: string; email?: string; payoutId?: number }, details: string) {
  try {
    await sendEmail(ADMIN_MAILBOX, `Influencer cash-out request: ${money(r.amount)} from ${r.profileName || r.email}`, shell("New cash-out request",
      `<p>${esc(r.profileName)} (${esc(r.email)}) has asked to cash out <strong>${money(r.amount)}</strong>.</p><p style="background:#0b0b0b;padding:12px;border:1px solid #2a2a2a;white-space:pre-wrap">${esc(details)}</p><p>Open Admin &rsaquo; Influencers &rsaquo; Cash-outs. PayPal requests can be paid with one click; bank transfers are paid by hand and then marked paid.</p>`));
    if (r.email) await sendEmail(r.email, "We have your cash-out request", shell("Cash-out request received",
      `<p>Hi ${esc((r.profileName || "").split(" ")[0] || "there")},</p><p>We have your request to cash out <strong>${money(r.amount)}</strong>. We will pay you and email you when it is on its way (usually within 5 working days).</p>`));
  } catch (e) { console.error("[Influencer] cash-out email failed:", e); }
}

export async function emailCashoutResult(to: string, name: string, status: "paid" | "rejected", amount: number, ref: string | null, note: string | null) {
  try {
    if (status === "paid") await sendEmail(to, `Your ${money(amount)} cash-out has been paid`, shell("Cash-out paid", `<p>Hi ${esc(name || "there")},</p><p>We have paid your <strong>${money(amount)}</strong> cash-out.${ref ? ` Reference: <strong>${esc(ref)}</strong>.` : ""}</p>${note ? `<p>${esc(note)}</p>` : ""}<p>Thank you for being part of Team 1stRep.</p>`));
    else await sendEmail(to, "About your cash-out request", shell("Cash-out could not be paid", `<p>Hi ${esc(name || "there")},</p><p>We could not pay your ${money(amount)} cash-out request${note ? `: ${esc(note)}` : ""}. Your earnings are back in your available balance and you can ask again from your dashboard.</p>`));
  } catch (e) { console.error("[Influencer] cash-out result email failed:", e); }
}

// ───────────────────────────── routes ─────────────────────────────

const uid = (req: any): string | null => req.user?.id || req.session?.userId || null;

export function registerInfluencerProgrammeRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  app.get("/api/influencer/overview", auth, async (req: any, res) => {
    try { const o = await influencerOverview(req.user.id); if (!o) return res.status(404).json({ error: "Influencer profile not found" }); res.json(o); }
    catch (e: any) { console.error("[Influencer] overview error:", e?.message || e); res.status(500).json({ error: "Could not load your dashboard" }); }
  });

  // checkout asks this to offer "use my credit" (always 200, so a shopper who is not an influencer sees nothing)
  app.get("/api/influencer/credit", async (req: any, res) => {
    try {
      const u = uid(req); if (!u) return res.json({ has: false });
      const c = await getCredit(u);
      if (!c || c.balance <= 0.004) return res.json({ has: false });
      res.json({ has: true, code: c.code, balance: c.balance });
    } catch { res.json({ has: false }); }
  });

  app.patch("/api/influencer/code", auth, async (req: any, res) => {
    try {
      const pct = Number(req.body?.customerPct);
      if (!Number.isInteger(pct) || pct < 1 || pct > POOL_PCT) return res.status(400).json({ error: `Choose a whole number between 1 and ${POOL_PCT}` });
      const p: any = (await db.execute(sql`SELECT id FROM athlete_profiles WHERE user_id = ${req.user.id} AND is_active = TRUE`)).rows[0];
      if (!p) return res.status(403).json({ error: "Not an influencer" });
      res.json({ success: true, ...(await setupCode(p.id, pct, "influencer")) });
    } catch (e: any) { res.status(400).json({ error: e?.message || "Could not change your code" }); }
  });

  app.patch("/api/influencer/payment-method", auth, async (req: any, res) => {
    const email = String(req.body?.paypalEmail || "").trim().toLowerCase();
    if (email && (!EMAIL_OK.test(email) || email.length > 120)) return res.status(400).json({ error: "Please give a valid PayPal email address." });
    const r: any = (await db.execute(sql`UPDATE athlete_profiles SET paypal_email = ${email || null} WHERE user_id = ${req.user.id} AND is_active = TRUE RETURNING id`)).rows[0];
    if (!r) return res.status(403).json({ error: "Not an influencer" });
    res.json({ success: true, paypalEmail: email || null });
  });

  app.post("/api/influencer/cashout", auth, async (req: any, res) => {
    const b = req.body || {};
    let input: CashoutInput;
    if (b.method === "bank" || (!b.method && b.details)) input = { method: "bank", details: String(b.details || "") };
    else {
      // one click: no email in the request means "use the PayPal email I saved"
      let email = String(b.paypalEmail || "").trim();
      if (!email) email = String(((await db.execute(sql`SELECT paypal_email FROM athlete_profiles WHERE user_id = ${req.user.id}`)).rows[0] as any)?.paypal_email || "");
      input = { method: "paypal", paypalEmail: email };
    }
    const r = await requestCashout(req.user.id, input);
    if (!r.ok) return res.status(400).json({ error: r.error });
    emailCashoutRequested(r as any, String(r.destination || "")).catch(() => {});
    res.json({ success: true, amount: r.amount, method: r.method });
  });

  // ── admin ──
  app.get("/api/admin/influencer-payouts", auth, admin, async (_req, res) => { try { res.json(await adminPayouts()); } catch (e: any) { res.status(500).json({ error: "Could not load cash-outs" }); } });
  app.patch("/api/admin/influencer-payouts/:id", auth, admin, async (req: any, res) => {
    try {
      const id = Number(req.params.id); const status = String(req.body?.status || "") as any;
      const who = req.user?.email || req.user?.id || "admin";
      const r = await resolvePayout(id, status, String(who), req.body?.reference ? String(req.body.reference).slice(0, 120) : null, req.body?.note ? String(req.body.note).slice(0, 300) : null);
      if (!r.ok) return res.status(400).json({ error: r.error });
      emailCashoutResult(r.email!, r.name || "", status, r.amount!, req.body?.reference || null, req.body?.note || null).catch(() => {});
      res.json({ success: true });
    } catch (e: any) { console.error("[Influencer] resolve payout:", e?.message || e); res.status(500).json({ error: "Could not update the cash-out" }); }
  });
}

export { adminAdjustBalance };
