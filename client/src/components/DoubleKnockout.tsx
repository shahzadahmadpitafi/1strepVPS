import { useEffect, useId, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { queryClient } from "@/lib/queryClient";

/**
 * Spend-more-save-more offer ("Double Knockout", Boxing Day). It only shows while the server says an offer is running
 * (server/doubleKnockout.ts), or about to start (a "starts at midnight" countdown). The discount itself is worked out by the server.
 *
 * Preview (design check): open  https://1strep.com/?knockoutPreview=1  in your browser (turn off with ?knockoutPreview=0).
 * It only changes what THIS browser shows (the banner and a "preview only" strip); no discount is ever applied by it.
 */
export interface SpendTier { spend: number; pct: number }
export interface SpendOffer { active: boolean; upcoming?: boolean; name?: string; startsAt?: string; endsAt?: string; tiers?: SpendTier[]; preview?: boolean }
interface Quote {
  active: boolean; applies?: boolean; tiers?: SpendTier[];
  qualifyingSpend?: number; fullPriceValue?: number; tierPct?: number; discount?: number;
  next?: { spend: number; pct: number; remaining: number } | null;
}
type BasketItem = { productId: string; quantity: number; size?: string | null; color?: string | null; storefrontSlug?: string; resellerId?: string };

export const KNOCKOUT_CODE = "DOUBLEKNOCKOUT";
const GOLD = "#e2b93b", GOLD_D = "#a8821b", RED = "#c8102e", RED_D = "#8e0a1f", RED_L = "#ee3b52", CREAM = "#fff4de", GREEN = "#1c6b3f", GREEN_D = "#0f4a2a", WINE = "#5c0a16";
const ANTON = "'Anton', 'Impact', 'Arial Narrow', sans-serif";
const SCRIPT = "'Great Vibes', 'Brush Script MT', cursive";

// The last answer from the server is remembered in this browser, so on a repeat visit the banner is there on the very first
// paint (no flash of the old homepage banner). It is always re-checked with the server straight away.
const OFFER_CACHE_KEY = "dk_offer_v1";
function readOfferCache(): { data: SpendOffer; at: number } | undefined {
  try {
    if (typeof window === "undefined") return undefined;
    const j = JSON.parse(window.localStorage.getItem(OFFER_CACHE_KEY) || "null");
    if (!j?.data || typeof j.at !== "number" || Date.now() - j.at > 6 * 3600 * 1000) return undefined;
    return j;
  } catch { return undefined; }
}
/** Poll quickly around the start and end moments so the page flips by itself within a few seconds of midnight. */
function offerRefetchMs(d?: SpendOffer): number {
  const now = Date.now();
  const near = (iso?: string) => !!iso && Math.abs(new Date(iso).getTime() - now) < 150_000;
  return near(d?.startsAt) || near(d?.endsAt) ? 4_000 : 60_000;
}
function useSpendOfferQuery() {
  const cached = useMemo(readOfferCache, []);
  const q = useQuery<SpendOffer>({
    queryKey: ["/api/spend-offer"], staleTime: 20_000,
    initialData: cached?.data, initialDataUpdatedAt: cached?.at,
    refetchInterval: (query: any) => offerRefetchMs(query?.state?.data),
  });
  useEffect(() => {
    if (q.data && q.isFetched) { try { window.localStorage.setItem(OFFER_CACHE_KEY, JSON.stringify({ data: q.data, at: Date.now() })); } catch { /* ignore */ } }
  }, [q.data, q.isFetched]);
  return q;
}
/** True until the very first answer has arrived (only when nothing is remembered). */
export function useSpendOfferLoading() { return useSpendOfferQuery().isLoading; }
export function useSpendOffer(): SpendOffer | undefined {
  const { data } = useSpendOfferQuery();
  let preview = false;
  try {
    if (typeof window !== "undefined") {
      const q = new URLSearchParams(window.location.search).get("knockoutPreview");
      if (q === "1") window.localStorage.setItem("knockoutPreview", "1");
      if (q === "0") window.localStorage.removeItem("knockoutPreview");
      preview = window.localStorage.getItem("knockoutPreview") === "1";
    }
  } catch { /* ignore */ }
  if (!data?.active && !data?.upcoming && preview) {
    return { active: true, preview: true, name: "Preview", startsAt: "2026-12-26T00:00:00Z", endsAt: "2027-01-01T00:00:00Z", tiers: [{ spend: 50, pct: 15 }, { spend: 100, pct: 20 }, { spend: 150, pct: 25 }] };
  }
  return data;
}

export function useSpendQuote(items: BasketItem[]) {
  const sig = items.map((i) => `${i.productId}|${i.size ?? ""}|${i.color ?? ""}|${i.quantity}|${i.storefrontSlug ?? ""}|${i.resellerId ?? ""}`).join(",");
  const { data } = useQuery<Quote>({
    queryKey: ["/api/spend-offer/quote", sig],
    enabled: items.length > 0,
    staleTime: 15_000,
    queryFn: async () => {
      const r = await fetch("/api/spend-offer/quote", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cartItems: items.map((i) => ({ productId: i.productId, quantity: i.quantity, size: i.size ?? null, color: i.color ?? null, storefrontSlug: i.storefrontSlug ?? null, resellerId: i.resellerId ?? null })) }),
      });
      return r.ok ? r.json() : { active: false };
    },
  });
  return data;
}

/** How much the Double Knockout takes off this basket right now (0 when the offer is off or nothing qualifies). The server prices it. */
export function useSpendSaving(items: BasketItem[]): number {
  const q = useSpendQuote(items);
  return q?.active && q.applies !== false ? Math.max(0, q.discount ?? 0) : 0;
}

/** The basket message: a progress bar along the three tiers, what is unlocked, and what the next step is. */
export function SpendOfferNudge({ items }: { items: BasketItem[] }) {
  const q = useSpendQuote(items);
  if (!q?.active || q.applies === false || !q.tiers?.length) return null;
  const tiers = [...q.tiers].sort((a, b) => a.spend - b.spend);
  const top = tiers[tiers.length - 1].spend;
  const spend = q.qualifyingSpend ?? 0;
  const fill = Math.min(100, (spend / top) * 100);
  const unlocked = (q.discount ?? 0) > 0;
  const next = q.next;
  return (
    <div className="rounded-lg p-3.5 text-white" data-testid="spend-offer-nudge" style={{ border: `1px solid ${GOLD}88`, background: `linear-gradient(135deg, ${WINE}, #1c0609)` }}>
      <div className="flex items-center justify-between">
        <span className="text-base leading-none tracking-wide" style={{ fontFamily: ANTON, color: GOLD }}>THE DOUBLE KNOCKOUT</span>
        {unlocked && <span className="rounded-sm px-1.5 py-0.5 text-[11px] font-bold text-black" style={{ background: GOLD }}>{q.tierPct}% OFF UNLOCKED</span>}
      </div>
      <p className="mt-2 text-xs leading-snug text-white/90">
        {unlocked ? (
          <>You are saving <span className="font-bold text-white">£{(q.discount ?? 0).toFixed(2)}</span> on your full-price items, applied automatically at checkout.
            {next ? <> Spend <span className="font-bold text-white">£{next.remaining.toFixed(2)} more</span> to get {next.pct}% off.</> : <> That is the biggest saving.</>}</>
        ) : next ? (
          <>Spend <span className="font-bold text-white">£{next.remaining.toFixed(2)} more</span> to unlock {next.pct}% off your full-price items. Sale items count towards your spend.</>
        ) : (
          <>The extra saving applies to full-price items. Sale items count towards your spend.</>
        )}
      </p>
      <div className="relative mt-3 mb-5">
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/20">
          <div className="h-full rounded-full transition-all duration-500" style={{ width: `${fill}%`, background: GOLD }} />
        </div>
        {tiers.map((t) => {
          const left = (t.spend / top) * 100;
          const reached = spend >= t.spend;
          return (
            <div key={t.spend} className="absolute top-0 -translate-x-1/2 text-center" style={{ left: `${left}%`, marginLeft: left >= 100 ? "-0.5rem" : 0 }}>
              <div className="mx-auto h-1.5 w-0.5" style={{ background: reached ? "#000" : "#ffffff66" }} />
              <div className="mt-1.5 whitespace-nowrap text-[10px] font-semibold leading-tight" style={{ color: reached ? GOLD : "#ffffffb0" }}>
                £{t.spend}<br />{t.pct}% off
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ───────────────────────────── festive artwork ───────────────────────────── */
function Glove({ flip = 1, rot = 0, className = "", style }: { flip?: 1 | -1; rot?: number; className?: string; style?: React.CSSProperties }) {
  const u = useId().replace(/[^a-zA-Z0-9]/g, "");
  const g1 = `${u}a`, g2 = `${u}b`, g3 = `${u}c`;
  return (
    <svg viewBox="0 0 240 264" className={className} style={{ transform: `scaleX(${flip}) rotate(${rot}deg)`, overflow: "visible", filter: "drop-shadow(0 10px 18px rgba(0,0,0,.55)) drop-shadow(0 0 2px rgba(255,200,120,.6))", ...style }} aria-hidden="true">
      <defs>
        <radialGradient id={g1} cx="35%" cy="25%" r="85%"><stop offset="0" stopColor={RED_L} /><stop offset=".55" stopColor={RED} /><stop offset="1" stopColor={RED_D} /></radialGradient>
        <linearGradient id={g2} x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#e9dcc0" /><stop offset=".5" stopColor={CREAM} /><stop offset="1" stopColor="#d8c8a6" /></linearGradient>
        <linearGradient id={g3} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f6d86a" /><stop offset="1" stopColor={GOLD_D} /></linearGradient>
      </defs>
      <path d="M66 196 H186 L192 252 Q190 258 182 258 H70 Q62 258 60 252 Z" fill={`url(#${g2})`} />
      <path d="M54 152 C28 112 38 58 84 32 C128 8 196 20 214 68 C230 108 220 156 192 178 L188 204 H70 L68 178 C62 172 57 162 54 152 Z" fill={`url(#${g1})`} stroke="#ffd7a0" strokeOpacity=".7" strokeWidth="2.5" />
      <path d="M58 150 C30 154 12 130 20 108 C28 88 54 88 66 102 C74 112 74 134 66 146 Z" fill={RED_D} />
      <path d="M58 146 C38 148 24 130 30 114 C36 100 52 100 60 110" fill="none" stroke={RED_L} strokeWidth="3" opacity=".55" strokeLinecap="round" />
      <ellipse cx="108" cy="62" rx="34" ry="16" fill="#fff" opacity=".3" transform="rotate(-28 108 62)" />
      <path d="M92 118 C130 126 170 118 200 96" fill="none" stroke="#00000033" strokeWidth="3" strokeDasharray="7 6" strokeLinecap="round" />
      <path d="M80 170 H182" fill="none" stroke="#00000033" strokeWidth="3" strokeDasharray="7 6" strokeLinecap="round" />
      <rect x="60" y="214" width="132" height="22" fill={`url(#${g3})`} />
      <path d="M126 225 C96 196 66 214 82 238 C96 250 118 240 126 225 Z" fill={`url(#${g3})`} stroke={GOLD_D} strokeWidth="1.5" />
      <path d="M126 225 C156 196 186 214 170 238 C156 250 134 240 126 225 Z" fill={`url(#${g3})`} stroke={GOLD_D} strokeWidth="1.5" />
      <circle cx="126" cy="226" r="11" fill="#f6d86a" stroke={GOLD_D} strokeWidth="2" />
      <path d="M146 214 C158 188 184 190 192 200 C182 214 160 222 146 214 Z" fill={GREEN} stroke={GREEN_D} strokeWidth="1.5" />
      <path d="M148 216 C150 236 172 252 190 248 C192 232 174 214 148 216 Z" fill={GREEN} stroke={GREEN_D} strokeWidth="1.5" />
      <circle cx="150" cy="217" r="6" fill="#d11a33" /><circle cx="160" cy="223" r="6" fill="#d11a33" /><circle cx="153" cy="228" r="6" fill="#b40f27" />
    </svg>
  );
}

function Bauble({ size = 56, len = 70, col = "red", className = "", style }: { size?: number; len?: number; col?: "red" | "green" | "gold"; className?: string; style?: React.CSSProperties }) {
  const base = col === "red" ? RED : col === "green" ? GREEN : GOLD;
  const light = col === "red" ? RED_L : col === "green" ? "#35a268" : "#f6d86a";
  const dark = col === "red" ? RED_D : col === "green" ? GREEN_D : GOLD_D;
  const gid = `${useId().replace(/[^a-zA-Z0-9]/g, "")}${col}`;
  const h = len + size * 1.15;
  return (
    <svg width={size} height={h} viewBox={`0 0 ${size} ${h}`} className={className} style={{ overflow: "visible", ...style }} aria-hidden="true">
      <defs><linearGradient id={gid} x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor={light} /><stop offset=".6" stopColor={base} /><stop offset="1" stopColor={dark} /></linearGradient></defs>
      <line x1={size / 2} y1="0" x2={size / 2} y2={len} stroke={GOLD} strokeWidth="2" />
      <rect x={size / 2 - 7} y={len - 4} width="14" height="11" rx="2" fill={GOLD} />
      <polygon points={`${size / 2},${len + 6} ${size - 3},${len + 6 + size * .27} ${size - 3},${len + 6 + size * .75} ${size / 2},${len + 6 + size} 3,${len + 6 + size * .75} 3,${len + 6 + size * .27}`} fill={`url(#${gid})`} stroke={GOLD} strokeWidth="2.5" strokeLinejoin="round" />
      <polygon points={`${size / 2},${len + 6 + size * .12} ${size * .8},${len + 6 + size * .3} ${size * .8},${len + 6 + size * .6} ${size / 2},${len + 6 + size * .78} ${size * .2},${len + 6 + size * .6} ${size * .2},${len + 6 + size * .3}`} fill="none" stroke={GOLD} strokeWidth="1.4" opacity=".7" />
      <ellipse cx={size * .34} cy={len + 6 + size * .3} rx={size * .09} ry={size * .17} fill="#fff" opacity=".35" transform={`rotate(25 ${size * .34} ${len + 6 + size * .3})`} />
    </svg>
  );
}

function Bow({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  const u = useId().replace(/[^a-zA-Z0-9]/g, "");
  return (
    <svg viewBox="0 0 120 72" className={className} style={{ overflow: "visible", filter: "drop-shadow(0 4px 6px rgba(0,0,0,.45))", ...style }} aria-hidden="true">
      <defs><linearGradient id={`${u}w`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#f6d86a" /><stop offset="1" stopColor={GOLD_D} /></linearGradient></defs>
      <path d="M60 34 C30 2 2 14 10 40 C18 60 50 52 60 34 Z" fill={`url(#${u}w)`} stroke={GOLD_D} strokeWidth="1.5" />
      <path d="M60 34 C90 2 118 14 110 40 C102 60 70 52 60 34 Z" fill={`url(#${u}w)`} stroke={GOLD_D} strokeWidth="1.5" />
      <path d="M56 40 L36 70 L50 66 L58 52 Z" fill={`url(#${u}w)`} stroke={GOLD_D} strokeWidth="1.2" /><path d="M64 40 L84 70 L70 66 L62 52 Z" fill={`url(#${u}w)`} stroke={GOLD_D} strokeWidth="1.2" />
      <circle cx="60" cy="36" r="11" fill="#f6d86a" stroke={GOLD_D} strokeWidth="2" />
    </svg>
  );
}

/** A string of fairy lights along the top edge (twinkles; still when the visitor prefers reduced motion). */
function Lights() {
  const n = 26, W = 1560, cols = [RED_L, GOLD, "#35a268", CREAM];
  const pts = Array.from({ length: n + 1 }, (_, i) => { const x = (i / n) * W; const y = 14 + Math.sin((i / n) * Math.PI * 6) * 8 + (i % 2 ? 14 : 0); return [x, y] as const; });
  const wire = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${(y - (i % 2 ? 12 : 0)).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${W} 60`} preserveAspectRatio="xMidYMin slice" className="pointer-events-none absolute left-0 top-0 h-[46px] w-full md:h-[56px]" aria-hidden="true">
      <path d={wire} fill="none" stroke="#1a1a1a" strokeWidth="2.5" />
      {pts.map(([x, y], i) => (
        <g key={i} className={i % 2 ? "dk-twinkle-a" : "dk-twinkle-b"}>
          <circle cx={x} cy={y + 6} r="16" fill={cols[i % 4]} opacity=".22" />
          <rect x={x - 3} y={y - 6} width="6" height="8" fill="#222" />
          <ellipse cx={x} cy={y + 9} rx="6" ry="9" fill={cols[i % 4]} />
          <ellipse cx={x - 2} cy={y + 5} rx="1.8" ry="3" fill="#fff" opacity=".7" />
        </g>
      ))}
    </svg>
  );
}

const FLAKES = Array.from({ length: 44 }, (_, i) => ({ left: (i * 37 + (i % 7) * 11) % 100, size: 2 + ((i * 5) % 5), dur: 9 + ((i * 3) % 9), delay: -((i * 7) % 14), op: 0.35 + ((i * 13) % 5) / 10 }));
function Snow() {
  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true">
      {FLAKES.map((f, i) => (
        <span key={i} className="dk-flake absolute rounded-full bg-white" style={{ left: `${f.left}%`, top: "-12px", width: f.size, height: f.size, opacity: f.op, animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s`, ["--y" as any]: `${(i * 23) % 90}%` }} />
      ))}
    </div>
  );
}

const CSS = `
@keyframes dk-fall{0%{transform:translate3d(0,-12px,0)}50%{transform:translate3d(18px,320px,0)}100%{transform:translate3d(-10px,760px,0)}}
.dk-flake{animation-name:dk-fall;animation-timing-function:linear;animation-iteration-count:infinite}
@keyframes dk-tw{0%,100%{opacity:1}50%{opacity:.35}}
.dk-twinkle-a{animation:dk-tw 2.4s ease-in-out infinite}.dk-twinkle-b{animation:dk-tw 2.4s ease-in-out infinite;animation-delay:1.2s}
@keyframes dk-tick{from{transform:translateX(0)}to{transform:translateX(-50%)}}
.dk-ticker{animation:dk-tick 28s linear infinite}
@keyframes dk-sway{0%,100%{transform:rotate(-3deg)}50%{transform:rotate(3deg)}}
.dk-sway{transform-origin:50% 0;animation:dk-sway 5s ease-in-out infinite}
@media (prefers-reduced-motion: reduce){.dk-ticker{animation:none!important}.dk-flake,.dk-twinkle-a,.dk-twinkle-b,.dk-sway{animation:none!important}.dk-flake{top:var(--y)!important}}
`;

function useCountdown(targetIso?: string) {
  const target = targetIso ? new Date(targetIso).getTime() : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!target) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [target]);
  const left = Math.max(0, target - now);
  const done = !!target && left === 0;
  useEffect(() => {
    // when the clock reaches zero, ask the server straight away so the live sale appears without a page refresh
    if (done) queryClient.invalidateQueries({ queryKey: ["/api/spend-offer"] });
  }, [done]);
  const s = Math.floor(left / 1000);
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

function ukDay(iso?: string, shift = 0) {
  if (!iso) return null;
  const d = new Date(new Date(iso).getTime() + shift);
  const parts = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: "Europe/London" }).formatToParts(d);
  return { day: parts.find((p) => p.type === "day")!.value, month: parts.find((p) => p.type === "month")!.value.toUpperCase() };
}
/** "26–31 DECEMBER". The end time is midnight after the last day, so step back one second. */
function dateRange(offer: SpendOffer) {
  const a = ukDay(offer.startsAt), b = ukDay(offer.endsAt, -1000);
  if (!a || !b) return "";
  return a.month === b.month ? `${a.day}–${b.day} ${b.month}` : `${a.day} ${a.month} – ${b.day} ${b.month}`;
}

function HexPhoto({ src, className = "", style }: { src: string; className?: string; style?: React.CSSProperties }) {
  const HEX = "polygon(50% 0, 100% 25%, 100% 75%, 50% 100%, 0 75%, 0 25%)";
  return (
    <div className={`absolute ${className}`} style={{ clipPath: HEX, background: `linear-gradient(160deg,#f6d86a,${GOLD_D})`, ...style }}>
      <div className="absolute" style={{ inset: 4, clipPath: HEX, background: "#e8e8e8" }}>
        <img src={src} alt="" loading="eager" className="h-full w-full object-cover" />
      </div>
    </div>
  );
}

function Tag({ top, pct, small = false }: { top: string; pct: number; small?: boolean }) {
  // a red gift tag with a punched hole
  return (
    <div className={`relative px-2 text-center text-white ${small ? "pb-1.5 pt-3.5" : "pb-2 pt-4"}`} style={{ background: `linear-gradient(180deg,${RED_L},${RED} 40%,${RED_D})`, border: `2px solid ${GOLD}`, clipPath: "polygon(14% 0, 86% 0, 100% 14%, 100% 100%, 0 100%, 0 14%)", boxShadow: "0 10px 18px rgba(0,0,0,.35)" }}>
      <span className="absolute left-1/2 top-1.5 h-2 w-2 -translate-x-1/2 rounded-full" style={{ background: "#2a0610", boxShadow: `0 0 0 2px ${GOLD}` }} />
      <div className="mt-0.5 text-[9px] font-bold tracking-wider md:text-[10px]" style={{ color: "#ffe9b8" }}>{top}</div>
      <div className={`leading-none ${small ? "text-[1.6rem] md:text-3xl" : "text-[2rem] md:text-4xl"}`} style={{ fontFamily: ANTON }}>{pct}%</div>
      <div className="text-[9px] font-bold tracking-[0.25em]" style={{ color: "#ffe9b8" }}>OFF</div>
    </div>
  );
}

/** Snow drift along the bottom edge of the banners. */
function SnowDrift() {
  return (
    <svg viewBox="0 0 1440 40" preserveAspectRatio="none" className="pointer-events-none absolute bottom-[-1px] left-0 z-[5] h-[22px] w-full md:h-[30px]" aria-hidden="true">
      <path d="M0 40 V22 C80 6 140 34 230 20 C320 6 380 30 470 18 C560 6 640 34 740 20 C830 8 900 32 990 18 C1080 6 1160 32 1250 20 C1330 10 1390 26 1440 16 V40 Z" fill="#f6f1e7" />
      <path d="M0 40 V30 C90 20 170 38 260 28 C350 18 430 38 530 28 C630 18 720 38 820 28 C920 18 1000 38 1100 28 C1200 18 1300 38 1440 26 V40 Z" fill="#ffffff" opacity=".85" />
    </svg>
  );
}

/** Time left, as text: "1d 00h 58m" or "12:03:09". */
function fmtLeft(c: { d: number; h: number; m: number; s: number }) {
  const t = (n: number) => String(n).padStart(2, "0");
  return c.d > 0 ? `${c.d}d ${t(c.h)}h ${t(c.m)}m` : `${t(c.h)}:${t(c.m)}:${t(c.s)}`;
}

/** A slim bar at the very top of every page while the offer is on, or about to start. */
export function SpendOfferPromoBar() {
  const offer = useSpendOffer();
  const live = !!offer?.active, upcoming = !!offer?.upcoming && !live;
  const cd = useCountdown(live ? offer?.endsAt : upcoming ? offer?.startsAt : undefined);
  if (!offer || (!live && !upcoming) || !offer.tiers?.length) return null;
  const tiers = [...offer.tiers].sort((a, b) => a.spend - b.spend);
  const msg = (
    <>
      <span className="font-bold" style={{ color: GOLD }}>BOXING DAY · THE DOUBLE KNOCKOUT</span>
      <span className="mx-3 opacity-40">|</span>
      <span>{tiers.map((t) => `SPEND £${t.spend}+ SAVE ${t.pct}%`).join("  ·  ")}</span>
      <span className="mx-3 opacity-40">|</span>
      <span className="rounded-sm px-2 py-0.5 font-bold text-black" style={{ background: GOLD }}>{upcoming ? "STARTS IN " : "ENDS IN "}{fmtLeft(cd)}</span>
    </>
  );
  return (
    <a href="/shop-clean" data-testid="spend-offer-promo-bar" className="block w-full overflow-hidden text-white no-underline hover:brightness-110"
      style={{ background: `linear-gradient(90deg, ${WINE}, ${RED_D} 50%, ${WINE})`, borderBottom: `1px solid ${GOLD}99` }}>
      <style>{CSS}</style>
      {/* wide screens: centred; small screens: scrolling ticker */}
      <div className="hidden items-center justify-center whitespace-nowrap py-2 text-[11px] tracking-[0.12em] lg:flex xl:text-xs xl:tracking-[0.14em]">{msg}</div>
      <div className="lg:hidden">
        <div className="dk-ticker flex w-max items-center whitespace-nowrap py-2 text-[11px] tracking-[0.12em]">
          <span className="inline-flex items-center pr-12">{msg}</span><span className="inline-flex items-center pr-12" aria-hidden="true">{msg}</span>
        </div>
      </div>
    </a>
  );
}

/** A small tag on product cards: how this item takes part in the offer. */
export function SpendOfferChip({ onSale }: { onSale: boolean }) {
  const offer = useSpendOffer();
  if (!offer || (!offer.active && !offer.upcoming) || !offer.tiers?.length) return null;
  const top = Math.max(...offer.tiers.map((t) => t.pct));
  const first = Math.min(...offer.tiers.map((t) => t.spend));
  const live = !!offer.active;
  return (
    <span className="absolute bottom-2 left-2 right-2 rounded-sm px-1.5 py-1 text-center text-[9px] font-bold leading-tight tracking-wide sm:text-[10px]" data-testid="spend-offer-chip"
      style={{ background: `linear-gradient(180deg,${RED},${RED_D})`, color: "#ffe9b8", border: `1px solid ${GOLD}` }}>
      {onSale ? (live ? "SALE ITEM · COUNTS TOWARDS YOUR SPEND" : "COUNTS TOWARDS YOUR SPEND FROM 26 DEC") : (live ? `SPEND £${first}+ · SAVE UP TO ${top}%` : `FROM 26 DEC · SAVE UP TO ${top}%`)}
    </span>
  );
}

/** A small note under the price on a product page: how this item takes part in the offer. */
export function SpendOfferProductNote({ onSale }: { onSale: boolean }) {
  const offer = useSpendOffer();
  if (!offer || (!offer.active && !offer.upcoming) || !offer.tiers?.length) return null;
  const live = !!offer.active;
  const tiers = [...offer.tiers].sort((a, b) => a.spend - b.spend);
  return (
    <div className="mt-3 rounded-md px-3 py-2.5" data-testid="spend-offer-product-note" style={{ border: `1px solid ${GOLD}99`, background: `linear-gradient(135deg, ${WINE}, #1c0609)`, color: "#fff" }}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-base leading-none tracking-wide" style={{ fontFamily: ANTON, color: GOLD }}>THE DOUBLE KNOCKOUT</span>
        <span className="rounded-sm px-1.5 py-0.5 text-[10px] font-bold text-black" style={{ background: GOLD }}>{live ? "BOXING DAY OFFER" : "FROM 26 DEC"}</span>
      </div>
      <p className="mt-1.5 text-xs leading-snug text-white/90">
        {onSale
          ? "This is a sale item. It still counts towards your spend, so it helps you unlock the saving on your full-price items."
          : `Spend more, save more on this and your other full-price items${live ? "" : " from midnight on 26 December"}.`}
      </p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {tiers.map((t) => (
          <span key={t.spend} className="rounded-sm px-2 py-1 text-[11px] font-bold" style={{ background: `linear-gradient(180deg,${RED_L},${RED_D})`, border: `1px solid ${GOLD}`, color: "#ffe9b8" }}>SPEND £{t.spend}+ · {t.pct}% OFF</span>
        ))}
      </div>
    </div>
  );
}

/** Slim version of the festive banner (shop page etc.): products stay visible straight away. */
export function DoubleKnockoutStrip({ offer, salePct }: { offer: SpendOffer; salePct: number }) {
  const tiers = [...(offer.tiers || [])].sort((a, b) => a.spend - b.spend);
  const range = dateRange(offer);
  const upcoming = !!offer.upcoming && !offer.active;
  const cd = useCountdown(upcoming ? offer.startsAt : undefined);
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    <section className="relative w-full overflow-hidden text-white" aria-label="The Double Knockout Boxing Day sale" data-testid="sale-banner"
      style={{ background: "radial-gradient(60% 140% at 85% 20%, #7d0f1f 0%, rgba(125,15,31,0) 60%), linear-gradient(135deg,#5c0a16 0%,#240810 55%,#0b1f17 100%)" }}>
      <style>{CSS}</style>
      <Snow />
      <Lights />
      {offer.preview && <div className="relative z-20 bg-black/80 py-1 text-center text-xs font-bold tracking-widest" style={{ color: GOLD }}>PREVIEW ONLY. NOT LIVE. NOBODY ELSE CAN SEE THIS.</div>}
      <div className="relative z-10 mx-auto flex max-w-7xl flex-col items-center gap-4 px-5 pb-9 pt-12 lg:flex-row lg:justify-between lg:gap-6 lg:pb-10 lg:pt-14">
        <div className="flex items-center gap-3 md:gap-4">
          <Glove className="hidden w-14 lg:block" rot={-8} />
          <div className="text-center lg:text-left">
            <div className="mb-1.5 text-[10px] font-bold tracking-[0.22em] md:text-xs" style={{ color: GOLD }}>{upcoming ? "STARTS AT MIDNIGHT" : range || "BOXING DAY SALE"} · ONLINE ONLY</div>
            <div className="flex flex-col items-center sm:flex-row sm:items-baseline sm:justify-center sm:gap-3 lg:justify-start">
              <span className="mb-1 shrink-0 whitespace-nowrap leading-[1.15]" style={{ fontFamily: SCRIPT, color: GOLD, fontSize: "2.6rem" }}>Boxing Day</span>
              <span className="whitespace-nowrap text-[1.7rem] leading-none sm:text-3xl md:text-4xl" style={{ fontFamily: ANTON }}>THE DOUBLE <span style={{ color: GOLD }}>KNOCKOUT</span></span>
            </div>
            <div className="mt-1 text-xs" style={{ color: CREAM }}>{salePct > 0 ? `Up to ${Math.round(salePct)}% off selected lines, plus ` : ""}spend more, save more. Sale items count towards your spend.</div>
          </div>
        </div>
        <div className="grid w-full max-w-md grid-cols-3 gap-2 lg:w-[24rem] lg:max-w-none">
          {tiers.map((t) => <Tag key={t.spend} top={`SPEND £${t.spend}+`} pct={t.pct} small />)}
        </div>
        <div className="flex items-center gap-3">
          {upcoming ? (
            <div className="flex gap-1.5" data-testid="knockout-countdown">
              {[["D", cd.d], ["H", cd.h], ["M", cd.m], ["S", cd.s]].map(([l, v]) => (
                <div key={l as string} className="w-11 rounded py-1 text-center" style={{ background: CREAM, color: WINE, border: `2px solid ${GOLD}` }}>
                  <div className="text-xl leading-none" style={{ fontFamily: ANTON }}>{two(v as number)}</div>
                  <div className="text-[8px] font-bold tracking-widest">{l as string}</div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center text-[11px] font-bold tracking-[0.14em]" style={{ color: CREAM }}>NO CODES NEEDED<br /><span style={{ color: GOLD }}>APPLIED AT CHECKOUT</span></div>
          )}
          <Glove className="hidden w-14 lg:block" flip={-1} rot={8} />
        </div>
      </div>
      <SnowDrift />
    </section>
  );
}

/** The big festive banner (home page): live sale, or a countdown to the start. Kept short so the tags and buttons show without scrolling. */
export function DoubleKnockoutBanner({ offer, salePct, compact = false }: { offer: SpendOffer; salePct: number; compact?: boolean }) {
  if (compact) return <DoubleKnockoutStrip offer={offer} salePct={salePct} />;
  const tiers = [...(offer.tiers || [])].sort((a, b) => a.spend - b.spend);
  const top = tiers.length ? Math.max(...tiers.map((t) => t.pct)) : 0;
  const range = dateRange(offer);
  const upcoming = !!offer.upcoming && !offer.active;
  const cd = useCountdown(upcoming ? offer.startsAt : undefined);
  const two = (n: number) => String(n).padStart(2, "0");
  return (
    <section className="relative w-full overflow-hidden text-white" aria-label="The Double Knockout Boxing Day sale" data-testid="sale-banner"
      style={{ background: "radial-gradient(70% 90% at 82% 30%, #7d0f1f 0%, rgba(125,15,31,0) 60%), linear-gradient(135deg,#5c0a16 0%,#240810 50%,#0b1f17 100%)" }}>
      <style>{CSS}</style>
      <Snow />
      <Lights />
      {offer.preview && <div className="relative z-20 bg-black/80 py-1 text-center text-xs font-bold tracking-widest" style={{ color: GOLD }}>PREVIEW ONLY. NOT LIVE. NOBODY ELSE CAN SEE THIS.</div>}

      {/* hanging baubles (desktop) */}
      <div className="pointer-events-none absolute right-[3%] top-0 hidden md:block"><div className="dk-sway"><Bauble size={58} len={60} col="red" /></div></div>
      <div className="pointer-events-none absolute right-[12%] top-0 hidden lg:block"><div className="dk-sway" style={{ animationDelay: "-2s" }}><Bauble size={44} len={110} col="green" /></div></div>
      <div className="pointer-events-none absolute right-[19%] top-0 hidden lg:block"><div className="dk-sway" style={{ animationDelay: "-3.5s" }}><Bauble size={52} len={44} col="gold" /></div></div>

      <div className="relative z-10 mx-auto grid max-w-7xl items-center gap-5 px-5 pb-12 pt-[4.4rem] md:grid-cols-[1.25fr_0.75fr] md:gap-8 md:pb-14 md:pt-[5.2rem]">
        <div>
          <div className="relative z-20 mb-3 flex flex-col gap-y-1 text-[11px] font-bold tracking-[0.2em] md:mb-4 md:flex-row md:flex-wrap md:items-center md:gap-x-3 md:text-xs md:tracking-[0.22em]" style={{ color: GOLD, textShadow: "0 1px 6px rgba(0,0,0,.6)" }}>
            <span>MERRY CHRISTMAS FROM 1STREP</span>
            <span className="hidden text-white/30 md:inline">|</span>
            <span>{upcoming ? "STARTS AT MIDNIGHT" : range || "BOXING DAY SALE"}<span className="mx-2 text-white/30">|</span>ONLINE ONLY</span>
          </div>

          <div className="my-2 md:my-3"><span className="inline-block leading-[1.2]" style={{ fontFamily: SCRIPT, color: GOLD, fontSize: "clamp(2.8rem, 7vw, 4.6rem)", textShadow: "0 3px 18px rgba(0,0,0,.45)", transform: "rotate(-2deg)", transformOrigin: "left center" }}>Boxing Day</span></div>
          <h2 className="leading-[0.9]" style={{ fontFamily: ANTON, letterSpacing: "0.01em", textShadow: "0 4px 22px rgba(0,0,0,.4)" }}>
            <span className="block text-[2.8rem] sm:text-6xl md:text-[4.4rem]">THE DOUBLE</span>
            <span className="block text-[2.8rem] sm:text-6xl md:text-[4.4rem]" style={{ color: GOLD }}>KNOCKOUT</span>
          </h2>

          {upcoming && (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <div className="text-xs font-bold tracking-[0.2em]" style={{ color: CREAM }}>SALE STARTS IN</div>
              <div className="flex gap-1.5 md:gap-2" data-testid="knockout-countdown">
                {[["DAYS", cd.d], ["HRS", cd.h], ["MINS", cd.m], ["SECS", cd.s]].map(([l, v]) => (
                  <div key={l as string} className="w-[3.4rem] rounded-md py-1.5 text-center md:w-[4rem]" style={{ background: CREAM, color: WINE, border: `2px solid ${GOLD}` }}>
                    <div className="text-2xl leading-none md:text-3xl" style={{ fontFamily: ANTON }}>{two(v as number)}</div>
                    <div className="mt-0.5 text-[8px] font-bold tracking-[0.18em]">{l as string}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* photos on small screens */}
          <div className="relative mx-auto mt-5 h-44 w-full max-w-xs md:hidden" aria-hidden="true">
            <HexPhoto src="/sale/knockout-duo.jpg" className="left-3 top-0 h-40 w-[10.4rem]" />
            <HexPhoto src="/sale/knockout-train.jpg" className="right-3 top-7 h-32 w-[8.4rem]" />
            <Glove className="absolute -left-2 bottom-[-14px] w-20" rot={-8} />
            <Glove className="absolute -right-2 bottom-[-24px] w-16" flip={-1} rot={6} />
          </div>

          <div className="mt-5 max-w-xl">
            <div className="flex items-baseline justify-between gap-3">
              <div className="whitespace-nowrap text-xl leading-none sm:text-2xl md:text-3xl" style={{ fontFamily: ANTON }}>SPEND MORE. <span style={{ color: GOLD }}>SAVE MORE.</span></div>
              <div className="hidden text-[11px] font-bold tracking-[0.14em] sm:block" style={{ color: CREAM }}>UP TO {top}% OFF</div>
            </div>
            <div className="mt-2.5 grid grid-cols-3 gap-2.5">
              {tiers.map((t) => <Tag key={t.spend} top={`SPEND £${t.spend}+`} pct={t.pct} />)}
            </div>
            <p className="mt-2 text-[11px]" style={{ color: CREAM }}>Off all your full-price items. Your sale items count towards your spend.</p>
          </div>

          {salePct > 0 && (
            <div className="mt-3 flex max-w-xl items-center gap-3 rounded-md px-4 py-2.5" style={{ background: CREAM, color: WINE, border: `2px solid ${GOLD}`, boxShadow: "0 10px 24px rgba(0,0,0,.35)" }}>
              <div className="text-[10px] font-bold tracking-[0.2em]" style={{ color: RED }}>KNOCKOUT 1</div>
              <div className="text-2xl leading-none" style={{ fontFamily: ANTON }}>UP TO {Math.round(salePct)}% OFF</div>
              <div className="hidden text-xs sm:block" style={{ color: "#6b3a40" }}>Selected lines, men's and women's</div>
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center gap-3">
            <a href="/shop-clean" className="rounded-sm px-7 py-3 text-base tracking-wider text-black hover:brightness-110" style={{ background: `linear-gradient(180deg,#f6d86a,${GOLD})`, fontFamily: ANTON, boxShadow: "0 8px 22px rgba(0,0,0,.4)" }} data-testid="button-shop-sale">{upcoming ? "SHOP NOW" : "SHOP THE SALE"}</a>
            <a href="/shop-clean" className="rounded-sm border px-7 py-3 text-base tracking-wider hover:bg-white/10" style={{ borderColor: CREAM, color: CREAM, fontFamily: ANTON }}>SHOP ALL PRODUCTS</a>
          </div>
          <p className="mt-3 max-w-2xl text-[10px] leading-snug text-white/55">{upcoming ? "Starts at midnight on Boxing Day. " : ""}No codes needed. Discounts are applied automatically at checkout. The extra saving applies to full-price items only and cannot be combined with other discount codes. Online only. Retail network purchases excluded. T&amp;Cs apply.</p>
        </div>

        {/* photos and gloves on large screens */}
        <div className="relative hidden h-[26rem] md:block lg:h-[29rem]" aria-hidden="true">
          <HexPhoto src="/sale/knockout-duo.jpg" className="left-[2%] top-6 aspect-[0.866/1] w-[70%]" style={{ height: "auto" }} />
          <Bow className="absolute left-[calc(2%+35%-2.6rem)] top-[-0.4rem] w-20 lg:w-24" />
          <HexPhoto src="/sale/knockout-train.jpg" className="bottom-0 right-0 aspect-[0.866/1] w-[46%]" style={{ height: "auto" }} />
          <Glove className="absolute -left-4 bottom-[-4px] w-32 lg:w-36" rot={-10} />
          <Glove className="absolute right-[-14px] top-[26%] w-20 lg:w-24" flip={-1} rot={8} />
        </div>
      </div>
      <SnowDrift />
    </section>
  );
}
