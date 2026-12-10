<template>
  <div class="basis-actions" :data-testid="`actions-${basis.id}`">
    <!-- 未受理且仍生效：领取 -->
    <template v-if="!basis.claim">
      <button
        v-if="basis.valid"
        class="btn primary small"
        type="button"
        :data-testid="`claim-${basis.id}`"
        @click="onClaim"
      >
        领取{{ basis.kind === 'room' ? '环境' : '空白' }}复核
      </button>
      <span v-else class="action-hint invalid-hint">该依据已{{ basis.validityLabel }}，无需领取</span>
    </template>

    <!-- 已有受理责任 -->
    <template v-else>
      <div class="claim-meta" :data-testid="`claim-meta-${basis.id}`">
        <span class="claim-state" :class="basis.claim.state">{{ claimStateText }}</span>
        <span class="claim-holder">受理复核席：{{ basis.claim.holder }}</span>
        <span v-if="basis.claim.continuationOf" class="claim-cont">
          （在办接手自 {{ basis.claim.continuationOf }}）
        </span>
      </div>

      <!-- 已签收：结论留痕，仍可复核 -->
      <div v-if="basis.claim.state === 'submitted'" class="claim-result" data-testid="submitted-result">
        <p><strong>复核结论：</strong>{{ basis.claim.conclusion }}</p>
        <p class="claim-time">签收时间：{{ formatTime(basis.claim.signedAt) }}</p>
      </div>

      <!-- 已结清 / 已转办：留痕 -->
      <div v-else-if="basis.claim.state === 'closed'" class="claim-result closed" data-testid="closed-result">
        <p><strong>结清说明：</strong>{{ basis.claim.note }}</p>
        <p class="claim-time">结清时间：{{ formatTime(basis.claim.settledAt) }}</p>
      </div>

      <!-- 在办且当前身份就是受理人：可提交 / 结清 / 转办 -->
      <div v-else-if="isHolder" class="handling-form">
        <label class="action-field">
          <span>复核结论 / 签收结果</span>
          <textarea
            v-model="conclusion"
            rows="2"
            :data-testid="`conclusion-${basis.id}`"
            placeholder="填写实际复核结论后签收"
          ></textarea>
        </label>
        <div class="action-buttons">
          <button class="btn primary small" type="button" :data-testid="`submit-${basis.id}`" @click="onSubmit">
            提交复核结果
          </button>

          <template v-if="!basis.valid">
            <input
              v-model="settleNote"
              class="settle-note-input"
              type="text"
              :data-testid="`settle-note-${basis.id}`"
              placeholder="结清说明（可选）"
            />
            <button class="btn small" type="button" :data-testid="`settle-${basis.id}`" @click="onSettle">
              结清{{ basis.kind === 'room' ? '环境' : '空白' }}事项
            </button>

            <div v-if="handoffTargets.length" class="handoff-box" data-testid="handoff-box">
              <label class="action-field inline">
                <span>同一份在办接手继续用于：</span>
                <select v-model="targetId" :data-testid="`continue-target-${basis.id}`">
                  <option v-for="t in handoffTargets" :key="t.id" :value="t.id">
                    {{ t.sourceCode }}（{{ t.kind === 'room' ? '温湿度' : '空白' }} · {{ t.validityLabel }}）
                  </option>
                </select>
              </label>
              <input
                v-model="continueConclusion"
                class="continue-conclusion-input"
                type="text"
                :data-testid="`continue-conclusion-${basis.id}`"
                placeholder="转办后直接签收的结论（可选）"
              />
              <button class="btn primary small" type="button" :data-testid="`continue-${basis.id}`" @click="onContinue">
                继续提交 · 接手{{ targetCode }}
              </button>
            </div>
            <p v-else class="action-hint">当前没有其他仍生效且可接手的独立依据。</p>
          </template>
        </div>
      </div>

      <!-- 在办但当前身份不是受理人：责任隔离，不能替办 -->
      <p v-else class="action-hint holder-locked" :data-testid="`holder-locked-${basis.id}`">
        该依据正在由 {{ basis.claim.holder }} 办理；请切换到对应复核席后操作。
      </p>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import {
  claimBasis,
  settleBasis,
  submitBasisReview,
  continueHandoff,
  type ReviewBasis,
} from '@/domain/review-case'
import { useReviewSession } from '@/composables/use-review-session'

const props = defineProps<{
  caseKey: string
  basis: ReviewBasis
  siblings?: ReviewBasis[]
}>()

const emit = defineEmits<{
  (e: 'changed'): void
  (e: 'message', text: string, ok: boolean): void
}>()

const { reviewer } = useReviewSession()
const conclusion = ref('')
const settleNote = ref('')
const continueConclusion = ref('')

const handoffTargets = computed<ReviewBasis[]>(() =>
  (props.siblings ?? [])
    .filter((b) => b.id !== props.basis.id && b.valid && (!b.claim || b.claim.state === 'closed'))
    // 优先选择仍无人领取的独立依据
    .sort((a, b) => Number(Boolean(a.claim)) - Number(Boolean(b.claim)) || a.sourceRowId - b.sourceRowId),
)
const targetId = ref('')
if (handoffTargets.value.length) targetId.value = handoffTargets.value[0].id
const targetCode = computed(() => {
  const t = handoffTargets.value.find((b) => b.id === targetId.value)
  return t ? t.sourceCode : '下一依据'
})

const isHolder = computed(() => {
  if (!props.basis.claim || props.basis.claim.state !== 'claimed') return false
  return reviewer.value.trim() !== '' && reviewer.value.trim() === props.basis.claim.holder
})

const claimStateText = computed(() => {
  switch (props.basis.claim?.state) {
    case 'claimed':
      return '已领取 · 办理中（尚未签收）'
    case 'submitted':
      return '已签收'
    case 'closed':
      return '已结清 / 已转办'
    default:
      return ''
  }
})

function formatTime(iso?: string): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return isNaN(d.getTime()) ? iso : d.toLocaleString('zh-CN', { hour12: false })
}

function notify(result: { ok: boolean; message: string }) {
  emit('message', result.message, result.ok)
  if (result.ok) {
    conclusion.value = ''
    settleNote.value = ''
    continueConclusion.value = ''
    emit('changed')
  }
}

function onClaim() {
  notify(claimBasis(props.caseKey, props.basis.id, reviewer.value.trim() || undefined))
}

function onSubmit() {
  notify(submitBasisReview(props.caseKey, props.basis.id, conclusion.value, reviewer.value.trim() || undefined))
}

function onSettle() {
  notify(settleBasis(props.caseKey, props.basis.id, settleNote.value, reviewer.value.trim() || undefined))
}

function onContinue() {
  if (!targetId.value) {
    emit('message', '请选择要接手的目标依据', false)
    return
  }
  notify(
    continueHandoff(props.caseKey, props.basis.id, targetId.value, {
      conclusion: continueConclusion.value || undefined,
      reviewer: reviewer.value.trim() || undefined,
    }),
  )
}
</script>
