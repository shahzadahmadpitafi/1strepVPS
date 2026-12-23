import { useState, useEffect, useRef } from "react";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Slider } from "@/components/ui/slider";
import { Progress } from "@/components/ui/progress";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Trophy, Copy, CheckCircle, Loader2, ShoppingBag, Instagram, Youtube, LogOut, Link2, Tag, UserCircle2, Upload,
  MousePointerClick, Users, Receipt, Wallet, Banknote, Info, Package, Star,
} from "lucide-react";
import { SiTiktok } from "react-icons/si";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import HeaderClean from "@/components/HeaderClean";

const GOLD = "#C9A84C";

type Sale = { id: number; date: string; orderNumber: string; customer: string; orderValue: number; discount: number; customerPct: number; commissionPct: number; commission: number; state: "pending" | "available" | "requested" | "paid" | "reversed"; availableOn: string };
type Overview = {
  program: { poolPct: number; minCashout: number; coolingDays: number; starterCredit: number };
  profile: { id: string; firstName: string; lastName: string; email: string; sport: string; bio: string | null; instagram: string | null; tiktok: string | null; youtube: string | null; profileImageUrl: string | null; garmentDropEligible: boolean; joinedAt: string; trackingLink: string | null; linkClicks: number };
  code: { code: string; customerPct: number; commissionPct: number };
  credit: { balance: number; initial: number; history: { at: string; kind: string; amount: string; balanceAfter: string; note: string | null; orderNumber: string | null }[] };
  earnings: { pending: number; available: number; requested: number; paid: number; reversed: number; lifetime: number; nextReleaseAt: string | null };
  stats: { orders: number; customers: number; sales: number; discountGiven: number; linkClicks: number };
  canCashOut: boolean;
  openPayout: { id: number; amount: string; requestedAt: string } | null;
  sales: Sale[];
  payouts: { id: number; amount: string; status: string; requestedAt: string; processedAt: string | null; reference: string | null; adminNote: string | null }[];
};

const gbp = (n: number | string) => `£${Number(n || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const day = (d: string | null) => (d ? new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

const STATE: Record<Sale["state"], { label: string; cls: string; hint: (s: Sale) => string }> = {
  pending: { label: "Pending", cls: "bg-amber-500/15 text-amber-300 border-amber-500/40", hint: (s) => `Becomes available on ${day(s.availableOn)}` },
  available: { label: "Available", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40", hint: () => "Ready to cash out" },
  requested: { label: "Cash-out requested", cls: "bg-sky-500/15 text-sky-300 border-sky-500/40", hint: () => "Waiting to be paid" },
  paid: { label: "Paid", cls: "bg-zinc-500/20 text-zinc-300 border-zinc-500/40", hint: () => "Paid to you" },
  reversed: { label: "Cancelled", cls: "bg-red-500/15 text-red-300 border-red-500/40", hint: () => "Order was cancelled or refunded, so no commission" },
};

export default function AthleteDashboard() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [pct, setPct] = useState<number | null>(null);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [showCashout, setShowCashout] = useState(false);
  const [payDetails, setPayDetails] = useState("");
  const [profileForm, setProfileForm] = useState({ bio: "", sport: "", instagram: "", tiktok: "", youtube: "" });
  const [profileInit, setProfileInit] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  const { data, isLoading, isError } = useQuery<Overview>({ queryKey: ["/api/influencer/overview"], retry: false });
  const { data: authUser, isLoading: loadingAuth } = useQuery<{ id: string; email: string; role: string } | null>({ queryKey: ["/api/auth/me"], retry: false });

  useEffect(() => { if (!loadingAuth && !isLoading && isError && !authUser) navigate("/influencer-login?redirect=/athlete/dashboard"); }, [loadingAuth, isLoading, isError, authUser, navigate]);
  useEffect(() => {
    if (data && !profileInit) {
      setProfileForm({ bio: data.profile.bio || "", sport: data.profile.sport || "", instagram: data.profile.instagram || "", tiktok: data.profile.tiktok || "", youtube: data.profile.youtube || "" });
      setProfileInit(true);
    }
  }, [data, profileInit]);
  useEffect(() => { if (data && pct === null) setPct(data.code.customerPct); }, [data, pct]);

  const errText = (err: any, fallback: string) => {
    const raw = typeof err?.message === "string" ? err.message.replace(/^\d+:\s*/, "") : "";
    try { return JSON.parse(raw)?.error || raw || fallback; } catch { return raw || fallback; }
  };

  const saveCode = useMutation({
    mutationFn: async (v: number) => (await apiRequest("PATCH", "/api/influencer/code", { customerPct: v })).json(),
    onSuccess: (r) => { queryClient.invalidateQueries({ queryKey: ["/api/influencer/overview"] }); toast({ title: "Saved", description: `Your audience now gets ${r.customerPct}% off and you earn ${r.commissionPct}% on every sale.` }); },
    onError: (e: any) => toast({ title: "Could not save", description: errText(e, "Please try again"), variant: "destructive" }),
  });
  const cashout = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/influencer/cashout", { details: payDetails })).json(),
    onSuccess: (r) => { queryClient.invalidateQueries({ queryKey: ["/api/influencer/overview"] }); setShowCashout(false); setPayDetails(""); toast({ title: "Cash-out requested", description: `We have your request for ${gbp(r.amount)}. We will pay you within 5 working days.` }); },
    onError: (e: any) => toast({ title: "Could not request cash-out", description: errText(e, "Please try again"), variant: "destructive" }),
  });
  const saveProfile = useMutation({
    mutationFn: async (f: typeof profileForm) => (await apiRequest("PATCH", "/api/athlete/profile", { bio: f.bio || null, sport: f.sport || null, instagram: f.instagram || null, tiktok: f.tiktok || null, youtube: f.youtube || null })).json(),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ["/api/influencer/overview"] }); toast({ title: "Profile saved" }); },
    onError: () => toast({ title: "Could not save your profile", variant: "destructive" }),
  });

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]; if (!file) return;
    const rd = new FileReader(); rd.onload = (ev) => setAvatarPreview(ev.target?.result as string); rd.readAsDataURL(file);
    setAvatarUploading(true);
    try {
      const fd = new FormData(); fd.append("avatar", file);
      const r = await fetch("/api/influencer/upload-avatar", { method: "POST", body: fd }); const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      queryClient.invalidateQueries({ queryKey: ["/api/influencer/overview"] }); toast({ title: "Photo updated" });
    } catch (err: any) { toast({ title: "Upload failed", description: err.message || "Please try again", variant: "destructive" }); setAvatarPreview(null); }
    finally { setAvatarUploading(false); }
  };

  const copy = (what: "code" | "link", text: string) => { navigator.clipboard.writeText(text); setCopied(what); toast({ title: "Copied" }); setTimeout(() => setCopied(null), 1800); };
  const logout = async () => { try { await fetch("/api/auth/logout", { method: "POST", credentials: "include" }); } catch { /* ignore */ } queryClient.clear(); navigate("/"); };

  if (isLoading) return <div className="min-h-screen bg-background flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin" /></div>;

  if (isError || !data) {
    const wrong = authUser && ["admin", "reseller", "vendor"].includes(authUser.role);
    return (
      <div className="min-h-screen bg-background">
        <HeaderClean />
        <div className="container mx-auto py-20 text-center max-w-md">
          <Trophy className="h-16 w-16 mx-auto mb-6 text-muted-foreground" />
          <h1 className="text-3xl font-bold mb-4">Influencer Dashboard</h1>
          {wrong ? (
            <>
              <p className="text-muted-foreground mb-2">You're logged in as:</p>
              <p className="font-semibold mb-4">{authUser!.email}</p>
              <p className="text-muted-foreground mb-6 text-sm">This is a <strong>{authUser!.role}</strong> account, not an influencer account. Please log out and sign in with the email your influencer approval was sent to.</p>
              <Button onClick={async () => { await fetch("/api/auth/logout", { method: "POST" }); navigate("/influencer-login?redirect=/athlete/dashboard"); }} data-testid="button-logout-wrong-account">Log Out &amp; Switch Account</Button>
            </>
          ) : authUser ? (
            <>
              <p className="text-muted-foreground mb-6">The account <strong>{authUser.email}</strong> doesn't have an active influencer profile yet. If you've been approved, try logging out and back in.</p>
              <div className="flex flex-col gap-3">
                <Button onClick={() => navigate("/athlete-program")} data-testid="button-apply-athlete">Apply for the Influencer Programme</Button>
                <Button variant="outline" onClick={logout}>Log Out</Button>
              </div>
            </>
          ) : <Loader2 className="h-6 w-6 animate-spin mx-auto" />}
        </div>
      </div>
    );
  }

  const { program, profile, code, credit, earnings, stats, sales, payouts } = data;
  const shownPct = pct ?? code.customerPct;
  const shownComm = program.poolPct - shownPct;
  const changed = shownPct !== code.customerPct;
  const toGo = Math.max(0, program.minCashout - earnings.available);
  const link = profile.trackingLink ? `https://1strep.com/api/track/${profile.trackingLink}` : null;
  const exampleOrder = 50;

  return (
    <div className="min-h-screen bg-background">
      <HeaderClean />
      <div className="container mx-auto py-8 px-4 space-y-6 max-w-6xl">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            {(avatarPreview || profile.profileImageUrl) ? (
              <img src={avatarPreview || profile.profileImageUrl!} alt="" className="w-14 h-14 rounded-full object-cover object-top border border-border" />
            ) : <div className="w-14 h-14 rounded-full bg-muted flex items-center justify-center"><UserCircle2 className="w-8 h-8 text-muted-foreground" /></div>}
            <div>
              <h1 className="text-2xl md:text-3xl font-bold" data-testid="text-athlete-dashboard-title">Welcome back, {profile.firstName}!</h1>
              <p className="text-muted-foreground text-sm">Team 1stRep influencer{profile.sport ? ` · ${profile.sport}` : ""}</p>
            </div>
          </div>
          <Button variant="ghost" onClick={logout} data-testid="button-logout"><LogOut className="h-4 w-4 mr-2" />Log Out</Button>
        </div>

        {profile.garmentDropEligible && (
          <div className="flex items-center gap-3 p-4 rounded-md border" style={{ borderColor: GOLD, backgroundColor: `${GOLD}18` }} data-testid="banner-garment-drop">
            <Package className="h-5 w-5 flex-shrink-0" style={{ color: GOLD }} />
            <div><p className="font-semibold" style={{ color: GOLD }}>You're eligible for a Garment Drop!</p><p className="text-sm text-muted-foreground">Our team will be in touch shortly to arrange it.</p></div>
          </div>
        )}

        {/* The three things that matter */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          <Card className="border-0 text-white" style={{ background: "linear-gradient(135deg,#171717,#262626)" }} data-testid="card-credit">
            <CardContent className="pt-6 space-y-2">
              <div className="flex items-center justify-between"><span className="text-sm" style={{ color: "#a0a0a0" }}>Your 1stRep credit</span><ShoppingBag className="h-4 w-4" style={{ color: GOLD }} /></div>
              <div className="text-4xl font-bold" style={{ color: GOLD }} data-testid="text-credit-balance">{gbp(credit.balance)}</div>
              <p className="text-xs" style={{ color: "#9a9a9a" }}>Spend it on any 1stRep product. At checkout, log in and tick <strong>Use my 1stRep credit</strong>. It can't be cashed out.</p>
              <Button size="sm" className="mt-2 font-semibold" style={{ background: GOLD, color: "#0D0D0D" }} onClick={() => navigate("/shop-clean")} data-testid="button-shop">Shop now</Button>
            </CardContent>
          </Card>

          <Card data-testid="card-earnings">
            <CardContent className="pt-6 space-y-2">
              <div className="flex items-center justify-between"><span className="text-sm text-muted-foreground">Available to cash out</span><Banknote className="h-4 w-4 text-muted-foreground" /></div>
              <div className="text-4xl font-bold text-emerald-400" data-testid="text-available">{gbp(earnings.available)}</div>
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                <span>Pending <strong className="text-foreground">{gbp(earnings.pending)}</strong></span>
                <span>Requested <strong className="text-foreground">{gbp(earnings.requested)}</strong></span>
                <span>Paid out <strong className="text-foreground">{gbp(earnings.paid)}</strong></span>
              </div>
              {data.openPayout ? (
                <p className="text-sm text-sky-300" data-testid="text-open-payout">Cash-out of {gbp(data.openPayout.amount)} requested on {day(data.openPayout.requestedAt)}. We'll pay you soon.</p>
              ) : data.canCashOut ? (
                <Button className="w-full font-semibold" onClick={() => setShowCashout(true)} data-testid="button-cashout">Cash out {gbp(earnings.available)}</Button>
              ) : (
                <div className="space-y-1.5 pt-1">
                  <Progress value={Math.min(100, (earnings.available / program.minCashout) * 100)} className="h-2" />
                  <p className="text-xs text-muted-foreground" data-testid="text-cashout-hint">{gbp(toGo)} to go. You can cash out once {gbp(program.minCashout)} is available.</p>
                </div>
              )}
              {earnings.nextReleaseAt && earnings.pending > 0 && <p className="text-xs text-muted-foreground">Next earnings unlock on {day(earnings.nextReleaseAt)}.</p>}
            </CardContent>
          </Card>

          <Card data-testid="card-code">
            <CardContent className="pt-6 space-y-2">
              <div className="flex items-center justify-between"><span className="text-sm text-muted-foreground">Your code</span><Tag className="h-4 w-4 text-muted-foreground" /></div>
              <div className="flex items-center gap-2">
                <code className="text-3xl font-bold tracking-wide" data-testid="text-active-code">{code.code}</code>
                <Button size="icon" variant="ghost" onClick={() => copy("code", code.code)} data-testid="button-copy-active-code">{copied === "code" ? <CheckCircle className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}</Button>
              </div>
              <p className="text-sm">Your audience gets <strong>{code.customerPct}% off</strong>.<br />You earn <strong className="text-emerald-400">{code.commissionPct}%</strong> of every order.</p>
              {link && (
                <Button variant="outline" size="sm" className="mt-1" onClick={() => copy("link", link)} data-testid="button-copy-link">
                  {copied === "link" ? <CheckCircle className="h-4 w-4 mr-2 text-green-500" /> : <Link2 className="h-4 w-4 mr-2" />}Copy my link
                </Button>
              )}
            </CardContent>
          </Card>
        </div>

        {/* Split */}
        <Card data-testid="card-split">
          <CardHeader>
            <CardTitle>You decide how to split the {program.poolPct}%</CardTitle>
            <CardDescription>On every sale made with your code, 1stRep sets aside {program.poolPct}% of the product value. Choose how much goes to your audience as a discount. You keep the rest.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="grid grid-cols-[1fr_auto] gap-6 items-center">
              <Slider min={1} max={program.poolPct} step={1} value={[shownPct]} onValueChange={(v) => setPct(v[0])} aria-label="Discount for your audience" data-testid="slider-pct" />
              <div className="text-right text-sm tabular-nums w-28"><span className="text-2xl font-bold">{shownPct}%</span> off</div>
            </div>
            <div className="grid grid-cols-2 gap-3 text-center">
              <div className="rounded-lg border p-3"><div className="text-xs text-muted-foreground">Your audience gets</div><div className="text-2xl font-bold" data-testid="text-split-customer">{shownPct}% off</div></div>
              <div className="rounded-lg border p-3" style={{ borderColor: "#10b98155" }}><div className="text-xs text-muted-foreground">You earn</div><div className="text-2xl font-bold text-emerald-400" data-testid="text-split-you">{shownComm}%</div></div>
            </div>
            <p className="text-sm text-muted-foreground flex gap-2"><Info className="h-4 w-4 mt-0.5 shrink-0" />
              Example: on a {gbp(exampleOrder)} order your customer saves {gbp((exampleOrder * shownPct) / 100)} and you earn {gbp((exampleOrder * shownComm) / 100)}. A higher discount can win more sales. A lower one earns you more on each.</p>
            <div className="flex items-center gap-3">
              <Button onClick={() => saveCode.mutate(shownPct)} disabled={!changed || saveCode.isPending} data-testid="button-save-split">
                {saveCode.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CheckCircle className="h-4 w-4 mr-2" />}Save my split
              </Button>
              {changed && <span className="text-xs text-muted-foreground">Applies to new orders. Earlier orders keep the split they were bought with.</span>}
            </div>
          </CardContent>
        </Card>

        {/* Stats */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3" data-testid="stats-row">
          {[
            { icon: Users, label: "People who bought", value: stats.customers.toLocaleString() },
            { icon: Receipt, label: "Orders", value: stats.orders.toLocaleString() },
            { icon: ShoppingBag, label: "Sales through your code", value: gbp(stats.sales) },
            { icon: Wallet, label: "Earned so far (incl. pending)", value: gbp(earnings.lifetime) },
            { icon: MousePointerClick, label: "Link clicks", value: stats.linkClicks.toLocaleString() },
          ].map(({ icon: Icon, label, value }) => (
            <Card key={label}><CardContent className="pt-5"><div className="flex items-center gap-2 text-xs text-muted-foreground"><Icon className="h-3.5 w-3.5" />{label}</div><div className="text-xl font-bold mt-1 tabular-nums">{value}</div></CardContent></Card>
          ))}
        </div>

        <Tabs defaultValue="sales" className="space-y-6">
          <TabsList className="flex-wrap">
            <TabsTrigger value="sales" data-testid="tab-sales">Sales report</TabsTrigger>
            <TabsTrigger value="cashouts" data-testid="tab-cashouts">Cash-outs</TabsTrigger>
            <TabsTrigger value="credit" data-testid="tab-credit">My credit</TabsTrigger>
            <TabsTrigger value="profile" data-testid="tab-profile">My profile</TabsTrigger>
          </TabsList>

          <TabsContent value="sales">
            <Card data-testid="card-sales-report">
              <CardHeader>
                <CardTitle>Who bought with your code</CardTitle>
                <CardDescription>Every order made with your code. Earnings stay <em>pending</em> for {program.coolingDays} days (the return period), then become <em>available</em> to cash out. Cancelled or refunded orders don't earn.</CardDescription>
              </CardHeader>
              <CardContent>
                {sales.length === 0 ? (
                  <div className="text-center py-10 text-muted-foreground" data-testid="sales-empty">
                    <Receipt className="h-8 w-8 mx-auto mb-3 opacity-50" />
                    <p className="font-medium text-foreground">No sales yet</p>
                    <p className="text-sm mt-1">Share your code <strong>{code.code}</strong> or your link. Every order made with it will show up here.</p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <Table>
                      <TableHeader><TableRow>
                        <TableHead>Date</TableHead><TableHead>Order</TableHead><TableHead>Customer</TableHead>
                        <TableHead className="text-right">Order value</TableHead><TableHead className="text-right">They saved</TableHead><TableHead className="text-right">You earn</TableHead><TableHead>Status</TableHead>
                      </TableRow></TableHeader>
                      <TableBody>
                        {sales.map((s) => (
                          <TableRow key={s.id} data-testid={`sale-row-${s.orderNumber}`}>
                            <TableCell className="whitespace-nowrap">{day(s.date)}</TableCell>
                            <TableCell className="font-mono text-xs">{s.orderNumber}</TableCell>
                            <TableCell>{s.customer}</TableCell>
                            <TableCell className="text-right tabular-nums">{gbp(s.orderValue)}</TableCell>
                            <TableCell className="text-right tabular-nums text-muted-foreground">{gbp(s.discount)} <span className="text-xs">({s.customerPct}%)</span></TableCell>
                            <TableCell className="text-right tabular-nums font-semibold">{gbp(s.commission)} <span className="text-xs text-muted-foreground font-normal">({s.commissionPct}%)</span></TableCell>
                            <TableCell title={STATE[s.state].hint(s)}><span className={`inline-block text-xs px-2 py-0.5 rounded border whitespace-nowrap ${STATE[s.state].cls}`}>{STATE[s.state].label}</span>{s.state === "pending" && <div className="text-[11px] text-muted-foreground mt-0.5">{day(s.availableOn)}</div>}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="cashouts">
            <Card data-testid="card-cashouts">
              <CardHeader><CardTitle>Cash-outs</CardTitle><CardDescription>Ask for your earnings once {gbp(program.minCashout)} or more is available. We pay by PayPal or bank transfer, usually within 5 working days.</CardDescription></CardHeader>
              <CardContent>
                {payouts.length === 0 ? <p className="text-muted-foreground text-center py-8">No cash-outs yet.</p> : (
                  <div className="overflow-x-auto"><Table>
                    <TableHeader><TableRow><TableHead>Requested</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>Status</TableHead><TableHead>Paid on</TableHead><TableHead>Reference</TableHead></TableRow></TableHeader>
                    <TableBody>{payouts.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell>{day(p.requestedAt)}</TableCell>
                        <TableCell className="text-right tabular-nums">{gbp(p.amount)}</TableCell>
                        <TableCell><Badge variant={p.status === "paid" ? "secondary" : "outline"}>{p.status === "requested" ? "Waiting to be paid" : p.status === "paid" ? "Paid" : "Declined"}</Badge>{p.status === "rejected" && p.adminNote && <div className="text-xs text-muted-foreground mt-1">{p.adminNote}</div>}</TableCell>
                        <TableCell>{day(p.processedAt)}</TableCell>
                        <TableCell className="font-mono text-xs">{p.reference || ""}</TableCell>
                      </TableRow>))}</TableBody>
                  </Table></div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="credit">
            <Card data-testid="card-credit-history">
              <CardHeader><CardTitle>My 1stRep credit</CardTitle><CardDescription>You started with {gbp(program.starterCredit)} of credit. It can only be spent on 1stRep products at checkout. It can't be turned into cash and can't be given to someone else.</CardDescription></CardHeader>
              <CardContent>
                {credit.history.length === 0 ? <p className="text-muted-foreground text-center py-8">You haven't used your credit yet. You have {gbp(credit.balance)} to spend.</p> : (
                  <div className="overflow-x-auto"><Table>
                    <TableHeader><TableRow><TableHead>Date</TableHead><TableHead>What</TableHead><TableHead className="text-right">Amount</TableHead><TableHead className="text-right">Left</TableHead></TableRow></TableHeader>
                    <TableBody>{credit.history.map((h, i) => {
                      const amt = Number(h.amount); const back = h.kind === "restore"; const adj = h.kind === "adjust";
                      return (<TableRow key={i}>
                        <TableCell className="whitespace-nowrap">{day(h.at)}</TableCell>
                        <TableCell>{back ? `Put back (order ${h.orderNumber || ""} cancelled)` : adj ? "Adjustment by 1stRep" : h.orderNumber ? `Order ${h.orderNumber}` : "Used"}</TableCell>
                        <TableCell className="text-right tabular-nums">{back || (adj && amt > 0) ? "+" : "−"}{gbp(Math.abs(amt))}</TableCell>
                        <TableCell className="text-right tabular-nums">{gbp(h.balanceAfter)}</TableCell>
                      </TableRow>);
                    })}</TableBody>
                  </Table></div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="profile" className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <Card>
                <CardHeader><CardTitle>Profile photo</CardTitle><CardDescription>Shown on the 1stRep influencer page</CardDescription></CardHeader>
                <CardContent className="flex flex-col items-center gap-4">
                  <div className="relative">
                    {(avatarPreview || profile.profileImageUrl) ? <img src={avatarPreview || profile.profileImageUrl!} alt="Profile" className="w-32 h-32 rounded-full object-cover object-top border-2 border-border" />
                      : <div className="w-32 h-32 rounded-full bg-muted flex items-center justify-center border-2 border-border"><UserCircle2 className="w-16 h-16 text-muted-foreground" /></div>}
                    {avatarUploading && <div className="absolute inset-0 rounded-full bg-black/50 flex items-center justify-center"><Loader2 className="w-6 h-6 animate-spin text-white" /></div>}
                  </div>
                  <input ref={avatarInputRef} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={upload} />
                  <Button variant="outline" onClick={() => avatarInputRef.current?.click()} disabled={avatarUploading} className="w-full"><Upload className="w-4 h-4 mr-2" />{avatarUploading ? "Uploading..." : "Upload photo"}</Button>
                  <p className="text-xs text-muted-foreground text-center">JPEG, PNG or WebP · max 5MB</p>
                </CardContent>
              </Card>
              <Card className="lg:col-span-2">
                <CardHeader><CardTitle>Profile details</CardTitle><CardDescription>These show on your public influencer card</CardDescription></CardHeader>
                <CardContent className="space-y-4">
                  <div className="space-y-2"><Label htmlFor="pf-sport">Sport / discipline</Label><Input id="pf-sport" value={profileForm.sport} onChange={(e) => setProfileForm((p) => ({ ...p, sport: e.target.value }))} placeholder="e.g. CrossFit, Running, Weightlifting" /></div>
                  <div className="space-y-2"><Label htmlFor="pf-bio">Bio</Label><Textarea id="pf-bio" rows={4} value={profileForm.bio} onChange={(e) => setProfileForm((p) => ({ ...p, bio: e.target.value }))} placeholder="A short description about yourself..." /></div>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-2"><Label htmlFor="pf-instagram" className="flex items-center gap-1.5"><Instagram className="w-3.5 h-3.5 text-pink-500" />Instagram</Label><Input id="pf-instagram" value={profileForm.instagram} onChange={(e) => setProfileForm((p) => ({ ...p, instagram: e.target.value }))} placeholder="@handle" /></div>
                    <div className="space-y-2"><Label htmlFor="pf-tiktok" className="flex items-center gap-1.5"><SiTiktok className="w-3.5 h-3.5" />TikTok</Label><Input id="pf-tiktok" value={profileForm.tiktok} onChange={(e) => setProfileForm((p) => ({ ...p, tiktok: e.target.value }))} placeholder="@handle" /></div>
                    <div className="space-y-2"><Label htmlFor="pf-youtube" className="flex items-center gap-1.5"><Youtube className="w-3.5 h-3.5 text-red-500" />YouTube</Label><Input id="pf-youtube" value={profileForm.youtube} onChange={(e) => setProfileForm((p) => ({ ...p, youtube: e.target.value }))} placeholder="@channel" /></div>
                  </div>
                  <Button onClick={() => saveProfile.mutate(profileForm)} disabled={saveProfile.isPending} data-testid="button-save-profile">{saveProfile.isPending ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <CheckCircle className="w-4 h-4 mr-2" />}Save profile</Button>
                </CardContent>
              </Card>
            </div>
            <div className="flex items-start gap-3 text-sm text-muted-foreground"><Star className="w-4 h-4 mt-0.5 shrink-0" /><p>Questions about the programme? Email <a className="underline" href="mailto:info@1strep.com">info@1strep.com</a>.</p></div>
          </TabsContent>
        </Tabs>

        <p className="text-xs text-muted-foreground text-center pb-6">
          How it works: {program.poolPct}% of the product value of every order made with your code is set aside. Your audience gets the discount you choose, you earn the rest. Earnings are confirmed after {program.coolingDays} days. You can't earn on your own orders.
        </p>
      </div>

      <Dialog open={showCashout} onOpenChange={setShowCashout}>
        <DialogContent>
          <DialogHeader><DialogTitle>Cash out {gbp(earnings.available)}</DialogTitle><DialogDescription>Tell us where to send it. We pay within 5 working days and email you when it's done.</DialogDescription></DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="pay-details">How should we pay you?</Label>
            <Textarea id="pay-details" rows={4} value={payDetails} onChange={(e) => setPayDetails(e.target.value)} placeholder={"PayPal email\nor UK bank: name on account, sort code, account number"} data-testid="input-pay-details" />
            <p className="text-xs text-muted-foreground">Only our team can see this.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCashout(false)}>Cancel</Button>
            <Button onClick={() => cashout.mutate()} disabled={cashout.isPending || payDetails.trim().length < 5} data-testid="button-confirm-cashout">{cashout.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : null}Request cash-out</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
