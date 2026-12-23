import type { WorkerFeature } from '../feature.js';

// 연결 마무리(connect.complete)·끊기(connect.disconnect)·request_connection 도구·정리(#469, 네이버는 #471).
export const linkFeature: WorkerFeature = { name: 'connect-link' };
