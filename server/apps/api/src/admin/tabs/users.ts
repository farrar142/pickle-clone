// 사용자 칸(명세 24).
import { html } from '../../html.js';
import type { AdminTab } from '../tab.js';

export const usersTab: AdminTab = {
  id: 'users',
  label: '사용자',
  routes: (routes) => {
    routes.get('', async () => ({ body: html`<h1>사용자</h1>` }));
  },
};
