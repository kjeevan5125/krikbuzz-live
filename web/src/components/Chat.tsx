import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { api, messageOf, type ChatMessage } from '../lib/api';
import { clock } from '../lib/format';
import { useSession } from '../lib/session';
import { Empty, Loading, Notice } from './ui';

export function Chat({ matchId, messages, error: loadError, onSent }: { matchId: string; messages: ChatMessage[] | null; error: string | null; onSent: (m: ChatMessage) => void }) {
  const { user } = useSession();
  const location = useLocation();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const input = useRef<HTMLInputElement>(null);
  // Follow new messages only if the fan is already at the bottom.
  useLayoutEffect(() => { if (list.current && atBottom.current) list.current.scrollTop = list.current.scrollHeight; }, [messages]);
  useEffect(() => { if (!error) return; const t = setTimeout(() => setError(null), 8000); return () => clearTimeout(t); }, [error]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true); setError(null); atBottom.current = true;
    try {
      const { message } = await api<{ message: ChatMessage }>(`/matches/${matchId}/chat`, { body: { text } });
      onSent(message);
      setText('');
    } catch (err) { setError(messageOf(err)); } finally { setBusy(false); input.current?.focus(); }
  };
  const remove = (id: number) => api(`/matches/${matchId}/chat/${id}`, { method: 'DELETE' }).catch((e) => setError(messageOf(e)));

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={list} tabIndex={0} role="log" aria-label="Chat messages" aria-live="polite" className="min-h-0 flex-1 overflow-y-auto overscroll-contain" onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60; }}>
        {!messages && !loadError && <Loading rows={5} label="Loading chat" />}
        {loadError && <div className="p-4"><Notice tone="error">{loadError}</Notice></div>}
        {messages?.length === 0 && <Empty title="The stands are quiet">Say something about the match to get the chat going.</Empty>}
        <ol className="space-y-3 p-4">
          {messages?.map((m) => {
            const own = m.user.id === user?.id;
            return (
              <li key={m.id} className={`flex flex-col ${own ? 'items-end' : 'items-start'}`}>
                <p className="mb-0.5 text-sm text-muted"><strong className="font-semibold text-ink">{own ? 'You' : m.user.name}</strong>{m.user.role === 'admin' && ' (admin)'} <time dateTime={m.createdAt}>{clock(m.createdAt)}</time>
                  {user?.role === 'admin' && <button className="ml-1 min-h-6 px-1 text-cherry underline" onClick={() => remove(m.id)}>Delete<span className="sr-only"> message from {m.user.name}</span></button>}</p>
                <p className={`max-w-[85%] rounded-lg px-3 py-2 break-words ${own ? 'bg-board text-white' : 'bg-field'}`}>{m.text}</p>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="border-t border-line bg-white p-3">
        {error && <div className="mb-2"><Notice tone="error">{error}</Notice></div>}
        {user ? (
          <form onSubmit={send} className="flex gap-2">
            <label htmlFor="chat-text" className="sr-only">Message</label>
            <input id="chat-text" ref={input} className="field" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} autoComplete="off" enterKeyHint="send" placeholder="Say something about the match" />
            <button className="btn-primary" disabled={busy || !text.trim()}>{busy ? 'Sending…' : 'Send'}</button>
          </form>
        ) : <Link to="/login" state={{ from: location.pathname }} className="btn-primary w-full">Log in to chat</Link>}
      </div>
    </div>
  );
}
