/**
 * Qanzak Global share report (read-only).
 *
 * Agreement: Qanzak Global receives 10% of 1stRep product sales, starting Wednesday 23 December 2026.
 * This is a REPORT ONLY: it records nothing, pays nothing and changes no order.
 *
 * What counts: paid orders (not cancelled / refunded) placed on or after the start date, on any channel, but only the
 * lines that are 1stRep catalogue products. Lines for a reseller's or vendor's own goods (e.g. protein bars, energy
 * drinks sold through a reseller till) are left out. Shipping and VAT are not counted.
 *
 * Two figures are shown for every order:
 *  - "after discounts": what the customer actually paid for the 1stRep lines (order discounts, vouchers and credit
 *    are spread across the lines in proportion to their value). This is the headline figure.
 *  - "before discounts": the full price of the 1stRep lines.
 */
import type { Express, RequestHandler } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";

export const QANZAK_RATE_PCT = 10;
export const QANZAK_DEFAULT_START = "2026-12-23";

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export function registerQanzakShareRoutes(app: Express, auth: RequestHandler, admin: RequestHandler) {
  app.get("/api/admin/qanzak-share", auth, admin, async (req, res) => {
    try {
      const fromRaw = String(req.query.from || QANZAK_DEFAULT_START);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fromRaw) || isNaN(+new Date(fromRaw))) return res.status(400).json({ error: "Start date is not valid" });

      const rows = (await db.execute(sql`
        WITH lines AS (
          SELECT o.id, o.order_number, o.order_date, COALESCE(o.channel, 'website') AS channel,
                 o.total_amount::numeric AS total, o.shipping_cost::numeric AS ship, o.tax_amount::numeric AS tax,
                 COALESCE(sum(i.total_price::numeric) FILTER (WHERE i.product_id IS NOT NULL AND i.vendor_product_id IS NULL), 0) AS own_gross,
                 COALESCE(sum(i.total_price::numeric), 0) AS all_gross,
                 COALESCE(sum(i.quantity) FILTER (WHERE i.product_id IS NOT NULL AND i.vendor_product_id IS NULL), 0)::int AS own_units
          FROM customer_orders o
          JOIN customer_order_items i ON i.order_id = o.id
          WHERE o.is_paid = true
            AND o.status::text NOT IN ('cancelled', 'refunded', 'pending')
            AND o.order_date >= ${fromRaw}::timestamp
            AND lower(o.customer_email) NOT LIKE '%@example.com'
          GROUP BY o.id
        )
        SELECT id, order_number, order_date, channel, own_units,
               round(own_gross, 2)::float AS before_discounts,
               round(CASE WHEN all_gross > 0 THEN own_gross / all_gross * GREATEST(total - ship - tax, 0) ELSE 0 END, 2)::float AS after_discounts
        FROM lines WHERE own_gross > 0 ORDER BY order_date DESC`)).rows as any[];

      const byChannel = new Map<string, { channel: string; orders: number; before: number; after: number }>();
      let before = 0, after = 0, units = 0;
      for (const r of rows) {
        before += r.before_discounts; after += r.after_discounts; units += r.own_units;
        const c = byChannel.get(r.channel) || { channel: r.channel, orders: 0, before: 0, after: 0 };
        c.orders++; c.before += r.before_discounts; c.after += r.after_discounts;
        byChannel.set(r.channel, c);
      }
      const rate = QANZAK_RATE_PCT / 100;
      res.json({
        from: fromRaw,
        ratePct: QANZAK_RATE_PCT,
        orders: rows.length,
        units,
        salesAfterDiscounts: r2(after),
        salesBeforeDiscounts: r2(before),
        shareAfterDiscounts: r2(after * rate),
        shareBeforeDiscounts: r2(before * rate),
        channels: Array.from(byChannel.values()).map((c) => ({ ...c, before: r2(c.before), after: r2(c.after), share: r2(c.after * rate) })).sort((a, b) => b.after - a.after),
        orderList: rows.map((r) => ({
          orderNumber: r.order_number, date: r.order_date, channel: r.channel, units: r.own_units,
          before: r.before_discounts, after: r.after_discounts, share: r2(r.after_discounts * rate),
        })),
        generatedAt: new Date().toISOString(),
      });
    } catch (e: any) { res.status(500).json({ error: e?.message || "Could not load the report" }); }
  });
}
