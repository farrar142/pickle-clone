import { describe, expect, it } from 'vitest';
import { AGENT_IDENTITY, userIdentity } from '../src/index.js';
import { LoopbackTransport, StubSpeechToText, StubTextToSpeech } from '../src/testing.js';

describe('시험용 스텁', () => {
  it('인식은 넣은 글을 말 끝마다 하나씩 낸다', async () => {
    const stt = new StubSpeechToText();
    stt.say('안녕');
    const session = await stt.open();
    const heard: string[] = [];
    session.onFinal((t) => heard.push(t));
    session.end();
    session.end();
    expect(heard).toEqual(['안녕', '']);
  });

  it('되돌림 전송은 낸 소리를 상대에게 넘기고, 들고 남을 알린다', async () => {
    const transport = new LoopbackTransport();
    const agent = await transport.join('call-1', AGENT_IDENTITY);
    const seen: Array<[string, boolean]> = [];
    let samples = 0;
    agent.onParticipant((identity, joined) => seen.push([identity, joined]));
    agent.onAudio((pcm) => (samples += pcm.length));
    const user = await transport.join('call-1', userIdentity('u1'));
    const signal = new AbortController().signal;
    const played = await user.play(new StubTextToSpeech().synth('여보세요', null, signal), signal);
    await user.leave();
    expect(samples).toBe(played);
    expect(played).toBeGreaterThan(0);
    expect(seen).toEqual([['user:u1', true], ['user:u1', false]]);
  });
});
