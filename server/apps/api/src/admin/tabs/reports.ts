// 문제 신고 칸(명세 24).
import { count, isNull } from 'drizzle-orm';
import { reports } from '@pickle/db';
import { html } from '../../html.js';
import type { AdminTab } from '../tab.js';

export const reportsTab: AdminTab = {
  id: 'reports',
  label: '문제 신고',
  count: async ({ db }) => (await db.select({ n: count() }).from(reports).where(isNull(reports.seenAt)))[0]!.n,
  routes: (routes) => {
    routes.get('', async () => ({ body: html`<h1>문제 신고</h1>` }));
  },
};
