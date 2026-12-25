import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { convertToDirectUrl } from "@/lib/imageUtils";
import { SpendOfferChip, useSpendOffer } from "@/components/DoubleKnockout";

/**
 * "Boxing Day picks": a row of best-selling products straight under the homepage banner, with how each takes part in the
 * Double Knockout. Only shows while that offer is on or about to start.
 */
interface P { id: string; name: string; retailPrice: string; salePrice?: string | null; imageUrl?: string; isActive?: boolean; salesCount?: number; viewCount?: number; isHeroProduct?: boolean }
const GOLD = "#e2b93b", WINE = "#5c0a16";

export default function BoxingDayPicks() {
  const offer = useSpendOffer();
  const on = !!offer && (offer.active || offer.upcoming);
  const { data: products = [] } = useQuery<P[]>({ queryKey: ["/api/products"], enabled: on });
  if (!on) return null;
  const picks = products
    .filter((p) => p.isActive !== false && p.imageUrl && Number(p.retailPrice) > 0)
    .sort((a, b) => (Number(b.salesCount) || 0) * 3 + (Number(b.viewCount) || 0) - ((Number(a.salesCount) || 0) * 3 + (Number(a.viewCount) || 0)))
    .slice(0, 6);
  if (picks.length < 3) return null;
  return (
    <section className="relative w-full" aria-label="Boxing Day picks" data-testid="boxing-day-picks" style={{ background: "linear-gradient(180deg,#f6f1e7 0, #f6f1e7 6px, #1a0a0e 6px, #120608 100%)" }}>
      <div className="mx-auto max-w-7xl px-5 pb-10 pt-10 md:pt-12">
        <div className="mb-5 flex items-end justify-between gap-4">
          <div>
            <div className="text-[11px] font-bold tracking-[0.22em]" style={{ color: GOLD }}><span className="md:hidden">BEST SELLERS</span><span className="hidden md:inline">BEST SELLERS · COUNTS TOWARDS THE DOUBLE KNOCKOUT</span></div>
            <h2 className="mt-1 whitespace-nowrap text-[1.7rem] leading-none text-white md:text-5xl" style={{ fontFamily: "'Anton','Impact',sans-serif", letterSpacing: "0.01em" }}>
              <span className="mr-2 align-middle" style={{ fontFamily: "'Great Vibes', cursive", color: GOLD, fontSize: "1.15em", textTransform: "none" }}>Boxing Day</span>PICKS
            </h2>
          </div>
          <Link href="/shop-clean" className="shrink-0 rounded-sm border px-3 py-2 text-[11px] font-bold tracking-[0.14em] text-white hover:bg-white/10 md:px-4 md:text-xs md:tracking-[0.18em]" style={{ borderColor: GOLD }}>VIEW ALL →</Link>
        </div>
        <div className="-mx-5 flex scroll-pl-5 snap-x gap-3 overflow-x-auto px-5 pb-2 md:mx-0 md:grid md:grid-cols-3 md:gap-4 md:overflow-visible md:px-0 lg:grid-cols-6">
          {picks.map((p) => {
            const retail = Number(p.retailPrice), sale = Number(p.salePrice) || 0;
            const onSale = sale > 0 && sale < retail;
            return (
              <Link key={p.id} href={`/product/${p.id}`} className="group w-40 shrink-0 snap-start md:w-auto" data-testid={`pick-${p.id}`}>
                <div className="relative aspect-[4/5] overflow-hidden rounded-lg bg-[#ece7dc]" style={{ border: `2px solid ${GOLD}55` }}>
                  <img src={convertToDirectUrl(p.imageUrl, 400)} alt={p.name} loading="lazy" decoding="async" className="absolute inset-0 h-full w-full object-contain transition-transform duration-300 group-hover:scale-105" />
                  <SpendOfferChip onSale={onSale} />
                </div>
                <div className="mt-2 line-clamp-2 text-xs font-semibold leading-tight text-white md:text-sm">{p.name}</div>
                <div className="mt-1 flex items-baseline gap-2">
                  <span className="text-sm font-bold md:text-base" style={{ color: GOLD }}>£{(onSale ? sale : retail).toFixed(2)}</span>
                  {onSale && <span className="text-xs text-white/50 line-through">£{retail.toFixed(2)}</span>}
                </div>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}
