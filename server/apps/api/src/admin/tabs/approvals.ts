// 승인 칸(명세 24).
import { html } from '../../html.js';
import type { AdminTab } from '../tab.js';

export const approvalsTab: AdminTab = {
  id: 'approvals',
  label: '승인',
  routes: (routes) => {
    routes.get('', async () => ({ body: html`<h1>승인</h1>` }));
  },
};
