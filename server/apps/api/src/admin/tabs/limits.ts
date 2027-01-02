// 한도 칸(명세 24).
import { html } from '../../html.js';
import type { AdminTab } from '../tab.js';

export const limitsTab: AdminTab = {
  id: 'limits',
  label: '한도',
  routes: (routes) => {
    routes.get('', async () => ({ body: html`<h1>한도</h1>` }));
  },
};
