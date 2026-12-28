import type { ReactNode } from 'react';
import { Globe, Zap, BadgeCheck } from 'lucide-react';

export interface TrustRailItem {
  icon: ReactNode;
  label: string;
}

// Keep this list to claims we can back up without a certificate/award number
// on file. Regulatory/award badges ("DFARS / FAR Compliant", "NSF SBIR
// Awardee") were dropped repo-wide — no substantiating record exists, and
// they were rendering unchanged (and off-topic, e.g. DFARS on a cannabis
// site) on every brand. Re-add only with a real cert/award reference.
const DEFAULT_ITEMS: TrustRailItem[] = [
  { icon: <Globe className="h-4 w-4" />, label: 'Sole Proprietor · DBA AuthiChain' },
  { icon: <Zap className="h-4 w-4" />, label: 'UEI R34XKWRJY9A5 · CAGE 1PUJ6' },
  { icon: <BadgeCheck className="h-4 w-4" />, label: 'Protocol: Apache-2.0' },
];

/**
 * Social-proof / trust rail. A compact stats + credential strip designed to
 * sit directly below a hero section on any brand landing page. Server-safe
 * (no client state). Accent color is passed per-brand so it matches the host.
 */
export function TrustRail({
  accent = '#f59e0b',
  items = DEFAULT_ITEMS,
}: {
  accent?: string;
  items?: TrustRailItem[];
}) {
  return (
    <section
      aria-label="Trust indicators"
      className="border-y border-slate-200 bg-slate-50"
    >
      <div className="mx-auto max-w-6xl px-6 py-5">
        <p className="mb-4 text-center text-[11px] font-semibold uppercase tracking-[0.16em] text-slate-500">
          Infrastructure for regulated supply chains
        </p>
        <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-3">
          {items.map((it, i) => (
            <div key={it.label} className="flex items-center gap-3">
              <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-slate-700">
                <span style={{ color: accent }}>{it.icon}</span>
                {it.label}
              </div>
              {i < items.length - 1 && (
                <span className="hidden h-1 w-1 rounded-full bg-slate-300 sm:inline-block" />
              )}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
