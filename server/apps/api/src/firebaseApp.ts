/** 앱이 FCM 을 시작하는 데 쓰는 값. 비밀이 아니다(APK 에 들어가는 값과 같다). */
export interface FirebaseClient {
  packageName: string;
  projectId: string;
  appId: string;
  apiKey: string;
  senderId: string;
}

interface GoogleServices {
  project_info?: { project_id?: string; project_number?: string };
  client?: Array<{ client_info?: { mobilesdk_app_id?: string; android_client_info?: { package_name?: string } }; api_key?: Array<{ current_key?: string }> }>;
}

/** `google-services.json`(그대로 또는 base64)에 든 앱들. 비었거나 깨졌으면 빈 목록. */
export function parseFirebaseClients(raw: string | undefined): FirebaseClient[] {
  if (!raw?.trim()) return [];
  try {
    const j = JSON.parse(raw.trim().startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as GoogleServices;
    const { project_id: projectId, project_number: senderId } = j.project_info ?? {};
    const clients = (j.client ?? []).flatMap((c) => {
      const packageName = c.client_info?.android_client_info?.package_name;
      const appId = c.client_info?.mobilesdk_app_id;
      const apiKey = c.api_key?.[0]?.current_key;
      return packageName && appId && apiKey && projectId && senderId ? [{ packageName, projectId, appId, apiKey, senderId }] : [];
    });
    if (clients.length === 0) throw new Error('앱 항목이 없다');
    return clients;
  } catch (e) {
    console.warn('[api] FIREBASE_APP_CONFIG_JSON 을 읽지 못했다', e instanceof Error ? e.message : e);
    return [];
  }
}
