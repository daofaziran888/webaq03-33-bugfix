import { createRouter, createWebHistory } from 'vue-router'

import Overview from '@/views/Overview.vue'
import WorkbenchView from '@/views/WorkbenchView.vue'
import ReviewQueueView from '@/views/ReviewQueueView.vue'
import ReviewCaseView from '@/views/ReviewCaseView.vue'

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/', name: 'overview', component: Overview },
    { path: '/review-queue', name: 'review-queue', component: ReviewQueueView },
    { path: '/review-case/:analysisNo', name: 'review-case', component: ReviewCaseView },
    // 兼容直接以 /review/<分析编号> 进入更正明细的入口
    { path: '/review/:analysisNo', name: 'review-case-alias', component: ReviewCaseView },
    { path: '/:moduleKey', name: 'module', component: WorkbenchView, props: true },
  ],
})

export default router
