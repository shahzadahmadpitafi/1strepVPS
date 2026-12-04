import { Fragment, useMemo, useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Gift, Download, Store, Users, History } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { format } from "date-fns";

interface Voucher {
  id: string; code: string; initialAmount: string; balance: string; status: string; purchaserName: string | null; purchaserEmail: string | null;
  recipientName: string | null; recipientEmail: string | null; sendAt: string | null; sentAt: string | null; sendAttempts?: number; noAutoSend?: boolean; expiresAt: string | null; paidAt: string | null; source: string; note: string | null; design: string; createdAt: string;
}
interface HistoryRow { at: string; kind: string; amount: string; balanceAfter: string; note: string | null; orderNumber: string | null }
const gbp = (v: string | number) => `£${Number(v).toFixed(2)}`;
const KIND: Record<string, string> = { order: "Used on an order", shop: "Used in the shop", adjust: "Balance adjusted", restore: "Put back (order cancelled/refunded)", restore_skipped: "Not put back (voucher void)" };

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(url, { method, credentials: "include", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || "Something went wrong");
  return j;
}

function VoucherHistory({ id }: { id: string }) {
  const { data } = useQuery<HistoryRow[]>({ queryKey: [`/api/admin/vouchers/${id}/history`] });
  if (!data) return <p className="text-xs text-muted-foreground">Loading...</p>;
  if (data.length === 0) return <p className="text-xs text-muted-foreground">Not used yet.</p>;
  return (
    <table className="text-xs w-full">
      <tbody>{data.map((h, i) => (
        <tr key={i} className="border-b last:border-0">
          <td className="py-1 pr-3 whitespace-nowrap">{format(new Date(h.at), "MMM dd yyyy HH:mm")}</td>
          <td className="pr-3">{KIND[h.kind] || h.kind}{h.orderNumber ? ` (${h.orderNumber})` : ""}</td>
          <td className="pr-3">{h.kind === "restore" ? `+${gbp(h.amount)}` : h.kind === "restore_skipped" ? "-" : h.kind === "adjust" ? (Number(h.amount) >= 0 ? `-${gbp(h.amount)}` : `+${gbp(Math.abs(Number(h.amount)))}`) : `-${gbp(h.amount)}`}</td>
          <td className="pr-3">left {gbp(h.balanceAfter)}</td>
          <td className="text-muted-foreground">{h.note || ""}</td>
        </tr>
      ))}</tbody>
    </table>
  );
}

/** Gift vouchers: totals, issue (one or many), take one in the shop, and look after each voucher (history, adjust, extend, change email, resend, void). */
export default function AdminGiftVouchers() {
  const { toast } = useToast();
  const { data } = useQuery<{ vouchers: Voucher[]; totals: { sold: number; outstanding: number; active: number; redeemed: number }; designs: { key: string; label: string }[] }>({ queryKey: ["/api/admin/vouchers"], refetchInterval: 60_000 });
  const [form, setForm] = useState({ amount: "", recipientName: "", recipientEmail: "", message: "", note: "", design: "classic" });
  const [shop, setShop] = useState({ code: "", amount: "", note: "" });
  const [bulk, setBulk] = useState({ text: "", message: "", note: "", design: "christmas", sendEmails: true });
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/admin/vouchers"] });
  const fail = (title: string) => (e: any) => toast({ title, description: String(e?.message || e), variant: "destructive" });

  const issue = useMutation({
    mutationFn: () => call("POST", "/api/admin/vouchers/issue", { ...form, amount: Number(form.amount) }),
    onSuccess: (j: any) => { toast({ title: "Voucher created", description: `${j.code}${j.emailed ? " - emailed to the recipient" : " - email could not be sent, use Resend"}` }); setForm({ ...form, amount: "", recipientName: "", recipientEmail: "", message: "", note: "" }); refresh(); },
    onError: fail("Not created"),
  });
  const shopRedeem = useMutation({
    mutationFn: () => call("POST", "/api/admin/vouchers/redeem-in-shop", { code: shop.code, amount: Number(shop.amount), note: shop.note }),
    onSuccess: (j: any) => { toast({ title: "Taken off the voucher", description: `${gbp(j.balanceLeft)} left on it.` }); setShop({ code: "", amount: "", note: "" }); refresh(); },
    onError: fail("Could not take it off"),
  });
  const bulkRows = useMemo(() => bulk.text.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [email, name, amount] = l.split(/[,;\t]/).map((x) => x.trim()); return { email, name, amount: Number(amount) }; }), [bulk.text]);
  const bulkIssue = useMutation({
    mutationFn: () => call("POST", "/api/admin/vouchers/bulk", { rows: bulkRows, message: bulk.message, note: bulk.note, design: bulk.design, sendEmails: bulk.sendEmails }),
    onSuccess: (j: any) => { const bad = j.results.filter((r: any) => !r.ok); toast({ title: `${j.results.length - bad.length} vouchers created`, description: bad.length ? `${bad.length} failed: ${bad.map((b: any) => `${b.email} (${b.error})`).join(", ")}` : undefined, variant: bad.length ? "destructive" : "default" }); if (!bad.length) setBulk({ ...bulk, text: "" }); refresh(); },
    onError: fail("Bulk issue failed"),
  });
  const act = useMutation({
    mutationFn: ({ url, body }: { url: string; body?: unknown }) => call("POST", url, body),
    onSuccess: (_j, v) => { toast({ title: "Done" }); queryClient.invalidateQueries({ queryKey: [v.url.replace(/\/(resend|void|adjust|extend|recipient)$/, "/history")] }); refresh(); },
    onError: fail("Could not do that"),
  });

  const { data: acc } = useQuery<{ months: { month: string; sold: string; issued: string; online: string; shop: string; restored: string }[]; owedPaid: number; owedFree: number; expiredUnspentPaid: number }>({ queryKey: ["/api/admin/vouchers/accounting"], refetchInterval: 120_000 });
  const t = data?.totals;
  const list = (data?.vouchers ?? []).filter((v) => !search.trim() || [v.code, v.recipientEmail, v.recipientName, v.purchaserEmail, v.purchaserName].some((x) => (x || "").toLowerCase().includes(search.trim().toLowerCase())));
  const statusBadge = (v: Voucher) => {
    const expired = v.expiresAt && new Date(v.expiresAt) < new Date();
    const label = v.status === "active" ? (expired ? "expired" : Number(v.balance) <= 0 ? "used up" : "active") : v.status === "pending_payment" ? "waiting for payment" : v.status;
    return <Badge variant={label === "active" ? "default" : "secondary"}>{label}</Badge>;
  };
  const designSelect = (value: string, onChange: (v: string) => void) => (
    <select className="h-10 rounded-md border bg-background px-2 text-sm w-full" value={value} onChange={(e) => onChange(e.target.value)}>
      {(data?.designs ?? [{ key: "classic", label: "Just because" }]).map((d) => <option key={d.key} value={d.key}>{d.label}</option>)}
    </select>
  );

  return (
    <div className="space-y-4" data-testid="admin-gift-vouchers">
      <div className="grid sm:grid-cols-4 gap-3">
        <Card><CardHeader className="pb-2"><CardDescription>Sold online (all time)</CardDescription><CardTitle>{gbp(t?.sold ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Spent so far</CardDescription><CardTitle>{gbp(t?.redeemed ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Unspent balance we still owe</CardDescription><CardTitle>{gbp(t?.outstanding ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Active vouchers</CardDescription><CardTitle>{t?.active ?? 0}</CardTitle></CardHeader></Card>
      </div>

      <div className="grid lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader><CardTitle className="flex items-center gap-2"><Gift className="h-5 w-5" />Issue a free voucher</CardTitle><CardDescription>For a prize, a goodwill gesture or store credit. Emailed straight away.</CardDescription></CardHeader>
          <CardContent className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div><Label>Amount (£)</Label><Input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^0-9.]/g, "") })} data-testid="issue-amount" /></div>
              <div><Label>Design</Label>{designSelect(form.design, (v) => setForm({ ...form, design: v }))}</div>
              <div><Label>Their name</Label><Input value={form.recipientName} onChange={(e) => setForm({ ...form, recipientName: e.target.value })} /></div>
              <div><Label>Their email</Label><Input type="email" value={form.recipientEmail} onChange={(e) => setForm({ ...form, recipientEmail: e.target.value })} data-testid="issue-email" /></div>
            </div>
            <div><Label>Message to them (optional)</Label><Input value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></div>
            <div><Label>Why (only we see this)</Label><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. competition prize" /></div>
            <Button disabled={issue.isPending || !form.amount || !form.recipientEmail} onClick={() => window.confirm(`Create and email a ${gbp(form.amount || 0)} voucher to ${form.recipientEmail}?`) && issue.mutate()} data-testid="issue-button">{issue.isPending ? "Working..." : "Create and email"}</Button>
          </CardContent>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><Store className="h-5 w-5" />Customer is using a voucher in the shop</CardTitle><CardDescription>Type the code and the amount they spend. It comes off the balance so it cannot be spent again online.</CardDescription></CardHeader>
            <CardContent className="grid grid-cols-3 gap-3 items-end">
              <div><Label>Code</Label><Input value={shop.code} onChange={(e) => setShop({ ...shop, code: e.target.value.toUpperCase() })} placeholder="1R-XXXX-XXXX" data-testid="shop-code" /></div>
              <div><Label>Amount (£)</Label><Input inputMode="decimal" value={shop.amount} onChange={(e) => setShop({ ...shop, amount: e.target.value.replace(/[^0-9.]/g, "") })} data-testid="shop-amount" /></div>
              <Button disabled={shopRedeem.isPending || !shop.code || !shop.amount} onClick={() => window.confirm(`Take ${gbp(shop.amount || 0)} off ${shop.code}?`) && shopRedeem.mutate()} data-testid="shop-button">Take it off</Button>
              <div className="col-span-3"><Label>Note (optional)</Label><Input value={shop.note} onChange={(e) => setShop({ ...shop, note: e.target.value })} placeholder="e.g. Tap sale, Ana" /></div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="flex items-center gap-2"><Users className="h-5 w-5" />Issue many at once</CardTitle><CardDescription>One per line: <code>email, name, amount</code>. Up to 100. The vouchers are created at once; emails go out in the background, about 20 a minute.</CardDescription></CardHeader>
            <CardContent className="space-y-3">
              <textarea className="w-full min-h-[90px] rounded-md border bg-background p-2 text-sm font-mono" value={bulk.text} onChange={(e) => setBulk({ ...bulk, text: e.target.value })} placeholder={"sam@example.com, Sam, 25\nalex@example.com, Alex, 50"} data-testid="bulk-text" />
              <div className="grid grid-cols-2 gap-3">
                <div><Label>Design</Label>{designSelect(bulk.design, (v) => setBulk({ ...bulk, design: v }))}</div>
                <div><Label>Why (only we see)</Label><Input value={bulk.note} onChange={(e) => setBulk({ ...bulk, note: e.target.value })} /></div>
              </div>
              <div><Label>Message to them (optional)</Label><Input value={bulk.message} onChange={(e) => setBulk({ ...bulk, message: e.target.value })} /></div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bulk.sendEmails} onChange={(e) => setBulk({ ...bulk, sendEmails: e.target.checked })} />Email each voucher now</label>
              <Button disabled={bulkIssue.isPending || bulkRows.length === 0} onClick={() => window.confirm(`Create ${bulkRows.length} vouchers worth ${gbp(bulkRows.reduce((n, r) => n + (r.amount || 0), 0))} in total${bulk.sendEmails ? " and email them" : ""}?`) && bulkIssue.mutate()} data-testid="bulk-button">{bulkIssue.isPending ? "Working (about 1 second each)..." : `Create ${bulkRows.length || ""} vouchers`}</Button>
            </CardContent>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><CardTitle>For the accounts</CardTitle><CardDescription>Gift vouchers are money we owe until they are spent. Show your accountant this (VAT treatment: ask them).</CardDescription></div>
            <Button variant="outline" asChild><a href="/api/admin/vouchers/movements.csv" download data-testid="voucher-movements-csv"><Download className="h-4 w-4 mr-1" />Every movement (CSV)</a></Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid sm:grid-cols-3 gap-3 text-sm">
            <div className="rounded-md border p-3"><div className="text-muted-foreground">Owed on vouchers customers paid for</div><div className="text-xl font-semibold" data-testid="acc-owed-paid">{gbp(acc?.owedPaid ?? 0)}</div></div>
            <div className="rounded-md border p-3"><div className="text-muted-foreground">Free vouchers we issued, not yet spent</div><div className="text-xl font-semibold">{gbp(acc?.owedFree ?? 0)}</div></div>
            <div className="rounded-md border p-3"><div className="text-muted-foreground">Paid-for vouchers that expired unspent</div><div className="text-xl font-semibold">{gbp(acc?.expiredUnspentPaid ?? 0)}</div></div>
          </div>
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="text-left text-muted-foreground border-b"><th className="py-1 pr-3">Month</th><th className="pr-3">Sold online</th><th className="pr-3">Issued free</th><th className="pr-3">Spent online</th><th className="pr-3">Spent in shop</th><th>Put back</th></tr></thead>
            <tbody>{(acc?.months ?? []).map((m) => (<tr key={m.month} className="border-b"><td className="py-1 pr-3">{m.month}</td><td className="pr-3">{gbp(m.sold)}</td><td className="pr-3">{gbp(m.issued)}</td><td className="pr-3">{gbp(m.online)}</td><td className="pr-3">{gbp(m.shop)}</td><td>{gbp(m.restored)}</td></tr>))}</tbody>
          </table></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div><CardTitle>All gift vouchers</CardTitle><CardDescription>Sold on the website and issued by the team. Click a row for its history and options.</CardDescription></div>
            <div className="flex items-center gap-2">
              <Input className="w-56" placeholder="Search code, name or email" value={search} onChange={(e) => setSearch(e.target.value)} data-testid="voucher-search" />
              <Button variant="outline" asChild><a href="/api/admin/vouchers.csv" download data-testid="voucher-csv"><Download className="h-4 w-4 mr-1" />CSV</a></Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          {list.length === 0 ? <p className="text-sm text-muted-foreground">No vouchers.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-muted-foreground border-b"><th className="py-2 pr-3">Code</th><th className="pr-3">Amount</th><th className="pr-3">Left</th><th className="pr-3">Status</th><th className="pr-3">From</th><th className="pr-3">To</th><th className="pr-3">Email</th><th className="pr-3">Expires</th></tr></thead>
                <tbody>
                  {list.map((v) => (
                    <Fragment key={v.id}>
                      <tr className="border-b align-top cursor-pointer hover:bg-muted/40" onClick={() => setOpenId(openId === v.id ? null : v.id)} data-testid={`voucher-row-${v.code}`}>
                        <td className="py-2 pr-3 font-mono">{v.code}</td>
                        <td className="pr-3">{gbp(v.initialAmount)}</td>
                        <td className="pr-3">{gbp(v.balance)}</td>
                        <td className="pr-3">{statusBadge(v)}</td>
                        <td className="pr-3">{v.source === "admin" ? <span className="text-muted-foreground">team{v.note ? ` (${v.note})` : ""}</span> : <>{v.purchaserName}<div className="text-xs text-muted-foreground">{v.purchaserEmail}</div></>}</td>
                        <td className="pr-3">{v.recipientName}<div className="text-xs text-muted-foreground">{v.recipientEmail}</div></td>
                        <td className="pr-3 text-xs">{v.sentAt ? `sent ${format(new Date(v.sentAt), "MMM dd HH:mm")}` : (v.sendAttempts ?? 0) >= 10 ? <span className="text-red-600 font-medium">EMAIL FAILED</span> : v.sendAt ? `due ${format(new Date(v.sendAt), "MMM dd HH:mm")}` : v.noAutoSend ? "not emailed" : v.status === "active" ? "sending..." : "-"}</td>
                        <td className="pr-3 text-xs">{v.expiresAt ? format(new Date(v.expiresAt), "MMM dd yyyy") : "-"}</td>
                      </tr>
                      {openId === v.id && (
                        <tr key={v.id + "-d"} className="border-b bg-muted/30"><td colSpan={8} className="p-3 space-y-3">
                          <div className="flex items-center gap-2 text-sm font-medium"><History className="h-4 w-4" />History</div>
                          <VoucherHistory id={v.id} />
                          {v.status === "active" && (
                            <div className="flex flex-wrap gap-2">
                              <Button size="sm" variant="outline" onClick={() => window.confirm(`Email this voucher to ${v.recipientEmail} again?`) && act.mutate({ url: `/api/admin/vouchers/${v.id}/resend` })}>Resend email</Button>
                              <Button size="sm" variant="outline" onClick={() => { const e = window.prompt("Send it to which email address?", v.recipientEmail || ""); if (e) act.mutate({ url: `/api/admin/vouchers/${v.id}/recipient`, body: { email: e, name: v.recipientName } }); }}>Change email & resend</Button>
                              <Button size="sm" variant="outline" onClick={() => { const m = window.prompt("Extend by how many months? (1-24)", "3"); if (m) act.mutate({ url: `/api/admin/vouchers/${v.id}/extend`, body: { months: Number(m) } }); }}>Extend expiry</Button>
                              <Button size="sm" variant="outline" onClick={() => { const b = window.prompt(`New balance in pounds (now ${gbp(v.balance)})`, String(Number(v.balance))); if (b === null) return; const r = window.prompt("Reason (saved in the history)"); if (r) act.mutate({ url: `/api/admin/vouchers/${v.id}/adjust`, body: { newBalance: Number(b), reason: r } }); }}>Adjust balance</Button>
                              <Button size="sm" variant="outline" onClick={() => window.confirm("Void this voucher? The code will stop working.") && act.mutate({ url: `/api/admin/vouchers/${v.id}/void` })}>Void</Button>
                            </div>
                          )}
                        </td></tr>
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
