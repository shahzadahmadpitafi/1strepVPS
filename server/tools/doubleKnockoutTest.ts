/**
 * Double Knockout (spend-more-save-more) test:   npx tsx server/tools/doubleKnockoutTest.ts
 * Needs a STAGING database (DATABASE_URL must contain "_stg"). Part 1 is pure maths. Part 2 uses real products from the
 * staging copy: it sets a sale price on one of them, runs offers with different windows, and checks the quotes and the
 * discount-code rules. It never touches the live database.
 */
import "dotenv/config";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { storage } from "../storage";
import { priceTiers, DEFAULT_TIERS, ensureSpendOfferTables, quoteForCart, KNOCKOUT_CODE } from "../doubleKnockout";

if (!/_stg/.test(process.env.DATABASE_URL || "")) { console.error("Refusing to run: DATABASE_URL is not a staging database."); process.exit(2); }

let failed = false;
const out: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { out.push(`${ok ? "PASS" : "FAIL"}  ${name} ${detail}`); if (!ok) failed = true; };
const eq = (a: number, b: number) => Math.abs(a - b) < 0.005;

(async () => {
  // ── Part 1: the maths ──
  const T = DEFAULT_TIERS;
  let r = priceTiers([{ retail: 30, unit: 30, qty: 1 }, { retail: 50, unit: 25, qty: 1 }], T);
  check("sale item counts toward spend (30 full + 25 sale = 55 -> 15%)", r.tierPct === 15 && eq(r.qualifyingSpend, 55));
  check("discount is on the full-price item only (15% of 30 = 4.50)", eq(r.discount, 4.5), `got ${r.discount}`);
  check("next tier is 100 with 45 to go", r.next?.spend === 100 && eq(r.next.remaining, 45));
  r = priceTiers([{ retail: 49.99, unit: 49.99, qty: 1 }], T);
  check("49.99 is below the first tier, 0.01 to go", r.tierPct === 0 && r.discount === 0 && eq(r.next!.remaining, 0.01));
  r = priceTiers([{ retail: 25, unit: 25, qty: 2 }], T);
  check("exactly 50 qualifies for 15%", r.tierPct === 15 && eq(r.discount, 7.5));
  r = priceTiers([{ retail: 50, unit: 50, qty: 2 }], T);
  check("exactly 100 -> 20%", r.tierPct === 20 && eq(r.discount, 20));
  r = priceTiers([{ retail: 50, unit: 50, qty: 3 }], T);
  check("exactly 150 -> 25%, no next tier", r.tierPct === 25 && eq(r.discount, 37.5) && r.next === null);
  r = priceTiers([{ retail: 100, unit: 60, qty: 2 }], T);
  check("all sale items: counts for the tier but nothing to discount", r.tierPct === 20 && r.discount === 0);
  r = priceTiers([{ retail: 19.99, unit: 19.99, qty: 3 }], T);
  check("pence are exact (59.97 -> 15% of 59.97 = 9.00)", eq(r.discount, 9.0), `got ${r.discount}`);
  r = priceTiers([], T);
  check("empty basket is safe", r.discount === 0 && r.tierPct === 0);
  r = priceTiers([{ retail: 100, unit: 100, qty: 1 }], [{ spend: 50, pct: 95 }]);
  check("a silly percent above 90 is ignored", r.discount === 0);

  // ── Part 2: real products on staging ──
  await ensureSpendOfferTables();
  const coup: any = (await db.execute(sql`SELECT id, is_active, type, value FROM coupons WHERE code = ${KNOCKOUT_CODE}`)).rows[0];
  check("reserved coupon row exists, active, percentage 25", !!coup && coup.is_active && coup.type === "percentage" && Number(coup.value) === 25);

  const prods = (await db.execute(sql`SELECT id, retail_price, sale_price FROM products WHERE is_active AND retail_price::numeric >= 20 ORDER BY retail_price::numeric LIMIT 6`)).rows as any[];
  if (prods.length < 3) { check("need 3 products on staging", false); console.log(out.join("\n")); process.exit(1); }
  const [A, B, C] = prods;
  const saved = prods.map((p) => ({ id: p.id, sale: p.sale_price }));
  const created: number[] = [];
  let tmpCoupon: string | null = null;
  const basket = (...ps: any[]) => ps.map((p) => ({ productId: p.id, quantity: 1, size: null as any, color: null as any }));
  try {
    await db.execute(sql`UPDATE products SET sale_price = NULL WHERE id IN (${A.id}, ${B.id}, ${C.id})`);
    await db.execute(sql`UPDATE spend_offers SET status = 'cancelled' WHERE status = 'armed'`);

    let q: any = await quoteForCart(basket(A, B));
    check("no offer running -> quote inactive", q.active === false);
    let v: any = await storage.validateCoupon(KNOCKOUT_CODE, 100, undefined, basket(A, B) as any);
    check("no offer running -> code is refused", v.valid === false && /not running/i.test(v.error || ""), v.error);

    const mk = async (startMin: number, endMin: number, status = "armed") => {
      const r: any = (await db.execute(sql`INSERT INTO spend_offers (name, starts_at, ends_at, tiers, status) VALUES ('TEST offer', NOW() + (${startMin}::int * INTERVAL '1 minute'), NOW() + (${endMin}::int * INTERVAL '1 minute'), ${JSON.stringify(DEFAULT_TIERS)}::jsonb, ${status}) RETURNING id`)).rows[0];
      created.push(r.id); return r.id as number;
    };
    const future = await mk(60, 120);
    q = await quoteForCart(basket(A, B));
    check("offer that starts in the future is not active", q.active === false);
    await db.execute(sql`UPDATE spend_offers SET status = 'cancelled' WHERE id = ${future}`);
    const ended = await mk(-120, -60);
    q = await quoteForCart(basket(A, B));
    check("offer that has ended is not active", q.active === false);
    await db.execute(sql`UPDATE spend_offers SET status = 'cancelled' WHERE id = ${ended}`);
    const draft = await mk(-10, 60, "draft");
    q = await quoteForCart(basket(A, B));
    check("a draft offer is not active", q.active === false);
    await db.execute(sql`UPDATE spend_offers SET status = 'cancelled' WHERE id = ${draft}`);

    await mk(-10, 60);
    const ra = Number(A.retail_price), rb = Number(B.retail_price), rc = Number(C.retail_price);
    // B on sale at 50% of retail
    const saleB = Math.round(rb * 50) / 100;
    await db.execute(sql`UPDATE products SET sale_price = ${saleB.toFixed(2)} WHERE id = ${B.id}`);
    q = await quoteForCart(basket(A, B, C));
    const spend = ra + saleB + rc;
    const expTier = priceTiers([{ retail: ra, unit: ra, qty: 1 }, { retail: rb, unit: saleB, qty: 1 }, { retail: rc, unit: rc, qty: 1 }], DEFAULT_TIERS);
    check("quote uses real DB prices (sale item counted at sale price)", q.active && q.applies && eq(q.qualifyingSpend, Math.round(spend * 100) / 100), `got ${q.qualifyingSpend} want ${spend.toFixed(2)}`);
    check("quote discount equals the maths", eq(q.discount, expTier.discount), `got ${q.discount} want ${expTier.discount}`);
    check("sale item is NOT discounted again", eq(q.fullPriceValue, ra + rc), `got ${q.fullPriceValue}`);

    v = await storage.validateCoupon("doubleknockout", spend, undefined, basket(A, B, C) as any);
    check("code works (any case) and returns the server's amount", v.valid === true && eq(v.discountAmount, expTier.discount), JSON.stringify(v).slice(0, 120));
    check("returned coupon is the real row (id present)", v.valid && v.coupon?.id === coup.id);
    v = await storage.validateCoupon(KNOCKOUT_CODE, spend, undefined, undefined);
    check("code without a basket is refused (never trusts the browser)", v.valid === false);
    v = await storage.validateCoupon(KNOCKOUT_CODE, 5, undefined, basket(A) as any);
    const small = ra < 50 ? "below" : "at/above";
    check(`one item (${small} £50) gives a sensible answer`, ra < 50 ? v.valid === false && /Spend £/.test(v.error || "") : v.valid === true);
    const reseller = [{ ...basket(A, B, C)[0], storefrontSlug: "some-shop" }, ...basket(B, C)];
    q = await quoteForCart(reseller as any);
    check("a reseller / storefront item switches the offer off", q.active === true && q.applies === false);
    v = await storage.validateCoupon(KNOCKOUT_CODE, spend, undefined, reseller as any);
    check("... and the code is refused for that basket", v.valid === false);

    // ── an ordinary percentage code while the offer runs: sale items are not reduced again ──
    const code = "TESTPCT" + Date.now().toString(36).toUpperCase();
    await db.execute(sql`INSERT INTO coupons (code, type, value, minimum_order_total, start_date, end_date, max_uses_per_customer, is_active) VALUES (${code}, 'percentage', 10, 0, '2020-01-01', '2099-01-01', NULL, TRUE)`);
    tmpCoupon = code;
    v = await storage.validateCoupon(code, spend, undefined, basket(A, B, C) as any);
    check("10% code during the offer applies to full-price items only", v.valid && eq(v.discountAmount, (ra + rc) * 0.1), `got ${v.discountAmount} want ${((ra + rc) * 0.1).toFixed(2)}`);
    v = await storage.validateCoupon(code, spend, undefined, undefined);
    check("10% code with no basket info behaves as before (whole subtotal)", v.valid && eq(v.discountAmount, spend * 0.1));
    // ── the order the customer completes after paying: a forged discount from the browser is capped by the server ──
    if (process.env.PORT && process.env.PORT !== "5000") {
      const BASE = "http://127.0.0.1:" + process.env.PORT;
      const items = [A, B, C].map((p) => ({ productId: p.id, quantity: 1, size: null, color: null, name: "Test item", price: p.retail_price }));
      const info = { firstName: "Knockout", lastName: "Tester", email: "voucher-test@example.com", phone: "", address: "1 Test Street", city: "Testville", postalCode: "T1 1ST", country: "UK" };
      const forged = 60;
      const rr = await fetch(BASE + "/api/orders/create-confirmed", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        customerInfo: info, cartItems: items, subtotal: spend, shipping: 0, total: spend - forged, paymentMethod: "square", squarePaymentId: "FAKE-KO-" + Date.now(),
        coupon: { id: coup.id, code: KNOCKOUT_CODE, discountAmount: forged, shippingDiscountAmount: 0 } }) });
      const ord: any = (await db.execute(sql`SELECT id, discount_amount FROM customer_orders WHERE customer_first_name = 'Knockout' AND lower(customer_email) = 'voucher-test@example.com' ORDER BY order_date DESC LIMIT 1`)).rows[0];
      check("order is saved after payment", rr.status === 201 && !!ord, "(status " + rr.status + ")");
      check("a forged £" + forged + " discount is capped to what the offer allows", !!ord && eq(Number(ord.discount_amount), expTier.discount), `saved ${ord?.discount_amount} want ${expTier.discount}`);
      if (ord) {
        await db.execute(sql`DELETE FROM coupon_redemptions WHERE order_id = ${ord.id}`);
        await db.execute(sql`UPDATE coupons SET current_uses = GREATEST(current_uses - 1, 0) WHERE id = ${coup.id}`);
        await db.execute(sql`DELETE FROM customer_order_status_history WHERE order_id = ${ord.id}`);
        await db.execute(sql`DELETE FROM customer_order_items WHERE order_id = ${ord.id}`);
        await db.execute(sql`DELETE FROM customer_orders WHERE id = ${ord.id}`);
      }
      await db.execute(sql`DELETE FROM admin_notifications WHERE created_at > NOW() - INTERVAL '10 minutes' AND message LIKE '%Knockout Tester%'`);
    } else out.push("SKIP  create-confirmed cap (set PORT to the staging server's port to run it)");
    await db.execute(sql`UPDATE spend_offers SET status = 'cancelled' WHERE status = 'armed'`);
    v = await storage.validateCoupon(code, spend, undefined, basket(A, B, C) as any);
    check("after the offer ends the 10% code is back to the whole basket", v.valid && eq(v.discountAmount, spend * 0.1), `got ${v.discountAmount}`);
    v = await storage.validateCoupon(KNOCKOUT_CODE, spend, undefined, basket(A, B, C) as any);
    check("after the offer ends the reserved code is refused again", v.valid === false);
  } finally {
    for (const id of created) await db.execute(sql`DELETE FROM spend_offers WHERE id = ${id}`);
    if (tmpCoupon) await db.execute(sql`DELETE FROM coupons WHERE code = ${tmpCoupon}`);
    for (const s of saved) await db.execute(sql`UPDATE products SET sale_price = ${s.sale} WHERE id = ${s.id}`);
  }
  console.log(out.join("\n"));
  console.log(failed ? "\nSOME CHECKS FAILED" : `\nALL ${out.length} CHECKS PASSED`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(out.join("\n")); console.error(e); process.exit(1); });
