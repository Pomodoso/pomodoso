import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../lib/api.ts';
import { useAuth } from '../lib/AuthContext.tsx';
import { MCP_FREE_LIMIT, MCP_LAUNCHED } from '../lib/mcp-launch.ts';
import { Seo } from '../seo.tsx';

export default function Pricing() {
  const { session, entitlements, loading } = useAuth();
  const navigate = useNavigate();
  const [checkoutLoading, setCheckoutLoading] = useState(false);
  const [error, setError] = useState('');
  const plan = entitlements.plan;

  const handleCheckout = async (price: 'annual' | 'monthly' | 'lifetime') => {
    if (!session) {
      // Back here after signing in, straight into this plan's checkout (Billing starts it).
      void navigate(`/login?next=${encodeURIComponent(`/settings/billing?checkout=${price}`)}`);
      return;
    }
    setError('');
    setCheckoutLoading(true);
    try {
      const { url } = await api.post<{ url: string }>('/billing/checkout', {
        price,
        success_url: `${window.location.origin}/dashboard?upgraded=1`,
        cancel_url: `${window.location.origin}/pricing`,
      });
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setCheckoutLoading(false);
    }
  };

  const handlePortal = async () => {
    setCheckoutLoading(true);
    try {
      const { url } = await api.post<{ url: string }>('/billing/portal', {
        return_url: `${window.location.origin}/pricing`,
      });
      window.location.href = url;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong');
    } finally {
      setCheckoutLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100">
      <Seo
        title="Pomodoso pricing — free extension, Pro from $49/year"
        description="The Pomodoso extension is free forever. Pro adds multi-device sync, the web dashboard, unlimited workspaces and full history: $49/year, $7/month, or $99 once (Founder Lifetime)."
        path="/pricing"
      />
      <header className="border-b border-neutral-800 px-6 py-4 flex items-center justify-between">
        <Link to="/" className="text-sm font-bold tracking-tight">Pomodoso</Link>
        <div className="flex items-center gap-4">
          {!loading && (
            session ? (
              <Link to="/dashboard" className="text-sm text-neutral-400 hover:text-neutral-200">Dashboard →</Link>
            ) : (
              <Link to="/login" className="text-sm text-neutral-400 hover:text-neutral-200">Sign in</Link>
            )
          )}
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-6 py-16">
        <div className="text-center mb-12">
          <p className="text-xs font-bold tracking-widest text-orange-400 uppercase mb-3">Pricing</p>
          <h1 className="text-4xl font-extrabold tracking-tight mb-3">Simple, honest pricing</h1>
          <p className="text-sm text-neutral-400">The extension is free forever. Pay only for cloud features.</p>
        </div>

        {error && <p className="text-sm text-red-400 text-center mb-6">{error}</p>}

        {plan === 'founder_lifetime' ? (
          <div className="rounded-xl border border-amber-400/20 bg-amber-400/[0.03] p-8 text-center mb-8">
            <p className="text-sm text-neutral-300 mb-1">
              You have <span className="text-amber-400 font-semibold">Founder Lifetime</span> access — all features, forever.
            </p>
            <p className="text-xs text-neutral-500 mt-1">Thank you for being an early supporter.</p>
          </div>
        ) : plan === 'pro' ? (
          <div className="rounded-xl border border-neutral-700 bg-neutral-900 p-8 text-center mb-8">
            <p className="text-sm text-neutral-300 mb-4">You're on <span className="font-semibold text-white">Pro</span> — all features unlocked.</p>
            <button
              onClick={() => void handlePortal()}
              disabled={checkoutLoading}
              className="px-5 py-2.5 rounded-lg bg-white text-neutral-900 text-sm font-semibold hover:bg-neutral-100 transition-colors disabled:opacity-60"
            >
              {checkoutLoading ? 'Loading…' : 'Manage subscription'}
            </button>
          </div>
        ) : (
          <div className="grid sm:grid-cols-3 gap-4 mb-8">
            <PriceCard
              title="Pro — Annual"
              price="$49"
              period="/ year"
              sub="~$4/mo · save 43%"
              badge="Best value"
              features={[
                'Everything in Free',
                'Multi-device sync',
                'Web dashboard',
                'Unlimited workspaces',
                'Private apps',
                'Full history',
                'No upgrade prompts',
              ]}
              cta={session ? 'Get started' : 'Sign up & get Pro'}
              onSelect={() => void handleCheckout('annual')}
              disabled={checkoutLoading}
            />
            <PriceCard
              title="Pro — Monthly"
              price="$7"
              period="/ month"
              features={[
                'Everything in Free',
                'Multi-device sync',
                'Web dashboard',
                'Unlimited workspaces',
                'Private apps',
                'Full history',
                'No upgrade prompts',
              ]}
              cta={session ? 'Get started' : 'Sign up & get Pro'}
              onSelect={() => void handleCheckout('monthly')}
              disabled={checkoutLoading}
            />
            <PriceCard
              title="Founder Lifetime"
              price="$99"
              period="once"
              sub="First 200 users only"
              features={[
                'Everything in Pro',
                'Lifetime access',
                'All future features',
                'Priority support',
                'Early AI access',
                'No recurring fees',
              ]}
              cta={session ? 'Get Lifetime' : 'Sign up & get Lifetime'}
              onSelect={() => void handleCheckout('lifetime')}
              disabled={checkoutLoading}
              variant="lifetime"
            />
          </div>
        )}

        {MCP_LAUNCHED && (
          <section aria-labelledby="mcp-pricing-title" className="mb-8 rounded-xl border border-neutral-700 bg-neutral-900 p-6">
            <h2 id="mcp-pricing-title" className="flex items-center gap-2 font-bold text-white">
              Pomodoso MCP on every plan
              <span className="rounded-full bg-orange-500 px-2 py-0.5 text-[10px] font-extrabold tracking-wider text-neutral-950">NEW</span>
            </h2>
            <dl className="mt-3 grid gap-3 text-sm text-neutral-300 sm:grid-cols-2">
              <div><dt className="font-semibold text-white">Free</dt><dd>{MCP_FREE_LIMIT} changes a day (reading is unlimited), shared across the account and renewed at your midnight. Cloud sync for the agent and one device, with your consent.</dd></div>
              <div><dt className="font-semibold text-white">Pro and Founder Lifetime</dt><dd>Unlimited MCP uses and multi-device sync.</dd></div>
            </dl>
            <p className="mt-3 text-sm text-neutral-400">Changes, reports and App computed values count towards the daily limit. Ordinary reads and work heartbeats don’t. <Link to="/mcp" className="text-orange-400 hover:underline">See how to connect</Link>.</p>
            <p className="mt-2 text-sm text-neutral-400">On Free, the server copy is kept while an agent is connected. After you disconnect your last agent, your device has 30 days to download the final copy. Once it confirms, the server copy becomes eligible for deletion 7 days later. We keep it if your device never confirms, or if it can’t be safely separated from data you didn’t sync through an agent. Data synced with Pro or Founder Lifetime is kept for as long as you have an account.</p>
          </section>
        )}
        <p className="text-xs text-neutral-500 text-center">
          <Link to="/refund" className="text-neutral-400 hover:underline">Refund policy</Link>
        </p>
      </main>
    </div>
  );
}

function PriceCard({ title, price, period, sub, badge, features, cta, onSelect, disabled, variant }: {
  title: string;
  price: string;
  period: string;
  sub?: string;
  badge?: string;
  features: string[];
  cta: string;
  onSelect: () => void;
  disabled: boolean;
  variant?: 'lifetime';
}) {
  const isLifetime = variant === 'lifetime';

  return (
    <div className={`rounded-xl border p-6 flex flex-col ${isLifetime ? 'border-amber-400/20 bg-amber-400/[0.03]' : 'border-neutral-700 bg-neutral-900'}`}>
      <div className="flex items-start justify-between mb-3">
        <span className={`text-xs font-medium ${isLifetime ? 'text-amber-400/70' : 'text-neutral-400'}`}>{title}</span>
        {badge && (
          <span className="text-xs bg-green-900/50 text-green-400 border border-green-800/50 px-2 py-0.5 rounded-full">
            {badge}
          </span>
        )}
      </div>
      <div className="mb-1">
        <span className="text-2xl font-bold">{price}</span>
        <span className="text-sm font-normal text-neutral-400 ml-1">{period}</span>
      </div>
      {sub && <div className="text-xs text-neutral-500 mb-4">{sub}</div>}
      <ul className="space-y-1.5 mb-5 flex-1 mt-3">
        {features.map(f => (
          <li key={f} className="text-sm text-neutral-300 flex items-center gap-2">
            <span className={isLifetime ? 'text-amber-400' : 'text-green-400'}>✓</span> {f}
          </li>
        ))}
      </ul>
      <button
        onClick={onSelect}
        disabled={disabled}
        className={`w-full py-2.5 rounded-lg text-sm font-semibold transition-colors disabled:opacity-60 ${
          isLifetime
            ? 'bg-amber-400 text-neutral-900 hover:bg-amber-300'
            : 'bg-white text-neutral-900 hover:bg-neutral-100'
        }`}
      >
        {disabled ? 'Loading…' : cta}
      </button>
    </div>
  );
}
