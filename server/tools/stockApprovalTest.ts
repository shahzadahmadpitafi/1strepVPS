/**
 * Stock approval test. RUN ONLY AGAINST A COPY OF THE SITE (never live):
 *   DATABASE_URL=<clone db ending _stg> TEST_BASE=http://127.0.0.1:5055 npx tsx server/tools/stockApprovalTest.ts
 * The default stock editors (Dennis + Shahzad accounts) get a test password in the copy, and the shared "admin" account
 * stays a non-editor. Checks: stock typed on a product by a non-editor is NOT lost (saved as a request), nothing goes live
 * before approval, editors (including Shahzad) can approve or correct or reject, a double click applies once, others cannot approve.
 */
import crypto from "crypto";
import bcrypt from "bcryptjs";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { stockEditors } from "../stockGuard";

const BASE = process.env.TEST_BASE || "http://127.0.0.1:5055";
if (!/127\.0\.0\.1|localhost/.test(BASE) || /:5000\b/.test(BASE) || !/_stg\b/.test(process.env.DATABASE_URL || "")) { console.error("Refusing to run: must be the test copy"); process.exit(3); }

let failed = 0;
const check = (name: string, ok: boolean, detail = "") => { const l = `${ok ? "PASS" : "FAIL"}  ${name} ${detail}`; console.log(l); if (!ok) failed++; };

class Client {
  jar: Record<string, string> = {};
  get cookie() { return Object.entries(this.jar).map(([k, v]) => k + "=" + v).join("; "); }
  async req(method: string, path: string, body?: any) {
    const r = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", "X-Forwarded-Proto": "https", ...(this.cookie ? { Cookie: this.cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of ((r.headers as any).getSetCookie?.() as string[]) || []) { const [kv] = c.split(";"); const i = kv.indexOf("="); this.jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const t = await r.text(); let j: any = {}; try { j = JSON.parse(t); } catch { /* html */ }
    return { status: r.status, j, text: t };
  }
  post = (p: string, b?: any) => this.req("POST", p, b ?? {});
  patch = (p: string, b?: any) => this.req("PATCH", p, b ?? {});
  get = (p: string) => this.req("GET", p);
}
const PW = "TestPass!2345";
const waitFor = async (fn: () => Promise<boolean>, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 200)); } return fn(); };

(async () => {
  const hash = await bcrypt.hash(PW, 10);
  const SHAHZAD = "cee4400c-cf9a-401a-a155-1d48ccdfaa24", DENNIS = "6260f553-2058-412b-8144-0f4b31c42cf9", SHARED = "40fc48e3-494f-4e97-8f9b-38eab9d9da46";
  for (const id of [SHAHZAD, DENNIS, SHARED]) await db.execute(sql`UPDATE users SET password = ${hash} WHERE id = ${id}`);
  const emails: Record<string, string> = {};
  for (const r of (await db.execute(sql`SELECT id, email FROM users WHERE id IN (${SHAHZAD}, ${DENNIS}, ${SHARED})`)).rows as any[]) emails[r.id] = r.email;
  check("the default stock editors are Dennis and Shahzad", stockEditors().includes(DENNIS) && stockEditors().includes(SHAHZAD) && !stockEditors().includes(SHARED));

  const team = new Client(), shahzad = new Client(), dennis = new Client();
  check("shared team login works", (await team.post("/api/auth/admin/login", { email: emails[SHARED], password: PW })).status === 200);
  check("Shahzad's admin login works", (await shahzad.post("/api/auth/admin/login", { email: emails[SHAHZAD], password: PW })).status === 200);
  await dennis.post("/api/auth/admin/login", { email: emails[DENNIS], password: PW });

  const wh: any[] = (await db.execute(sql`SELECT id, name FROM warehouses WHERE is_active ORDER BY is_primary DESC LIMIT 2`)).rows as any[];
  if (!wh.length) { console.log("FAIL  no warehouse in the copy"); process.exit(1); }
  const tag = crypto.randomBytes(3).toString("hex").toUpperCase();
  const prodBody = (sku: string, name: string, qty: number) => ({
    name, sku, category: "Jackets", description: "test", retailPrice: "50", wholesalePrice: "25", costPrice: "10", activityType: "", isActive: true,
    colors: ["Black"], sizes: ["S", "M"], colorSizeAvailability: { Black: ["S", "M"] },
    warehouseStock: { [wh[0].id]: { quantity: qty, location: "AISLE 9 - BOX 1", minStockLevel: 5 } },
  });
  const stockOf = async (pid: string) => ({
    wh: Number(((await db.execute(sql`SELECT COALESCE(SUM(quantity),0) q FROM warehouse_inventory WHERE product_id = ${pid} AND warehouse_id = ${wh[0].id}`)).rows[0] as any).q),
    variants: Number(((await db.execute(sql`SELECT COALESCE(SUM(stock_quantity),0) q FROM product_variants WHERE product_id = ${pid}`)).rows[0] as any).q),
  });
  const pendingFor = async (pid: string) => (await db.execute(sql`SELECT * FROM stock_set_requests WHERE product_id = ${pid} ORDER BY id DESC`)).rows as any[];

  // ── a team member adds a new product with stock ──
  const c1 = await team.post("/api/admin/products", prodBody("ZZT-" + tag + "-A", "Test Robe A " + tag, 30));
  const pidA = c1.j.id;
  check("the product saves even though the team login cannot set stock (blank Activity Type too)", c1.status === 201 && !!pidA, `(${c1.status} ${c1.j.error || ""} ${c1.j.details || ""})`);
  check("the team member is told the stock is waiting for approval", c1.j.stockPendingApproval === true);
  const stA = await stockOf(pidA);
  check("nothing goes live before approval (no stock yet)", stA.wh === 0 && stA.variants === 0, JSON.stringify(stA));
  const reqA = (await waitFor(async () => (await pendingFor(pidA)).length > 0)) ? (await pendingFor(pidA))[0] : null;
  check("the typed stock is kept as a pending request (not thrown away)", !!reqA && reqA.status === "pending" && reqA.mode === "create" && reqA.payload.warehouseStock[wh[0].id].quantity === 30 && reqA.requested_by === SHARED, JSON.stringify(reqA?.payload));
  const alert1: any = (await db.execute(sql`SELECT title, message FROM admin_notifications WHERE type = 'stock_alert' AND title LIKE 'Stock numbers waiting%' ORDER BY created_at DESC LIMIT 1`)).rows[0];
  check("the bell notification now says it is waiting for approval (not 'blocked')", !!alert1 && /Test Robe A/.test(alert1.message) && !/blocked/i.test(alert1.title));
  const noBlocked: any = (await db.execute(sql`SELECT count(*) n FROM admin_notifications WHERE type = 'stock_alert' AND title = 'Stock change blocked' AND created_at > NOW() - INTERVAL '2 minutes'`)).rows[0];
  check("...and no scary 'Stock change blocked' alert is raised for it", Number(noBlocked.n) === 0);

  // ── who can see / approve ──
  const listTeam = (await team.get("/api/admin/stock-requests")).j;
  const listShz = (await shahzad.get("/api/admin/stock-requests")).j;
  check("the team login sees the request but cannot decide it", listTeam.canDecide === false && (listTeam.setRequests || []).some((r: any) => r.id === reqA.id));
  check("Shahzad sees it and can decide it, with the warehouse name and current stock", listShz.canDecide === true && (listShz.setRequests || []).some((r: any) => r.id === reqA.id && r.lines[0].warehouse === wh[0].name && r.lines[0].quantity === 30 && r.lines[0].current === 0));
  check("the team login cannot approve", (await team.post(`/api/admin/stock-set-requests/${reqA.id}/approve`)).status === 403 && (await stockOf(pidA)).wh === 0);
  check("the team login cannot reject either", (await team.post(`/api/admin/stock-set-requests/${reqA.id}/reject`)).status === 403);
  check("approving needs a login", (await new Client().post(`/api/admin/stock-set-requests/${reqA.id}/approve`)).status >= 401);

  // ── Shahzad approves with a corrected amount; double click applies once ──
  const dbl = await Promise.all([1, 2, 3].map(() => shahzad.post(`/api/admin/stock-set-requests/${reqA.id}/approve`, { quantities: { [wh[0].id]: 24 } })));
  const stA2 = await stockOf(pidA);
  check("three approve clicks at once apply it exactly once", dbl.filter((x) => x.status === 200).length === 1 && dbl.filter((x) => x.status === 409).length === 2, JSON.stringify(dbl.map((x) => x.status)));
  check("the corrected amount (24, not 30) is what went live, in the warehouse and spread across the sizes", stA2.wh === 24 && stA2.variants === 24, JSON.stringify(stA2));
  const done: any = (await pendingFor(pidA))[0];
  check("the request records who approved it and what was applied", done.status === "approved" && /Shahzad|admin|Its/i.test(done.decided_by_label || "") && done.applied_payload.warehouseStock[wh[0].id].quantity === 24);
  const manual: any = (await db.execute(sql`SELECT allowed, user_id FROM stock_manual_edits WHERE route LIKE '%stock-set-requests/approve' ORDER BY id DESC LIMIT 1`)).rows[0];
  check("the approval is written to the stock audit as an allowed change by Shahzad", manual?.allowed === true && manual.user_id === SHAHZAD);
  check("an already-decided request cannot be approved again or rejected", (await shahzad.post(`/api/admin/stock-set-requests/${reqA.id}/approve`)).status === 409 && (await shahzad.post(`/api/admin/stock-set-requests/${reqA.id}/reject`)).status === 409);

  // ── reject path ──
  const c2 = await team.post("/api/admin/products", prodBody("ZZT-" + tag + "-B", "Test Robe B " + tag, 50));
  const reqB = (await waitFor(async () => (await pendingFor(c2.j.id)).length > 0)) ? (await pendingFor(c2.j.id))[0] : null;
  const rj = await dennis.post(`/api/admin/stock-set-requests/${reqB.id}/reject`, { note: "wrong amount" });
  check("Dennis can reject: nothing is applied and the product stays at no stock", rj.status === 200 && (await stockOf(c2.j.id)).wh === 0 && (await pendingFor(c2.j.id))[0].status === "rejected");

  // ── editing an existing product ──
  const upd = await team.patch(`/api/admin/products/${pidA}`, { ...prodBody("ZZT-" + tag + "-A", "Test Robe A " + tag, 10), description: "edited" });
  check("editing a product as the team login saves the edit and queues the new stock numbers", upd.status === 200 && upd.j.stockPendingApproval === true && (await stockOf(pidA)).wh === 24);
  const reqU = (await waitFor(async () => (await pendingFor(pidA)).filter((r) => r.status === "pending").length > 0)) ? (await pendingFor(pidA)).find((r) => r.status === "pending") : null;
  check("...as an 'update' request", !!reqU && reqU.mode === "update" && reqU.payload.warehouseStock[wh[0].id].quantity === 10);
  const apU = await shahzad.post(`/api/admin/stock-set-requests/${reqU.id}/approve`);
  const stU = await stockOf(pidA);
  check("approving the edit changes the warehouse stock and the sizes to match", apU.status === 200 && stU.wh === 10 && stU.variants === 10, JSON.stringify(stU));
  const desc: any = (await db.execute(sql`SELECT description FROM products WHERE id = ${pidA}`)).rows[0];
  check("the non-stock part of the edit was saved straight away", desc.description === "edited");

  // ── saves with no stock numbers are untouched ──
  const before = Number(((await db.execute(sql`SELECT count(*) n FROM stock_set_requests`)).rows[0] as any).n);
  const plain: any = prodBody("ZZT-" + tag + "-C", "Test Robe C " + tag, 0); delete plain.warehouseStock;
  const c3 = await team.post("/api/admin/products", plain);
  check("a product saved with no stock numbers creates no request and no alert", c3.status === 201 && !c3.j.stockPendingApproval && Number(((await db.execute(sql`SELECT count(*) n FROM stock_set_requests`)).rows[0] as any).n) === before);
  const c4 = await shahzad.post("/api/admin/products", prodBody("ZZT-" + tag + "-D", "Test Robe D " + tag, 12));
  check("Shahzad (an editor) can set stock directly: it goes live at once, no request", c4.status === 201 && !c4.j.stockPendingApproval && (await stockOf(c4.j.id)).wh === 12 && (await pendingFor(c4.j.id)).length === 0);

  // ── custom activity types now save ──
  const c5 = await team.post("/api/admin/products", { ...prodBody("ZZT-" + tag + "-E", "Test Robe E " + tag, 0), activityType: "crossfit", warehouseStock: undefined });
  const at: any = (await db.execute(sql`SELECT activity_type FROM products WHERE id = ${c5.j.id}`)).rows[0];
  check("a custom activity type (crossfit) saves, and a blank one becomes 'general'", c5.status === 201 && at?.activity_type === "crossfit" && ((await db.execute(sql`SELECT activity_type FROM products WHERE id = ${c1.j.id}`)).rows[0] as any).activity_type === "general");

  // tidy
  for (const pid of [pidA, c2.j.id, c3.j.id, c4.j.id, c5.j.id]) {
    await db.execute(sql`DELETE FROM warehouse_inventory WHERE product_id = ${pid}`);
    await db.execute(sql`DELETE FROM stock_set_requests WHERE product_id = ${pid}`);
  }
  console.log(failed ? `\nRESULT: ${failed} FAILED` : "\nRESULT: ALL PASS");
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error("TEST ERROR:", e?.stack || e); process.exit(2); });
