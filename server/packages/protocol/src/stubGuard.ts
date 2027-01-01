/** 값이 `stub` 이면 가짜가 답하는 환경값. 문자(`SMS_PROVIDER`)·전화·파트너는 따로 정한다. */
export const GUARDED_STUB_KEYS = ['WEATHER_PROVIDER', 'ROUTE_PROVIDER', 'MAP_PROVIDER', 'PLACE_PROVIDER', 'IMAGE_PROVIDER', 'MEDIA_READER_PROVIDER', 'FILE_SCANNER_PROVIDER', 'FINANCE_PROVIDER', 'WALLET_PROVIDER', 'TICKET_STORE_PROVIDER', 'INTEGRITY_CHECK'] as const;

/** 배포 이미지(`NODE_ENV=production`)에서 `STUB_ALLOW=1` 이 아니면 `stub` 값을 비운다. 비운 키를 돌려준다. */
export function dropStubs(env: Record<string, string | undefined>): string[] {
  if (env.NODE_ENV !== 'production' || env.STUB_ALLOW === '1') return [];
  const dropped = GUARDED_STUB_KEYS.filter((key) => env[key]?.trim() === 'stub');
  for (const key of dropped) delete env[key];
  return dropped;
}
