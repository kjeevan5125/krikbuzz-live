import { useEffect, useState } from 'react';
import { api, messageOf } from '../lib/api';
import { store } from '../lib/store';

const supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const toBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export function WicketAlerts({ matchId, round }: { matchId: string; round: number }) {
  const [onFor, setOnFor] = useState<number | null>(() => store.get<number>(`alerts:${matchId}`));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const on = onFor === round;
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 7000); return () => clearTimeout(t); }, [note]);
  if (!supported) return null;

  const toggle = async () => {
    setBusy(true); setNote(null);
    try {
      const registration = await navigator.serviceWorker.ready;
      const existing = await registration.pushManager.getSubscription();
      if (on) {
        if (existing) { await api(`/matches/${matchId}/push`, { method: 'DELETE', body: { endpoint: existing.endpoint } }); await existing.unsubscribe(); }
        store.set(`alerts:${matchId}`, null); setOnFor(null);
        setNote('Wicket alerts are off.');
      } else {
        if ((await Notification.requestPermission()) !== 'granted') { setNote('Notifications are blocked for this site. Allow them in your browser settings.'); return; }
        const { publicKey } = await api<{ publicKey: string }>('/push/key');
        const sub = existing ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toBytes(publicKey) }));
        const { round: saved } = await api<{ round: number }>(`/matches/${matchId}/push`, { body: sub.toJSON() });
        store.set(`alerts:${matchId}`, saved); setOnFor(saved);
        setNote('You will be alerted to every wicket until this game ends.');
      }
    } catch (e) { setNote(`Alerts could not be changed. ${messageOf(e)}`); } finally { setBusy(false); }
  };
  return (
    <div className="flex flex-wrap items-center gap-x-3">
      <button aria-pressed={on} disabled={busy} onClick={toggle} className="min-h-10 rounded font-semibold underline decoration-2 underline-offset-4">{busy ? 'One moment…' : on ? 'Turn off wicket alerts' : 'Turn on wicket alerts'}</button>
      <span role="status" className="text-sm text-muted">{note}</span>
    </div>
  );
}
