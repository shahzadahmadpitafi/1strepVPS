import { Switch, Route, useLocation, Redirect } from "wouter";
import { initMetaPixel, trackPageView } from "@/lib/metaPixel";
import { lazy, Suspense, useState, useEffect, type ComponentType } from "react";
import { queryClient } from "./lib/queryClient";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import WelcomePopup from "@/components/WelcomePopup";
import { TooltipProvider } from "@/components/ui/tooltip";
import { CartProvider } from "@/contexts/CartContext";
import { WishlistProvider } from "@/contexts/WishlistContext";
import Home from "@/pages/Home";
import NotFound from "@/pages/not-found";
import Footer from "@/components/Footer";
import ScrollToTop from "@/components/ScrollToTop";
import MobileBottomNav from "@/components/MobileBottomNav";

// Lazy load non-critical components for better initial page load
// Pages are downloaded when first visited. If a page file has gone (we deployed a new version while the tab was open),
// reload once to pick up the new version instead of showing a blank screen.
function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try { const mod = await load(); sessionStorage.removeItem("chunk_reload"); return mod; }
    catch (err) {
      if (!sessionStorage.getItem("chunk_reload")) { sessionStorage.setItem("chunk_reload", "1"); window.location.reload(); return await new Promise<{ default: T }>(() => {}); }
      throw err;
    }
  });
}
const PageLoading = () => <div className="min-h-[70vh] max-md:min-h-screen flex items-center justify-center"><div className="h-8 w-8 animate-spin rounded-full border-4 border-current border-t-transparent opacity-60" /></div>;

const ShopCleanMinimal = lazyPage(() => import("@/pages/ShopCleanMinimal"));
const ProductDetailPageClean = lazyPage(() => import("@/pages/ProductDetailPageClean"));
const TrainingPageClean = lazyPage(() => import("@/pages/TrainingPageClean"));
const YogaPageClean = lazyPage(() => import("@/pages/YogaPageClean"));
const StudioPageClean = lazyPage(() => import("@/pages/StudioPageClean"));
const AboutUs = lazyPage(() => import("@/pages/AboutUs"));
const Careers = lazyPage(() => import("@/pages/Careers"));
const StoreLocatorPage = lazyPage(() => import("@/pages/StoreLocatorPage"));
const AthleteProgram = lazyPage(() => import("@/pages/AthleteProgram"));
const AthleteDashboard = lazyPage(() => import("@/pages/AthleteDashboard"));
const AthleteOnboarding = lazyPage(() => import("@/pages/AthleteOnboarding"));
const Community = lazyPage(() => import("@/pages/Community"));
const Events = lazyPage(() => import("@/pages/Events"));
const Competitions = lazyPage(() => import("@/pages/Competitions"));
const CompetitionsHost = lazyPage(() => import("@/pages/CompetitionsHost"));
const CompetitionPricing = lazyPage(() => import("@/pages/CompetitionPricing"));
const CompetitionDetail = lazyPage(() => import("@/pages/CompetitionDetail"));
const CompetitionLeaderboard = lazyPage(() => import("@/pages/CompetitionLeaderboard"));
const MyCompetitions = lazyPage(() => import("@/pages/MyCompetitions"));
const OrganiserDashboard = lazyPage(() => import("@/pages/OrganiserDashboard"));
const AdminCompetitions = lazyPage(() => import("@/pages/AdminCompetitions"));
const Blog = lazyPage(() => import("@/pages/Blog"));
const OneRCollection = lazyPage(() => import("@/pages/OneRCollection"));
const NewInPageClean = lazyPage(() => import("@/pages/NewInPageClean"));
const ModestClothesPage = lazyPage(() => import("@/pages/ModestClothesPage"));
const ModestClothesPageClean = lazyPage(() => import("@/pages/ModestClothesPageClean"));
const IndoorTrainingPage = lazyPage(() => import("@/pages/IndoorTrainingPage"));
const OutdoorTrainingPage = lazyPage(() => import("@/pages/OutdoorTrainingPage"));
const Cart = lazyPage(() => import("@/pages/Cart"));
const Wishlist = lazyPage(() => import("@/pages/Wishlist"));
const Checkout = lazyPage(() => import("@/pages/Checkout"));
const CheckoutComplete = lazyPage(() => import("@/pages/CheckoutComplete"));
const GiftVouchers = lazyPage(() => import("@/pages/GiftVouchers"));
const GiftVoucherThanks = lazyPage(() => import("@/pages/GiftVoucherThanks"));
const GiftVoucherBalance = lazyPage(() => import("@/pages/GiftVoucherBalance"));
const PaymentConfirmed = lazyPage(() => import("@/pages/PaymentConfirmed"));
const CustomerLogin = lazyPage(() => import("@/pages/CustomerLogin"));
const CustomerProfile = lazyPage(() => import("@/pages/CustomerProfile"));
const CustomerOrders = lazyPage(() => import("@/pages/CustomerOrders"));
const ForgotPassword = lazyPage(() => import("@/pages/ForgotPassword"));
const ResetPassword = lazyPage(() => import("@/pages/ResetPassword"));
const AdminInitialize = lazyPage(() => import("@/pages/AdminInitialize"));
const AdminLogin = lazyPage(() => import("@/pages/AdminLogin"));
const ResellerLogin = lazyPage(() => import("@/pages/ResellerLogin"));
const B2BLogin = lazyPage(() => import("@/pages/B2BLogin"));
const ResellerDashboard = lazyPage(() => import("@/pages/ResellerDashboard"));
const B2BDashboard = lazyPage(() => import("@/pages/B2BDashboard"));
const VendorDashboard = lazyPage(() => import("@/pages/VendorDashboard"));
const WholesalerDashboard = lazyPage(() => import("@/pages/WholesalerDashboard"));
const ResellerOrdering = lazyPage(() => import("@/pages/ResellerOrdering"));
const AdminDashboard = lazyPage(() => import("@/pages/AdminDashboard"));
const AdminB2BAccess = lazyPage(() => import("@/pages/AdminB2BAccess"));
const AdminReports = lazyPage(() => import("@/pages/AdminReports"));
const AdminDocuments = lazyPage(() => import("@/pages/AdminDocuments"));
const AdminDocViewer = lazyPage(() => import("@/pages/AdminDocViewer"));
const AdminInfluencerCreditsContent = lazyPage(() => import("@/pages/AdminInfluencerCredits"));
const AdminMarketing = lazyPage(() => import("@/pages/AdminMarketing"));
const AdminQanzakShare = lazyPage(() => import("@/pages/AdminQanzakShare"));
const AdminCustomer360 = lazyPage(() => import("@/pages/AdminCustomer360"));
const AdminCommissionAnalytics = lazyPage(() => import("@/pages/AdminCommissionAnalytics"));
const AdminPartnerManagement = lazyPage(() => import("@/pages/AdminPartnerManagement"));
const AdminResellerAds = lazyPage(() => import("@/pages/AdminResellerAds"));
const AdminSmartNotifications = lazyPage(() => import("@/pages/AdminSmartNotifications"));
const StorefrontPage = lazyPage(() => import("@/pages/StorefrontPage"));
const SearchResults = lazyPage(() => import("@/pages/SearchResults"));
const EOPSTerminal = lazyPage(() => import("@/pages/EOPSTerminal"));
const CustomerEPOS = lazyPage(() => import("@/pages/CustomerEPOS"));
const VendorEPOS = lazyPage(() => import("@/pages/VendorEPOS"));
const ResellerEPOS = lazyPage(() => import("@/pages/ResellerEPOS"));
const ResellerStorefrontEPOS = lazyPage(() => import("@/pages/ResellerStorefrontEPOS"));
const SizeGuide = lazyPage(() => import("@/pages/SizeGuide"));
const ShippingReturns = lazyPage(() => import("@/pages/ShippingReturns"));
const OrderTracking = lazyPage(() => import("@/pages/OrderTracking"));
const OrderFeedback = lazyPage(() => import("@/pages/OrderFeedback"));
const ReturnRequest = lazyPage(() => import("@/pages/ReturnRequest"));
const AdminReturns = lazyPage(() => import("@/pages/AdminReturns"));
const AdminReviews = lazyPage(() => import("@/pages/AdminReviews"));
const ContactSupport = lazyPage(() => import("@/pages/ContactSupport"));
const FAQ = lazyPage(() => import("@/pages/FAQ"));
const CookiePolicy = lazyPage(() => import("@/pages/CookiePolicy"));
const PrivacyPolicy = lazyPage(() => import("@/pages/PrivacyPolicy"));
const Unsubscribe = lazyPage(() => import("@/pages/Unsubscribe"));
const ReferralDashboard = lazyPage(() => import("@/pages/ReferralDashboard"));
const TicketPortal = lazyPage(() => import("@/pages/TicketPortal"));
const InfluencerLogin = lazyPage(() => import("@/pages/InfluencerLogin"));
const InfluencerAgreement = lazyPage(() => import("@/pages/InfluencerAgreement"));

const CookieConsent = lazy(() => import("@/components/CookieConsent").then(m => ({ default: m.CookieConsent })));
const ChatbotWidget = lazy(() => import("@/components/ChatbotWidget").then(m => ({ default: m.ChatbotWidget })));

// Deferred components wrapper - loads after initial render
function DeferredComponents() {
  const [mounted, setMounted] = useState(false);
  
  useEffect(() => {
    // Use requestIdleCallback if available, otherwise setTimeout
    if ('requestIdleCallback' in window) {
      const id = window.requestIdleCallback(() => setMounted(true), { timeout: 2000 });
      return () => window.cancelIdleCallback(id);
    } else {
      const timeout = setTimeout(() => setMounted(true), 1000);
      return () => clearTimeout(timeout);
    }
  }, []);
  
  if (!mounted) return null;
  
  return (
    <Suspense fallback={null}>
      <CookieConsent />
      <ChatbotWidget />
    </Suspense>
  );
}

function AdminInfluencerCreditsPage() {
  return (
    <div className="min-h-screen bg-background">
      <div className="border-b bg-card px-6 py-4 flex items-center gap-3">
        <a href="/admin" className="text-muted-foreground hover:text-foreground text-sm">
          ← Back to Admin
        </a>
      </div>
      <div className="max-w-7xl mx-auto px-4 py-8">
        <AdminInfluencerCreditsContent />
      </div>
    </div>
  );
}

function Router() {
  return (
    <>
      <ScrollToTop />
      <Switch>
      <Route path="/" component={Home}/>
      <Route path="/shop" component={ShopCleanMinimal}/>
      <Route path="/shop-clean" component={ShopCleanMinimal}/>
      <Route path="/product/:id" component={ProductDetailPageClean}/>
      <Route path="/training" component={TrainingPageClean}/>
      <Route path="/yoga" component={YogaPageClean}/>
      <Route path="/studio" component={StudioPageClean}/>
      <Route path="/about" component={AboutUs}/>
      <Route path="/about-us">{() => <Redirect to="/about" />}</Route>
      <Route path="/sustainability">{() => <Redirect to="/about" />}</Route>
      <Route path="/careers" component={Careers}/>
      <Route path="/press">{() => <Redirect to="/about" />}</Route>
      <Route path="/store-locator" component={StoreLocatorPage}/>
      <Route path="/athletes" component={AthleteProgram}/>
      <Route path="/athlete-program" component={AthleteProgram}/>
      <Route path="/athlete/dashboard" component={AthleteDashboard}/>
      <Route path="/athlete/onboarding" component={AthleteOnboarding}/>
      <Route path="/influencer-login" component={InfluencerLogin}/>
      <Route path="/influencer-agreement" component={InfluencerAgreement}/>
      <Route path="/community" component={Community}/>
      <Route path="/events" component={Events}/>
      <Route path="/blog" component={Blog}/>
      <Route path="/1r-collection" component={OneRCollection}/>
      <Route path="/new-in" component={NewInPageClean}/>
      <Route path="/modest-clothes" component={ModestClothesPageClean}/>
      <Route path="/indoor-training" component={IndoorTrainingPage}/>
      <Route path="/outdoor-training" component={OutdoorTrainingPage}/>
      <Route path="/cart" component={Cart}/>
      <Route path="/wishlist" component={Wishlist}/>
      <Route path="/checkout" component={Checkout}/>
      <Route path="/checkout/complete" component={CheckoutComplete}/>
      <Route path="/gift-vouchers/thanks/:id" component={GiftVoucherThanks}/>
      <Route path="/gift-vouchers/thanks" component={GiftVoucherThanks}/>
      <Route path="/gift-vouchers/balance" component={GiftVoucherBalance}/>
      <Route path="/gift-vouchers" component={GiftVouchers}/>
      <Route path="/payment-confirmed" component={PaymentConfirmed}/>
      <Route path="/collections/men" component={ShopCleanMinimal}/>
      <Route path="/collections/women" component={ShopCleanMinimal}/>
      <Route path="/collections/accessories" component={ShopCleanMinimal}/>
      <Route path="/search" component={SearchResults}/>
      <Route path="/size-guide" component={SizeGuide}/>
      <Route path="/shipping-returns" component={ShippingReturns}/>
      <Route path="/order-tracking" component={OrderTracking}/>
      <Route path="/feedback" component={OrderFeedback}/>
      <Route path="/returns" component={ReturnRequest}/>
      <Route path="/contact-support" component={ContactSupport}/>
      <Route path="/faq" component={FAQ}/>
      <Route path="/cookie-policy" component={CookiePolicy}/>
      <Route path="/privacy-policy" component={PrivacyPolicy}/>
      <Route path="/unsubscribe" component={Unsubscribe}/>
      <Route path="/profile" component={CustomerProfile}/>
      <Route path="/orders" component={CustomerOrders}/>
      <Route path="/account" component={CustomerLogin}/>
      <Route path="/login" component={CustomerLogin}/>
      <Route path="/register" component={CustomerLogin}/>
      <Route path="/forgot-password" component={ForgotPassword}/>
      <Route path="/reset-password" component={ResetPassword}/>
      <Route path="/referrals" component={ReferralDashboard}/>
      <Route path="/admin/initialize" component={AdminInitialize}/>
      <Route path="/admin-portal-secure" component={AdminLogin}/>
      <Route path="/reseller" component={ResellerLogin}/>
      <Route path="/reseller-login" component={B2BLogin}/>
      <Route path="/reseller/login" component={B2BLogin}/>
      <Route path="/vendor" component={ResellerLogin}/>
      <Route path="/vendor-login" component={B2BLogin}/>
      <Route path="/vendor/login" component={B2BLogin}/>
      <Route path="/b2b-login" component={B2BLogin}/>
      <Route path="/reseller-dashboard" component={ResellerDashboard}/>
      <Route path="/reseller/dashboard" component={ResellerDashboard}/>
      <Route path="/b2b-dashboard" component={B2BDashboard}/>
      <Route path="/vendor/dashboard" component={VendorDashboard}/>
      <Route path="/wholesaler/dashboard" component={WholesalerDashboard}/>
      <Route path="/wholesaler" component={WholesalerDashboard}/>
      <Route path="/reseller/b2b-dashboard" component={B2BDashboard}/>
      <Route path="/reseller/order" component={ResellerOrdering}/>
      <Route path="/reseller/epos" component={ResellerEPOS}/>
      <Route path="/vendor/epos" component={VendorEPOS}/>
      <Route path="/epos" component={EOPSTerminal}/>
      <Route path="/customer/epos" component={CustomerEPOS}/>
      <Route path="/store-checkout" component={CustomerEPOS}/>
      <Route path="/admin" component={AdminDashboard}/>
      <Route path="/admin/overview" component={AdminDashboard}/>
      <Route path="/admin/crm" component={AdminDashboard}/>
      <Route path="/admin/payouts" component={AdminDashboard}/>
      <Route path="/admin/orders" component={AdminDashboard}/>
      <Route path="/admin/resellers" component={AdminDashboard}/>
      <Route path="/admin/vendors" component={AdminDashboard}/>
      <Route path="/admin/b2b-partners" component={AdminDashboard}/>
      <Route path="/admin/products" component={AdminDashboard}/>
      <Route path="/admin/categories" component={AdminDashboard}/>
      <Route path="/admin/sections" component={AdminDashboard}/>
      <Route path="/admin/activity-types" component={AdminDashboard}/>
      <Route path="/admin/coupons" component={AdminDashboard}/>
      <Route path="/admin/inventory" component={AdminDashboard}/>
      <Route path="/admin/warehouses" component={AdminDashboard}/>
      <Route path="/admin/inventory-manager" component={AdminDashboard}/>
      <Route path="/admin/image-manager" component={AdminDashboard}/>
      <Route path="/admin/support" component={AdminDashboard}/>
      <Route path="/admin/chatbot" component={AdminDashboard}/>
      <Route path="/admin/popup-messages" component={AdminDashboard}/>
      <Route path="/admin/team" component={AdminDashboard}/>
      <Route path="/admin/athletes" component={AdminDashboard}/>
      <Route path="/admin/athlete-profiles" component={AdminDashboard}/>
      <Route path="/admin/athlete-content" component={AdminDashboard}/>
      <Route path="/admin/events" component={AdminDashboard}/>
      <Route path="/admin/settings" component={AdminDashboard}/>
      <Route path="/admin/b2b-access" component={AdminB2BAccess}/>
      <Route path="/admin/license-requests" component={AdminDashboard}/>
      <Route path="/admin/wholesale-orders" component={AdminDashboard}/>
      <Route path="/admin/reports" component={AdminReports}/>
      <Route path="/admin/documents" component={AdminDocuments}/>
      <Route path="/admin/docs/:slug" component={AdminDocViewer}/>
      <Route path="/guides/:slug" component={AdminDocViewer}/>
      <Route path="/admin/influencer-credits" component={AdminInfluencerCreditsPage}/>
      <Route path="/admin/marketing" component={AdminMarketing}/>
      <Route path="/admin/qanzak-share" component={AdminQanzakShare}/>
      <Route path="/admin/commission-analytics" component={AdminCommissionAnalytics}/>
      <Route path="/admin/partner-management" component={AdminPartnerManagement}/>
      <Route path="/admin/reseller-ads" component={AdminResellerAds}/>
      <Route path="/admin/smart-notifications" component={AdminSmartNotifications}/>
      <Route path="/admin/smart-inventory" component={AdminDashboard}/>
      <Route path="/admin/product-performance" component={AdminDashboard}/>
      <Route path="/admin/warehouse-intelligence" component={AdminDashboard}/>
      <Route path="/admin/store-locations" component={AdminDashboard}/>
      <Route path="/admin/returns" component={AdminDashboard}/>
      <Route path="/admin/reviews" component={AdminReviews}/>
      <Route path="/admin/competitions" component={AdminCompetitions}/>
      <Route path="/admin/customers/:id" component={AdminCustomer360}/>
      <Route path="/competitions" component={Competitions}/>
      <Route path="/competitions/host" component={CompetitionsHost}/>
      <Route path="/competitions/pricing" component={CompetitionPricing}/>
      <Route path="/competitions/:slug/leaderboard/display" component={CompetitionLeaderboard}/>
      <Route path="/competitions/:slug/leaderboard" component={CompetitionLeaderboard}/>
      <Route path="/competitions/:slug" component={CompetitionDetail}/>
      <Route path="/my-competitions" component={MyCompetitions}/>
      <Route path="/organiser" component={OrganiserDashboard}/>
      <Route path="/store/:slug" component={StorefrontPage}/>
      <Route path="/store/:slug/epos" component={ResellerStorefrontEPOS}/>
      <Route path="/support/ticket/:token" component={TicketPortal}/>
      <Route component={NotFound} />
    </Switch>
    </>
  );
}

// Component to conditionally render Footer
function ConditionalFooter() {
  const [location] = useLocation();
  
  // Hide footer on EPOS pages
  const isEposPage = location.includes('/epos') || 
                     location === '/store-checkout' ||
                     location.includes('/store/') && location.endsWith('/epos');
  
  if (isEposPage) {
    return null;
  }
  
  return <Footer />;
}

/** Meta Pixel page views (only when a Pixel ID is configured and the visitor accepted marketing cookies). */
function MetaPixelTracker() {
  const [location] = useLocation();
  useEffect(() => { initMetaPixel(); }, []);
  useEffect(() => { trackPageView(); }, [location]);
  return null;
}

function RefTracker() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ref = params.get("ref");
    // Skip if already tracked by /api/track/:slug redirect (it adds tracked=1)
    const alreadyTracked = params.get("tracked") === "1";
    if (ref && !alreadyTracked) {
      fetch("/api/track-ref", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug: ref }),
      }).catch(() => {});
    }
  }, []);
  return null;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WishlistProvider>
          <CartProvider>
            <RefTracker />
            <MetaPixelTracker />
            <div className="flex flex-col min-h-screen">
              <div className="flex-1">
                <Suspense fallback={<PageLoading />}>
                  <Router />
                </Suspense>
              </div>
              <ConditionalFooter />
            </div>
            <DeferredComponents />
            <MobileBottomNav />
            <Toaster />
            <WelcomePopup />
          </CartProvider>
        </WishlistProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
