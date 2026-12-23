import { Fragment, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Loader2, Download, ChevronDown, ChevronRight, RefreshCw, Mail, Eye } from "lucide-react";
import { SiPaypal } from "react-icons/si";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import SalesTable, { gbp, day, SaleRow } from "@/components/influencer/SalesTable";

const errMsg = (e: any, fb: string) => { const raw = typeof e?.message === "string" ? e.message.replace(/^\d+:\s*/, "") : ""; try { return JSON.parse(raw)?.error || raw || fb; } catch { return raw || fb; } };

const STATUS: Record<string, { text: string; cls: string }> = {
  requested: { text: "Waiting", cls: "bg-sky-600 text-white" },
  processing: { text: "With PayPal", cls: "bg-indigo-600 text-white" },
  failed: { text: "PayPal problem", cls: "bg-amber-600 text-white" },
  paid: { text: "Paid", cls: "bg-emerald-700 text-white" },
  rejected: { text: "Declined", cls: "bg-red-600 text-white" },
};

function PayoutOrders({ id }: { id: number }) {
  const { data = [], isLoading } = useQuery<any[]>({ queryKey: [`/api/admin/influencer-payouts/${id}/orders`] });
  if (isLoading) return <Loader2 className="h-4 w-4 animate-spin" />;
  if (!data.length) return <p className="text-sm text-muted-foreground">No orders are attached to this cash-out.</p>;
  return (
    <div className="space-y-2 text-sm">
      {data.map((o) => (
        <div key={o.orderNumber} className="flex flex-wrap justify-between gap-2 border-b pb-1.5">
          <div><span className="font-mono text-xs">{o.orderNumber}</span> · {day(o.date)} · {o.customer}<div className="text-xs text-muted-foreground">{o.items.map((i: any) => `${i.quantity} × ${i.name}${i.size ? ` (${[i.size, i.color].filter(Boolean).join(", ")})` : ""}`).join("; ") || "No product details"}</div></div>
          <div className="tabular-nums font-medium">{gbp(o.commission)}</div>
        </div>
      ))}
    </div>
  );
}

/** Cash-outs: one-click PayPal payment, status checks, manual paid/decline, and the orders inside each one. */
export function AdminCashouts() {
  const { toast } = useToast();
  const { data: payouts = [], isLoading } = useQuery<any[]>({ queryKey: ["/api/admin/influencer-payouts"], refetchInterval: 30000 });
  const { data: pp } = useQuery<{ configured: boolean }>({ queryKey: ["/api/admin/paypal-payouts/status"] });
  const [openRows, setOpenRows] = useState<Record<number, boolean>>({});
  const [confirmPay, setConfirmPay] = useState<any | null>(null);
  const [manual, setManual] = useState<{ p: any; status: "paid" | "rejected" } | null>(null);
  const [ref, setRef] = useState(""); const [note, setNote] = useState("");
  const done = () => { queryClient.invalidateQueries({ queryKey: ["/api/admin/influencer-payouts"] }); queryClient.invalidateQueries({ queryKey: ["/api/admin/influencers"] }); };

  const payPal = useMutation({
    mutationFn: async (id: number) => { const r = await fetch(`/api/admin/influencer-payouts/${id}/paypal`, { method: "POST", credentials: "include" }); const j = await r.json(); if (!r.ok && r.status !== 202) throw new Error(JSON.stringify({ error: j.error })); return j; },
    onSuccess: (r) => { done(); setConfirmPay(null); toast({ title: r.status === "paid" ? "Paid by PayPal" : "Sent to PayPal", description: r.message || "PayPal is processing it. It will show as paid here shortly." }); },
    onError: (e: any) => { done(); setConfirmPay(null); toast({ title: "PayPal did not send it", description: errMsg(e, "Please check PayPal."), variant: "destructive" }); },
  });
  const check = useMutation({
    mutationFn: async (id: number) => (await apiRequest("POST", `/api/admin/influencer-payouts/${id}/refresh`, {})).json(),
    onSuccess: (r) => { done(); toast({ title: r.status === "paid" ? "Paid" : "Checked with PayPal", description: r.message }); },
    onError: (e: any) => toast({ title: "Could not check", description: errMsg(e, "Try again"), variant: "destructive" }),
  });
  const release = useMutation({
    mutationFn: async (id: number) => (await apiRequest("POST", `/api/admin/influencer-payouts/${id}/release`, {})).json(),
    onSuccess: () => { done(); toast({ title: "Released", description: "You can now try the PayPal payment again." }); },
    onError: (e: any) => toast({ title: "Could not release", description: errMsg(e, "Try again"), variant: "destructive" }),
  });
  const resolve = useMutation({
    mutationFn: async () => (await apiRequest("PATCH", `/api/admin/influencer-payouts/${manual!.p.id}`, { status: manual!.status, reference: ref || undefined, note: note || undefined })).json(),
    onSuccess: () => { done(); setManual(null); setRef(""); setNote(""); toast({ title: "Cash-out updated" }); },
    onError: (e: any) => toast({ title: "Could not update", description: errMsg(e, "Try again"), variant: "destructive" }),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Cash-out requests</CardTitle>
        <CardDescription>
          PayPal requests: click <strong>Pay with PayPal</strong> and the money is sent straight from your PayPal balance (PayPal charges a small payout fee, and the balance must cover it). Bank requests: pay them by hand, then <strong>Mark paid</strong>. Declining puts the money back in the influencer's available balance.
          {pp && !pp.configured && <span className="block text-amber-600 mt-1">PayPal is not connected on the server, so one-click payments are off.</span>}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : payouts.length === 0 ? <p className="text-muted-foreground text-center py-8">No cash-out requests yet.</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="text-left text-muted-foreground border-b"><th className="w-6" /><th className="py-2 pr-3">Requested</th><th className="pr-3">Influencer</th><th className="pr-3 text-right">Amount</th><th className="pr-3">Pay to</th><th className="pr-3">Status</th><th /></tr></thead>
            <tbody>
              {payouts.map((p) => {
                const st = STATUS[p.status] || { text: p.status, cls: "bg-muted" }; const isOpen = !!openRows[p.id];
                const canPayPal = p.method === "paypal" && ["requested", "failed"].includes(p.status) && pp?.configured;
                return (
                  <Fragment key={p.id}>
                    <tr className="border-b align-top hover:bg-muted/30" data-testid={`payout-row-${p.id}`}>
                      <td className="py-3 cursor-pointer" onClick={() => setOpenRows((o) => ({ ...o, [p.id]: !o[p.id] }))}>{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</td>
                      <td className="py-3 pr-3 whitespace-nowrap">{day(p.requestedAt)}<div className="text-xs text-muted-foreground">#{p.id}</div></td>
                      <td className="pr-3"><div className="font-medium">{p.firstName} {p.lastName}</div><div className="text-xs text-muted-foreground">{p.email} · {p.orders} order{p.orders === 1 ? "" : "s"}</div></td>
                      <td className="pr-3 text-right font-semibold tabular-nums whitespace-nowrap">{gbp(p.amount)}</td>
                      <td className="pr-3 min-w-[210px] max-w-xs break-words"><div className="flex items-center gap-1.5">{p.method === "paypal" ? <SiPaypal className="h-3 w-3 shrink-0" /> : null}<span className="whitespace-pre-wrap">{p.method === "paypal" ? p.paypalEmail : p.payoutDetails}</span></div>{p.method !== "paypal" && <div className="text-xs text-muted-foreground">Bank transfer: pay by hand</div>}</td>
                      <td className="pr-3"><Badge className={st.cls}>{st.text}</Badge>{p.status === "paid" && <div className="text-xs text-muted-foreground mt-1">{day(p.processedAt)}{p.paidVia === "paypal" ? " · PayPal" : " · by hand"}{p.reference ? ` · ${p.reference}` : ""}</div>}{p.paypalMessage && ["processing", "failed"].includes(p.status) && <div className="text-xs mt-1 max-w-[220px]">{p.paypalMessage}</div>}{p.status === "rejected" && p.adminNote && <div className="text-xs text-muted-foreground mt-1">{p.adminNote}</div>}</td>
                      <td className="whitespace-nowrap text-right space-x-1">
                        {canPayPal && <Button size="sm" onClick={() => setConfirmPay(p)} data-testid={`button-paypal-${p.id}`}><SiPaypal className="h-3.5 w-3.5 mr-1.5" />Pay with PayPal</Button>}
                        {p.status === "processing" && p.paypalBatchId && <Button size="sm" variant="outline" onClick={() => check.mutate(p.id)} disabled={check.isPending} data-testid={`button-check-${p.id}`}><RefreshCw className="h-3.5 w-3.5 mr-1.5" />Check PayPal</Button>}
                        {p.status === "processing" && !p.paypalBatchId && <Button size="sm" variant="outline" onClick={() => release.mutate(p.id)} data-testid={`button-release-${p.id}`}>PayPal did not send it</Button>}
                        {["requested", "failed", "processing"].includes(p.status) && <Button size="sm" variant="outline" onClick={() => { setManual({ p, status: "paid" }); setRef(""); setNote(""); }} data-testid={`button-mark-paid-${p.id}`}>Mark paid</Button>}
                        {["requested", "failed"].includes(p.status) && <Button size="sm" variant="ghost" onClick={() => { setManual({ p, status: "rejected" }); setRef(""); setNote(""); }}>Decline</Button>}
                      </td>
                    </tr>
                    {isOpen && <tr className="border-b bg-muted/20"><td colSpan={7} className="p-4"><div className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-2">Orders in this cash-out</div><PayoutOrders id={p.id} /></td></tr>}
                  </Fragment>
                );
              })}
            </tbody>
          </table></div>
        )}
      </CardContent>

      <Dialog open={!!confirmPay} onOpenChange={(o) => !o && !payPal.isPending && setConfirmPay(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Send {gbp(confirmPay?.amount)} by PayPal?</DialogTitle><DialogDescription>This sends real money from your PayPal balance to <strong>{confirmPay?.paypalEmail}</strong> ({confirmPay?.firstName} {confirmPay?.lastName}). It can't be undone from here.</DialogDescription></DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmPay(null)} disabled={payPal.isPending}>Cancel</Button>
            <Button onClick={() => payPal.mutate(confirmPay.id)} disabled={payPal.isPending} data-testid="button-confirm-paypal">{payPal.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <SiPaypal className="h-4 w-4 mr-2" />}Send {gbp(confirmPay?.amount)} now</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!manual} onOpenChange={(o) => !o && setManual(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>{manual?.status === "paid" ? "Mark as paid" : "Decline cash-out"}: {gbp(manual?.p.amount)}</DialogTitle><DialogDescription>{manual?.status === "paid" ? "Only do this after the money has really been sent (for example by bank transfer, or in PayPal itself). The influencer gets an email." : "The money goes back to their available balance and they are told."}</DialogDescription></DialogHeader>
          {manual?.status === "paid" && <div className="space-y-2"><Label>Payment reference (optional)</Label><Input value={ref} onChange={(e) => setRef(e.target.value)} placeholder="e.g. bank reference or PayPal transaction ID" /></div>}
          <div className="space-y-2"><Label>{manual?.status === "paid" ? "Note to influencer (optional)" : "Reason (shown to the influencer)"}</Label><Input value={note} onChange={(e) => setNote(e.target.value)} /></div>
          <DialogFooter><Button variant="outline" onClick={() => setManual(null)}>Cancel</Button><Button onClick={() => resolve.mutate()} disabled={resolve.isPending} data-testid="button-confirm-payout">{resolve.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}Confirm</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** Every order made with any influencer code, with products, filters and a CSV download. */
export function AdminInfluencerSales({ influencers }: { influencers: { id: string; first_name: string; last_name: string; tracking_link: string | null }[] }) {
  const [inf, setInf] = useState("all"); const [state, setState] = useState("all");
  const qs = new URLSearchParams(); if (inf !== "all") qs.set("influencerId", inf); if (state !== "all") qs.set("state", state);
  const url = `/api/admin/influencer-sales${qs.toString() ? "?" + qs.toString() : ""}`;
  const { data, isLoading } = useQuery<{ totals: any; rows: SaleRow[] }>({ queryKey: [url] });
  const t = data?.totals;
  return (
    <Card data-testid="card-admin-sales">
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div><CardTitle>Orders made with influencer codes</CardTitle><CardDescription className="mt-1.5">Every order, the products in it, what the buyer saved and what the influencer earned. Tap an order for the details.</CardDescription></div>
          <Button variant="outline" size="sm" asChild><a href={`/api/admin/influencer-sales.csv${qs.toString() ? "?" + qs.toString() : ""}`} data-testid="button-sales-csv"><Download className="h-4 w-4 mr-2" />Download CSV</a></Button>
        </div>
        <div className="flex flex-wrap gap-3 pt-2">
          <Select value={inf} onValueChange={setInf}><SelectTrigger className="w-56" data-testid="select-sales-influencer"><SelectValue placeholder="All influencers" /></SelectTrigger><SelectContent><SelectItem value="all">All influencers</SelectItem>{influencers.map((i) => <SelectItem key={i.id} value={i.id}>{i.first_name} {i.last_name} ({i.tracking_link})</SelectItem>)}</SelectContent></Select>
          <Select value={state} onValueChange={setState}><SelectTrigger className="w-48" data-testid="select-sales-state"><SelectValue placeholder="Any status" /></SelectTrigger><SelectContent><SelectItem value="all">Any status</SelectItem><SelectItem value="pending">Pending</SelectItem><SelectItem value="available">Available</SelectItem><SelectItem value="requested">Cash-out requested</SelectItem><SelectItem value="paid">Paid</SelectItem><SelectItem value="reversed">Cancelled / refunded</SelectItem><SelectItem value="review">Under review</SelectItem></SelectContent></Select>
        </div>
        {t && <div className="grid grid-cols-2 md:grid-cols-5 gap-3 pt-3 text-sm">
          {[["Orders", String(t.orders)], ["Goods sold", gbp(t.sales)], ["Buyers saved", gbp(t.discountGiven)], ["Earned (all)", gbp(t.lifetime)], ["Still to pay out", gbp(t.pending + t.available + t.requested)]].map(([l, v]) => (<div key={l} className="rounded-lg border p-3"><div className="text-xs text-muted-foreground">{l}</div><div className="text-lg font-bold tabular-nums">{v}</div></div>))}
        </div>}
      </CardHeader>
      <CardContent>{isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <SalesTable admin rows={data?.rows || []} empty={<p className="text-muted-foreground text-center py-8">No orders match.</p>} />}</CardContent>
    </Card>
  );
}

/** One influencer in full: totals, every order with products, and their payout history. Shown in the detail panel. */
export function InfluencerEarningsCard({ id }: { id: string }) {
  const { toast } = useToast();
  const { data, isLoading } = useQuery<{ totals: any; rows: SaleRow[]; payouts: any[] }>({ queryKey: [`/api/admin/influencers/${id}/earnings`] });
  const test = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/admin/influencers/${id}/weekly-email-test`, {})).json(),
    onSuccess: (r) => toast({ title: "Preview sent to you", description: `Check ${r.to}` }),
    onError: (e: any) => toast({ title: "Could not send", description: errMsg(e, "Try again"), variant: "destructive" }),
  });
  if (isLoading || !data) return <Card><CardContent className="py-8 flex justify-center"><Loader2 className="h-5 w-5 animate-spin" /></CardContent></Card>;
  const t = data.totals;
  return (
    <Card data-testid="card-influencer-earnings">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm">Sales, earnings & payouts</CardTitle>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" asChild><a href={`/api/admin/influencers/${id}/weekly-email-preview`} target="_blank" rel="noreferrer"><Eye className="h-3.5 w-3.5 mr-1.5" />Weekly email</a></Button>
            <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={test.isPending}><Mail className="h-3.5 w-3.5 mr-1.5" />Send me a preview</Button>
            <Button size="sm" variant="outline" asChild><a href={`/api/admin/influencer-sales.csv?influencerId=${id}`}><Download className="h-3.5 w-3.5 mr-1.5" />CSV</a></Button>
          </div>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-5 gap-2 pt-2 text-sm">
          {[["Orders", String(t.orders)], ["Goods sold", gbp(t.sales)], ["Earned", gbp(t.lifetime)], ["Available", gbp(t.available)], ["Paid out", gbp(t.paid)]].map(([l, v]) => (<div key={l} className="rounded-lg border p-2.5"><div className="text-xs text-muted-foreground">{l}</div><div className="font-bold tabular-nums">{v}</div></div>))}
        </div>
        <p className="text-xs text-muted-foreground pt-1">Pending {gbp(t.pending)} · Cash-out requested {gbp(t.requested)} · Reversed (cancelled/refunded) {gbp(t.reversed)}{t.review > 0 ? <span className="text-orange-400"> · Under review {gbp(t.review)}</span> : null}</p>
      </CardHeader>
      <CardContent className="space-y-6">
        <SalesTable admin rows={data.rows} empty={<p className="text-sm text-muted-foreground text-center py-4">No orders have been made with this influencer's code yet.</p>} />
        <div>
          <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-2">Payout history</div>
          {data.payouts.length === 0 ? <p className="text-sm text-muted-foreground">No cash-outs yet.</p> : (
            <div className="space-y-1.5 text-sm">{data.payouts.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-1.5">
                <div>#{p.id} · {day(p.requestedAt)} · {p.method === "paypal" ? `PayPal ${p.paypalEmail}` : "Bank transfer"} · {p.orders} orders{p.paidVia ? ` · paid ${p.paidVia === "paypal" ? "by PayPal" : "by hand"} ${day(p.processedAt)}` : ""}{p.reference ? ` · ${p.reference}` : ""}</div>
                <div className="flex items-center gap-2"><span className="tabular-nums font-medium">{gbp(p.amount)}</span><Badge className={(STATUS[p.status] || { cls: "" }).cls}>{(STATUS[p.status] || { text: p.status }).text}</Badge></div>
              </div>))}</div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
