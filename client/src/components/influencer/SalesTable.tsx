import { Fragment, useState } from "react";
import { ChevronDown, ChevronRight, Package } from "lucide-react";

export type SaleItem = { name: string; size: string | null; color: string | null; quantity: number; unitPrice: number; total: number; image: string | null };
export type SaleRow = {
  id: number; date: string; orderNumber: string; orderStatus?: string; customer: string; customerEmail?: string; influencer?: string; code?: string;
  orderValue: number; discount: number; customerPct: number; commissionPct: number; commission: number;
  state: "pending" | "available" | "requested" | "paid" | "reversed" | "review"; availableOn?: string | null; payoutId?: number | null; paidOn?: string | null; items: SaleItem[];
};

export const gbp = (n: number | string) => `£${Number(n || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const day = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

export const STATE: Record<SaleRow["state"], { label: string; cls: string; hint: (s: SaleRow) => string }> = {
  pending: { label: "Pending", cls: "bg-amber-500/15 text-amber-300 border-amber-500/40", hint: (s) => `Becomes available on ${day(s.availableOn)}` },
  available: { label: "Available", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40", hint: () => "Ready to cash out" },
  requested: { label: "Cash-out requested", cls: "bg-sky-500/15 text-sky-300 border-sky-500/40", hint: () => "Included in a cash-out that is waiting to be paid" },
  paid: { label: "Paid", cls: "bg-zinc-500/20 text-zinc-300 border-zinc-500/40", hint: () => "Paid out" },
  review: { label: "Under review", cls: "bg-orange-500/15 text-orange-300 border-orange-500/40", hint: () => "The earning looks too high for this order, so it is on hold while we check it" },
  reversed: { label: "Cancelled", cls: "bg-red-500/15 text-red-300 border-red-500/40", hint: () => "The order was cancelled or refunded, so no commission" },
};

const productLine = (i: SaleItem) => `${i.quantity} × ${i.name}`;

/** Orders made with an influencer's code. Tap a row to see the products. `admin` adds the influencer and buyer details. */
export default function SalesTable({ rows, admin = false, empty }: { rows: SaleRow[]; admin?: boolean; empty?: React.ReactNode }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const toggle = (k: string) => setOpen((o) => ({ ...o, [k]: !o[k] }));
  if (!rows.length) return <>{empty || <p className="text-muted-foreground text-center py-8">No orders yet.</p>}</>;
  const cols = admin ? 8 : 7;
  return (
    <div className="overflow-x-auto" data-testid="sales-table">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-left text-muted-foreground border-b">
            <th className="py-2 pr-2 w-6" />
            <th className="py-2 pr-3 font-medium">Date</th>
            {admin && <th className="pr-3 font-medium">Influencer</th>}
            <th className="pr-3 font-medium">Order</th>
            <th className="pr-3 font-medium">{admin ? "Buyer" : "Customer"}</th>
            <th className="pr-3 font-medium hidden md:table-cell">Products</th>
            <th className="pr-3 font-medium text-right">Order value</th>
            <th className="pr-3 font-medium text-right">{admin ? "Influencer earns" : "You earn"}</th>
            <th className="font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const k = `${s.id}`; const isOpen = !!open[k];
            const first = s.items[0]; const more = s.items.length - 1;
            return (
              <Fragment key={k}>
                <tr className="border-b hover:bg-muted/30 cursor-pointer align-top" onClick={() => toggle(k)} data-testid={`sale-row-${s.orderNumber}`}>
                  <td className="py-3 pr-2 text-muted-foreground">{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                  <td className="py-3 pr-3 whitespace-nowrap">{day(s.date)}</td>
                  {admin && <td className="py-3 pr-3"><div className="font-medium whitespace-nowrap">{s.influencer}</div><div className="text-xs text-muted-foreground">{s.code}</div></td>}
                  <td className="py-3 pr-3 font-mono text-xs whitespace-nowrap">{s.orderNumber}</td>
                  <td className="py-3 pr-3">{s.customer}{admin && s.customerEmail && <div className="text-xs text-muted-foreground break-all">{s.customerEmail}</div>}</td>
                  <td className="py-3 pr-3 hidden md:table-cell max-w-[240px]">{first ? <><span>{productLine(first)}</span>{more > 0 && <span className="text-xs text-muted-foreground"> +{more} more</span>}</> : <span className="text-muted-foreground">—</span>}</td>
                  <td className="py-3 pr-3 text-right tabular-nums whitespace-nowrap">{gbp(s.orderValue)}</td>
                  <td className="py-3 pr-3 text-right tabular-nums font-semibold whitespace-nowrap">{gbp(s.commission)}<div className="text-xs text-muted-foreground font-normal">{s.commissionPct}%</div></td>
                  <td className="py-3" title={STATE[s.state].hint(s)}><span className={`inline-block text-xs px-2 py-0.5 rounded border whitespace-nowrap ${STATE[s.state].cls}`}>{STATE[s.state].label}</span>{s.state === "pending" && s.availableOn && <div className="text-[11px] text-muted-foreground mt-0.5">until {day(s.availableOn)}</div>}</td>
                </tr>
                {isOpen && (
                  <tr className="border-b bg-muted/20" data-testid={`sale-detail-${s.orderNumber}`}>
                    <td colSpan={cols + 1} className="p-4">
                      <div className="grid gap-4 md:grid-cols-[1fr_auto]">
                        <div className="space-y-2">
                          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Products in this order</div>
                          {s.items.length === 0 ? <p className="text-sm text-muted-foreground">No product details are stored for this order.</p> : s.items.map((i, n) => (
                            <div key={n} className="flex items-center gap-3 text-sm">
                              {i.image ? <img src={i.image} alt="" className="h-10 w-10 rounded object-cover bg-muted shrink-0" loading="lazy" onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = "none")} /> : <div className="h-10 w-10 rounded bg-muted flex items-center justify-center shrink-0"><Package className="h-4 w-4 text-muted-foreground" /></div>}
                              <div className="min-w-0 flex-1"><div className="font-medium truncate">{i.name}</div><div className="text-xs text-muted-foreground">{[i.size && `Size ${i.size}`, i.color].filter(Boolean).join(" · ") || "—"} · {i.quantity} × {gbp(i.unitPrice)}</div></div>
                              <div className="tabular-nums">{gbp(i.total)}</div>
                            </div>
                          ))}
                        </div>
                        <dl className="text-sm grid grid-cols-[auto_auto] gap-x-6 gap-y-1 content-start md:min-w-[260px]">
                          <dt className="text-muted-foreground">Goods value</dt><dd className="text-right tabular-nums">{gbp(s.orderValue)}</dd>
                          <dt className="text-muted-foreground">{admin ? "Buyer" : "Customer"} saved ({s.customerPct}%)</dt><dd className="text-right tabular-nums">{gbp(s.discount)}</dd>
                          <dt className="text-muted-foreground">{admin ? "Influencer" : "You"} earn ({s.commissionPct}%)</dt><dd className="text-right tabular-nums font-semibold">{gbp(s.commission)}</dd>
                          {s.orderStatus && <><dt className="text-muted-foreground">Order</dt><dd className="text-right capitalize">{s.orderStatus}</dd></>}
                          <dt className="text-muted-foreground">Earning</dt><dd className="text-right">{STATE[s.state].label}</dd>
                          {s.payoutId ? <><dt className="text-muted-foreground">Cash-out</dt><dd className="text-right">#{s.payoutId}{s.paidOn ? ` · paid ${day(s.paidOn)}` : ""}</dd></> : null}
                        </dl>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
