/**
 * "Spend more, save more" offers for the website (the Boxing Day "Double Knockout": spend £50+ 15%, £100+ 20%, £150+ 25%).
 *
 * How it works
 *  - The qualifying spend is everything in the basket at the price the customer pays (sale items COUNT).
 *  - The discount is the tier percentage taken off the FULL-PRICE items only (items with no sale price).
 *  - It rides on the normal discount-code plumbing: the checkout silently applies one reserved code (DOUBLEKNOCKOUT),
 *    the server prices it from the basket (never from the browser) in storage.validateCoupon, so card, PayPal, order
 *    saving, usage counts and the underpayment guard all keep working unchanged.
 *  - Only one discount code at a time, so it does not stack with influencer codes or referral codes. Gift vouchers
 *    are payment, not discount, and still work.
 *  - While an offer is running, percentage discount codes no longer reduce sale-priced items ("no further reductions on sale items").
 *  - Website orders only: any reseller / storefront item in the basket switches the offer off. Tills never see it.
 *
 * Status of an offer: draft -> armed (switches on and off by itself between starts_at and ends_at) -> cancelled
 */
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";

export const KNOCKOUT_CODE = "DOUBLEKNOCKOUT";

export type Tier = { spend: number; pct: number };
export interface QuoteItem {
  productId: string;
  quantity: number;
  size?: string | null;
  color?: string | null;
  storefrontSlug?: string | null;
  resellerId?: string | null;
}
export interface PricedLine { retail: number; unit: number; qty: number }

export const DEFAULT_TIERS: Tier[] = [{ spend: 50, pct: 15 }, { spend: 100, pct: 20 }, { spend: 150, pct: 25 }];

const pounds = (pence: number) => Math.round(pence) / 100;

/** Pure maths (no database) so it can be tested on its own. All sums are in whole pence. */
export function priceTiers(lines: PricedLine[], tiersIn: Tier[]) {
  const tiers = [...tiersIn].filter((t) => t.spend > 0 && t.pct > 0 && t.pct <= 90).sort((a, b) => a.spend - b.spend);
  let spendP = 0;
  let fullPriceP = 0;
  for (const l of lines) {
    if (!(l.qty > 0) || !(l.unit >= 0) || !(l.retail > 0)) continue;
    const unitP = Math.round(l.unit * 100);
    const retailP = Math.round(l.retail * 100);
    spendP += unitP * l.qty;
    if (unitP >= retailP) fullPriceP += retailP * l.qty; // not on sale
  }
  let hit: Tier | null = null;
  for (const t of tiers) if (spendP >= Math.round(t.spend * 100)) hit = t;
  const next = tiers.find((t) => Math.round(t.spend * 100) > spendP) || null;
  const discountP = hit ? Math.round((fullPriceP * hit.pct) / 100) : 0;
  return {
    qualifyingSpend: pounds(spendP),
    fullPriceValue: pounds(fullPriceP),
    tierPct: hit ? hit.pct : 0,
    discount: pounds(discountP),
    next: next ? { spend: next.spend, pct: next.pct, remaining: pounds(Math.round(next.spend * 100) - spendP) } : null,
  };
}

export async function ensureSpendOfferTables() {
  await db.execute(sql`CREATE TABLE IF NOT EXISTS spend_offers (
    id SERIAL PRIMARY KEY, name TEXT NOT NULL, starts_at TIMESTAMPTZ NOT NULL, ends_at TIMESTAMPTZ NOT NULL,
    tiers JSONB NOT NULL, status TEXT NOT NULL DEFAULT 'draft', created_by VARCHAR, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
  // The reserved code needs a real (always active) coupon row so the rest of checkout can record and count it.
  // Whether it works is decided by the offer window in validateCoupon, not by this row. 25 = the biggest tier, used by
  // the underpayment guard as the most this code could ever take off.
  await db.execute(sql`INSERT INTO coupons (code, description, type, value, minimum_order_total, start_date, end_date, max_uses_per_customer, is_active)
    VALUES ('DOUBLEKNOCKOUT', 'System code for the spend-more-save-more offer. Do not edit or delete. It switches itself on and off with the offer.', 'percentage', 25, 0, '2020-01-01', '2099-12-31', NULL, TRUE)
    ON CONFLICT (code) DO NOTHING`);
}

export async function getActiveOffer(): Promise<{ id: number; name: string; startsAt: string; endsAt: string; tiers: Tier[] } | null> {
  try {
    const r: any = (await db.execute(sql`SELECT id, name, starts_at, ends_at, tiers FROM spend_offers WHERE status = 'armed' AND starts_at <= NOW() AND ends_at > NOW() ORDER BY id DESC LIMIT 1`)).rows[0];
    if (!r) return null;
    const tiers: Tier[] = (Array.isArray(r.tiers) ? r.tiers : []).map((t: any) => ({ spend: Number(t.spend), pct: Number(t.pct) })).filter((t: Tier) => t.spend > 0 && t.pct > 0);
    if (tiers.length === 0) return null;
    return { id: r.id, name: r.name, startsAt: new Date(r.starts_at).toISOString(), endsAt: new Date(r.ends_at).toISOString(), tiers };
  } catch { return null; }
}

/** An armed offer that has not started yet but starts within the next 3 days (drives the "starts at midnight" teaser banner). */
export async function getUpcomingOffer(): Promise<{ id: number; name: string; startsAt: string; endsAt: string; tiers: Tier[] } | null> {
  try {
    const r: any = (await db.execute(sql`SELECT id, name, starts_at, ends_at, tiers FROM spend_offers WHERE status = 'armed' AND starts_at > NOW() AND starts_at <= NOW() + INTERVAL '3 days' AND ends_at > starts_at ORDER BY starts_at LIMIT 1`)).rows[0];
    if (!r) return null;
    const tiers: Tier[] = (Array.isArray(r.tiers) ? r.tiers : []).map((t: any) => ({ spend: Number(t.spend), pct: Number(t.pct) })).filter((t: Tier) => t.spend > 0 && t.pct > 0);
    if (tiers.length === 0) return null;
    return { id: r.id, name: r.name, startsAt: new Date(r.starts_at).toISOString(), endsAt: new Date(r.ends_at).toISOString(), tiers };
  } catch { return null; }
}

/** Turns basket items into priced lines using the REAL database prices. Returns null when the offer cannot apply to this basket. */
export async function loadLines(items: QuoteItem[]): Promise<PricedLine[] | null> {
  const lines: PricedLine[] = [];
  for (const it of items || []) {
    const qty = Math.max(1, parseInt(String(it.quantity)) || 1);
    if (!it.productId) continue;
    if (it.storefrontSlug || it.resellerId) return null; // reseller / storefront baskets never get website offers
    const row: any = (await db.execute(sql`SELECT p.retail_price, p.sale_price, v.sale_price AS vsale
      FROM products p
      LEFT JOIN product_variants v ON v.product_id = p.id AND v.size IS NOT DISTINCT FROM ${it.size ?? null} AND v.color IS NOT DISTINCT FROM ${it.color ?? null}
      WHERE p.id = ${it.productId} LIMIT 1`)).rows[0];
    if (!row) continue;
    const retail = parseFloat(row.retail_price);
    let unit = retail;
    const vs = row.vsale ? parseFloat(row.vsale) : NaN, ps = row.sale_price ? parseFloat(row.sale_price) : NaN;
    if (!isNaN(vs) && vs > 0 && vs < retail) unit = vs; else if (!isNaN(ps) && ps > 0 && ps < retail) unit = ps; // same rule as checkout
    lines.push({ retail, unit, qty });
  }
  return lines;
}

export async function quoteForCart(items: QuoteItem[]) {
  const offer = await getActiveOffer();
  if (!offer) return { active: false as const };
  const lines = await loadLines(items);
  if (lines === null) return { active: true as const, applies: false, name: offer.name, endsAt: offer.endsAt, tiers: offer.tiers };
  return { active: true as const, applies: true, name: offer.name, endsAt: offer.endsAt, tiers: offer.tiers, ...priceTiers(lines, offer.tiers) };
}

/** Used by storage.validateCoupon when the reserved code is entered / auto-applied. */
export async function knockoutCouponResult(items: QuoteItem[] | undefined, getCouponByCode: (c: string) => Promise<any>) {
  if (!items || items.length === 0) return { valid: false, error: "This offer is worked out from your basket." };
  const q: any = await quoteForCart(items);
  if (!q.active) return { valid: false, error: "This offer is not running right now." };
  if (!q.applies) return { valid: false, error: "This offer is for website orders only." };
  if (!(q.discount > 0)) {
    return { valid: false, error: q.next ? `Spend £${q.next.remaining.toFixed(2)} more to unlock ${q.next.pct}% off full-price items.` : "There are no full-price items in your basket for this offer." };
  }
  const coupon = await getCouponByCode(KNOCKOUT_CODE);
  if (!coupon) return { valid: false, error: "This offer is not available." };
  return { valid: true, coupon, discountAmount: q.discount, shippingDiscountAmount: 0 };
}

/** While an offer runs, a percentage discount code only reduces FULL-PRICE items. Returns that base, or null when not applicable. */
export async function fullPriceBaseWhileOfferRuns(items: QuoteItem[] | undefined): Promise<number | null> {
  if (!items || items.length === 0) return null;
  if (!(await getActiveOffer())) return null;
  const lines = await loadLines(items);
  if (!lines) return null;
  return priceTiers(lines, [{ spend: 0.01, pct: 1 }]).fullPriceValue;
}

export function registerSpendOfferRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  // Public: is an offer running, and what are the tiers? (drives the banner)
  app.get("/api/spend-offer", async (_req, res) => {
    const o = await getActiveOffer();
    res.setHeader("Cache-Control", "public, max-age=20");
    if (o) return res.json({ active: true, name: o.name, startsAt: o.startsAt, endsAt: o.endsAt, tiers: o.tiers });
    // not started yet: the website can show a "starts at midnight" teaser, but no discount exists until it starts
    const u = await getUpcomingOffer();
    res.json(u ? { active: false, upcoming: true, name: u.name, startsAt: u.startsAt, endsAt: u.endsAt, tiers: u.tiers } : { active: false });
  });

  // Public: what does this basket get? (drives the "spend £X more" message in the basket)
  app.post("/api/spend-offer/quote", async (req, res) => {
    try {
      const items: QuoteItem[] = (Array.isArray(req.body?.cartItems) ? req.body.cartItems : []).slice(0, 100).map((i: any) => ({
        productId: String(i.productId || ""), quantity: i.quantity, size: i.size ?? null, color: i.color ?? null, storefrontSlug: i.storefrontSlug ?? null, resellerId: i.resellerId ?? null,
      }));
      res.json(await quoteForCart(items));
    } catch { res.json({ active: false }); }
  });

  app.get("/api/admin/spend-offers", auth, admin, async (_req, res) => {
    res.json((await db.execute(sql`SELECT * FROM spend_offers ORDER BY id DESC LIMIT 20`)).rows);
  });
  app.post("/api/admin/spend-offers", auth, admin, async (req, res) => {
    try {
      const b = req.body || {};
      const start = new Date(b.startsAt), end = new Date(b.endsAt);
      if (isNaN(+start) || isNaN(+end) || end <= start) return res.status(400).json({ error: "Start and end times are not valid" });
      const tiers: Tier[] = (Array.isArray(b.tiers) ? b.tiers : DEFAULT_TIERS).map((t: any) => ({ spend: Number(t.spend), pct: Number(t.pct) }));
      if (tiers.length === 0 || tiers.some((t) => !(t.spend > 0) || !(t.pct > 0 && t.pct <= 90))) return res.status(400).json({ error: "Each tier needs a spend above 0 and a percent between 1 and 90" });
      const r: any = (await db.execute(sql`INSERT INTO spend_offers (name, starts_at, ends_at, tiers, created_by) VALUES (${String(b.name || "Spend more, save more")}, ${start.toISOString()}, ${end.toISOString()}, ${JSON.stringify(tiers)}::jsonb, ${req.user!.id}) RETURNING id`)).rows[0];
      res.json({ id: r.id });
    } catch (e: any) { res.status(400).json({ error: e?.message || "Could not create" }); }
  });
  app.post("/api/admin/spend-offers/:id/arm", auth, admin, async (req, res) => {
    const r: any = await db.execute(sql`UPDATE spend_offers SET status = 'armed' WHERE id = ${parseInt(req.params.id)} AND status = 'draft' AND ends_at > NOW()`);
    if (!r.rowCount) return res.status(409).json({ error: "Only a draft that has not already ended can be armed" });
    res.json({ success: true });
  });
  app.post("/api/admin/spend-offers/:id/cancel", auth, admin, async (req, res) => {
    await db.execute(sql`UPDATE spend_offers SET status = 'cancelled' WHERE id = ${parseInt(req.params.id)}`);
    res.json({ success: true });
  });
}
