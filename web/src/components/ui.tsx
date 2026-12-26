import type { ReactNode } from 'react';
import type { BallMessage } from '../lib/api';
import { ballSymbol, ballTone, ballWords, type Tone } from '../lib/format';

const TONES: Record<Tone, string> = {
  wicket: 'bg-cherry text-white', six: 'bg-six text-white', four: 'bg-four text-white',
  extra: 'bg-[#f6e3ab] text-[#4b3700]', runs: 'bg-[#d5e2da] text-ink', dot: 'bg-white text-muted ring-1 ring-inset ring-line',
};

/** One ball in scorer's shorthand. The words behind it are there for screen readers. */
export function BallChip({ ball, large }: { ball: BallMessage; large?: boolean }) {
  const symbol = ballSymbol(ball);
  return (
    <span className={`inline-grid shrink-0 place-items-center rounded-full font-bold nums ${TONES[ballTone(ball)]} ${large ? 'size-10' : 'size-8'} ${symbol.length > 2 ? 'text-xs' : 'text-sm'}`}>
      <span aria-hidden="true">{symbol}</span>
      <span className="sr-only">{ballWords(ball)}</span>
    </span>
  );
}

export function Notice({ tone = 'info', children, action }: { tone?: 'info' | 'error' | 'good'; children: ReactNode; action?: ReactNode }) {
  const style = { info: 'bg-[#fff3cf] text-[#4b3700]', error: 'bg-[#fbe4e6] text-[#7c1220]', good: 'bg-[#d8ecdf] text-[#123f2c]' }[tone];
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`flex flex-wrap items-center justify-between gap-3 rounded-md px-4 py-3 text-[0.95rem] ${style}`}>
      <span>{children}</span>{action}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="px-4 py-10 text-center">
      <p className="font-semibold">{title}</p>
      <p className="mx-auto mt-1 max-w-[34ch] text-muted">{children}</p>
    </div>
  );
}

export function Loading({ rows = 4, label }: { rows?: number; label: string }) {
  return (
    <div role="status" className="space-y-3 p-4">
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex gap-3" aria-hidden="true"><div className="skeleton size-9 !rounded-full" /><div className="flex-1 space-y-2 pt-1"><div className="skeleton h-3.5" style={{ width: `${85 - i * 9}%` }} /><div className="skeleton h-3 w-1/3" /></div></div>
      ))}
    </div>
  );
}

/** Tabs that follow the WAI-ARIA pattern: arrow keys move, Tab leaves. */
export function Tabs<T extends string>({ label, tabs, value, onChange, prefix, className = '', renderTab }: {
  label: string; tabs: readonly T[]; value: T; onChange: (t: T) => void; prefix: string; className?: string; renderTab: (t: T, selected: boolean) => ReactNode;
}) {
  return (
    <div role="tablist" aria-label={label} className={className} onKeyDown={(e) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      const next = e.key === 'Home' ? tabs[0] : e.key === 'End' ? tabs.at(-1)! : step ? tabs[(tabs.indexOf(value) + step + tabs.length) % tabs.length] : null;
      if (!next) return;
      e.preventDefault();
      onChange(next);
      document.getElementById(`${prefix}-tab-${next}`)?.focus();
    }}>
      {tabs.map((t) => (
        <button key={t} type="button" role="tab" id={`${prefix}-tab-${t}`} aria-selected={t === value} aria-controls={`panel-${t}`} tabIndex={t === value ? 0 : -1} onClick={() => onChange(t)} className="flex-1">
          {renderTab(t, t === value)}
        </button>
      ))}
    </div>
  );
}
