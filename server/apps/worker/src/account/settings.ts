/** 계정 삭제에 필요한 서버 값(docs/operations.md 「계정 삭제」). */
import { MinioStore, minioConfigFromEnv } from '@pickle/storage';

export function deletionSettings(env: NodeJS.ProcessEnv, launcherUrl: string | null): { enabled: boolean; missing: string[] } {
  const values = { MINIO_ENDPOINT: env.MINIO_ENDPOINT, ACCOUNT_DELETION_BUCKET: env.ACCOUNT_DELETION_BUCKET, LAUNCHER_URL: launcherUrl };
  return { enabled: env.ACCOUNT_DELETION_ENABLED === '1', missing: Object.entries(values).flatMap(([name, value]) => (value ? [] : [name])) };
}

/** 바깥 삭제 장부. 값이 없으면 `null`. */
export function openLedger(env: NodeJS.ProcessEnv = process.env): MinioStore | null {
  const minio = minioConfigFromEnv(env);
  const bucket = env.ACCOUNT_DELETION_BUCKET;
  return minio && bucket ? new MinioStore({ ...minio, bucket }, { createBucket: false }) : null;
}
