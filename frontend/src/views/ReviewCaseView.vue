<template>
  <section class="page review-case-page" data-testid="review-case-page" :data-analysis="analysisNo">
    <div class="case-topbar">
      <RouterLink to="/review" class="back-link" data-testid="back-to-review">← 返回结果复核</RouterLink>
      <RouterLink to="/review-queue" class="back-link" data-testid="back-to-queue">复核依据台 →</RouterLink>
    </div>

    <header class="case-head">
      <div class="case-title-wrap">
        <h2 data-testid="case-title">分析 {{ analysisNo }} · 更正明细</h2>
        <p class="case-sub">逐项核对每条异常依据的当前效力、源记录与复核责任</p>
      </div>
      <span
        v-if="caseData"
        class="case-status-badge big"
        :class="statusClass(caseData.status)"
        data-testid="case-status"
      >
        {{ statusLabel(caseData.status) }}
      </span>
    </header>

    <ReviewerBar />

    <section class="release-banner" :class="releaseClass" data-testid="release-banner">
      <span class="release-text" data-testid="case-release-state">{{ releaseText }}</span>
      <button
        class="btn primary"
        type="button"
        data-testid="release-case"
        :disabled="!caseData?.releasable"
        @click="onRelease"
      >
        放行分析 {{ analysisNo }}
      </button>
    </section>

    <p v-if="message" class="case-message" :class="messageOk ? 'ok' : 'error'" data-testid="case-message">
      {{ message }}
    </p>

    <section v-if="caseData && caseData.invalidBases.length" class="invalid-notice" data-testid="invalid-bases-notice">
      <h3>以下原因已经不再适用</h3>
      <ul>
        <li
          v-for="b in caseData.invalidBases"
          :key="b.id"
          :data-testid="`invalid-basis-${b.id}`"
        >
          <strong>{{ b.sourceCode }}</strong>
          <span class="invalid-kind">
            （{{ b.kind === 'room' ? '温湿度' : '空白' }}记录{{ b.sourceRow['登记编号'] ? ` / ${String(b.sourceRow['登记编号'])}` : '' }}）
          </span>
          <span class="basis-validity invalid">{{ b.validityLabel }}</span>
          <span v-if="b.claim && b.claim.state === 'claimed'" class="invalid-handoff-warn">
            —— 原复核席仍持有在办接手，需要结清或转办
          </span>
        </li>
      </ul>
    </section>

    <div v-if="loading" class="case-loading" data-testid="case-loading">正在核对复核依据…</div>

    <template v-else-if="caseData">
      <!-- 本次更正聚焦卡片：目标撤回记录固定在页首，390×844 下按钮位于 1120px 以内且可执行 -->
      <section v-if="focus" class="focus-card" data-testid="correction-focus" :data-basis-id="focus.id">
        <header class="basis-card-head">
          <span class="basis-kind-badge" :class="focus.kind">{{ focus.kind === 'room' ? '温湿度记录' : '空白记录' }}</span>
          <h3 class="basis-card-title">本次更正 · {{ focus.title }}</h3>
          <span
            class="basis-validity big"
            :class="focus.valid ? 'valid' : 'invalid'"
            :data-testid="`basis-validity-${focus.id}`"
          >
            {{ focus.validityLabel }}
          </span>
        </header>
        <p class="basis-reason" data-testid="focus-reason">{{ focus.reason }}</p>

        <dl class="source-fields" data-testid="focus-source-fields">
          <template v-for="(value, key) in sourceFieldEntries(focus.sourceRow)" :key="key">
            <dt>{{ key }}</dt>
            <dd>{{ String(value ?? '—') }}</dd>
          </template>
        </dl>

        <div class="source-record-actions">
          <button
            v-if="focus.sourceStatus !== '已撤回'"
            class="btn"
            type="button"
            :data-testid="`source-withdraw-${focus.kind}-${focus.sourceRowId}`"
            @click="withdrawSource(focus)"
          >
            撤回记录
          </button>
          <span v-else class="source-withdrawn-tag" data-testid="focus-source-withdrawn">源记录状态：已撤回</span>
          <button class="btn ghost small" type="button" data-testid="refocus-check" @click="reload">重新核对依据</button>
        </div>

        <BasisActions
          :case-key="analysisNo"
          :basis="focus"
          :siblings="caseData.bases"
          @changed="reload"
          @message="showMessage"
        />
      </section>

      <!-- 其余独立依据（不与聚焦卡片重复渲染同一依据） -->
      <section class="basis-list" data-testid="basis-list">
        <h3>其他全部复核依据（{{ otherBases.length }}）</h3>
        <p v-if="!otherBases.length" class="rtp-empty">本分析只有这一项依据。</p>
        <article
          v-for="b in otherBases"
          :key="b.id"
          class="basis-card"
          :class="{ 'basis-invalid': !b.valid }"
          :data-testid="`basis-card-${b.id}`"
        >
          <header class="basis-card-head">
            <span class="basis-kind-badge" :class="b.kind">{{ b.kind === 'room' ? '温湿度记录' : '空白记录' }}</span>
            <h4 class="basis-card-title">{{ b.title }}</h4>
            <span class="basis-validity" :class="b.valid ? 'valid' : 'invalid'" :data-testid="`basis-validity-${b.id}`">
              {{ b.validityLabel }}
            </span>
          </header>
          <p class="basis-reason">{{ b.reason }}</p>
          <dl class="source-fields compact">
            <template v-for="(value, key) in sourceFieldEntries(b.sourceRow)" :key="key">
              <dt>{{ key }}</dt>
              <dd>{{ String(value ?? '—') }}</dd>
            </template>
          </dl>
          <div class="source-record-actions">
            <button
              v-if="b.sourceStatus !== '已撤回'"
              class="btn"
              type="button"
              :data-testid="`source-withdraw-${b.kind}-${b.sourceRowId}`"
              @click="withdrawSource(b)"
            >
              撤回记录
            </button>
            <span v-else class="source-withdrawn-tag">源记录状态：已撤回</span>
          </div>
          <BasisActions
            :case-key="analysisNo"
            :basis="b"
            :siblings="caseData.bases"
            @changed="reload"
            @message="showMessage"
          />
        </article>
      </section>

      <section class="case-events" data-testid="case-events">
        <h3>办理与流转记录</h3>
        <ol v-if="caseData.events.length" class="event-list">
          <li v-for="e in caseData.events" :key="e.id" :data-testid="`event-${e.id}`">
            <time>{{ formatTime(e.at) }}</time>
            <span class="event-actor">{{ e.actor }}</span>
            <span class="event-message">{{ e.message }}</span>
          </li>
        </ol>
        <p v-else class="rtp-empty">暂无办理记录；领取、提交、撤回、结清、转办与放行都会留痕。</p>
      </section>
    </template>

    <section v-else class="case-missing" data-testid="case-missing">
      <p>没有找到分析「{{ analysisNo }}」的复核依据。</p>
      <RouterLink class="btn primary" to="/review-queue">前往复核依据台</RouterLink>
    </section>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { runAction as applyAction } from '@/api/local-service'
import type { EntryRow } from '@/data/types'
import BasisActions from '@/components/BasisActions.vue'
import ReviewerBar from '@/components/ReviewerBar.vue'
import { useReviewSession } from '@/composables/use-review-session'
import {
  buildReviewCase,
  pickFocusBasis,
  releaseCase,
  reconcileAnalysisMarks,
  type ReviewBasis,
  type ReviewCase,
} from '@/domain/review-case'

const route = useRoute()
const { reviewer, seedReviewer } = useReviewSession()

const analysisNo = computed(() => String(route.params.analysisNo ?? 'ANA-1'))
const focusQuery = computed(() => {
  const q = route.query.focus
  return Array.isArray(q) ? String(q[0] ?? '') : String(q ?? '')
})

const caseData = ref<ReviewCase | null>(null)
const focus = ref<ReviewBasis | null>(null)
const loading = ref(true)
const message = ref('')
const messageOk = ref(true)

const otherBases = computed(() => (caseData.value ? caseData.value.bases.filter((b) => b.id !== focus.value?.id) : []))

const releaseText = computed(() => {
  const c = caseData.value
  if (!c) return ''
  if (c.status === '已放行') return `分析 ${c.analysisNo} 已由 ${c.releasedBy ?? '复核席'} 放行`
  if (c.status === '待放行') return '所有仍生效依据均已签收 / 办结，分析当前可放行。'
  if (c.status === '复核中') {
    const held = c.openHandoffBases.map((b) => b.sourceCode).join('、')
    const active = c.openActiveBases.map((b) => b.sourceCode).join('、')
    return `复核办理中：${[held ? `在办接手 ${held}` : '', active ? `待签收 ${active}` : ''].filter(Boolean).join('；')}。责任办结前暂不可放行。`
  }
  return `仍有 ${c.activeBases.length} 项生效依据保持待核${c.blockerCodes.length ? `：${c.blockerCodes.join('、')}` : ''}；真实依据未办结前，整份分析不可放行。`
})

const releaseClass = computed(() => {
  const s = caseData.value?.status
  if (s === '已放行') return 'released'
  if (s === '待放行') return 'ready'
  if (s === '复核中') return 'handling'
  return 'pending'
})

function statusClass(status: string): string {
  if (status === '已放行') return 'released'
  if (status === '待放行') return 'ready'
  if (status === '复核中') return 'handling'
  return 'pending'
}

/** 对外状态文案：内部流转态「待放行」对应业务语言「可放行」 */
function statusLabel(status: string): string {
  if (status === '待放行') return '可放行'
  return status
}

function showMessage(text: string, ok: boolean) {
  message.value = text
  messageOk.value = ok
}

function formatTime(iso?: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false })
}

/** 源记录字段展示：隐藏内部元字段，保留业务字段 */
const HIDDEN_FIELDS = new Set(['id', 'status', 'pending', 'abnormal'])
function sourceFieldEntries(row: EntryRow): [string, string | number | boolean][] {
  return Object.entries(row).filter(([key]) => !HIDDEN_FIELDS.has(key))
}

function reload() {
  reconcileAnalysisMarks()
  const c = buildReviewCase(analysisNo.value)
  caseData.value = c
  focus.value = c ? pickFocusBasis(c, focusQuery.value || null) : null
  // 重新打开时，若该依据已有受理人且本机尚未选择身份，带入原复核席，便于继续办理
  if (focus.value?.claim?.holder) seedReviewer(focus.value.claim.holder)
  loading.value = false
}

async function withdrawSource(b: ReviewBasis) {
  message.value = ''
  try {
    const result = await applyAction(b.sourceModule, b.sourceRowId, '撤回记录')
    if (!result.ok) throw new Error(result.message)
    showMessage(result.message, true)
    reload()
  } catch (error) {
    showMessage(error instanceof Error ? error.message : '撤回失败', false)
  }
}

function onRelease() {
  const result = releaseCase(analysisNo.value, reviewer.value.trim() || undefined)
  showMessage(result.message, result.ok)
  reload()
}

onMounted(reload)
watch([analysisNo, focusQuery], reload)
</script>
