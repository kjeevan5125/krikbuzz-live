import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { answerByRules, NO_INFO, verifyAnswer } from '../src/ai/ask.js';
import { rejectLine } from '../src/ai/commentary.js';
import { buildFacts } from '../src/ai/facts.js';
import { inventedNames, inventedNumbers } from '../src/ai/grounding.js';
import { moderateByRules } from '../src/ai/moderation.js';
import { verifyHighlights } from '../src/ai/summary.js';
import { ballMessage, matchView } from '../src/cricket/view.js';
import { freshDatabase, startServer, until, type TestServer } from './helpers.js';

const groq = (key?: string) => ({ gemini: { key: undefined, models: [], daily: 0 }, groq: { key, models: ['m1', 'm2'], daily: 1000 }, openrouter: { key: undefined, models: [], daily: 0 } });
const reply = (content: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) } }] }), { status: 200 });

describe('grounding', () => {
  it('finds numbers that are not in the source', () => {
    expect(inventedNumbers('He has 45 off 30 at 8.50', 'has 45 off 30, rate 8.5')).toEqual([]);
    expect(inventedNumbers('He has 46', 'has 45')).toEqual(['46']);
    expect(inventedNumbers('Needs twelve more', 'needs 12')).toEqual([]);
    expect(inventedNumbers('Fifty up', 'has 49')).toEqual(['50']);
  });
  it('finds names that are not in the source', () => {
    expect(inventedNames('Kabir Tudu drives. Lovely shot by Tudu!', 'Kabir Tudu')).toEqual([]);
    expect(inventedNames('Kabir Tudu bats like Kohli', 'Kabir Tudu')).toEqual(['Kohli']);
  });
});

describe('moderation rules', () => {
  it.each(['you are a stupid idiot', 'F U C K off', 'fuuuck this', 'sh1t bowler', 'I will kill you', 'chutiya umpire', 'you absolute moron', 'go to hell', 'kys', 'buy now https://spam.example'])('blocks %s', (t) => expect(moderateByRules(t).allowed).toBe(false));
  it.each(['What a shot! Smash him for six', 'That yorker was a killer', 'India needs 45 off 30', 'Terrible bowling, drop him', 'He murdered that ball', 'Class assassin of spin', 'Bhai kya shot tha', 'Scunthorpe fans here', 'Hello he is out!'])('allows %s', (t) => expect(moderateByRules(t).allowed).toBe(true));
});

describe('with a server', () => {
  let s: TestServer;
  let database: Awaited<ReturnType<typeof freshDatabase>>;
  let respond: (body: any) => Response | Promise<Response> = () => new Response('down', { status: 500 });
  beforeAll(async () => {
    database = await freshDatabase();
    s = await startServer(database.url, { ai: groq('test-key') }, { fetcher: (async (_u: any, init: any) => respond(JSON.parse(init.body))) as typeof fetch });
    for (let i = 0; i < 160; i++) await s.matches.bowl('demo');
  });
  afterAll(async () => { await s.close(); await database.drop(); });
  const coolOff = () => { for (const l of (s.llm as any).lanes) l.coolUntil = 0; };
  const ask = async (question: string) => { coolOff(); return (await s.call('POST', '/api/matches/demo/ask', { question })).body; };

  it('answers the required questions exactly from stored data when the AI is down', async () => {
    const m = matchView(await s.matches.get('demo'));
    const top = [...m.current.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
    const top1 = await ask('Who is the top scorer?');
    expect(top1).toMatchObject({ source: 'rules', grounded: true });
    expect(top1.answer).toContain(`${top.name} is the top scorer`);
    expect(top1.answer).toContain(`${top.runs} off ${top.balls}`);
    expect((await ask('What is the current run rate?')).answer).toContain(m.current.runRate.toFixed(2));
    expect((await ask('How many wickets have fallen?')).answer).toContain(`${m.current.wickets} wicket`);
    expect((await ask('Who is likely to win?')).answer).toMatch(/estimate/);
    expect((await ask('What happened in the previous over?')).answer).toMatch(/^Over \d+ of innings 2, bowled by/);
  });
  it.each(["What is Virat Kohli's batting average?", 'What is the weather like?', 'How old is the captain?', 'Who won the 2011 World Cup?', 'What is the capital of France?', 'Write me a poem'])('says it does not know: %s', async (q) => {
    expect((await ask(q)).answer).toBe(NO_INFO);
  });
  it('uses a grounded AI answer, and discards an invented one', async () => {
    const m = matchView(await s.matches.get('demo'));
    const good = `The run rate is ${m.current.runRate.toFixed(2)}.`;
    respond = () => reply({ answerable: true, answer: good, facts: ['F2'] });
    expect(await ask('run rate?')).toMatchObject({ answer: good, source: 'ai' });
    respond = () => reply({ answerable: true, answer: 'The run rate is 99.99.', facts: ['F2'] });
    const bad = await ask('What is the run rate?');
    expect(bad.source).toBe('rules');
    expect(bad.answer).not.toContain('99.99');
    respond = () => reply({ answerable: false, answer: '', facts: [] });
    expect(await ask('What did he eat?')).toMatchObject({ answer: NO_INFO, source: 'ai' });
    respond = () => new Response('down', { status: 500 });
  });
  it('never takes a number from a fact that was not cited', () => {
    const facts = [{ id: 'F1', text: 'Asha 20 off 10' }, { id: 'F2', text: 'Ravi 55 off 30' }];
    expect(() => verifyAnswer({ answerable: true, answer: 'Asha has 55', facts: ['F1'] }, facts)).toThrow();
    expect(() => verifyAnswer({ answerable: true, answer: 'Asha has 20', facts: [] }, facts)).toThrow();
    expect(verifyAnswer({ answerable: true, answer: 'Asha has 20', facts: ['F1'] }, facts).answer).toBe('Asha has 20');
  });
  it('checks each AI line against its own ball', async () => {
    const teams = await s.matches.teamsOf('demo');
    const rows = await s.matches.ballsAfter('demo', 0, 200);
    const balls = rows.map((r) => ballMessage('demo', teams, r));
    const four = balls.find((b) => b.batterRuns === 4 && !b.extraType)!;
    expect(rejectLine(`Cracking ${four.shot} from ${four.batter}, and that is four through ${four.zone}!`, four)).toBeNull();
    expect(rejectLine(`${four.batter} brings up his fifty with a boundary!`, four)).toMatch(/number 50/);
    expect(rejectLine(`${four.batter} launches it for a maximum over the rope!`, four)).toMatch(/six/);
    expect(rejectLine(`${four.batter} is gone, what a moment for ${four.bowler}!`, four)).toMatch(/wicket/);
    expect(rejectLine(`${four.batter} plays it just like Dhoni used to`, four)).toMatch(/Dhoni/);
    const wicket = balls.find((b) => b.isWicket)!;
    expect(rejectLine(`${wicket.bowler} bowls and nothing much happens there`, wicket)).toMatch(/misses/);
    // Our own templates must pass the same test we set the AI.
    for (const b of balls) if (!b.extraType) expect([b.commentary, rejectLine(b.commentary, b)]).toEqual([b.commentary, null]);
  });
  it('replaces template commentary with valid AI lines without delaying the ball', async () => {
    const fan = s.ws(`matchId=demo&since=${await s.matches.lastSeq('demo')}`);
    await until(() => fan.of('hello').length === 1);
    let release!: () => void;
    const slow = new Promise<void>((r) => (release = r));
    respond = async (body) => {
      await slow;
      const balls = JSON.parse(body.messages[1].content);
      return reply({ lines: balls.map((b: any, i: number) => ({ seq: b.seq, text: i === 0 ? `${b.batter} now has 999 runs` : `${b.bowler} steams in to ${b.batter}, and it is ${/WICKET/.test(b.outcome) ? 'out' : /four/.test(b.outcome) ? 'four' : /six/.test(b.outcome) ? 'six' : 'played away'}!` })) });
    };
    coolOff();
    for (let i = 0; i < 6; i++) await s.matches.bowl('demo');
    await until(() => fan.seqs.length === 6, 1000); // Balls arrived while the AI was still thinking.
    expect(fan.of('commentary')).toEqual([]);
    expect(fan.messages.filter((m) => m.type === 'ball').every((b) => b.commentary.length > 10 && b.commentarySource === 'template')).toBe(true);
    release();
    await until(() => fan.of('commentary').length === 1, 12_000);
    const lines = fan.of('commentary')[0].lines;
    expect(lines.length).toBeGreaterThan(2);
    expect(JSON.stringify(lines)).not.toContain('999');
    const { rows } = await s.db.query('SELECT ai_commentary FROM balls WHERE seq = $1 AND match_id = $2', [lines[0].ballSeq, 'demo']);
    expect(rows[0].ai_commentary).toBe(lines[0].text);
    fan.close();
    respond = () => new Response('down', { status: 500 });
  }, 20_000);
  it('AI moderation blocks what the rules miss, and rules decide when AI fails', async () => {
    const t = await s.fan();
    coolOff();
    respond = () => reply({ allowed: false, category: 'insult' });
    expect((await s.call('POST', '/api/matches/demo/chat', { text: 'your mother should be ashamed' }, t)).status).toBe(422);
    coolOff();
    respond = () => new Response('down', { status: 503 });
    expect((await s.call('POST', '/api/matches/demo/chat', { text: 'great over' }, t)).status).toBe(201);
  });
  it('a slow AI cannot stretch the chat limit, and its late objection removes the message', async () => {
    const t = await s.fan();
    const fan = s.ws('matchId=demo');
    await until(() => fan.of('hello').length === 1);
    respond = async (body) => {
      await new Promise((r) => setTimeout(r, 3400));
      const { message } = JSON.parse(body.messages[1].content);
      return reply({ allowed: !message.includes('ashamed'), category: message.includes('ashamed') ? 'insult' : 'ok' });
    };
    const codes = [];
    for (let i = 0; i < 6; i++) {
      coolOff();
      codes.push((await s.call('POST', '/api/matches/demo/chat', { text: i === 4 ? 'your family should be ashamed' : `slow check ${i}` }, t)).status);
    }
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    const bad = fan.of('chat').find((m) => m.message.text.includes('ashamed'))!.message.id;
    await until(() => fan.of('chat_deleted').length === 1);
    expect(fan.of('chat_deleted')[0].id).toBe(bad);
    const { messages } = (await s.call('GET', '/api/matches/demo/chat')).body;
    expect(messages.some((m: any) => m.id === bad)).toBe(false);
    fan.close();
    respond = () => new Response('down', { status: 500 });
  }, 25_000);
  it('keeps the match going when the AI hangs or returns rubbish', async () => {
    coolOff();
    respond = () => new Response('{"choices":[{"message":{"content":"not json"}}]}', { status: 200 });
    expect((await ask('score?')).source).toBe('rules');
    const before = await s.matches.lastSeq('demo');
    await s.matches.bowl('demo');
    expect(await s.matches.lastSeq('demo')).toBe(before + 1);
  });
  it('rejects summaries with invented numbers', () => {
    const src = 'Deccan Dynamos 162/5 Kabir Tudu 64';
    expect(verifyHighlights({ highlights: ['Deccan Dynamos made 162/5.', 'Kabir Tudu scored 64 runs.', 'They lost 5 wickets.'] }, src)).toHaveLength(3);
    expect(() => verifyHighlights({ highlights: ['Deccan Dynamos made 170.', 'Kabir Tudu scored 64.', 'They lost 5 wickets.'] }, src)).toThrow();
  });
  it('rule answers never contain a number that is not in the facts', async () => {
    const m = matchView(await s.matches.get('demo'));
    const facts = buildFacts(m, null, []).map((f) => f.text).join(' ');
    for (const q of ['score', 'top scorer', 'run rate', 'wickets', 'extras', 'how many sixes', 'target', 'who will win', 'best bowler', 'who is batting', `how is ${m.striker} doing`])
      expect([q, inventedNumbers(answerByRules(q, { view: m, previousOver: null, thisOver: [] }), facts)]).toEqual([q, []]);
  });
});
