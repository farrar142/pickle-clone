// neko 는 WebRTC DataChannel 로도 입력을 받는다: 거르기를 건너뛰지 못하게 `m=application` 을 지운다.

/** `typ host` 가 아닌 후보(neko 가 STUN 으로 알아낸 주소)는 폰에 넘기지 않는다. */
export const isHostCandidate = (candidate: string): boolean => / typ host(\s|$)/.test(candidate);

export const stripReflexiveCandidates = (sdp: string): string => sdp.replace(/^a=candidate:.*\r?\n/gm, (line) => (isHostCandidate(line.trimEnd()) ? line : ''));

export function stripDataChannel(sdp: string): string {
  const [session = '', ...media] = sdp.split(/(?=^m=)/m);
  const kept = media.filter((m) => !/^m=application\b/i.test(m));
  if (kept.length === media.length) return sdp;
  const removed = new Set(media.filter((m) => !kept.includes(m)).flatMap((m) => /^a=mid:(\S+)/m.exec(m)?.[1] ?? []));
  const head = session.replace(/^a=group:BUNDLE(.*?)(\r?)$/m, (_line, mids: string, cr: string) => {
    const left = mids.trim().split(/\s+/).filter((mid) => !removed.has(mid));
    return `a=group:BUNDLE ${left.join(' ')}${cr}`;
  });
  const out = head + kept.join('');
  return out.endsWith('\n') ? out : `${out}\r\n`;
}
