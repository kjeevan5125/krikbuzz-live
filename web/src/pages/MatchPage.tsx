import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Ask } from '../components/Ask';
import { Board, BoardSkeleton } from '../components/Board';
import { Chat } from '../components/Chat';
import { Feed } from '../components/Feed';
import { Predict } from '../components/Predict';
import { Scorecard } from '../components/Scorecard';
import { Notice, Tabs } from '../components/ui';
import { WicketAlerts } from '../components/WicketAlerts';
import { api, messageOf, type ChatMessage } from '../lib/api';
import { clock, plural } from '../lib/format';
import { useMatch, type MatchEvent } from '../lib/useMatch';

const LEFT = ['feed', 'card'] as const;
const RIGHT = ['predict', 'chat', 'ask'] as const;
const ALL = [...LEFT, ...RIGHT] as const;
type Tab = (typeof ALL)[number];
const NAMES: Record<Tab, string> = { feed: 'Live', card: 'Scorecard', predict: 'Predict', chat: 'Chat', ask: 'Ask' };
const isLeft = (t: Tab): t is (typeof LEFT)[number] => (LEFT as readonly Tab[]).includes(t);

function useWide() {
  const query = '(min-width: 62rem)';
  const [wide, setWide] = useState(() => matchMedia(query).matches);
  useEffect(() => { const m = matchMedia(query); const f = () => setWide(m.matches); m.addEventListener('change', f); return () => m.removeEventListener('change', f); }, []);
  return wide;
}

export function MatchPage() {
  const { id = 'demo' } = useParams();
  return <LiveMatch key={id} id={id} />;
}

function LiveMatch({ id }: { id: string }) {
  const wide = useWide();
  const [tab, setTab] = useState<Tab>('feed');
  const [left, setLeft] = useState<(typeof LEFT)[number]>('feed');
  const [right, setRight] = useState<(typeof RIGHT)[number]>('predict');
  const [overVersion, setOverVersion] = useState(0);
  const [summaryVersion, setSummaryVersion] = useState(0);
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);
  const chatOpen = useRef(false);
  chatOpen.current = wide ? right === 'chat' : tab === 'chat';

  const addMessage = useCallback((m: ChatMessage) => setMessages((all) => (all?.some((x) => x.id === m.id) ? all : [...(all ?? []), m].slice(-200))), []);
  const onEvent = useCallback((e: MatchEvent) => {
    if (e.type === 'chat') { addMessage(e.message); if (!chatOpen.current) setUnread((n) => n + 1); }
    else if (e.type === 'chat_deleted') setMessages((all) => all?.filter((m) => m.id !== e.id) ?? null);
    else if (e.type === 'over_end') setOverVersion((n) => n + 1);
    else if (e.type === 'summary') setSummaryVersion((n) => n + 1);
  }, [addMessage]);
  const { state, balls, viewers, connection, caughtUp, savedAt, error, retry, loadEarlier } = useMatch(id, onEvent);

  // Balls replay by seq. Chat and leaderboards simply reload after a reconnect.
  const polling = connection === 'polling';
  const online = connection === 'live' || polling;
  useEffect(() => {
    if (!online) return;
    setOverVersion((n) => n + 1);
    api<{ messages: ChatMessage[] }>(`/matches/${id}/chat`).then((r) => { setMessages(r.messages); setChatError(null); }).catch((e) => setChatError(messageOf(e)));
  }, [id, online]);

  // Without a socket nothing is pushed, so chat and finished overs are fetched as well.
  useEffect(() => {
    if (!polling) return;
    const t = setInterval(() => {
      if (!document.hidden) api<{ messages: ChatMessage[] }>(`/matches/${id}/chat`).then((r) => setMessages(r.messages)).catch(() => {});
    }, 4000);
    return () => clearInterval(t);
  }, [id, polling]);
  useEffect(() => { if (polling) { setOverVersion((n) => n + 1); setSummaryVersion((n) => n + 1); } }, [polling, state?.over, state?.innings]);

  const select = (t: Tab) => {
    setTab(t);
    if (isLeft(t)) setLeft(t); else setRight(t);
    if (t === 'chat') setUnread(0);
  };

  // On a phone, chat and questions take the whole screen and the board shrinks to one line.
  const fills = tab === 'chat' || tab === 'ask';
  const board = useRef<HTMLDivElement>(null);
  const [boardGone, setBoardGone] = useState(false);
  useEffect(() => {
    if (!board.current) return;
    const o = new IntersectionObserver(([e]) => setBoardGone(!e.isIntersecting), { rootMargin: '-60px 0px 0px' });
    o.observe(board.current);
    return () => o.disconnect();
  }, [!!state, fills, wide]);

  const lastBall = balls.at(-1);
  const thisOver = state ? balls.filter((b) => b.round === state.round && b.innings === state.innings && b.over === state.over) : [];
  useEffect(() => {
    if (state) document.title = `${state.score.team} ${state.score.runs}/${state.score.wickets} (${state.score.overs}) | Krikbuzz Live`;
    return () => { document.title = 'Krikbuzz Live'; };
  }, [state?.seq]);

  if (error)
    return (
      <div className="mx-auto max-w-xl px-4 py-16 text-center">
        <h1 className="font-board text-4xl font-extrabold">This match can't be shown</h1>
        <p className="mt-2 text-muted">{error}</p>
        <div className="mt-6 flex justify-center gap-3"><button className="btn-primary" onClick={retry}>Try again</button><Link className="btn-quiet" to="/">See all matches</Link></div>
      </div>
    );

  const panels: Record<Tab, () => React.ReactNode> = {
    feed: () => <Feed balls={balls} loadEarlier={loadEarlier} loading={!state || (balls.length === 0 && state.seq > 0 && connection !== 'offline')} />,
    card: () => state && <Scorecard match={state} version={summaryVersion} />,
    predict: () => state && <Predict match={state} overVersion={overVersion} />,
    chat: () => <Chat matchId={id} messages={messages} error={chatError} onSent={addMessage} />,
    ask: () => <Ask matchId={id} />,
  };
  const label = (t: Tab) => <>{t === 'feed' && wide ? 'Commentary' : NAMES[t]}{t === 'chat' && unread > 0 && <span className="nums ml-1.5 inline-grid min-w-5 place-items-center rounded-full bg-cherry px-1 text-xs font-bold text-white">{Math.min(unread, 99)}<span className="sr-only"> unread</span></span>}</>;
  const deskTab = (t: Tab, on: boolean) => <span className={`flex min-h-12 items-center justify-center border-b-[3px] px-3 font-semibold ${on ? 'border-cherry' : 'border-transparent text-muted hover:text-ink'}`}>{label(t)}</span>;
  const panel = (t: Tab, className = '', prefix = 'side') => <div role="tabpanel" id={`panel-${t}`} aria-labelledby={`${prefix}-tab-${t}`} className={className}>{panels[t]()}</div>;

  return (
    <div className="mx-auto max-w-[80rem] pb-[calc(3.6rem+env(safe-area-inset-bottom))] lg:grid lg:grid-cols-[minmax(0,1fr)_26rem] lg:items-start lg:gap-6 lg:px-6 lg:py-6">
      {/* Only the moments worth interrupting for are read out. */}
      <p className="sr-only" aria-live="assertive">{lastBall?.isWicket ? `${lastBall.commentary} ${lastBall.score.runs} for ${lastBall.score.wickets}.` : ''}</p>

      {boardGone && state && !fills && (
        <div className="nums fixed inset-x-0 top-0 z-20 flex h-12 items-center justify-between bg-board px-4 text-white shadow-md lg:hidden" aria-hidden="true">
          <span className="font-board text-2xl font-extrabold">{state.score.team} {state.score.runs}/{state.score.wickets} <span className="text-lg font-bold text-chalk">({state.score.overs})</span></span>
          <span className="text-sm text-chalk">{state.chase ? `${state.chase.runsNeeded} from ${state.chase.ballsLeft}` : `Run rate ${state.score.runRate.toFixed(2)}`}</span>
        </div>
      )}

      <div className="min-w-0">
        {!(fills && !wide) && <div ref={board} className="overflow-hidden lg:rounded-lg">{state ? <Board match={state} thisOver={thisOver} lastBall={lastBall} /> : <BoardSkeleton />}</div>}
        {fills && !wide && state && <p className="nums bg-board px-4 py-2 font-board text-2xl font-extrabold text-white">{state.score.team} {state.score.runs}/{state.score.wickets} <span className="text-lg font-bold text-chalk">({state.score.overs}){state.chase && `, ${state.chase.runsNeeded} from ${state.chase.ballsLeft}`}</span></p>}

        <div className={`flex flex-wrap items-center justify-between gap-x-4 px-4 lg:px-0 ${fills && !wide ? 'hidden' : ''}`}>
          <p className="flex min-h-11 items-center gap-2 text-[0.95rem]" role="status">
            {online && state?.status === 'live' && <><span className="live-dot size-2.5 rounded-full bg-cherry" /><strong>Live</strong><span className="nums text-muted">{viewers > 1 ? `${viewers} fans watching` : 'You are watching'}</span></>}
            {online && state?.status === 'paused' && <span className="text-muted">Play is paused</span>}
            {connection === 'connecting' && <span className="text-muted">Connecting…</span>}
            {connection === 'reconnecting' && <span className="text-[#7c4a00]">Connection lost. Reconnecting…</span>}
            {connection === 'offline' && <span className="text-[#7c4a00]">You're offline{savedAt ? `. Scorecard saved at ${clock(savedAt)}` : ''}</span>}
          </p>
          {state && online && <WicketAlerts matchId={id} round={state.round} />}
        </div>
        {caughtUp > 0 && !fills && <div className="px-4 pb-3 lg:px-0"><Notice tone="good">You're back. {plural(caughtUp, 'missed ball')} added below.</Notice></div>}

        {wide ? (
          <div className="overflow-hidden rounded-lg bg-white">
            <Tabs label="Match details" prefix="main" tabs={LEFT} value={left} onChange={select} className="flex border-b border-line" renderTab={deskTab} />
            {panel(left, '', 'main')}
          </div>
        ) : panel(tab, fills ? 'h-[calc(100dvh-3.5rem-2.8rem-3.6rem-env(safe-area-inset-bottom))] bg-white' : 'bg-white', 'bar')}
      </div>

      {wide ? (
        <aside aria-label="Join in" className="sticky top-6 flex h-[calc(100dvh-3rem)] max-h-[54rem] flex-col overflow-hidden rounded-lg bg-white">
          <Tabs label="Join in" prefix="side" tabs={RIGHT} value={right} onChange={select} className="flex shrink-0 border-b border-line" renderTab={deskTab} />
          {panel(right, `min-h-0 flex-1 ${right === 'predict' ? 'overflow-y-auto' : ''}`)}
        </aside>
      ) : (
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-white pb-[env(safe-area-inset-bottom)]">
          <Tabs label="Match sections" prefix="bar" tabs={ALL} value={tab} onChange={(t) => { select(t); scrollTo({ top: 0 }); }} className="flex"
            renderTab={(t, on) => <span className={`flex h-14 items-center justify-center border-t-[3px] text-[0.95rem] font-semibold ${on ? 'border-cherry' : 'border-transparent text-muted'}`}>{label(t)}</span>} />
        </div>
      )}
    </div>
  );
}
