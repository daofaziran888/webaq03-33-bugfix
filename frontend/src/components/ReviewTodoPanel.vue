<template>
  <section class="review-todo-panel" data-testid="review-todo-panel">
    <header class="rtp-head">
      <div>
        <h3>复核依据待办</h3>
        <p class="rtp-desc">
          按分析汇总仍然生效的异常依据；源记录撤回或更正后，失效原因会在这里标明，只有仍生效的依据才让分析保持待核。
        </p>
      </div>
      <button class="btn ghost" type="button" data-testid="review-todo-refresh" @click="refresh">刷新待办</button>
    </header>

    <div v-if="cases.length" class="rtp-list">
      <article
        v-for="c in cases"
        :key="c.analysisNo"
        class="rtp-case"
        :data-testid="`todo-case-${c.analysisNo}`"
        :data-status="c.status"
      >
        <div class="rtp-case-main">
          <RouterLink
            class="rtp-case-no"
            :to="`/review-case/${encodeURIComponent(c.analysisNo)}`"
            :data-testid="`todo-case-link-${c.analysisNo}`"
          >
            {{ c.analysisNo }}
          </RouterLink>
          <span class="case-status-badge" :class="statusClass(c.status)" :data-testid="`todo-case-status-${c.analysisNo}`">
            {{ statusLabel(c.status) }}
          </span>
          <span class="rtp-counts">
            生效依据 {{ c.activeBases.length }} 项 · 失效留痕 {{ c.invalidBases.length }} 项
          </span>
        </div>
        <ul class="rtp-basis-list">
          <li v-for="b in c.bases" :key="b.id" :data-testid="`todo-basis-${b.id}`" :class="{ 'is-invalid': !b.valid }">
            <span class="rtp-basis-code">{{ b.sourceCode }}</span>
            <span class="rtp-basis-kind">{{ b.kind === 'room' ? '温湿度' : '空白' }}</span>
            <span class="basis-validity" :class="b.valid ? 'valid' : 'invalid'">{{ b.validityLabel }}</span>
            <span v-if="b.claim" class="rtp-holder">
              {{ b.claim.state === 'submitted' ? '已签收' : b.claim.state === 'closed' ? '已结清' : '办理中' }}：{{ b.claim.holder }}
            </span>
          </li>
        </ul>
        <div class="rtp-actions">
          <RouterLink
            class="btn primary small"
            :to="`/review-case/${encodeURIComponent(c.analysisNo)}`"
            :data-testid="`open-case-${c.analysisNo}`"
          >
            打开更正明细
          </RouterLink>
          <span v-if="c.blockerCodes.length" class="rtp-blocker" :data-testid="`todo-blocker-${c.analysisNo}`">
            实际待办：{{ c.blockerCodes.join('、') }}
          </span>
          <span v-else-if="c.status === '待放行'" class="rtp-ready">依据均已办结，可放行</span>
          <span v-else-if="c.status === '已放行'" class="rtp-released">已于 {{ c.releasedBy }} 放行</span>
        </div>
      </article>
    </div>
    <p v-else class="rtp-empty" data-testid="review-todo-empty">
      当前没有挂着异常依据的分析待办。
    </p>
  </section>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'

import { buildReviewQueue, reconcileAnalysisMarks, type ReviewCase } from '@/domain/review-case'

const cases = ref<ReviewCase[]>([])

function refresh() {
  // 打开面板时顺手按源记录重算一次残留标记，保证复核页与检查面板口径一致
  reconcileAnalysisMarks()
  cases.value = buildReviewQueue()
}

function onLedgerChanged() {
  cases.value = buildReviewQueue()
}

onMounted(() => {
  refresh()
  window.addEventListener('review-ledger:changed', onLedgerChanged)
})

onUnmounted(() => {
  window.removeEventListener('review-ledger:changed', onLedgerChanged)
})

function statusClass(status: string): string {
  if (status === '已放行') return 'released'
  if (status === '待放行') return 'ready'
  if (status === '复核中') return 'handling'
  return 'pending'
}

function statusLabel(status: string): string {
  return status === '待放行' ? '可放行' : status
}
</script>
