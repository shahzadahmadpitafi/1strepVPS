/**
 * Order-source tracking test:  PORT=5055 npx tsx server/tools/attributionTest.ts   (staging database + staging server only)
 */
import "dotenv/config";
import { db } from "../db";
import { sql } from "drizzle-orm";

if (!/_stg/.test(process.env.DATABASE_URL || "")) { console.error("Refusing to run: DATABASE_URL is not a staging database."); process.exit(2); }
if (!(process.env.PORT && process.env.PORT !== "5000")) { console.error("Refusing to run: set PORT to the staging server (5000 is the LIVE site)."); process.exit(2); }
const BASE = "http://127.0.0.1:" + process.env.PORT;
let failed = false; const out: string[] = [];
const check = (n: string, ok: boolean, d = "") => { out.push(`${ok ? "PASS" : "FAIL"}  ${n} ${d}`); if (!ok) failed = true; };

(async () => {
  const p: any = (await db.execute(sql`SELECT id, retail_price FROM products WHERE is_active AND retail_price::numeric >= 20 AND sale_price IS NULL ORDER BY retail_price::numeric LIMIT 1`)).rows[0];
  const price = Number(p.retail_price);
  const info = (n: string) => ({ firstName: "Attr", lastName: n, email: "voucher-test@example.com", phone: "", address: "1 Test Street", city: "Testville", postalCode: "T1 1ST", country: "UK" });
  const post = async (name: string, cookie?: string) => {
    const r = await fetch(BASE + "/api/orders/create-confirmed", { method: "POST", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify({
      customerInfo: info(name), cartItems: [{ productId: p.id, quantity: 1, size: null, color: null, name: "Test item", price }], subtotal: price, shipping: 0, total: price, paymentMethod: "square", squarePaymentId: "FAKE-ATTR-" + Date.now() + name }) });
    return r.status;
  };
  const row = async (name: string) => (await db.execute(sql`SELECT marketing_source, marketing_medium, marketing_campaign, marketing_content FROM customer_orders WHERE customer_first_name = 'Attr' AND customer_last_name = ${name} ORDER BY order_date DESC LIMIT 1`)).rows[0] as any;
  try {
    const tag = encodeURIComponent(JSON.stringify({ s: "Instagram", m: "social", c: "double_knockout", x: "bio" }));
    check("order with a campaign cookie is saved", (await post("WithCookie", "onr_attr=" + tag)) === 201);
    let r = await row("WithCookie");
    check("source, medium, campaign and content are recorded (lower-cased)", r?.marketing_source === "instagram" && r?.marketing_medium === "social" && r?.marketing_campaign === "double_knockout" && r?.marketing_content === "bio", JSON.stringify(r));
    check("order without a cookie is saved", (await post("NoCookie")) === 201);
    r = await row("NoCookie");
    check("order without a cookie has no source (shows as unknown)", !r?.marketing_source, JSON.stringify(r));
    const evil = encodeURIComponent(JSON.stringify({ s: "<script>alert(1)</script>evil'; DROP TABLE x;--", m: "x".repeat(500), c: "ok", x: "" }));
    check("order with a hostile cookie is still saved", (await post("Hostile", "onr_attr=" + evil)) === 201);
    r = await row("Hostile");
    check("hostile cookie is cleaned and shortened", !!r && !/[<>';]/.test(r.marketing_source || "") && (r.marketing_medium || "").length <= 60, JSON.stringify(r));
    check("order with a broken cookie is still saved", (await post("Broken", "onr_attr=%%%not-json")) === 201);
    const un = await fetch(BASE + "/api/admin/marketing/sources");
    check("the report needs an admin login", un.status === 401 || un.status === 403, "(status " + un.status + ")");
    const rep: any[] = (await db.execute(sql`SELECT COALESCE(NULLIF(marketing_source,''),'unknown') AS s, count(*)::int AS n FROM customer_orders WHERE customer_first_name='Attr' GROUP BY 1`)).rows as any[];
    check("report grouping sees instagram and unknown", rep.some((x) => x.s === "instagram" && x.n === 1) && rep.some((x) => x.s === "unknown"), JSON.stringify(rep));
  } finally {
    const ids = (await db.execute(sql`SELECT id FROM customer_orders WHERE customer_first_name = 'Attr' AND lower(customer_email) = 'voucher-test@example.com'`)).rows as any[];
    for (const o of ids) {
      await db.execute(sql`DELETE FROM customer_order_status_history WHERE order_id = ${o.id}`);
      await db.execute(sql`DELETE FROM customer_order_items WHERE order_id = ${o.id}`);
      await db.execute(sql`DELETE FROM customer_orders WHERE id = ${o.id}`);
    }
    await db.execute(sql`DELETE FROM admin_notifications WHERE created_at > NOW() - INTERVAL '10 minutes' AND message LIKE '%Attr%'`);
  }
  console.log(out.join("\n"));
  console.log(failed ? "\nSOME CHECKS FAILED" : `\nALL ${out.length} CHECKS PASSED`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(out.join("\n")); console.error(e); process.exit(1); });
