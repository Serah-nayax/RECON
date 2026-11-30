import { Switch, Route, Redirect, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/not-found";
import Home from "@/pages/home";
import Dashboard from "@/pages/dashboard";
import { IcpSettings } from "@/pages/icp";
import { Qualify } from "@/pages/qualify";
import Settings from "@/pages/settings";
import { MapsSearch } from "@/pages/maps";
import { Layout } from "@/components/layout";
import { isRestarting } from "@/lib/serverFetch";

// While RECON restarts (deploy, cluster node change), pages keep retrying for ~2 min instead of failing at once.
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => (isRestarting(err) ? count < 24 : count < 3),
      retryDelay: (count, err) => (isRestarting(err) ? 5000 : Math.min(1000 * 2 ** count, 30_000)),
    },
  },
});

function Router() {
  return (
    <Layout>
      <Switch>
        <Route path="/" component={Home} />
        <Route path="/dashboard" component={Dashboard} />
        <Route path="/icp" component={IcpSettings} />
        <Route path="/qualify" component={Qualify} />
        <Route path="/maps" component={MapsSearch} />
        {/* History now sits under the Lead Qualifier; old links still work. */}
        <Route path="/history"><Redirect to="/qualify" replace /></Route>
        <Route path="/settings" component={Settings} />
        <Route component={NotFound} />
      </Switch>
    </Layout>
  );
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
          <Router />
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
