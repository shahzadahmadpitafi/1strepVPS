import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface Report {
  from: string;
  ratePct: number;
  orders: number;
  units: number;
  salesAfterDiscounts: number;
  salesBeforeDiscounts: number;
  shareAfterDiscounts: number;
  shareBeforeDiscounts: number;
  channels: Array<{ channel: string; orders: number; before: number; after: number; share: number }>;
  orderList: Array<{ orderNumber: string; date: string; channel: string; units: number; before: number; after: number; share: number }>;
  generatedAt: string;
}

const gbp = (n: number) => new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" }).format(n || 0);
const CHANNEL_NAMES: Record<string, string> = {
  website: "Website",
  shop_square_pos: "Shop till (Square)",
  reseller_epos: "Reseller till",
  customer_epos: "Customer EPOS",
  admin: "Admin / manual",
};
const channelName = (c: string) => CHANNEL_NAMES[c] || c.replace(/_/g, " ");

export default function AdminQanzakShare() {
  const [, setLocation] = useLocation();
  const [from, setFrom] = useState("2026-12-23");

  const { data: authUser, isLoading: authLoading } = useQuery<{ id: string; role: string }>({ queryKey: ["/api/auth/me"] });
  const isAdmin = authUser?.role === "admin";
  const { data, isLoading, error } = useQuery<Report>({
    queryKey: ["/api/admin/qanzak-share", from],
    queryFn: async () => {
      const res = await fetch(`/api/admin/qanzak-share?from=${encodeURIComponent(from)}`, { credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Could not load the report");
      return res.json();
    },
    enabled: isAdmin && /^\d{4}-\d{2}-\d{2}$/.test(from),
  });

  if (authLoading) return <div className="min-h-screen bg-background flex items-center justify-center"><div className="animate-spin h-8 w-8 border-4 border-primary border-t-transparent rounded-full" /></div>;
  if (!isAdmin) return <div className="min-h-screen bg-background flex items-center justify-center"><Card className="w-full max-w-md"><CardContent className="pt-6"><p className="text-center text-muted-foreground">Access denied. Admin privileges required.</p></CardContent></Card></div>;

  return (
    <div className="min-h-screen bg-background">
      <div className="container mx-auto px-4 py-6 max-w-5xl">
        <div className="flex items-center gap-4 mb-6">
          <Button variant="ghost" size="icon" onClick={() => setLocation("/admin/overview")} data-testid="button-back"><ArrowLeft className="h-5 w-5" /></Button>
          <div>
            <h1 className="text-2xl font-bold">Qanzak Global share</h1>
            <p className="text-muted-foreground">{data?.ratePct ?? 10}% of 1stRep product sales. Report only: nothing here is paid or recorded.</p>
          </div>
        </div>

        <div className="flex items-center gap-3 mb-6">
          <label htmlFor="qs-from" className="text-sm font-medium">Agreement started on</label>
          <Input id="qs-from" type="date" value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} className="w-44" data-testid="input-from" />
          <span className="text-sm text-muted-foreground">(Wednesday 23 December 2026)</span>
        </div>

        {isLoading && <p className="text-muted-foreground">Loading…</p>}
        {error && <p className="text-destructive">{(error as Error).message}</p>}

        {data && (
          <>
            <div className="grid gap-4 md:grid-cols-3 mb-6">
              <Card data-testid="card-share">
                <CardHeader className="pb-2"><CardDescription>Qanzak Global share so far</CardDescription><CardTitle className="text-3xl">{gbp(data.shareAfterDiscounts)}</CardTitle></CardHeader>
                <CardContent className="text-sm text-muted-foreground">{data.ratePct}% of {gbp(data.salesAfterDiscounts)} actually paid for 1stRep products</CardContent>
              </Card>
              <Card data-testid="card-sales">
                <CardHeader className="pb-2"><CardDescription>1stRep product sales (after discounts)</CardDescription><CardTitle className="text-3xl">{gbp(data.salesAfterDiscounts)}</CardTitle></CardHeader>
                <CardContent className="text-sm text-muted-foreground">{data.orders} orders, {data.units} items</CardContent>
              </Card>
              <Card data-testid="card-full-price">
                <CardHeader className="pb-2"><CardDescription>If worked out on full prices instead</CardDescription><CardTitle className="text-3xl">{gbp(data.shareBeforeDiscounts)}</CardTitle></CardHeader>
                <CardContent className="text-sm text-muted-foreground">{data.ratePct}% of {gbp(data.salesBeforeDiscounts)} before discounts</CardContent>
              </Card>
            </div>

            <Card className="mb-6">
              <CardHeader><CardTitle className="text-lg">By sales channel</CardTitle></CardHeader>
              <CardContent className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Channel</TableHead><TableHead className="text-right">Orders</TableHead><TableHead className="text-right">Sales (after discounts)</TableHead><TableHead className="text-right">Qanzak share</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {data.channels.length === 0 && <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">No sales yet from this date.</TableCell></TableRow>}
                    {data.channels.map((c) => (
                      <TableRow key={c.channel}><TableCell>{channelName(c.channel)}</TableCell><TableCell className="text-right">{c.orders}</TableCell><TableCell className="text-right">{gbp(c.after)}</TableCell><TableCell className="text-right font-medium">{gbp(c.share)}</TableCell></TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card className="mb-6">
              <CardHeader><CardTitle className="text-lg">Orders included</CardTitle></CardHeader>
              <CardContent className="overflow-x-auto">
                <Table>
                  <TableHeader><TableRow><TableHead>Order</TableHead><TableHead>Date</TableHead><TableHead>Channel</TableHead><TableHead className="text-right">Items</TableHead><TableHead className="text-right">Full price</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Share</TableHead></TableRow></TableHeader>
                  <TableBody>
                    {data.orderList.map((o) => (
                      <TableRow key={o.orderNumber}>
                        <TableCell className="font-mono text-xs">{o.orderNumber}</TableCell>
                        <TableCell>{new Date(o.date).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</TableCell>
                        <TableCell>{channelName(o.channel)}</TableCell>
                        <TableCell className="text-right">{o.units}</TableCell>
                        <TableCell className="text-right">{gbp(o.before)}</TableCell>
                        <TableCell className="text-right">{gbp(o.after)}</TableCell>
                        <TableCell className="text-right font-medium">{gbp(o.share)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <p className="text-xs text-muted-foreground">
              Counts paid orders only (not cancelled or refunded), on every channel, for 1stRep catalogue products only. A reseller's or vendor's own goods are left out.
              Shipping and VAT are not counted. Discounts, vouchers and credit used are taken off in proportion across the items in an order. Updated {new Date(data.generatedAt).toLocaleString("en-GB")}.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
