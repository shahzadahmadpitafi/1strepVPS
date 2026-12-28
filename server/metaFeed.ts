/**
 * Product feed for the Instagram / Facebook shop (Meta Commerce Manager "scheduled feed").
 *
 *   https://1strep.com/feeds/meta-products.csv
 *
 * One row per size/colour, built live from the website's own products, so prices (including the Boxing Day sale
 * prices), stock and photos are always the same as on the shop. Read-only: it writes nothing.
 * Only active, "available" products are listed ("upcoming" products are left out until they are released).
 * Wholesale/cost prices are never included.
 */
import type { Express } from "express";
import { db } from "./db";
import { sql } from "drizzle-orm";

const SITE = (process.env.PUBLIC_SITE_URL || "https://1strep.com").replace(/\/+$/, "");
// Some older products still point at the retired host 1strep.qanzakglobal.com; the same files are served from the live domain.
const abs = (u: any) => { const s = String(u || "").trim().replace(/^https?:\/\/1strep\.qanzakglobal\.com/i, SITE); if (!s) return ""; return /^https?:\/\//i.test(s) ? s : SITE + (s.startsWith("/") ? s : "/" + s); };
const ours = (u: string) => u.startsWith(SITE + "/");
const clean = (s: any) => String(s ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
const csv = (v: any) => { const s = String(v ?? ""); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const gbp = (n: any) => (Math.round(Number(n) * 100) / 100).toFixed(2) + " GBP";

const GOOGLE_CAT: Record<string, string> = {
  "Hats": "Apparel & Accessories > Clothing Accessories > Hats",
  "Backpacks": "Luggage & Bags > Backpacks",
  "Accessories": "Apparel & Accessories > Clothing Accessories",
  "Bras": "Apparel & Accessories > Clothing > Activewear",
  "Leggings": "Apparel & Accessories > Clothing > Activewear",
  "Shorts": "Apparel & Accessories > Clothing > Activewear",
  "Track Pants": "Apparel & Accessories > Clothing > Activewear",
  "Vests & Crop Tops": "Apparel & Accessories > Clothing > Activewear",
};
const GENDER: Record<string, string> = { men: "male", women: "female", unisex: "unisex" };

const HEADER = ["id", "title", "description", "availability", "condition", "price", "sale_price", "link", "image_link", "additional_image_link", "brand",
  "item_group_id", "color", "size", "gender", "age_group", "google_product_category", "product_type", "material", "quantity_to_sell_on_facebook"];

let cache: { at: number; body: string; rows: number } | null = null;

async function buildFeed(): Promise<{ body: string; rows: number }> {
  const prods = (await db.execute(sql`
    SELECT p.id, p.name, COALESCE(NULLIF(trim(p.description),''), NULLIF(trim(p.detailed_description),'')) AS descr, p.category, p.gender::text AS gender,
           p.sku AS psku, p.retail_price::numeric AS p_retail, p.sale_price::numeric AS p_sale, p.image_url, p.materials, p.features,
           v.id AS vid, v.sku AS vsku, v.size, v.color, v.retail_price::numeric AS v_retail, v.sale_price::numeric AS v_sale, v.stock_quantity, v.status::text AS vstatus
    FROM products p JOIN product_variants v ON v.product_id = p.id
    WHERE p.is_active AND NOT p.is_deleted AND p.availability_status::text = 'available' AND v.is_active
    ORDER BY p.name, v.color, v.size`)).rows as any[];
  const imgs = (await db.execute(sql`
    SELECT i.product_id, i.url, COALESCE(i.color,'') AS color, i.is_primary FROM product_images i JOIN products p ON p.id = i.product_id
    WHERE p.is_active AND NOT p.is_deleted ORDER BY i.is_primary DESC, i.sort_order, i.created_at`)).rows as any[];
  const byProd = new Map<string, any[]>();
  for (const i of imgs) { const a = byProd.get(i.product_id) || []; a.push(i); byProd.set(i.product_id, a); }

  const lines: string[] = [HEADER.join(",")];
  const seen = new Set<string>();
  let n = 0;
  for (const r of prods) {
    const id = String(r.vsku || `${r.psku}-${r.size}-${r.color}`.replace(/\s+/g, "")).trim();
    if (!id || seen.has(id)) continue; seen.add(id);
    const price = Number(r.v_retail) > 0 ? Number(r.v_retail) : Number(r.p_retail);
    if (!(price > 0)) continue;
    const saleRaw = r.v_sale != null ? Number(r.v_sale) : r.p_sale != null ? Number(r.p_sale) : null;
    const sale = saleRaw != null && saleRaw > 0 && saleRaw < price ? saleRaw : null;
    const list = byProd.get(r.id) || [];
    const colour = String(r.color || "").trim().toLowerCase();
    const same = colour ? list.filter((i) => String(i.color).trim().toLowerCase() === colour) : [];
    const ordered = [...same, ...list.filter((i) => !same.includes(i))];
    const sameUrls = same.map((i) => abs(i.url)).filter(Boolean);
    const otherUrls = [...list.filter((i) => !same.includes(i)).map((i) => abs(i.url)), abs(r.image_url)].filter(Boolean);
    // The photo of this colour always comes first (so a black hoodie never shows a grey one); within each group, photos hosted on
    // our own site come before third-party links such as Dropbox.
    const pr = (a: string[]) => [...a.filter(ours), ...a.filter((u) => !ours(u))];
    const sorted = Array.from(new Set([...pr(sameUrls), ...pr(otherUrls)]));
    const main = sorted[0];
    if (!main) continue;
    const extra = sorted.slice(1, 6);
    const stock = Math.max(0, Number(r.stock_quantity) || 0);
    const inStock = r.vstatus === "available" && stock > 0;
    const feat = (Array.isArray(r.features) ? r.features : []).map((f: any) => clean(f).replace(/[.\s]+$/, "")).filter(Boolean).slice(0, 6);
    const desc = clean(r.descr) || (feat.length ? `${clean(r.name)} by 1stRep. ${feat.join(". ")}.` : `${clean(r.name)} by 1stRep. Premium activewear and leisurewear, designed in the UK.`);
    const row = [
      id, clean(r.name), desc.slice(0, 5000), inStock ? "in stock" : "out of stock", "new", gbp(price), sale ? gbp(sale) : "",
      `${SITE}/product/${r.id}`, main, extra.join(","), "1stRep", r.psku || r.id, r.color || "", r.size || "", GENDER[String(r.gender)] || "unisex", "adult",
      GOOGLE_CAT[r.category] || "Apparel & Accessories > Clothing", clean(r.category), clean(r.materials), inStock ? stock : 0,
    ];
    lines.push(row.map(csv).join(","));
    n++;
  }
  return { body: lines.join("\n") + "\n", rows: n };
}

export function registerMetaFeedRoutes(app: Express) {
  app.get("/feeds/meta-products.csv", async (_req, res) => {
    try {
      if (!cache || Date.now() - cache.at > 5 * 60_000) { const b = await buildFeed(); cache = { at: Date.now(), ...b }; }
      res.set({ "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "public, max-age=300", "X-Feed-Rows": String(cache.rows) });
      res.send(cache.body);
    } catch (e: any) {
      console.error("[MetaFeed]", e?.message || e);
      res.status(500).type("text/plain").send("Feed unavailable");
    }
  });
}
