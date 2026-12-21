/** 사용자별 Docker 볼륨 이름(명세 §7). */
export const workspaceVolumeName = (userId: string): string => `pickle-ws-${userId}`;

/**
 * 사용자의 `/workspace` 볼륨을 만드는 자리. 볼륨은 launcher(docker.sock 을 쥔 곳)만 만들 수 있어서
 * launcher 가 없는 동안에도 세팅이 넘어가게 인터페이스 뒤에 둔다. 여러 번 불러도 안전해야 한다.
 */
export interface WorkspaceProvisioner {
  ensure(userId: string): Promise<void>;
}

/** launcher 가 붙기 전의 기본 구현: 아무것도 만들지 않는다. */
export const noopWorkspace: WorkspaceProvisioner = { ensure: async () => {} };
