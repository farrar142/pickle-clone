/** 쉼표로 나눈 사용자 id 목록(`*` 는 모두). 비면 null. */
export function userList(raw: string | undefined): ((userId: string) => boolean) | null {
  const ids = new Set((raw ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  if (ids.size === 0) return null;
  return (userId) => ids.has('*') || ids.has(userId);
}
