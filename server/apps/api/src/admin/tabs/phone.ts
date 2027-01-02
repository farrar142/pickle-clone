// 번호 차단 칸(명세 24).
import { html } from '../../html.js';
import type { AdminTab } from '../tab.js';

export const phoneTab: AdminTab = {
  id: 'phone',
  label: '번호 차단',
  routes: (routes) => {
    routes.get('', async () => ({ body: html`<h1>번호 차단</h1>` }));
  },
};
