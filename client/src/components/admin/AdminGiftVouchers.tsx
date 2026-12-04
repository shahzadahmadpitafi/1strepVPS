import { useState } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Gift } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { queryClient } from "@/lib/queryClient";
import { format } from "date-fns";

interface Voucher {
  id: string; code: string; initialAmount: string; balance: string; status: string; purchaserName: string | null; purchaserEmail: string | null;
  recipientName: string | null; recipientEmail: string | null; sendAt: string | null; sentAt: string | null; expiresAt: string | null; paidAt: string | null; source: string; note: string | null; createdAt: string;
}
const gbp = (v: string | number) => `£${Number(v).toFixed(2)}`;

async function call(method: string, url: string, body?: unknown) {
  const res = await fetch(url, { method, credentials: "include", headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || "Something went wrong");
  return j;
}

/** Gift vouchers sold on the website: see them all, resend the email, void one, or issue a free one (prize, goodwill). */
export default function AdminGiftVouchers() {
  const { toast } = useToast();
  const { data } = useQuery<{ vouchers: Voucher[]; totals: { sold: number; outstanding: number; active: number } }>({ queryKey: ["/api/admin/vouchers"], refetchInterval: 60_000 });
  const [form, setForm] = useState({ amount: "", recipientName: "", recipientEmail: "", message: "", note: "" });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/admin/vouchers"] });

  const issue = useMutation({
    mutationFn: () => call("POST", "/api/admin/vouchers/issue", { ...form, amount: Number(form.amount) }),
    onSuccess: (j: any) => { toast({ title: "Voucher created", description: `${j.code}${j.emailed ? " - emailed to the recipient" : " - email could not be sent, use Resend"}` }); setForm({ amount: "", recipientName: "", recipientEmail: "", message: "", note: "" }); refresh(); },
    onError: (e: any) => toast({ title: "Not created", description: String(e?.message || e), variant: "destructive" }),
  });
  const resend = useMutation({
    mutationFn: (id: string) => call("POST", `/api/admin/vouchers/${id}/resend`),
    onSuccess: () => { toast({ title: "Email sent again" }); refresh(); },
    onError: (e: any) => toast({ title: "Could not send", description: String(e?.message || e), variant: "destructive" }),
  });
  const voidV = useMutation({
    mutationFn: (id: string) => call("POST", `/api/admin/vouchers/${id}/void`),
    onSuccess: () => { toast({ title: "Voucher voided" }); refresh(); },
    onError: (e: any) => toast({ title: "Could not void", description: String(e?.message || e), variant: "destructive" }),
  });

  const t = data?.totals;
  const statusBadge = (v: Voucher) => {
    const expired = v.expiresAt && new Date(v.expiresAt) < new Date();
    const label = v.status === "active" ? (expired ? "expired" : Number(v.balance) <= 0 ? "used up" : "active") : v.status === "pending_payment" ? "waiting for payment" : v.status;
    return <Badge variant={label === "active" ? "default" : "secondary"}>{label}</Badge>;
  };

  return (
    <div className="space-y-4" data-testid="admin-gift-vouchers">
      <div className="grid sm:grid-cols-3 gap-3">
        <Card><CardHeader className="pb-2"><CardDescription>Sold online (all time)</CardDescription><CardTitle>{gbp(t?.sold ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Unspent balance we still owe customers</CardDescription><CardTitle>{gbp(t?.outstanding ?? 0)}</CardTitle></CardHeader></Card>
        <Card><CardHeader className="pb-2"><CardDescription>Active vouchers</CardDescription><CardTitle>{t?.active ?? 0}</CardTitle></CardHeader></Card>
      </div>

      <Card>
        <CardHeader><CardTitle className="flex items-center gap-2"><Gift className="h-5 w-5" />Issue a free voucher</CardTitle><CardDescription>For a prize, a goodwill gesture or a refund as store credit. It is emailed to the person straight away.</CardDescription></CardHeader>
        <CardContent>
          <div className="grid md:grid-cols-5 gap-3 items-end">
            <div><Label>Amount (£)</Label><Input inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^0-9.]/g, "") })} data-testid="issue-amount" /></div>
            <div><Label>Their name</Label><Input value={form.recipientName} onChange={(e) => setForm({ ...form, recipientName: e.target.value })} /></div>
            <div><Label>Their email</Label><Input type="email" value={form.recipientEmail} onChange={(e) => setForm({ ...form, recipientEmail: e.target.value })} data-testid="issue-email" /></div>
            <div><Label>Why (only we see this)</Label><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. competition prize" /></div>
            <Button disabled={issue.isPending || !form.amount || !form.recipientEmail} onClick={() => window.confirm(`Create and email a ${gbp(form.amount || 0)} voucher to ${form.recipientEmail}?`) && issue.mutate()} data-testid="issue-button">{issue.isPending ? "Working..." : "Create and email"}</Button>
          </div>
          <div className="mt-3"><Label>Message to them (optional)</Label><Input value={form.message} onChange={(e) => setForm({ ...form, message: e.target.value })} /></div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>All gift vouchers</CardTitle><CardDescription>Sold on the website and issued by the team.</CardDescription></CardHeader>
        <CardContent>
          {(data?.vouchers ?? []).length === 0 ? <p className="text-sm text-muted-foreground">No vouchers yet.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead><tr className="text-left text-muted-foreground border-b"><th className="py-2 pr-3">Code</th><th className="pr-3">Amount</th><th className="pr-3">Left</th><th className="pr-3">Status</th><th className="pr-3">From</th><th className="pr-3">To</th><th className="pr-3">Email</th><th className="pr-3">Expires</th><th></th></tr></thead>
                <tbody>
                  {data!.vouchers.map((v) => (
                    <tr key={v.id} className="border-b align-top" data-testid={`voucher-row-${v.code}`}>
                      <td className="py-2 pr-3 font-mono">{v.code}</td>
                      <td className="pr-3">{gbp(v.initialAmount)}</td>
                      <td className="pr-3">{gbp(v.balance)}</td>
                      <td className="pr-3">{statusBadge(v)}</td>
                      <td className="pr-3">{v.source === "admin" ? <span className="text-muted-foreground">team{v.note ? ` (${v.note})` : ""}</span> : <>{v.purchaserName}<div className="text-xs text-muted-foreground">{v.purchaserEmail}</div></>}</td>
                      <td className="pr-3">{v.recipientName}<div className="text-xs text-muted-foreground">{v.recipientEmail}</div></td>
                      <td className="pr-3 text-xs">{v.sentAt ? `sent ${format(new Date(v.sentAt), "MMM dd HH:mm")}` : v.sendAt ? `due ${format(new Date(v.sendAt), "MMM dd")}` : v.status === "active" ? "not sent" : "-"}</td>
                      <td className="pr-3 text-xs">{v.expiresAt ? format(new Date(v.expiresAt), "MMM dd yyyy") : "-"}</td>
                      <td className="whitespace-nowrap">
                        {v.status === "active" && <Button size="sm" variant="outline" className="mr-2" onClick={() => window.confirm(`Email this voucher to ${v.recipientEmail} again?`) && resend.mutate(v.id)}>Resend</Button>}
                        {v.status === "active" && <Button size="sm" variant="outline" onClick={() => window.confirm("Void this voucher? The code will stop working.") && voidV.mutate(v.id)}>Void</Button>}
                      </td>
                    </tr>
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
