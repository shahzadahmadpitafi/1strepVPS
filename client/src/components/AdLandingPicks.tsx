import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { convertToDirectUrl } from "@/lib/imageUtils";

/**
 * For people who tap the Boxing Day ad: the half-price products, first thing on the screen.
 * Only shows when the visitor arrived from a "boxing" campaign link, and only while products are actually at 50% off,
 * so it disappears by itself when the sale ends.
 */
interface P { id: string; name: string; retailPrice: string; salePrice?: string | null; imageUrl?: string; isActive?: boolean }

export default function AdLandingPicks() {
  // Read once on arrival, so the block stays while the visitor is on the home page.
  const [fromAd] = useState(() => /^boxing/i.test(new URLSearchParams(window.location.search).get("utm_campaign") || ""));
  const { data: products = [] } = useQuery<P[]>({ queryKey: ["/api/products"], enabled: fromAd });
  if (!fromAd) return null;
  const half = products.filter((p) => {
    const retail = Number(p.retailPrice), sale = Number(p.salePrice) || 0;
    return p.isActive !== false && p.imageUrl && sale > 0 && sale <= retail / 2;
  }).slice(0, 3);
  if (half.length === 0) return null;
  return (
    <section className="w-full px-3 pb-5 pt-4" style={{ background: "#0a0a0a" }} aria-label="50% off now" data-testid="ad-landing-picks">
      <div className="mx-auto max-w-3xl">
        <h1 className="mb-3 text-center text-3xl text-white md:text-5xl" style={{ fontFamily: "'Anton','Impact',sans-serif", letterSpacing: "0.01em" }}>50% OFF. ENDS 31 DEC.</h1>
        <div className="grid grid-cols-3 gap-2 md:gap-4">
          {half.map((p) => (
            <Link key={p.id} href={`/product/${p.id}`} className="block" data-testid={`ad-pick-${p.id}`}>
              <div className="relative aspect-[4/5] overflow-hidden rounded-md bg-[#f0eeeb]">
                <img src={convertToDirectUrl(p.imageUrl, 400)} alt={p.name} className="absolute inset-0 h-full w-full object-contain" />
              </div>
              <div className="mt-1.5 line-clamp-2 min-h-[2.1rem] text-[12px] font-semibold leading-tight text-white md:text-sm">{p.name}</div>
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-base font-bold text-white">£{Number(p.salePrice).toFixed(2)}</span>
                <span className="text-xs text-white/50 line-through">£{Number(p.retailPrice).toFixed(2)}</span>
              </div>
              <span className="mt-1.5 block rounded-sm bg-white py-2 text-center text-[11px] font-bold tracking-[0.12em] text-black">SHOP NOW</span>
            </Link>
          ))}
        </div>
        <Link href="/shop-clean" className="mt-3 block text-center text-xs font-bold tracking-[0.16em] text-white underline underline-offset-4">SHOP ALL PRODUCTS</Link>
      </div>
    </section>
  );
}
