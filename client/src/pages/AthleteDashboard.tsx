import { useState, useEffect, useRef, Fragment } from "react";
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
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  Trophy, Copy, CheckCircle, Loader2, ShoppingBag, Instagram, Youtube, LogOut, Link2, Tag, UserCircle2, Upload,
  MousePointerClick, Users, Receipt, Wallet, Banknote, Info, Package, Star, Download, Mail, ChevronDown, ChevronRight,
} from "lucide-react";
import { SiTiktok, SiPaypal } from "react-icons/si";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import HeaderClean from "@/components/HeaderClean";
import SalesTable, { SaleRow, gbp, day } from "@/components/influencer/SalesTable";

const GOLD = "#C9A84C";

type Payout = {
  id: number; amount: string; status: string; method: string; paypalEmail: string | null; paypalStatus: string | null; paypalMessage: string | null;
  requestedAt: string; processedAt: string | null; reference: string | null; adminNote: string | null; paidVia: string | null;
  orders: { orderNumber: string; date: string; commission: number; customer: string }[];
};
type Overview = {
  program: { poolPct: number; minCashout: number; coolingDays: number; starterCredit: number };
  profile: { id: string; firstName: string; lastName: string; email: string; sport: string; bio: string | null; instagram: string | null; tiktok: string | null; youtube: string | null; profileImageUrl: string | null; garmentDropEligible: boolean; joinedAt: string; trackingLink: string | null; linkClicks: number; paypalEmail: string | null; weeklyEmail: boolean };
  code: { code: string; customerPct: number; commissionPct: number };
  credit: { balance: number; initial: number; history: { at: string; kind: string; amount: string; balanceAfter: string; note: string | null; orderNumber: string | null }[] };
  earnings: { pending: number; available: number; requested: number; paid: number; reversed: number; lifetime: number; nextReleaseAt: string | null };
  stats: { orders: number; customers: number; sales: number; discountGiven: number; linkClicks: number };
  canCashOut: boolean;
  openPayout: Payout | null;
  sales: SaleRow[];
  payouts: Payout[];
};

const PAYOUT_LABEL = (p: Payout) =>
  p.status === "paid" ? { text: "Paid", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/40" }
    : p.status === "rejected" ? { text: "Declined", cls: "bg-red-500/15 text-red-300 border-red-500/40" }
    : p.status === "processing" ? { text: "Being sent by PayPal", cls: "bg-sky-500/15 text-sky-300 border-sky-500/40" }
    : p.status === "failed" ? { text: "We are sorting it out", cls: "bg-amber-500/15 text-amber-300 border-amber-500/40" }
    : { text: "Waiting to be paid", cls: "bg-sky-500/15 text-sky-300 border-sky-500/40" };

export default function AthleteDashboard() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [pct, setPct] = useState<number | null>(null);
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [showCashout, setShowCashout] = useState(false);
  const [cashMethod, setCashMethod] = useState<"paypal" | "bank">("paypal");
  const [paypalInput, setPaypalInput] = useState("");
  const [editPaypal, setEditPaypal] = useState(false);
  const [bankDetails, setBankDetails] = useState("");
  const [openPayouts, setOpenPayouts] = useState<Record<number, boolean>>({});
  const [profileForm, setProfileForm] = useState({ bio: "", sport: "", instagram: "", tiktok: "", youtube: "" });
  const [profileInit, setProfileInit] = useState(false);
  const [avatarUploading, setAvatarUploading] = useState(false);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const [autoOpened, setAutoOpened] = useState(false);

  const { data, isLoading, isError } = useQuery<Overview>({ queryKey: ["/api/influencer/overview"], retry: false });
  const { data: authUser, isLoading: loadingAuth } = useQuery<{ id: string; email: string; role: string } | null>({ queryKey: ["/api/auth/me"], retry: false });

  useEffect(() => { if (!loadingAuth && !isLoading && isError && !authUser) navigate("/influencer-login?redirect=/athlete/dashboard"); }, [loadingAuth, isLoading, isError, authUser, navigate]);
  useEffect(() => {
    if (data && !profileInit) {
      setProfileForm({ bio: data.profile.bio || "", sport: data.profile.sport || "", instagram: data.profile.instagram || "", tiktok: data.profile.tiktok || "", youtube: data.profile.youtube || "" });
      setPaypalInput(data.profile.paypalEmail || "");
      setProfileInit(true);
    }
  }, [data, profileInit]);
  useEffect(() => { if (data && pct === null) setPct(data.code.customerPct); }, [data, pct]);
  // the weekly email's "Cash out" button lands here with ?cashout=1
  useEffect(() => {
    if (data && !autoOpened && new URLSearchParams(window.location.search).get("cashout") === "1") {
      setAutoOpened(true);
      if (data.canCashOut) { setCashMethod("paypal"); setShowCashout(true); }
    }
  }, [data, autoOpened]);

  const errText = (err: any, fallback: string) => {
    const raw = typeof err?.message === "string" ? err.message.replace(/^\d+:\s*/, "") : "";
    try { return JSON.parse(raw)?.error || raw || fallback; } catch { return raw || fallback; }
  };
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["/api/influencer/overview"] });

  const saveCode = useMutation({
    mutationFn: async (v: number) => (await apiRequest("PATCH", "/api/influencer/code", { customerPct: v })).json(),
    onSuccess: (r) => { refresh(); toast({ title: "Saved", description: `Your audience now gets ${r.customerPct}% off and you earn ${r.commissionPct}% on every sale.` }); },
    onError: (e: any) => toast({ title: "Could not save", description: errText(e, "Please try again"), variant: "destructive" }),
  });
  const savePaypal = useMutation({
    mutationFn: async (email: string) => (await apiRequest("PATCH", "/api/influencer/payment-method", { paypalEmail: email })).json(),
    onSuccess: (r) => { refresh(); setEditPaypal(false); toast({ title: r.paypalEmail ? "PayPal email saved" : "PayPal email removed" }); },
    onError: (e: any) => toast({ title: "Could not save", description: errText(e, "Please try again"), variant: "destructive" }),
  });
  const cashout = useMutation({
    mutationFn: async () => {
      const body = cashMethod === "bank" ? { method: "bank", details: bankDetails } : { method: "paypal", paypalEmail: paypalInput || data?.profile.paypalEmail || "" };
      return (await apiRequest("POST", "/api/influencer/cashout", body)).json();
    },
    onSuccess: (r) => { refresh(); setShowCashout(false); setBankDetails(""); toast({ title: "Cash-out requested", description: `We have your request for ${gbp(r.amount)}. We will pay you within 5 working days and email you when it is done.` }); },
    onError: (e: any) => toast({ title: "Could not request cash-out", description: errText(e, "Please try again"), variant: "destructive" }),
  });
  const weekly = useMutation({
    mutationFn: async (enabled: boolean) => (await apiRequest("PATCH", "/api/influencer/weekly-email", { enabled })).json(),
    onSuccess: (r) => { refresh(); toast({ title: r.enabled ? "Weekly email is on" : "Weekly email is off" }); },
    onError: () => toast({ title: "Could not change that", variant: "destructive" }),
  });
  const saveProfile = useMutation({
    mutationFn: async (f: typeof profileForm) => (await apiRequest("PATCH", "/api/athlete/profile", { bio: f.bio || null, sport: f.sport || null, instagram: f.instagram || null, tiktok: f.tiktok || null, youtube: f.youtube || null })).json(),
    onSuccess: () => { refresh(); toast({ title: "Profile saved" }); },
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
      refresh(); toast({ title: "Photo updated" });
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
  const savedPaypal = profile.paypalEmail;
  const paypalToUse = (paypalInput || savedPaypal || "").trim();
  const open = data.openPayout;

  // month by month
  const months = Object.values(sales.reduce((m: Record<string, { key: string; label: string; orders: number; sales: number; earned: number }>, s) => {
    if (s.state === "reversed") return m;
    const d = new Date(s.date); const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const e = (m[key] ||= { key, label: d.toLocaleDateString("en-GB", { month: "long", year: "numeric" }), orders: 0, sales: 0, earned: 0 });
    e.orders += 1; e.sales += s.orderValue; e.earned += s.commission; return m;
  }, {})).sort((a, b) => b.key.localeCompare(a.key));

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
              {open ? (
                <p className="text-sm text-sky-300" data-testid="text-open-payout">
                  {open.status === "processing" ? `Your ${gbp(open.amount)} is being sent by PayPal now.` : `Cash-out of ${gbp(open.amount)} requested on ${day(open.requestedAt)}. We'll pay you soon.`}
                </p>
              ) : data.canCashOut ? (
                <Button className="w-full font-semibold" onClick={() => { setCashMethod("paypal"); setShowCashout(true); }} data-testid="button-cashout">
                  <SiPaypal className="h-4 w-4 mr-2" />Cash out {gbp(earnings.available)}
                </Button>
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
                <Button size="icon" variant="ghost" onClick={() => copy("code", code.code)} data-testid="button-copy-active-code" aria-label="Copy my code">{copied === "code" ? <CheckCircle className="h-4 w-4 text-green-500" /> : <Copy className="h-4 w-4" />}</Button>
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
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quick choices">
              <span className="text-xs text-muted-foreground mr-1">Quick pick:</span>
              {[5, 10, 15, 20, 25].map((n) => (<Button key={n} type="button" size="sm" variant={shownPct === n ? "default" : "outline"} onClick={() => setPct(n)} data-testid={`pick-pct-${n}`}>{n}% off</Button>))}
            </div>
            <div className="grid grid-cols-2 gap-3 text-center">
              <div className="rounded-lg border p-3"><div className="text-xs text-muted-foreground">Your audience gets</div><div className="text-2xl font-bold" data-testid="text-split-customer">{shownPct}% off</div></div>
              <div className="rounded-lg border p-3" style={{ borderColor: "#10b98155" }}><div className="text-xs text-muted-foreground">You earn</div><div className="text-2xl font-bold text-emerald-400" data-testid="text-split-you">{shownComm}%</div></div>
            </div>
            <p className="text-sm text-muted-foreground flex gap-2"><Info className="h-4 w-4 mt-0.5 shrink-0" />
              Example: on a {gbp(exampleOrder)} order your customer saves {gbp((exampleOrder * shownPct) / 100)} and you earn {gbp((exampleOrder * shownComm) / 100)}. A higher discount can win more sales. A lower one earns you more on each.</p>
            <div className="flex items-center gap-3 flex-wrap">
              <Button onClick={() => saveCode.mutate(shownPct)} disabled={!changed || saveCode.isPending} data-testid="button-save-split">
                {saveCode.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <CheckCircle className="h-4 w-4 mr-2" />}{changed ? "Save my split" : "Your split is saved"}
              </Button>
              {changed ? <span className="text-xs text-muted-foreground">Applies to new orders. Earlier orders keep the split they were bought with.</span> : <span className="text-xs text-muted-foreground" data-testid="text-split-hint">You can change this whenever you like: move the slider or tap a number, then save.</span>}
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
          <TabsList className="flex-wrap h-auto">
            <TabsTrigger value="sales" data-testid="tab-sales">Sales report</TabsTrigger>
            <TabsTrigger value="cashouts" data-testid="tab-cashouts">Cash-outs</TabsTrigger>
            <TabsTrigger value="credit" data-testid="tab-credit">My credit</TabsTrigger>
            <TabsTrigger value="profile" data-testid="tab-profile">My profile</TabsTrigger>
          </TabsList>

          <TabsContent value="sales" className="space-y-6">
            <Card data-testid="card-sales-report">
              <CardHeader>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <CardTitle>Who bought with your code</CardTitle>
                    <CardDescription className="mt-1.5">Every order made with your code. Tap an order to see the products. Earnings stay <em>pending</em> for {program.coolingDays} days (the return period), then become <em>available</em> to cash out. Cancelled or refunded orders don't earn.</CardDescription>
                  </div>
                  <Button variant="outline" size="sm" asChild data-testid="button-download-statement"><a href="/api/influencer/statement.csv"><Download className="h-4 w-4 mr-2" />Download statement</a></Button>
                </div>
              </CardHeader>
              <CardContent>
                <SalesTable rows={sales} empty={
                  <div className="text-center py-10 text-muted-foreground" data-testid="sales-empty">
                    <Receipt className="h-8 w-8 mx-auto mb-3 opacity-50" />
                    <p className="font-medium text-foreground">No sales yet</p>
                    <p className="text-sm mt-1">Share your code <strong>{code.code}</strong> or your link. Every order made with it will show up here, with the products.</p>
                  </div>} />
              </CardContent>
            </Card>

            {months.length > 0 && (
              <Card data-testid="card-months">
                <CardHeader><CardTitle>Month by month</CardTitle><CardDescription>Cancelled and refunded orders are left out.</CardDescription></CardHeader>
                <CardContent className="overflow-x-auto">
                  <Table><TableHeader><TableRow><TableHead>Month</TableHead><TableHead className="text-right">Orders</TableHead><TableHead className="text-right">Sales</TableHead><TableHead className="text-right">You earned</TableHead></TableRow></TableHeader>
                    <TableBody>{months.map((m) => (<TableRow key={m.key}><TableCell>{m.label}</TableCell><TableCell className="text-right tabular-nums">{m.orders}</TableCell><TableCell className="text-right tabular-nums">{gbp(m.sales)}</TableCell><TableCell className="text-right tabular-nums font-semibold">{gbp(m.earned)}</TableCell></TableRow>))}</TableBody></Table>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          <TabsContent value="cashouts" className="space-y-6">
            <Card data-testid="card-payment-settings">
              <CardHeader><CardTitle className="flex items-center gap-2"><SiPaypal className="h-4 w-4" />How you get paid</CardTitle><CardDescription>Save your PayPal email once and cashing out is one click. We pay within 5 working days and email you when it's done.</CardDescription></CardHeader>
              <CardContent>
                {savedPaypal && !editPaypal ? (
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="text-sm">PayPal: <strong data-testid="text-saved-paypal">{savedPaypal}</strong></div>
                    <Button size="sm" variant="outline" onClick={() => { setPaypalInput(savedPaypal); setEditPaypal(true); }}>Change</Button>
                    <Button size="sm" variant="ghost" onClick={() => savePaypal.mutate("")}>Remove</Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2 max-w-lg">
                    <Input type="email" placeholder="your-paypal@email.com" value={paypalInput} onChange={(e) => setPaypalInput(e.target.value)} className="flex-1 min-w-[200px]" data-testid="input-paypal-email" />
                    <Button onClick={() => savePaypal.mutate(paypalInput.trim())} disabled={savePaypal.isPending || paypalInput.trim().length < 5} data-testid="button-save-paypal">{savePaypal.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save PayPal email"}</Button>
                    {editPaypal && <Button variant="ghost" onClick={() => setEditPaypal(false)}>Cancel</Button>}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card data-testid="card-cashouts">
              <CardHeader><CardTitle>Cash-out history</CardTitle><CardDescription>Every payment we've made or are making to you. Tap one to see the orders it covers.</CardDescription></CardHeader>
              <CardContent>
                {payouts.length === 0 ? <p className="text-muted-foreground text-center py-8" data-testid="payouts-empty">No cash-outs yet. When {gbp(program.minCashout)} or more is available you can cash out here.</p> : (
                  <div className="overflow-x-auto"><Table>
                    <TableHeader><TableRow><TableHead className="w-6" /><TableHead>Requested</TableHead><TableHead className="text-right">Amount</TableHead><TableHead>How</TableHead><TableHead>Status</TableHead><TableHead>Paid on</TableHead><TableHead>Reference</TableHead></TableRow></TableHeader>
                    <TableBody>{payouts.map((p) => {
                      const lab = PAYOUT_LABEL(p); const isOpen = !!openPayouts[p.id];
                      return (
                        <Fragment key={p.id}>
                          <TableRow className="cursor-pointer" onClick={() => setOpenPayouts((o) => ({ ...o, [p.id]: !o[p.id] }))} data-testid={`payout-row-${p.id}`}>
                            <TableCell>{isOpen ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}</TableCell>
                            <TableCell className="whitespace-nowrap">{day(p.requestedAt)}</TableCell>
                            <TableCell className="text-right tabular-nums font-medium">{gbp(p.amount)}</TableCell>
                            <TableCell>{p.method === "paypal" ? <span className="inline-flex items-center gap-1.5"><SiPaypal className="h-3 w-3" />PayPal</span> : "Bank transfer"}</TableCell>
                            <TableCell><span className={`inline-block text-xs px-2 py-0.5 rounded border whitespace-nowrap ${lab.cls}`}>{lab.text}</span>{p.status === "rejected" && p.adminNote && <div className="text-xs text-muted-foreground mt-1">{p.adminNote}</div>}</TableCell>
                            <TableCell className="whitespace-nowrap">{day(p.processedAt)}</TableCell>
                            <TableCell className="font-mono text-xs">{p.reference || ""}</TableCell>
                          </TableRow>
                          {isOpen && (
                            <TableRow><TableCell colSpan={7} className="bg-muted/20">
                              <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground mb-2">{p.orders.length} order{p.orders.length === 1 ? "" : "s"} in this cash-out</div>
                              {p.orders.length === 0 ? <p className="text-sm text-muted-foreground">These earnings went back to your available balance.</p> : (
                                <div className="grid gap-1 text-sm">{p.orders.map((o) => (<div key={o.orderNumber} className="flex justify-between gap-4"><span><span className="font-mono text-xs">{o.orderNumber}</span> · {day(o.date)} · {o.customer}</span><span className="tabular-nums">{gbp(o.commission)}</span></div>))}</div>
                              )}
                            </TableCell></TableRow>
                          )}
                        </Fragment>
                      );
                    })}</TableBody>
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
            <Card data-testid="card-weekly-email">
              <CardContent className="pt-6 flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-start gap-3"><Mail className="h-5 w-5 mt-0.5 text-muted-foreground" /><div><div className="font-medium">Weekly email</div><p className="text-sm text-muted-foreground">Every Monday we email your orders, earnings and balance, with a one-click cash-out button when you can. Emails about your cash-outs are always sent.</p></div></div>
                <Switch checked={profile.weeklyEmail} onCheckedChange={(v) => weekly.mutate(v)} disabled={weekly.isPending} aria-label="Weekly email" data-testid="switch-weekly-email" />
              </CardContent>
            </Card>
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
          <DialogHeader><DialogTitle>Cash out {gbp(earnings.available)}</DialogTitle>
            <DialogDescription>{cashMethod === "paypal" ? "We'll send it to your PayPal account. We pay within 5 working days and email you when it's done." : "We'll pay it into your bank account. We pay within 5 working days and email you when it's done."}</DialogDescription></DialogHeader>
          {cashMethod === "paypal" ? (
            <div className="space-y-3">
              {savedPaypal && paypalInput.trim().toLowerCase() === savedPaypal.toLowerCase() ? (
                <div className="rounded-lg border p-3 flex items-center gap-3"><SiPaypal className="h-5 w-5" /><div className="min-w-0"><div className="text-xs text-muted-foreground">Paying to PayPal account</div><div className="font-medium truncate" data-testid="text-cashout-paypal">{savedPaypal}</div></div></div>
              ) : (
                <div className="space-y-2"><Label htmlFor="cashout-paypal">Your PayPal email</Label><Input id="cashout-paypal" type="email" value={paypalInput} onChange={(e) => setPaypalInput(e.target.value)} placeholder="your-paypal@email.com" data-testid="input-cashout-paypal" /><p className="text-xs text-muted-foreground">We'll save it so next time it's one click.</p></div>
              )}
              {savedPaypal && paypalInput.trim().toLowerCase() === savedPaypal.toLowerCase() && <button type="button" className="text-xs underline text-muted-foreground" onClick={() => setPaypalInput("")}>Use a different PayPal email</button>}
              <button type="button" className="block text-xs underline text-muted-foreground" onClick={() => setCashMethod("bank")} data-testid="link-use-bank">I'd rather be paid by bank transfer</button>
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="pay-details">Bank details</Label>
              <Textarea id="pay-details" rows={3} value={bankDetails} onChange={(e) => setBankDetails(e.target.value)} placeholder={"Name on account\nSort code\nAccount number"} data-testid="input-pay-details" />
              <p className="text-xs text-muted-foreground">Only our team can see this.</p>
              <button type="button" className="block text-xs underline text-muted-foreground" onClick={() => setCashMethod("paypal")}>Pay me by PayPal instead</button>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowCashout(false)}>Cancel</Button>
            <Button onClick={() => cashout.mutate()} disabled={cashout.isPending || (cashMethod === "paypal" ? paypalToUse.length < 5 : bankDetails.trim().length < 5)} data-testid="button-confirm-cashout">
              {cashout.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : cashMethod === "paypal" ? <SiPaypal className="h-4 w-4 mr-2" /> : null}Request cash-out
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
