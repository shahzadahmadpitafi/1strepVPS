/**
 * Influencer programme end-to-end test. RUN ONLY AGAINST A COPY OF THE SITE, never the live one:
 *   DATABASE_URL=<clone db> TEST_BASE=http://127.0.0.1:5055 npx tsx server/tools/influencerProgramTest.ts
 * (it creates test users, orders, cash-outs and a test admin, and does not clean up the copy).
 *
 * Covers: wallet + code set-up, API access rules, commission maths, own-order rule, idempotency, the 14-day wait,
 * cancel/refund reversal, cash-out rules and the double-click race, admin pay/decline, spending credit at checkout
 * (owner-only, partial, put back on cancel), the real admin approval flow, and that old routes are gone.
 */
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { grantCredit, setupCode, getCredit, awardInfluencerCommission, resolvePayout, adminPayouts, influencerOverview } from "../influencerProgram";
import { restoreCancelledOrderVouchers, voucherAccounting } from "../giftVouchers";

const BASE = process.env.TEST_BASE || "http://127.0.0.1:5055";
if (!/127\.0\.0\.1|localhost/.test(BASE) || /:5000\b/.test(BASE)) { console.error("Refusing to run: TEST_BASE must be the test copy, not the live site"); process.exit(3); }
if (!/_stg\b/.test(process.env.DATABASE_URL || "")) { console.error("Refusing to run: DATABASE_URL must be the cloned test database"); process.exit(3); }

let failed = 0; const out: string[] = [];
const check = (name: string, ok: boolean, detail = "") => { const line = `${ok ? "PASS" : "FAIL"}  ${name} ${detail}`; out.push(line); console.log(line); if (!ok) failed++; };

class Client {
  jar: Record<string, string> = {};
  get cookie() { return Object.entries(this.jar).map(([k, v]) => k + "=" + v).join("; "); }
  async req(method: string, path: string, body?: any) {
    const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https", ...(this.cookie ? { Cookie: this.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual" });
    const sc = (r.headers as any).getSetCookie?.() as string[] | undefined;
    for (const c of sc || []) { const [kv] = c.split(";"); const i = kv.indexOf("="); const name = kv.slice(0, i), val = kv.slice(i + 1); if (val === "" || /Max-Age=0|Expires=Thu, 01 Jan 1970/i.test(c)) delete this.jar[name]; else this.jar[name] = val; }
    const text = await r.text(); let j: any = {}; try { j = JSON.parse(text); } catch { /* html */ }
    return { status: r.status, j, text };
  }
  get = (p: string) => this.req("GET", p);
  post = (p: string, b?: any) => this.req("POST", p, b ?? {});
  patch = (p: string, b?: any) => this.req("PATCH", p, b ?? {});
}

const PW = "TestPass!2345";
const r2 = (n: number) => Math.round(n * 100) / 100;
const mkUser = async (email: string, first: string, last: string, role: string) => {
  const hash = await bcrypt.hash(PW, 10);
  const u: any = (await db.execute(sql`INSERT INTO users (email, first_name, last_name, password, role, is_verified) VALUES (${email}, ${first}, ${last}, ${hash}, ${role}, true) RETURNING id`)).rows[0];
  return u.id as string;
};

(async () => {
  const tag = crypto.randomBytes(3).toString("hex");
  const infEmail = `infl-${tag}@example.com`, shopEmail = `shopper-${tag}@example.com`, adminEmail = `admin-${tag}@example.com`;
  const slug = ("ZZ" + tag).toUpperCase();

  const variant: any = (await db.execute(sql`SELECT v.id, v.product_id, v.size, v.color, v.stock_quantity AS stock, trim(p.name) AS name, p.retail_price AS price
      FROM product_variants v JOIN products p ON p.id = v.product_id WHERE p.is_active AND v.stock_quantity >= 12 AND p.sale_price IS NULL AND p.retail_price::numeric BETWEEN 20 AND 45 ORDER BY v.stock_quantity DESC LIMIT 1`)).rows[0];
  const price = Number(variant.price);
  const cart = [{ id: "t1", productId: variant.product_id, name: variant.name, price: String(price), quantity: 1, size: variant.size, color: variant.color }];
  const info = (email: string, first = "Anna", last = "Smith") => ({ firstName: first, lastName: last, email, phone: "", address: "1 Test Street", city: "Testville", postalCode: "T1 1ST", country: "UK" });

  // ───────────── A. wallet + code ─────────────
  const infId = await mkUser(infEmail, "Test", "Influencer", "athlete");
  const shopId = await mkUser(shopEmail, "Sam", "Shopper", "customer");
  const prof: any = (await db.execute(sql`INSERT INTO athlete_profiles (user_id, discount_code, sport, tracking_link, is_active, onboarding_completed) VALUES (${infId}, ${slug}, 'Testing', ${slug}, true, true) RETURNING id`)).rows[0];
  const w1 = await grantCredit(infId, 100, "test", prof.id);
  const w2 = await grantCredit(infId, 100, "test again", prof.id);
  const walletCount = Number(((await db.execute(sql`SELECT count(*) n FROM gift_vouchers WHERE kind = 'influencer' AND owner_user_id = ${infId}`)).rows[0] as any).n);
  check("a new influencer gets one £100 credit wallet", w1.created && (await getCredit(infId))?.balance === 100);
  check("asking for the wallet twice does not make a second one", !w2.created && walletCount === 1 && w1.code === w2.code);
  const c0 = await setupCode(prof.id, 10, "test");
  const coupon: any = (await db.execute(sql`SELECT id, type, value, is_active, end_date FROM coupons WHERE code = ${slug}`)).rows[0];
  check("the influencer's code exists as a 10% coupon (they keep 15%)", c0.code === slug && c0.customerPct === 10 && c0.commissionPct === 15 && coupon?.type === "percentage" && Number(coupon.value) === 10 && coupon.is_active === true);
  check("the code does not expire within 5 years", new Date(coupon.end_date).getTime() > Date.now() + 5 * 365 * 864e5);
  const bad = await Promise.all([0, 26, 12.5, -3].map((n) => setupCode(prof.id, n as any).then(() => false, () => true)));
  check("splits outside 1-25% (or not whole numbers) are refused", bad.every(Boolean));
  await db.execute(sql`INSERT INTO coupons (id, code, description, type, value, minimum_order_total, start_date, end_date, is_active) VALUES (gen_random_uuid(), ${"ZZSTORE" + tag.toUpperCase()}, 'Spring sale', 'percentage', '5', '0', NOW(), NOW() + INTERVAL '1 year', true)`);
  const clash = await db.execute(sql`INSERT INTO athlete_profiles (user_id, discount_code, sport, tracking_link, is_active) VALUES (${shopId}, ${"ZZSTORE" + tag.toUpperCase()}, 'x', ${"ZZSTORE" + tag.toUpperCase()}, false) RETURNING id`);
  const clashRes = await setupCode((clash.rows[0] as any).id, 10, "t").then(() => "overwrote", (e) => String(e.message));
  check("a code that is already a normal shop coupon cannot be taken over", /already used for something else/.test(clashRes), `(${clashRes})`);
  const stillStore: any = (await db.execute(sql`SELECT value, description FROM coupons WHERE code = ${"ZZSTORE" + tag.toUpperCase()}`)).rows[0];
  check("...and that shop coupon was left untouched", Number(stillStore.value) === 5 && stillStore.description === "Spring sale");
  await db.execute(sql`DELETE FROM athlete_profiles WHERE user_id = ${shopId}`);

  // ───────────── B. API + access ─────────────
  const anon = new Client(), inf = new Client(), shop = new Client(), admin = new Client();
  check("the dashboard data needs a login", (await anon.get("/api/influencer/overview")).status === 401);
  const li = await inf.post("/api/auth/influencer/login", { email: infEmail, password: PW });
  check("the influencer can log in", li.status === 200, `(${li.status})`);
  const sl = await shop.post("/api/auth/customer/login", { email: shopEmail, password: PW });
  check("a normal customer can log in", sl.status === 200, `(${sl.status})`);
  const getOv = async () => { const r = await inf.get("/api/influencer/overview"); if (!r.j.stats) throw new Error("overview failed: " + r.status + " " + r.text.slice(0, 300)); return r.j; };
  let ov = await getOv();
  check("overview: code, 10% / 15% split, £100 credit, no earnings yet", ov.code?.code === slug && ov.code.customerPct === 10 && ov.code.commissionPct === 15 && ov.credit?.balance === 100 && ov.earnings.lifetime === 0 && ov.canCashOut === false && ov.sales.length === 0, JSON.stringify({ code: ov.code, credit: ov.credit?.balance }));
  check("a normal customer has no influencer dashboard", (await shop.get("/api/influencer/overview")).status === 404);
  const pBad = await inf.patch("/api/influencer/code", { customerPct: 30 });
  check("the code split cannot be set above 25%", pBad.status === 400);
  const pOk = await inf.patch("/api/influencer/code", { customerPct: 20 });
  const cpn20: any = (await db.execute(sql`SELECT value FROM coupons WHERE code = ${slug}`)).rows[0];
  ov = await getOv();
  check("changing the split to 20% updates the coupon and the dashboard (earn 5%)", pOk.status === 200 && Number(cpn20.value) === 20 && ov.code.customerPct === 20 && ov.code.commissionPct === 5);
  await inf.patch("/api/influencer/code", { customerPct: 10 });
  const oldR = await inf.post("/api/influencer/redemptions", { type: "cash_drawdown", creditAmount: 50 }); const oldV = await inf.post("/api/influencer/discount-variants", { codeSuffix: "X", customerDiscountPct: 5, fixedCreditsPerOrder: 1 });
  check("old credit-redemption and code-variant routes no longer do anything", oldR.j.id === undefined && oldR.j.success === undefined && oldV.j.id === undefined && oldV.j.full_code === undefined, `(${oldR.status}/${oldV.status})`);
  check("still logged in after those calls", (await inf.get("/api/influencer/overview")).status === 200);

  // ───────────── C. orders with the code ─────────────
  const place = async (c: Client, email: string, over: any = {}) => {
    const body = { customerInfo: info(email, over.first || "Anna", over.last || "Smith"), cartItems: cart, subtotal: price, shipping: 0, total: price, paymentMethod: "square", squarePaymentId: "TEST-SQUARE-" + crypto.randomUUID(), coupon: { id: coupon.id, code: slug, discountAmount: +(price * 0.1).toFixed(2) }, ...over.body };
    const r = await c.post("/api/orders/create-confirmed", body);
    const o: any = r.j.order ? (await db.execute(sql`SELECT * FROM customer_orders WHERE order_number = ${r.j.order.orderNumber}`)).rows[0] : null;
    return { r, o };
  };
  const comm = async (orderId: string) => (await db.execute(sql`SELECT * FROM influencer_commissions WHERE order_id = ${orderId}`)).rows[0] as any;

  const o1 = await place(anon, `buyer1-${tag}@example.com`);
  const c1 = o1.o ? await comm(o1.o.id) : null;
  const expect1 = r2(price * 0.15);
  check("an order with the code earns the influencer 15% of the goods", !!c1 && Math.abs(Number(c1.commission_amount) - expect1) < 0.006 && c1.customer_pct === 10 && c1.commission_pct === 15 && Math.abs(Number(c1.order_subtotal) - price) < 0.006, c1 ? `(£${c1.commission_amount} of £${price})` : `(${o1.r.status} ${o1.r.j.error || ""})`);
  check("the report shows the customer as 'Anna S.' (no email)", c1?.customer_name === "Anna S.");
  const useCount: any = (await db.execute(sql`SELECT use_count FROM influencer_discount_variants WHERE full_code = ${slug}`)).rows[0];
  check("the code's use count went up", Number(useCount.use_count) === 1);
  ov = await getOv();
  check("dashboard: 1 order, 1 buyer, earning is pending (14-day wait)", ov.stats.orders === 1 && ov.stats.customers === 1 && Math.abs(ov.earnings.pending - expect1) < 0.006 && ov.earnings.available === 0 && ov.sales[0]?.state === "pending", JSON.stringify(ov.earnings));
  const again = await awardInfluencerCommission({ orderId: o1.o.id, orderNumber: o1.o.order_number, couponCode: slug, subtotal: price });
  check("recording the same order twice pays once", again.awarded === false && Number(((await db.execute(sql`SELECT count(*) n FROM influencer_commissions WHERE order_id = ${o1.o.id}`)).rows[0] as any).n) === 1);
  const own = await place(inf, infEmail);
  check("an influencer earns nothing on their own order (logged in)", !!own.o && !(await comm(own.o.id)));
  const own2 = await place(anon, infEmail.toUpperCase());
  check("...nor when using their own email as a guest", !!own2.o && !(await comm(own2.o.id)));
  const nocode = await place(anon, `buyer0-${tag}@example.com`, { body: { coupon: undefined, total: price } });
  check("an order without the code earns nothing", !!nocode.o && !(await comm(nocode.o.id)));
  const lower = await place(anon, `buyer3-${tag}@example.com`, { body: { coupon: { id: coupon.id, code: slug.toLowerCase(), discountAmount: +(price * 0.1).toFixed(2) } } });
  check("the code works in lower case too", !!lower.o && !!(await comm(lower.o.id)));

  const again1 = await place(anon, `buyer1-${tag}@example.com`, { first: "Anne", last: "Smythe" });
  ov = await getOv();
  check("the same person buying twice counts as one buyer (by email, not by name)", !!again1.o && ov.stats.orders === 3 && ov.stats.customers === 2, `(orders ${ov.stats.orders}, buyers ${ov.stats.customers})`);
  const twins = await place(anon, `twin-${tag}@example.com`, { first: "Anna", last: "Smith" });
  ov = await getOv();
  check("two different people with the same name count as two buyers", !!twins.o && ov.stats.customers === 3, `(buyers ${ov.stats.customers})`);
  await inf.patch("/api/influencer/code", { customerPct: 20 });
  const o2 = await place(anon, `buyer2-${tag}@example.com`, { first: "Bob", last: "Jones", body: { coupon: { id: coupon.id, code: slug, discountAmount: +(price * 0.2).toFixed(2) } } });
  const c2 = o2.o ? await comm(o2.o.id) : null;
  check("after moving to 20% off, new orders earn 5%", !!c2 && c2.customer_pct === 20 && c2.commission_pct === 5 && Math.abs(Number(c2.commission_amount) - r2(price * 0.05)) < 0.006);
  const c1b: any = await comm(o1.o.id);
  check("...and the earlier order keeps the 15% it was bought with", c1b.commission_pct === 15 && Math.abs(Number(c1b.commission_amount) - expect1) < 0.006);
  await inf.patch("/api/influencer/code", { customerPct: 10 });

  // 14-day wait, cancel, refund
  await db.execute(sql`UPDATE customer_orders SET order_date = NOW() - INTERVAL '15 days' WHERE id = ${o1.o.id}`);
  ov = await getOv();
  const s1 = ov.sales.find((s: any) => s.orderNumber === o1.o.order_number);
  check("after 14 days the earning becomes available", s1?.state === "available" && Math.abs(ov.earnings.available - expect1) < 0.006);
  await db.execute(sql`UPDATE customer_orders SET status = 'cancelled' WHERE id = ${o1.o.id}`);
  ov = await getOv();
  check("a cancelled order is reversed and not counted", ov.sales.find((s: any) => s.orderNumber === o1.o.order_number)?.state === "reversed" && ov.earnings.available === 0 && Math.abs(ov.earnings.reversed - expect1) < 0.006 && ov.stats.orders === 4);
  await db.execute(sql`UPDATE customer_orders SET status = 'refunded' WHERE id = ${o1.o.id}`);
  check("a refunded order is reversed too", (await inf.get("/api/influencer/overview")).j.sales.find((s: any) => s.orderNumber === o1.o.order_number)?.state === "reversed");
  await db.execute(sql`UPDATE customer_orders SET status = 'processing' WHERE id = ${o1.o.id}`);
  await db.execute(sql`UPDATE customer_orders SET is_paid = FALSE WHERE id = ${o2.o.id}`);
  await db.execute(sql`UPDATE customer_orders SET order_date = NOW() - INTERVAL '30 days' WHERE id = ${o2.o.id}`);
  check("an unpaid order never becomes available", (await inf.get("/api/influencer/overview")).j.sales.find((s: any) => s.orderNumber === o2.o.order_number)?.state === "pending");
  await db.execute(sql`UPDATE customer_orders SET is_paid = TRUE WHERE id = ${o2.o.id}`);

  // ───────────── D. cash-out ─────────────
  const lowTry = await inf.post("/api/influencer/cashout", { details: "paypal@example.com" });
  check("cash-out below £100 is refused with a clear message", lowTry.status === 400 && /£100/.test(lowTry.j.error || ""), `(${lowTry.j.error})`);
  await db.execute(sql`UPDATE influencer_commissions SET commission_amount = 70 WHERE order_id IN (${o1.o.id}, ${o2.o.id})`);
  ov = await getOv();
  check("with £140 available the cash-out button is on", ov.earnings.available === 140 && ov.canCashOut === true, JSON.stringify(ov.earnings));
  check("a cash-out needs payment details", (await inf.post("/api/influencer/cashout", { details: "" })).status === 400);
  const race = await Promise.all(Array.from({ length: 6 }, () => inf.post("/api/influencer/cashout", { details: "PayPal: infl@example.com" })));
  const wins = race.filter((x) => x.status === 200).length;
  const payoutsN = Number(((await db.execute(sql`SELECT count(*) n FROM influencer_payouts WHERE athlete_profile_id = ${prof.id}`)).rows[0] as any).n);
  check("six cash-out clicks at once make exactly one request", wins === 1 && payoutsN === 1, `(${wins} accepted, ${payoutsN} rows)`);
  ov = await getOv();
  check("after requesting: available £0, £140 requested, button off", ov.earnings.available === 0 && ov.earnings.requested === 140 && ov.canCashOut === false && ov.openPayout && Number(ov.openPayout.amount) === 140, JSON.stringify(ov.earnings));
  check("a second request while one is waiting is refused", (await inf.post("/api/influencer/cashout", { details: "again please" })).status === 400);
  const pid = ((await adminPayouts()) as any[]).find((p) => p.status === "requested" && p.email === infEmail)?.id;
  check("admin can see the request with the payment details", !!pid && ((await adminPayouts()) as any[]).find((p) => p.id === pid)?.payoutDetails.includes("infl@example.com"));
  const rej = await resolvePayout(pid, "rejected", "test-admin", null, "bank details unclear");
  ov = await getOv();
  check("declining puts the money back to available and they can ask again", rej.ok && ov.earnings.available === 140 && ov.earnings.requested === 0 && ov.canCashOut === true);
  check("a declined request cannot be 'paid' later", (await resolvePayout(pid, "paid", "test-admin", "x", null)).ok === false);
  const again2 = await inf.post("/api/influencer/cashout", { details: "PayPal: infl@example.com" });
  const pid2 = ((await adminPayouts()) as any[]).find((p) => p.status === "requested" && p.email === infEmail)?.id;
  check("they can ask again after a decline", again2.status === 200 && !!pid2);
  const paid = await resolvePayout(pid2, "paid", "test-admin", "PP-TEST-1", null);
  ov = await getOv();
  check("marking paid: £140 shows as paid out, nothing left to cash out", paid.ok && ov.earnings.paid === 140 && ov.earnings.available === 0 && ov.canCashOut === false && ov.payouts[0].status === "paid" && ov.payouts[0].reference === "PP-TEST-1");
  check("a paid request cannot be paid twice", (await resolvePayout(pid2, "paid", "test-admin", "PP-TEST-2", null)).ok === false);
  check("admin cash-out routes need an admin login", (await anon.patch(`/api/admin/influencer-payouts/${pid2}`, { status: "paid" })).status >= 401 && (await inf.get("/api/admin/influencer-payouts")).status >= 401);

  // ───────────── E. spending the £100 credit ─────────────
  const wallet = (await getCredit(infId))!;
  const chkAnon = (await anon.post("/api/vouchers/check", { code: wallet.code, remaining: 30 })).j;
  const chkShop = (await shop.post("/api/vouchers/check", { code: wallet.code, remaining: 30 })).j;
  const chkInf = (await inf.post("/api/vouchers/check", { code: wallet.code, remaining: 30 })).j;
  check("a stranger cannot use someone's credit code (not logged in)", chkAnon.valid === false && /log in/i.test(chkAnon.error || ""), `(${chkAnon.error})`);
  check("another customer's account cannot use it either", chkShop.valid === false && /different account/i.test(chkShop.error || ""), `(${chkShop.error})`);
  check("the owner can, and it covers up to what is left to pay", chkInf.valid === true && chkInf.amount === 30 && chkInf.balance === 100);
  check("checkout offers the credit only to its owner", (await inf.get("/api/influencer/credit")).j.has === true && (await anon.get("/api/influencer/credit")).j.has === false && (await shop.get("/api/influencer/credit")).j.has === false);
  check("the public balance checker does not reveal credit wallets", (await anon.post("/api/vouchers/balance", { code: wallet.code })).j.valid === false);

  const spend = await place(inf, infEmail, { body: { coupon: { vouchers: [wallet.code], voucherDiscount: price }, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), total: 0 } });
  const left = (await getCredit(infId))!.balance;
  check("the whole order paid with credit: no card payment, balance drops", !!spend.o && Number(spend.o.total_amount) === 0 && spend.o.is_paid === true && Math.abs(left - r2(100 - price)) < 0.006, `(left £${left}, status ${spend.r.status} ${spend.r.j.error || ""})`);
  const thief = await place(anon, `thief-${tag}@example.com`, { body: { coupon: { vouchers: [wallet.code], voucherDiscount: 5 }, total: price - 5 } });
  check("someone else's order naming the credit code does not drain it, and is flagged for staff", (await getCredit(infId))!.balance === left && /GIFT VOUCHER PROBLEM/.test(thief.o?.notes || ""));
  const noFull = await anon.post("/api/orders/create-confirmed", { customerInfo: info(`thief2-${tag}@example.com`), cartItems: cart, subtotal: price, shipping: 0, total: 0, paymentMethod: "voucher", squarePaymentId: "VOUCHER-TEST-" + crypto.randomUUID(), coupon: { vouchers: [wallet.code], voucherDiscount: price } });
  check("the credit cannot be the whole payment for a stranger", noFull.status === 400);
  const wrongRoute = (await anon.post("/api/coupons/validate", { code: wallet.code, subtotal: price })).j;
  check("the old discount-code box refuses it for strangers too", wrongRoute.valid !== true);
  await db.execute(sql`UPDATE customer_orders SET status = 'cancelled' WHERE id = ${spend.o.id}`);
  await restoreCancelledOrderVouchers();
  const exp: any = (await db.execute(sql`SELECT expires_at FROM gift_vouchers WHERE id = ${wallet.id}`)).rows[0];
  check("cancelling that order puts the credit back", Math.abs((await getCredit(infId))!.balance - 100) < 0.006);
  check("...and the credit still never expires", exp.expires_at === null);
  const acc = await voucherAccounting();
  const giftOwed: any = (await db.execute(sql`SELECT COALESCE(SUM(balance),0) s FROM gift_vouchers WHERE kind = 'gift' AND status = 'active' AND (expires_at IS NULL OR expires_at > NOW())`)).rows[0];
  check("influencer credit is kept out of the gift-voucher money figures", Math.abs(acc.owedPaid + acc.owedFree - Number(giftOwed.s)) < 0.006);

  // ───────────── F. admin approval creates everything ─────────────
  await mkUser(adminEmail, "Ad", "Min", "admin");
  const la = await admin.post("/api/auth/admin/login", { email: adminEmail, password: PW });
  check("test admin can log in", la.status === 200, `(${la.status})`);
  const collide = "ZZCOLL" + tag.toUpperCase();
  await db.execute(sql`INSERT INTO coupons (id, code, description, type, value, minimum_order_total, start_date, end_date, is_active) VALUES (gen_random_uuid(), ${collide}, 'Shop promo', 'percentage', '15', '0', NOW(), NOW() + INTERVAL '1 year', true)`);
  const app1: any = (await db.execute(sql`INSERT INTO athlete_applications (full_name, email, sport, message) VALUES (${"Zzapplicant" + tag + " Jones"}, ${`applicant-${tag}@example.com`}, 'Running', 'test') RETURNING id`)).rows[0];
  const app2: any = (await db.execute(sql`INSERT INTO athlete_applications (full_name, email, sport, message) VALUES (${collide + " Smith"}, ${`applicant2-${tag}@example.com`}, 'Boxing', 'test') RETURNING id`)).rows[0];
  const ap1 = await admin.patch(`/api/admin/athlete-applications/${app1.id}`, { status: "approved" });
  check("admin can approve an application", ap1.status === 200, `(${ap1.status} ${ap1.j.error || ""})`);
  const np: any = (await db.execute(sql`SELECT ap.*, u.id AS uid FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id WHERE u.email = ${`applicant-${tag}@example.com`}`)).rows[0];
  const nw = np ? await getCredit(np.uid) : null;
  const ncp: any = np ? (await db.execute(sql`SELECT value, is_active FROM coupons WHERE code = ${np.tracking_link}`)).rows[0] : null;
  const old50 = np ? (await db.execute(sql`SELECT 1 FROM coupons WHERE code = ${np.tracking_link + "50"}`)).rows[0] : null;
  check("approval: profile, £100 credit and a 10% code are created", !!np && nw?.balance === 100 && Number(ncp?.value) === 10 && ncp?.is_active === true, np ? `(code ${np.tracking_link})` : "");
  check("approval: no old 50% first-order code is made", !old50);
  check("approval: the welcome credit is in their history", !!np && Number(((await db.execute(sql`SELECT count(*) n FROM influencer_credit_transactions WHERE athlete_profile_id = ${np.id} AND type = 'welcome'`)).rows[0] as any).n) === 1);
  const ap2 = await admin.patch(`/api/admin/athlete-applications/${app2.id}`, { status: "approved" });
  const np2: any = (await db.execute(sql`SELECT tracking_link FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id WHERE u.email = ${`applicant2-${tag}@example.com`}`)).rows[0];
  const promo: any = (await db.execute(sql`SELECT value FROM coupons WHERE code = ${collide}`)).rows[0];
  check("approval: a name that matches a shop coupon gets a different code and the shop coupon is untouched", ap2.status === 200 && !!np2 && np2.tracking_link !== collide && Number(promo.value) === 15, `(${np2?.tracking_link})`);
  const adminList = await admin.get("/api/admin/influencers");
  const row = (adminList.j as any[]).find?.((r) => r.tracking_link === slug);
  check("admin influencer list shows credit, earnings and the cash-out figures", adminList.status === 200 && !!row && Number(row.credit_balance) === 100 && row.earnings?.paid === 140, JSON.stringify(row?.earnings));
  const adminDetail = await admin.get(`/api/admin/influencers/${prof.id}`);
  check("admin detail shows the same credit and earnings", adminDetail.status === 200 && Number(adminDetail.j.profile.credit_balance) === 100 && adminDetail.j.profile.earnings.paid === 140);
  const adj = await admin.post(`/api/admin/influencers/${prof.id}/credit-adjust`, { amount: -25, description: "test take-away" });
  check("admin can adjust the credit (takes £25 off)", adj.status === 200 && (await getCredit(infId))!.balance === 75, `(${adj.status} ${adj.j.error || ""})`);
  const adj2 = await admin.post(`/api/admin/influencers/${prof.id}/credit-adjust`, { amount: -500, description: "too much" });
  check("admin cannot take the credit below £0", adj2.status === 400 && (await getCredit(infId))!.balance === 75);
  const payList = await admin.get("/api/admin/influencer-payouts");
  check("admin cash-out list works", payList.status === 200 && Array.isArray(payList.j) && payList.j.some((p: any) => p.reference === "PP-TEST-1"));
  const adminVouchers = await admin.get("/api/admin/vouchers");
  check("influencer credit is not shown in the gift-voucher admin list", adminVouchers.status === 200 && !(adminVouchers.j.vouchers || []).some((v: any) => v.code === wallet.code));

  // ───────────── G. pages ─────────────
  for (const pth of ["/athletes", "/athlete-program", "/athlete/dashboard", "/influencer-login", "/faq"]) check(`page ${pth} loads`, (await fetch(BASE + pth)).status === 200);
  check("the public influencer list still works", (await fetch(BASE + "/api/athletes/featured")).status === 200);
  const fin = await influencerOverview(infId);
  check("overview totals add up (lifetime = pending + available + requested + paid)", !!fin && Math.abs(fin.earnings.lifetime - (fin.earnings.pending + fin.earnings.available + fin.earnings.requested + fin.earnings.paid)) < 0.006);

  console.log(failed ? `\nRESULT: ${failed} FAILED` : "\nRESULT: ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("TEST ERROR:", e?.stack || e); process.exit(2); });
