// 첨부의 한도(명세 15 §3.2). 서버 환경 값으로 바꾼다.

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** 동영상 줄이기 정책. 없으면 동영상을 받지 않는다. */
export interface VideoPolicy {
  maxBytes: number;
  longEdge: number;
  bitrate: number;
  fps: number;
  maxSeconds: number;
}

export interface AttachmentLimits {
  maxBytes: number;
  maxPerMessage: number;
  thumbnailMaxBytes: number;
  maxImagePixels: number;
  userTotalBytes: number;
  serverTotalBytes: number;
  /** 객체 저장소 볼륨의 남은 디스크 하한. */
  diskFloorBytes: number;
  /** 남은 디스크를 재는 경로(객체 저장소 볼륨을 읽기 전용으로 붙인 곳). `null` 이면 재지 않는다. */
  diskPath: string | null;
  userConcurrent: number;
  serverConcurrent: number;
  video: VideoPolicy | null;
}

export function loadAttachmentLimits(env: NodeJS.ProcessEnv): AttachmentLimits {
  const num = (name: string, fallback: number): number => {
    const raw = env[name];
    if (!raw) return fallback;
    const v = Number(raw);
    if (!Number.isSafeInteger(v) || v < 0) throw new Error(`환경 변수 ${name} 가 정수가 아니다`);
    return v;
  };
  return {
    maxBytes: num('ATTACHMENT_MAX_BYTES', 100 * MB),
    maxPerMessage: 20,
    thumbnailMaxBytes: 128 * 1024,
    maxImagePixels: 40_000_000,
    userTotalBytes: num('ATTACHMENT_USER_TOTAL_BYTES', 5 * GB),
    serverTotalBytes: num('ATTACHMENT_SERVER_TOTAL_BYTES', 50 * GB),
    diskFloorBytes: num('ATTACHMENT_DISK_FLOOR_BYTES', 10 * GB),
    diskPath: env.ATTACHMENT_DISK_PATH || null,
    userConcurrent: num('ATTACHMENT_USER_UPLOADS', 2),
    serverConcurrent: num('ATTACHMENT_SERVER_UPLOADS', 4),
    video: {
      maxBytes: num('ATTACHMENT_VIDEO_MAX_BYTES', 100 * MB),
      longEdge: 1280,
      bitrate: 3_000_000,
      fps: 30,
      maxSeconds: 180,
    },
  };
}
