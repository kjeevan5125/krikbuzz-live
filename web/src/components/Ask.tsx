import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, messageOf } from '../lib/api';

interface Exchange { id: number; question: string; answer?: string; facts?: string[]; error?: string }
const SUGGESTIONS = ['Who is the top scorer?', 'Who is likely to win?', 'What happened in the previous over?', 'What is the run rate?', 'Who has the most wickets?'];

type Recogniser = { lang: string; interimResults: boolean; onresult: (e: any) => void; onerror: (e: { error: string }) => void; onend: () => void; start(): void; stop(): void };
const SpeechRecognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition as (new () => Recogniser) | undefined;

export function Ask({ matchId }: { matchId: string }) {
  const [log, setLog] = useState<Exchange[]>([]);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceNote, setVoiceNote] = useState<string | null>(null);
  const [heard, setHeard] = useState('');
  const recogniser = useRef<Recogniser | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [log]);
  useEffect(() => () => { recogniser.current?.stop(); window.speechSynthesis?.cancel(); }, []);

  const ask = async (question: string, aloud = false) => {
    if (!question.trim() || busy) return;
    const id = Date.now();
    setBusy(true); setText('');
    setLog((l) => [...l, { id, question }]);
    let done: Partial<Exchange>;
    try {
      const r = await api<{ answer: string; facts: string[] }>(`/matches/${matchId}/ask`, { body: { question } });
      done = r;
      if (aloud && window.speechSynthesis) {
        const speech = new SpeechSynthesisUtterance(r.answer.replace(/(\d+)\/(\d+)/g, '$1 for $2'));
        speech.lang = 'en-IN';
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(speech);
      }
    } catch (e) { done = { error: messageOf(e) }; }
    setLog((l) => l.map((x) => (x.id === id ? { ...x, ...done } : x)));
    setBusy(false);
  };

  const listen = () => {
    if (listening) return recogniser.current?.stop();
    const r: Recogniser = new SpeechRecognition!();
    recogniser.current = r;
    r.lang = 'en-IN';
    r.interimResults = true;
    setVoiceNote(null); setHeard('');
    let final = '';
    r.onresult = (e) => { const all = [...e.results]; const said = all.map((x: any) => x[0].transcript).join(' '); setHeard(said); if (all.at(-1).isFinal) final = said; };
    r.onerror = (e) => setVoiceNote(e.error === 'not-allowed' ? 'Microphone access is blocked. Allow it in your browser settings, or type your question.' : e.error === 'no-speech' ? "Nothing was heard. Tap Speak and try again." : 'Voice input is not working right now. Type your question instead.');
    r.onend = () => { setListening(false); setHeard(''); if (final) void ask(final, true); };
    window.speechSynthesis?.cancel();
    r.start();
    setListening(true);
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={list} tabIndex={0} role="log" aria-label="Questions and answers" aria-live="polite" className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
        {log.length === 0 && (
          <div>
            <h2 className="font-board text-3xl leading-tight font-extrabold">Ask about this match</h2>
            <p className="mt-1 max-w-[46ch] text-muted">Answers come only from this match's stored scorecard. If it isn't in there, you'll be told so.</p>
          </div>
        )}
        <ol className="space-y-5">
          {log.map((x) => (
            <li key={x.id}>
              <p className="ml-auto w-fit max-w-[85%] rounded-lg bg-board px-3 py-2 text-white">{x.question}</p>
              {x.answer ? (
                <div className="mt-2 max-w-[92%]">
                  <p className="text-[1.05rem]">{x.answer}</p>
                  {!!x.facts?.length && <details className="mt-1 text-sm text-muted"><summary className="cursor-pointer py-1 underline">Scorecard facts used</summary><ul className="mt-1 list-disc space-y-1 pl-5">{x.facts.map((f) => <li key={f}>{f}</li>)}</ul></details>}
                </div>
              ) : x.error ? <p role="alert" className="mt-2 text-cherry">{x.error} <button className="font-semibold underline" onClick={() => ask(x.question)}>Ask again</button></p>
                : <p className="mt-2 text-muted">Checking the scorecard…</p>}
            </li>
          ))}
        </ol>
      </div>
      <div className="border-t border-line bg-white p-3">
        <div className="-mx-3 mb-3 flex gap-2 overflow-x-auto px-3 pb-1">
          {SUGGESTIONS.map((s) => <button key={s} disabled={busy} onClick={() => ask(s)} className="min-h-9 shrink-0 rounded-full border border-line px-3 text-sm hover:bg-field">{s}</button>)}
        </div>
        {voiceNote && <p role="status" className="mb-2 text-sm text-cherry">{voiceNote}</p>}
        {listening && <p role="status" className="mb-2 text-sm"><span className="live-dot mr-2 inline-block size-2.5 rounded-full bg-cherry" />{heard || 'Listening. Ask your question.'}</p>}
        <form className="flex gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); void ask(text); }}>
          <label htmlFor="ask-text" className="sr-only">Your question</label>
          <input id="ask-text" className="field" value={text} onChange={(e) => setText(e.target.value)} maxLength={300} autoComplete="off" enterKeyHint="send" placeholder="Ask about the match" />
          {SpeechRecognition && <button type="button" className="btn-quiet" aria-pressed={listening} onClick={listen}>{listening ? 'Stop' : 'Speak'}</button>}
          <button className="btn-primary" disabled={busy || !text.trim()}>Ask</button>
        </form>
      </div>
    </div>
  );
}
