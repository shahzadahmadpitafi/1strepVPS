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
import http from "http";
import net from "net";
import fs from "fs";
import path from "path";
import bcrypt from "bcryptjs";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { grantCredit, setupCode, getCredit, awardInfluencerCommission, resolvePayout, adminPayouts, influencerOverview } from "../influencerProgram";
import { restoreCancelledOrderVouchers, voucherAccounting } from "../giftVouchers";
import { buildWeeklyEmail, sendDueWeeklyEmails, weeklyToken } from "../influencerWeekly";

const BASE = process.env.TEST_BASE || "http://127.0.0.1:5055";
if (!/127\.0\.0\.1|localhost/.test(BASE) || /:5000\b/.test(BASE)) { console.error("Refusing to run: TEST_BASE must be the test copy, not the live site"); process.exit(3); }
if (!/_stg\b/.test(process.env.DATABASE_URL || "")) { console.error("Refusing to run: DATABASE_URL must be the cloned test database"); process.exit(3); }

if (!/127\.0\.0\.1:5099/.test(process.env.PAYPAL_API_BASE || "")) { console.error("Refusing to run: PAYPAL_API_BASE must be the fake PayPal on 127.0.0.1:5099 (no real money in tests)"); process.exit(3); }
if (process.env.SMTP_HOST !== "127.0.0.1") { console.error("Refusing to run: SMTP_HOST must be the local mail sink"); process.exit(3); }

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
// makes an order look like a genuinely big one (10% off / 15% earned), so amounts stay consistent with the 25% rule
const setAmt = async (orderIds: string[], amount: number) => { const sub = Math.round((amount / 0.15) * 100) / 100; for (const id of orderIds) await db.execute(sql`UPDATE influencer_commissions SET commission_amount = ${amount}, order_subtotal = ${sub}, customer_pct = 10, commission_pct = 15, customer_discount = ${Math.round(sub * 10) / 100} WHERE order_id = ${id}`); };
const mkUser = async (email: string, first: string, last: string, role: string) => {
  const hash = await bcrypt.hash(PW, 10);
  const u: any = (await db.execute(sql`INSERT INTO users (email, first_name, last_name, password, role, is_verified) VALUES (${email}, ${first}, ${last}, ${hash}, ${role}, true) RETURNING id`)).rows[0];
  return u.id as string;
};


// ── fake PayPal (so no real money can ever move) ──
let ppMode = "ok"; const ppPosts: any[] = []; const ppBatches: Record<string, { mode: string }> = {};
const fakePayPal = http.createServer((req, res) => {
  let body = ""; req.on("data", (d) => (body += d)); req.on("end", () => {
    const send = (code: number, j: any) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(j)); };
    if (req.url === "/v1/oauth2/token") return send(200, { access_token: "fake-token", expires_in: 300 });
    if (req.method === "POST" && req.url === "/v1/payments/payouts") {
      const j = JSON.parse(body || "{}"); ppPosts.push({ headers: req.headers, body: j });
      if (ppMode === "insufficient") return send(400, { name: "INSUFFICIENT_FUNDS", message: "Sender has insufficient funds", details: [{ issue: "INSUFFICIENT_FUNDS" }] });
      if (ppMode === "unregistered") return send(400, { name: "USER_BUSINESS_ERROR", message: "Receiver is unregistered", details: [{ issue: "RECEIVER_UNREGISTERED" }] });
      if (ppMode === "auth") return send(403, { name: "AUTHORIZATION_ERROR", message: "Authorization failed due to insufficient permissions" });
      if (ppMode === "server") return send(500, { name: "INTERNAL_SERVICE_ERROR" });
      const id = "BATCH-" + (ppPosts.length) + "-" + crypto.randomBytes(2).toString("hex"); ppBatches[id] = { mode: ppMode };
      return send(201, { batch_header: { payout_batch_id: id, batch_status: "PENDING" } });
    }
    const m = /^\/v1\/payments\/payouts\/(.+)$/.exec(req.url || "");
    if (req.method === "GET" && m) {
      const b = ppBatches[m[1]]; if (!b) return send(404, { name: "RESOURCE_NOT_FOUND" });
      const st = b.mode === "ok" ? "SUCCESS" : b.mode === "unclaimed" ? "UNCLAIMED" : b.mode === "failed" ? "FAILED" : "PENDING";
      return send(200, { batch_header: { batch_status: st === "SUCCESS" ? "SUCCESS" : st === "FAILED" ? "DENIED" : "PROCESSING" }, items: [{ transaction_status: st, transaction_id: "TXN-" + m[1], payout_item_id: "ITEM-" + m[1], errors: st === "FAILED" ? { name: "RECEIVER_UNREGISTERED" } : undefined }] });
    }
    send(404, {});
  });
});
// ── fake mail server: catches everything the site emails ──
type Mail = { to: string[]; data: string; subject: string; headers: string; body: string };
const mails: Mail[] = [];
const qpBytes = (s: string) => Buffer.from(s.replace(/=\r?\n/g, "").replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1").toString("utf8");
const decodeBody = (headers: string, raw: string) => {
  if (/content-transfer-encoding:\s*quoted-printable/i.test(headers)) return qpBytes(raw);
  if (/content-transfer-encoding:\s*base64/i.test(headers)) return Buffer.from(raw.replace(/\s+/g, ""), "base64").toString("utf8");
  return raw;
};
const decodeWords = (s: string) => s.replace(/(=\?utf-8\?[bq]\?[^?]*\?=)\s+(?==\?utf-8\?)/gi, "$1").replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_, k, v) => (k.toLowerCase() === "b" ? Buffer.from(v, "base64").toString("utf8") : qpBytes(v.replace(/_/g, " "))));
const mailSink = net.createServer((sock) => {
  let buf = "", inData = false, auth = 0; let cur: { to: string[]; data: string } = { to: [], data: "" };
  sock.write("220 sink ESMTP\r\n");
  sock.on("data", (d) => {
    buf += d.toString("utf8");
    for (;;) {
      if (inData) {
        const i = buf.indexOf("\r\n.\r\n"); if (i < 0) break;
        cur.data = buf.slice(0, i).replace(/\r\n\.\./g, "\r\n."); buf = buf.slice(i + 5); inData = false;
        const [h, ...rest] = cur.data.split("\r\n\r\n"); const body = decodeBody(h, rest.join("\r\n\r\n"));
        const subj = /^subject:\s*(.*)$/im.exec(h.replace(/\r\n[ \t]+/g, " ")); const subject = decodeWords(subj ? subj[1] : "");
        mails.push({ to: cur.to, data: cur.data, subject, headers: h, body }); cur = { to: [], data: "" }; sock.write("250 OK\r\n"); continue;
      }
      const j = buf.indexOf("\r\n"); if (j < 0) break; const line = buf.slice(0, j); buf = buf.slice(j + 2); const u = line.toUpperCase();
      if (auth === 1) { auth = 2; sock.write("334 UGFzc3dvcmQ6\r\n"); continue; }
      if (auth === 2) { auth = 0; sock.write("235 ok\r\n"); continue; }
      if (u.startsWith("EHLO") || u.startsWith("HELO")) sock.write("250-sink\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
      else if (u.startsWith("AUTH PLAIN")) sock.write("235 ok\r\n");
      else if (u.startsWith("AUTH LOGIN")) { auth = 1; sock.write("334 VXNlcm5hbWU6\r\n"); }
      else if (u.startsWith("MAIL FROM")) sock.write("250 OK\r\n");
      else if (u.startsWith("RCPT TO")) { cur.to.push(/<([^>]+)>/.exec(line)?.[1] || ""); sock.write("250 OK\r\n"); }
      else if (u === "DATA") { inData = true; sock.write("354 go\r\n"); }
      else if (u === "QUIT") { sock.write("221 bye\r\n"); sock.end(); }
      else sock.write("250 OK\r\n");
    }
  });
  sock.on("error", () => {});
});
const mailsTo = (addr: string) => mails.filter((m) => m.to.some((x) => x.toLowerCase() === addr.toLowerCase()));
const waitFor = async (fn: () => boolean, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 150)); } return fn(); };

(async () => {
  await new Promise<void>((r) => fakePayPal.listen(5099, "127.0.0.1", () => r()));
  await new Promise<void>((r) => mailSink.listen(5025, "127.0.0.1", () => r()));
  const tag = crypto.randomBytes(3).toString("hex");
  const infEmail = `infl-${tag}@stg-sink.co.uk`, shopEmail = `shopper-${tag}@example.com`, adminEmail = `admin-${tag}@example.com`;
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
  const lowTry = await inf.post("/api/influencer/cashout", { method: "bank", details: "paypal@example.com" });
  check("cash-out below £100 is refused with a clear message", lowTry.status === 400 && /£100/.test(lowTry.j.error || ""), `(${lowTry.j.error})`);
  await setAmt([o1.o.id, o2.o.id], 70);
  ov = await getOv();
  check("with £140 available the cash-out button is on", ov.earnings.available === 140 && ov.canCashOut === true, JSON.stringify(ov.earnings));
  check("a cash-out needs payment details", (await inf.post("/api/influencer/cashout", { method: "bank", details: "" })).status === 400);
  const race = await Promise.all(Array.from({ length: 6 }, () => inf.post("/api/influencer/cashout", { method: "bank", details: "PayPal: infl@example.com" })));
  const wins = race.filter((x) => x.status === 200).length;
  const payoutsN = Number(((await db.execute(sql`SELECT count(*) n FROM influencer_payouts WHERE athlete_profile_id = ${prof.id}`)).rows[0] as any).n);
  check("six cash-out clicks at once make exactly one request", wins === 1 && payoutsN === 1, `(${wins} accepted, ${payoutsN} rows)`);
  ov = await getOv();
  check("after requesting: available £0, £140 requested, button off", ov.earnings.available === 0 && ov.earnings.requested === 140 && ov.canCashOut === false && ov.openPayout && Number(ov.openPayout.amount) === 140, JSON.stringify(ov.earnings));
  check("a second request while one is waiting is refused", (await inf.post("/api/influencer/cashout", { method: "bank", details: "again please" })).status === 400);
  const pid = ((await adminPayouts()) as any[]).find((p) => p.status === "requested" && p.email === infEmail)?.id;
  check("admin can see the request with the payment details", !!pid && ((await adminPayouts()) as any[]).find((p) => p.id === pid)?.payoutDetails.includes("infl@example.com"));
  const rej = await resolvePayout(pid, "rejected", "test-admin", null, "bank details unclear");
  ov = await getOv();
  check("declining puts the money back to available and they can ask again", rej.ok && ov.earnings.available === 140 && ov.earnings.requested === 0 && ov.canCashOut === true);
  check("a declined request cannot be 'paid' later", (await resolvePayout(pid, "paid", "test-admin", "x", null)).ok === false);
  const again2 = await inf.post("/api/influencer/cashout", { method: "bank", details: "PayPal: infl@example.com" });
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
  const np2: any = (await db.execute(sql`SELECT ap.id, tracking_link FROM athlete_profiles ap JOIN users u ON u.id = ap.user_id WHERE u.email = ${`applicant2-${tag}@example.com`}`)).rows[0];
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

  // ───────────── H. everything is visible: products, buyers, payouts ─────────────
  ov = await getOv();
  const sale1 = ov.sales.find((s: any) => s.orderNumber === twins.o.order_number);
  check("the influencer sees the products in each order (name, size, colour, quantity, price)", !!sale1 && sale1.items.length === 1 && sale1.items[0].name === variant.name && sale1.items[0].quantity === 1 && Math.abs(sale1.items[0].unitPrice - price) < 0.006 && sale1.items[0].size === variant.size, JSON.stringify(sale1?.items?.[0]));
  check("...and the order's progress (processing / shipped / delivered)", sale1?.orderStatus === "processing");
  const infJson = JSON.stringify(ov);
  check("the influencer never sees a buyer's email or address", !infJson.includes(`twin-${tag}@example.com`) && !infJson.includes("1 Test Street") && !/customerEmail|customer_email/i.test(infJson));
  const stmt = await fetch(BASE + "/api/influencer/statement.csv", { headers: { Cookie: inf.cookie, "X-Forwarded-Proto": "https" } });
  const stmtText = await stmt.text();
  check("the influencer can download a statement (CSV) with products", stmt.status === 200 && /text\/csv/.test(stmt.headers.get("content-type") || "") && stmtText.includes("Order value") && stmtText.includes(twins.o.order_number) && stmtText.includes(variant.name) && !stmtText.includes(`twin-${tag}@example.com`));
  check("...and it only has their own orders", !stmtText.includes(np.tracking_link));
  check("the statement needs a login", (await fetch(BASE + "/api/influencer/statement.csv")).status === 401);

  const npCoupon: any = (await db.execute(sql`SELECT id FROM coupons WHERE code = ${np.tracking_link}`)).rows[0];
  const npOrder = await place(anon, `other-buyer-${tag}@example.com`, { body: { coupon: { id: npCoupon.id, code: np.tracking_link, discountAmount: +(price * 0.1).toFixed(2) } } });
  check("another influencer earns on their own code (kept separate)", !!npOrder.o && !!(await comm(npOrder.o.id)) && ((await comm(npOrder.o.id)) as any).athlete_profile_id === np.id);
  const as = (await admin.get("/api/admin/influencer-sales")).j;
  const arow = (as.rows || []).find((r: any) => r.orderNumber === twins.o.order_number);
  check("admin sees every order with the buyer's name and email, the products and the influencer", !!arow && arow.customerEmail === `twin-${tag}@example.com` && arow.items[0]?.name === variant.name && arow.influencer === "Test Influencer" && arow.code === slug && !!arow.paymentMethod);
  const asInf = (await admin.get(`/api/admin/influencer-sales?influencerId=${prof.id}`)).j;
  check("admin can filter to one influencer", asInf.rows.length > 0 && asInf.rows.every((r: any) => r.influencerId === prof.id) && asInf.rows.length < as.rows.length);
  const asPaid = (await admin.get(`/api/admin/influencer-sales?influencerId=${prof.id}&state=paid`)).j;
  check("admin can filter by status (paid)", asPaid.rows.length >= 2 && asPaid.rows.every((r: any) => r.state === "paid") && asPaid.rows.every((r: any) => !!r.payoutId));
  check("admin totals add up", Math.abs(asInf.totals.lifetime - (asInf.totals.pending + asInf.totals.available + asInf.totals.requested + asInf.totals.paid)) < 0.006);
  const acsv = await fetch(BASE + `/api/admin/influencer-sales.csv?influencerId=${prof.id}`, { headers: { Cookie: admin.cookie, "X-Forwarded-Proto": "https" } });
  const acsvText = await acsv.text();
  check("admin CSV has buyer email, products, influencer and cash-out columns", acsv.status === 200 && acsvText.includes("Customer email") && acsvText.includes(`twin-${tag}@example.com`) && acsvText.includes(variant.name) && acsvText.includes("Cash-out no."));
  check("the admin CSV and sales list need an admin login", (await fetch(BASE + "/api/admin/influencer-sales.csv")).status >= 401 && (await inf.get("/api/admin/influencer-sales")).status >= 401);
  const ae = (await admin.get(`/api/admin/influencers/${prof.id}/earnings`)).j;
  check("admin influencer detail has totals, every order with products and the payout history", ae.rows?.length > 0 && ae.rows[0].items && Array.isArray(ae.payouts) && ae.payouts.length >= 2 && ae.payouts.some((p: any) => p.status === "paid") && ae.payouts.some((p: any) => p.status === "rejected"));
  const ovPay = (await getOv()).payouts;
  const paidP = ovPay.find((p: any) => p.status === "paid");
  check("each payout lists the orders it paid", !!paidP && paidP.orders.length === 2 && paidP.orders.every((o: any) => !!o.orderNumber && o.commission > 0));
  const payOrders = (await admin.get(`/api/admin/influencer-payouts/${paidP.id}/orders`)).j;
  check("admin can open a cash-out and see its orders with products", Array.isArray(payOrders) && payOrders.length === 2 && payOrders.every((o: any) => Array.isArray(o.items)));

  // ───────────── I. one-click PayPal ─────────────
  const mint = async (amount: number) => {
    const o = await place(anon, `mk-${crypto.randomBytes(3).toString("hex")}-${tag}@example.com`);
    await setAmt([o.o.id], amount);
    await db.execute(sql`UPDATE customer_orders SET order_date = NOW() - INTERVAL '20 days' WHERE id = ${o.o.id}`);
    return o.o;
  };
  const lastPayout = async () => (await db.execute(sql`SELECT * FROM influencer_payouts WHERE athlete_profile_id = ${prof.id} ORDER BY id DESC LIMIT 1`)).rows[0] as any;
  const resetPending = async () => { await db.execute(sql`UPDATE influencer_payouts SET status = 'rejected' WHERE athlete_profile_id = ${prof.id} AND status IN ('requested','failed','processing')`); await db.execute(sql`UPDATE influencer_commissions SET payout_id = NULL WHERE payout_id IN (SELECT id FROM influencer_payouts WHERE athlete_profile_id = ${prof.id} AND status = 'rejected')`); };

  check("a bad PayPal email is refused when saving", (await inf.patch("/api/influencer/payment-method", { paypalEmail: "not-an-email" })).status === 400);
  const svp = await inf.patch("/api/influencer/payment-method", { paypalEmail: `Pay-${tag}@Example.com ` });
  check("the influencer can save a PayPal email (tidied to lower case)", svp.status === 200 && svp.j.paypalEmail === `pay-${tag}@example.com` && (await getOv()).profile.paypalEmail === `pay-${tag}@example.com`);
  await mint(120);
  mails.length = 0;
  const cashBad = await inf.post("/api/influencer/cashout", { method: "paypal", paypalEmail: "nope" });
  check("cashing out to an invalid PayPal email is refused", cashBad.status === 400 && /PayPal email/i.test(cashBad.j.error || ""));
  const cashBank = await inf.post("/api/influencer/cashout", { method: "bank", details: "ab" });
  check("a bank cash-out needs real details", cashBank.status === 400);
  const c1p = await inf.post("/api/influencer/cashout", { method: "paypal" });
  const po1 = await lastPayout();
  check("one tap cash-out uses the saved PayPal email", c1p.status === 200 && po1.method === "paypal" && po1.paypal_email === `pay-${tag}@example.com` && Number(po1.amount) >= 120 && po1.status === "requested", JSON.stringify({ s: c1p.status, e: c1p.j.error }));
  check("the team is emailed about the request, with the PayPal address", await waitFor(() => mailsTo("info@1strep.com").some((m) => /cash-out request/i.test(m.subject) && m.body.includes(`pay-${tag}@example.com`))));
  check("the influencer gets a confirmation email", await waitFor(() => mailsTo(infEmail).some((m) => /cash-out request/i.test(m.subject))));

  // bank payouts cannot be paid through PayPal
  await resetPending();
  await inf.post("/api/influencer/cashout", { method: "bank", details: "Test Name, 00-00-00, 12345678" });
  const bankPo = await lastPayout();
  const bankTry = await admin.post(`/api/admin/influencer-payouts/${bankPo.id}/paypal`);
  check("a bank-transfer cash-out cannot be sent through PayPal", bankTry.status === 400 && /bank/i.test(bankTry.j.error || "") && ppPosts.length === 0);
  await resetPending();

  // happy path
  await inf.post("/api/influencer/cashout", { method: "paypal" });
  const okPo = await lastPayout();
  check("PayPal pay needs an admin login", (await anon.post(`/api/admin/influencer-payouts/${okPo.id}/paypal`)).status >= 401 && (await inf.post(`/api/admin/influencer-payouts/${okPo.id}/paypal`)).status >= 401 && ppPosts.length === 0);
  ppMode = "ok"; mails.length = 0;
  const payNow = await admin.post(`/api/admin/influencer-payouts/${okPo.id}/paypal`);
  const afterOk = await lastPayout();
  const sent0 = ppPosts[0];
  check("admin one click: PayPal is asked to pay the exact amount to the right email, once", payNow.status === 200 && ppPosts.length === 1 && sent0.body.items[0].receiver === `pay-${tag}@example.com` && sent0.body.items[0].amount.value === Number(okPo.amount).toFixed(2) && sent0.body.items[0].amount.currency === "GBP", JSON.stringify({ s: payNow.status, j: payNow.j }));
  check("...with its own idempotency keys (request id = batch id)", sent0.headers["paypal-request-id"] === `1strep-cashout-${okPo.id}-1` && sent0.body.sender_batch_header.sender_batch_id === `1strep-cashout-${okPo.id}-1`);
  check("...and the cash-out ends up marked paid by PayPal with PayPal's reference", afterOk.status === "paid" && afterOk.paid_via === "paypal" && /^TXN-BATCH/.test(afterOk.reference || ""), JSON.stringify({ st: afterOk.status, ref: afterOk.reference }));
  const paidOk = await waitFor(() => mailsTo(infEmail).some((m) => /has been paid/i.test(m.subject) && m.body.includes(Number(okPo.amount).toFixed(2))));
  check("the influencer is emailed that it has been paid", paidOk, paidOk ? "" : JSON.stringify(mailsTo(infEmail).map((m) => m.subject)) + " amount " + okPo.amount);
  ov = await getOv();
  check("the influencer's history shows it paid via PayPal with its orders", ov.payouts[0].status === "paid" && ov.payouts[0].paidVia === "paypal" && ov.payouts[0].orders.length >= 1);
  const again3 = await admin.post(`/api/admin/influencer-payouts/${okPo.id}/paypal`);
  check("a paid cash-out cannot be paid again", again3.status === 400 && ppPosts.length === 1);

  // double click race
  await mint(130);
  await inf.post("/api/influencer/cashout", { method: "paypal" });
  const racePo = await lastPayout();
  ppPosts.length = 0; ppMode = "pending";
  const rr = await Promise.all(Array.from({ length: 5 }, () => admin.post(`/api/admin/influencer-payouts/${racePo.id}/paypal`)));
  check("five admin clicks at once send exactly one payment to PayPal", ppPosts.length === 1 && rr.filter((x) => x.status === 200 || x.status === 202).length === 1, `(PayPal got ${ppPosts.length}; ok ${rr.filter((x) => x.status === 200 || x.status === 202).length})`);
  let racePo2 = await lastPayout();
  check("while PayPal is still working it shows as 'with PayPal', not paid", racePo2.status === "processing" && !!racePo2.paypal_batch_id);
  const chk1 = await admin.post(`/api/admin/influencer-payouts/${racePo.id}/refresh`);
  check("checking PayPal while it is pending changes nothing", chk1.j.status === "processing");
  check("a payment with PayPal cannot be declined", (await admin.patch(`/api/admin/influencer-payouts/${racePo.id}`, { status: "rejected" })).status === 400);
  ppBatches[racePo2.paypal_batch_id].mode = "ok";
  const chk2 = await admin.post(`/api/admin/influencer-payouts/${racePo.id}/refresh`);
  check("once PayPal confirms, checking marks it paid", chk2.j.status === "paid" && (await lastPayout()).status === "paid");

  // PayPal refuses (no money moved): can retry
  await mint(110);
  await inf.post("/api/influencer/cashout", { method: "paypal" });
  const failPo = await lastPayout();
  ppPosts.length = 0; ppMode = "insufficient";
  const fp = await admin.post(`/api/admin/influencer-payouts/${failPo.id}/paypal`);
  const failRow = await lastPayout();
  check("PayPal says no funds: nothing is marked paid and the reason is clear", fp.status === 400 && failRow.status === "failed" && /enough money/i.test(failRow.paypal_message || ""), failRow.paypal_message);
  ov = await getOv();
  check("the influencer still sees it as open (cannot start another) and is not told 'paid'", ov.openPayout?.status === "failed" && ov.canCashOut === false && ov.earnings.paid > 0 && ov.sales.filter((s: any) => s.payoutId === failPo.id).every((s: any) => s.state === "requested"));
  ppMode = "unregistered";
  const fp2 = await admin.post(`/api/admin/influencer-payouts/${failPo.id}/paypal`);
  check("a PayPal email problem is explained and it can still be retried", fp2.status === 400 && /email address/i.test((await lastPayout()).paypal_message || "") && (await lastPayout()).status === "failed");
  ppMode = "auth";
  await admin.post(`/api/admin/influencer-payouts/${failPo.id}/paypal`);
  check("a PayPal permission problem is explained", /not allowed to send payouts/i.test((await lastPayout()).paypal_message || ""));
  ppMode = "ok"; ppPosts.length = 0;
  const retry = await admin.post(`/api/admin/influencer-payouts/${failPo.id}/paypal`);
  const retried = await lastPayout();
  check("after fixing the problem the retry works with a new attempt number and pays once", retry.status === 200 && retried.status === "paid" && ppPosts.length === 1 && ppPosts[0].body.sender_batch_header.sender_batch_id === `1strep-cashout-${failPo.id}-4`, ppPosts[0]?.body?.sender_batch_header?.sender_batch_id);

  // PayPal down: we cannot tell, so we must not retry blindly
  await mint(105);
  await inf.post("/api/influencer/cashout", { method: "paypal" });
  const unkPo = await lastPayout();
  ppPosts.length = 0; ppMode = "server";
  const up = await admin.post(`/api/admin/influencer-payouts/${unkPo.id}/paypal`);
  const unkRow = await lastPayout();
  check("if PayPal does not answer properly it stays 'with PayPal' and says to check", up.status === 202 && unkRow.status === "processing" && !unkRow.paypal_batch_id && /check PayPal/i.test(unkRow.paypal_message || ""));
  ppMode = "ok";
  const blind = await admin.post(`/api/admin/influencer-payouts/${unkPo.id}/paypal`);
  check("...and a second click is blocked so money cannot be sent twice", blind.status === 400 && ppPosts.length === 1);
  check("...it cannot be declined either", (await admin.patch(`/api/admin/influencer-payouts/${unkPo.id}`, { status: "rejected" })).status === 400);
  const rel = await admin.post(`/api/admin/influencer-payouts/${unkPo.id}/release`);
  check("admin can confirm 'PayPal did not send it' to allow a retry", rel.status === 200 && (await lastPayout()).status === "failed");
  ppPosts.length = 0;
  const retry2 = await admin.post(`/api/admin/influencer-payouts/${unkPo.id}/paypal`);
  check("then the retry goes through", retry2.status === 200 && (await lastPayout()).status === "paid" && ppPosts.length === 1);
  check("a payment that has a PayPal reference cannot be 'released' for a retry", (await admin.post(`/api/admin/influencer-payouts/${unkPo.id}/release`)).status === 400);

  // unclaimed (no PayPal account for that email yet)
  await mint(100);
  await inf.post("/api/influencer/cashout", { method: "paypal" });
  const uncPo = await lastPayout(); ppMode = "unclaimed";
  await admin.post(`/api/admin/influencer-payouts/${uncPo.id}/paypal`);
  const uncRow = await lastPayout();
  check("an unclaimed PayPal payment waits and says why", uncRow.status === "processing" && /waiting to be claimed/i.test(uncRow.paypal_message || ""));
  const manualPaid = await admin.patch(`/api/admin/influencer-payouts/${uncPo.id}`, { status: "paid", reference: "checked in PayPal" });
  check("admin can still mark it paid by hand once they have checked PayPal", manualPaid.status === 200 && (await lastPayout()).paid_via === "manual");
  ppMode = "ok";

  // ───────────── J. weekly email ─────────────
  await db.execute(sql`UPDATE athlete_profiles SET weekly_email_optout = FALSE WHERE id = ${prof.id}`);
  const hot = await db.execute(sql`INSERT INTO customer_order_items (order_id, product_name, size, color, quantity, unit_price, total_price) VALUES (${twins.o.id}, ${"Tee <script>alert(1)</script> & Co"}, 'L', 'Black', 2, 10, 20) RETURNING id`);
  await mint(150);
  const wk = (await buildWeeklyEmail(prof.id))!;
  check("the weekly email is built for the influencer with the right subject and address", !!wk && wk.to === infEmail && /Your 1stRep week: \d+ orders?, £/.test(wk.subject), wk?.subject);
  check("...it lists this week's orders with products and what was earned", wk.html.includes(twins.o.order_number) && wk.html.includes(variant.name) && wk.html.includes("Order") === true && wk.stats.orders >= 3 && wk.stats.earned > 0);
  check("...product names are escaped (no HTML injection)", !wk.html.includes("<script>alert(1)") && wk.html.includes("&lt;script&gt;"));
  check("...it shows balances and the one-click cash-out when £100+ is available", wk.html.includes("Available to cash out") && wk.html.includes("Cash out £") && wk.html.includes("cashout=1") && wk.html.includes("to PayPal"));
  check("...it has a working stop link and the dashboard link", wk.html.includes("/api/influencer/weekly-email/stop?p=" + prof.id) && wk.html.includes("/athlete/dashboard") && wk.text.includes("Stop these emails"));
  const stopPath = /\/api\/influencer\/weekly-email\/stop\?[^"]+/.exec(wk.html)![0].replace(/&amp;/g, "&");
  const badStop = await fetch(BASE + stopPath.replace(/t=[^&]+/, "t=wrong"));
  check("a stop link with a wrong signature does nothing", badStop.status === 400 && ((await db.execute(sql`SELECT weekly_email_optout o FROM athlete_profiles WHERE id = ${prof.id}`)).rows[0] as any).o === false);
  const fresh = await buildWeeklyEmail(np2.id);
  check("a brand-new influencer with no sales gets a friendly first-week email, not an empty report", !!fresh && fresh.skip === false && /not had a sale yet/i.test(fresh.html));
  await db.execute(sql`UPDATE athlete_profiles SET joined_at = NOW() - INTERVAL '90 days' WHERE id = ${np2.id}`);
  const quiet = await buildWeeklyEmail(np2.id);
  check("a long-standing influencer with nothing happening is skipped (no empty emails)", !!quiet && quiet.skip === true);

  mails.length = 0;
  await db.execute(sql`UPDATE athlete_profiles SET last_weekly_email_at = NULL`);
  await db.execute(sql`UPDATE athlete_profiles SET weekly_email_optout = TRUE WHERE id <> ${prof.id}`);
  const runA = await sendDueWeeklyEmails();
  check("the Monday run emails the people who are due", runA.sent === 1 && await waitFor(() => mailsTo(infEmail).some((m) => /Your 1stRep week/.test(m.subject))), JSON.stringify(runA));
  const wm = mailsTo(infEmail).find((m) => /Your 1stRep week/.test(m.subject))!;
  check("...the delivered email has a List-Unsubscribe header and the order inside", !!wm && /List-Unsubscribe:\s*<https:\/\/1strep\.com\/api\/influencer\/weekly-email\/stop/i.test(wm.headers) && wm.body.includes(twins.o.order_number));
  const runB = await sendDueWeeklyEmails();
  check("running it again straight away sends nobody a second one", runB.sent === 0 && runB.skipped === 0 && runB.failed === 0, JSON.stringify(runB));
  check("people who switched it off are not emailed", mailsTo(`applicant-${tag}@example.com`).length === 0);
  const stopOk = await fetch(BASE + stopPath);
  check("the one-click stop link switches the weekly email off", stopOk.status === 200 && /No more weekly emails/.test(await stopOk.text()) && ((await db.execute(sql`SELECT weekly_email_optout o FROM athlete_profiles WHERE id = ${prof.id}`)).rows[0] as any).o === true);
  await db.execute(sql`UPDATE athlete_profiles SET last_weekly_email_at = NULL WHERE id = ${prof.id}`);
  mails.length = 0;
  const runC = await sendDueWeeklyEmails();
  check("...and after that they are not emailed", runC.sent === 0 && mailsTo(infEmail).length === 0);
  const tg = await inf.patch("/api/influencer/weekly-email", { enabled: true });
  check("they can switch it back on in their dashboard", tg.status === 200 && (await getOv()).profile.weeklyEmail === true);
  const prevHtml = await admin.get(`/api/admin/influencers/${prof.id}/weekly-email-preview`);
  check("admin can preview exactly what an influencer would get", prevHtml.status === 200 && /Your balance/.test(prevHtml.text) && prevHtml.text.includes("subject:"));
  check("preview and test-send need admin", (await inf.get(`/api/admin/influencers/${prof.id}/weekly-email-preview`)).status >= 401);

  // ───────────── K. wording: no stale rules anywhere in the code ─────────────
  const root = process.cwd();
  const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? (d.name === "node_modules" || d.name === "tools" ? [] : walk(path.join(dir, d.name))) : /\.(tsx?|md)$/.test(d.name) ? [path.join(dir, d.name)] : []);
  const files = [...walk(path.join(root, "client", "src")), ...walk(path.join(root, "server"))];
  const stale = [/100 welcome credits/i, /£150 welcome/i, /Credits Per (Approved )?Post/i, /earn (store )?credits? for every (approved )?(post|piece)/i, /50% off your first order/i, /personal 50%/i, /Content Credits \(£25/i, /100 credits = £/i, /personal50Code/];
  const hits: string[] = [];
  for (const f of files) { const txt = fs.readFileSync(f, "utf8"); for (const re of stale) if (re.test(txt)) hits.push(path.relative(root, f) + " -> " + re); }
  check("no screen, email or guide still talks about the old credits/50% rules", hits.length === 0, hits.slice(0, 4).join(" | "));
  const must = (file: string, ...needles: string[]) => { const txt = fs.readFileSync(path.join(root, file), "utf8"); return needles.every((n) => txt.includes(n)); };
  check("the public page, dashboard, FAQ, onboarding and approval email all state the same numbers (£100, 25%, 14 days)", must("client/src/pages/AthleteProgram.tsx", "£100", "25%", "14 days") && must("client/src/pages/AthleteDashboard.tsx", "program.poolPct", "program.coolingDays", "program.minCashout") && must("client/src/pages/FAQ.tsx", "£100", "25%", "14 days") && must("client/src/pages/AthleteOnboarding.tsx", "25%", "14 days", "£100") && must("server/email.ts", "£100", "25%", "14 days") && must("server/influencerProgram.ts", "POOL_PCT = 25", "MIN_CASHOUT = 100", "COOLING_DAYS = 14", "STARTER_CREDIT = 100"));

  // ───────────── L. the 25% safety net and changing the split at any time ─────────────
  const everyRow = (await getOv()).sales;
  check("no order anywhere shows more earned than 25% of its value", everyRow.every((s: any) => s.commission <= s.orderValue * 0.25 + 0.011), JSON.stringify(everyRow.filter((s: any) => s.commission > s.orderValue * 0.25 + 0.011).slice(0, 2)));
  const badOrder = await mint(100);
  const lifeBefore = (await getOv()).earnings.lifetime;
  await db.execute(sql`UPDATE influencer_commissions SET commission_amount = 500 WHERE order_id = ${badOrder.id}`);
  ov = await getOv();
  const badRow = ov.sales.find((s: any) => s.orderNumber === badOrder.order_number);
  check("an earning that is too high for its order is put 'under review', not counted", badRow?.state === "review" && ov.earnings.review >= 500 && ov.earnings.available < 500, JSON.stringify({ st: badRow?.state, rev: ov.earnings.review, av: ov.earnings.available }));
  check("...and it is left out of 'earned so far' and the buyer count", Math.abs(ov.earnings.lifetime - (lifeBefore - 100)) < 0.02 && ov.stats.orders === ov.sales.filter((s: any) => s.state !== "reversed" && s.state !== "review").length);
  const asRev = (await admin.get(`/api/admin/influencer-sales?influencerId=${prof.id}&state=review`)).j;
  check("admin can see what is under review, with the order", asRev.rows.length === 1 && asRev.rows[0].orderNumber === badOrder.order_number && asRev.totals.review >= 500);
  await db.execute(sql`UPDATE influencer_payouts SET status = 'rejected' WHERE athlete_profile_id = ${prof.id} AND status IN ('requested','failed','processing')`);
  await db.execute(sql`UPDATE influencer_commissions SET payout_id = NULL WHERE payout_id IN (SELECT id FROM influencer_payouts WHERE athlete_profile_id = ${prof.id} AND status = 'rejected')`);
  await mint(100);
  const cashRev = await inf.post("/api/influencer/cashout", { method: "paypal" });
  const poRev = await lastPayout();
  check("a cash-out never includes an earning that is under review", cashRev.status === 200 && Number(poRev.amount) < 500 && Number(poRev.amount) >= 100, `(cash-out £${poRev.amount})`);
  const cashRows: any = (await db.execute(sql`SELECT count(*) n FROM influencer_commissions WHERE payout_id = ${poRev.id} AND commission_amount > order_subtotal * 0.25 + 0.01`)).rows[0];
  check("...checked in the database too", Number(cashRows.n) === 0);
  await resetPending();

  // changing the split: any time, any number of times, never outside 1-25%
  const splitResults: boolean[] = [];
  for (const n of [25, 1, 15, 10, 20, 5, 10]) {
    const rr2 = await inf.patch("/api/influencer/code", { customerPct: n });
    const cv: any = (await db.execute(sql`SELECT value FROM coupons WHERE code = ${slug}`)).rows[0];
    const o3 = await getOv();
    splitResults.push(rr2.status === 200 && Number(cv.value) === n && o3.code.customerPct === n && o3.code.commissionPct === 25 - n);
  }
  check("the influencer can change the split again and again, and the coupon follows every time", splitResults.every(Boolean), JSON.stringify(splitResults));
  await inf.patch("/api/influencer/code", { customerPct: 25 });
  const o25 = await place(anon, `split25-${tag}@example.com`, { body: { coupon: { id: coupon.id, code: slug, discountAmount: +(price * 0.25).toFixed(2) } } });
  const c25: any = await comm(o25.o.id);
  check("at 25% off the buyer gets the full 25% and the influencer earns £0 (nothing more than the 25% is ever paid)", !!c25 && c25.customer_pct === 25 && c25.commission_pct === 0 && Number(c25.commission_amount) === 0);
  await inf.patch("/api/influencer/code", { customerPct: 1 });
  const o1x = await place(anon, `split1-${tag}@example.com`, { body: { coupon: { id: coupon.id, code: slug, discountAmount: +(price * 0.01).toFixed(2) } } });
  const c1x: any = await comm(o1x.o.id);
  check("at 1% off the influencer earns 24%, and the two always add up to 25%", !!c1x && c1x.customer_pct === 1 && c1x.commission_pct === 24 && Math.abs(Number(c1x.commission_amount) - r2(price * 0.24)) < 0.006 && Math.abs(Number(c1x.commission_amount) + Number(c1x.customer_discount) - r2(price * 0.25)) < 0.02);
  check("the split cannot be set outside 1-25% or to a decimal / blank", (await Promise.all([0, 26, 12.5, -1, "abc", null].map((v) => inf.patch("/api/influencer/code", { customerPct: v as any })))).every((x) => x.status === 400));
  check("another customer cannot change an influencer's split", (await shop.patch("/api/influencer/code", { customerPct: 5 })).status === 403 && (await anon.patch("/api/influencer/code", { customerPct: 5 })).status === 401);
  await inf.patch("/api/influencer/code", { customerPct: 10 });

  // ───────────── G. pages ─────────────
  for (const pth of ["/athletes", "/athlete-program", "/athlete/dashboard", "/influencer-login", "/faq"]) check(`page ${pth} loads`, (await fetch(BASE + pth)).status === 200);
  check("the public influencer list still works", (await fetch(BASE + "/api/athletes/featured")).status === 200);
  const fin = await influencerOverview(infId);
  check("overview totals add up (lifetime = pending + available + requested + paid)", !!fin && Math.abs(fin.earnings.lifetime - (fin.earnings.pending + fin.earnings.available + fin.earnings.requested + fin.earnings.paid)) < 0.006);

  console.log(failed ? `\nRESULT: ${failed} FAILED` : "\nRESULT: ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("TEST ERROR:", e?.stack || e); process.exit(2); });
