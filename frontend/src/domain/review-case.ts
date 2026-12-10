/**
 * 分析复核依据台账（跨模块后续处理的核心）
 *
 * 一份分析（如 ANA-1）可能同时挂着多条互相独立的异常依据：
 * - room：温湿度记环境异常（同一房间时间相邻的两条记录也是两条独立依据，
 *   可以分别确认、分别撤回，撤回一条不覆盖另一条）；
 * - blank：空白实验超限（如 BL-2）。
 *
 * 依据是否「仍然生效」只由源记录的当前状态与读数实时推导：
 * - 源记录已「撤回记录」→ 依据失效，原因标注为「已撤回 · 不再适用」，
 *   但历史受理/办理记录保留，原已办依据仍可复核；
 * - 源记录被更正到阈值内 / 状态离开「已确认」→ 依据失效（更正恢复正常）；
 * - 只有仍生效且未办结的依据才能让分析保持「待核」，
 *   只要还有一条独立生效依据（例如 BL-2）未办，整份分析就不可放行。
 *
 * 领取 / 签收 / 结清 / 在办接手都带真实复核席责任与互斥约束，
 * 同一条依据同一时刻只能有一个受理人。
 */

import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow, ActionResult } from '@/data/types'
import { blankExceedance, roomAbnormalReasons } from './cross-module'
import {
  loadLedger,
  saveLedger,
  resetLedger,
  nowIso,
  nextEventId,
  type BasisClaim,
  type CaseEvent,
  type ReviewLedger,
} from '@/data/review-ledger-store'

// =====================================================
// 类型
// =====================================================

export type BasisKind = 'room' | 'blank'
export type BasisValidity = 'active' | 'withdrawn' | 'corrected'
export type CaseStatus = '待核' | '复核中' | '待放行' | '已放行'

export interface ReviewBasis {
  /** 稳定唯一 id：`room:<rowId>` / `blank:<rowId>` */
  id: string
  kind: BasisKind
  sourceModule: 'room' | 'blank'
  sourceRowId: number
  /** 源记录业务编号：房间编号 / 空白编号（如 R-A、BL-2） */
  sourceCode: string
  /** 所属分析编号（ANA-1） */
  analysisNo: string
  title: string
  /** 人类可读的异常原因 */
  reason: string
  /** 源记录当前状态 */
  sourceStatus: string
  /** 源记录的关键时间字段（若有） */
  observedAt: string
  /** 是否仍为真实生效的异常依据 */
  valid: boolean
  validity: BasisValidity
  /** 状态徽标文案 */
  validityLabel: string
  /** 关联强度：explicit=源数据显式关联；broad=沿用跨模块检查的全量影响口径 */
  linkType: 'explicit' | 'broad'
  /** 源行完整数据（明细页展示） */
  sourceRow: EntryRow
  /** 受理责任（台账记录优先；缺失时从结果复核行推导） */
  claim: BasisClaim | null
}

export interface ReviewCase {
  analysisNo: string
  analysisRows: EntryRow[]
  reviewRows: EntryRow[]
  bases: ReviewBasis[]
  activeBases: ReviewBasis[]
  invalidBases: ReviewBasis[]
  /** 仍生效但尚未签收的依据（放行 blockers） */
  openActiveBases: ReviewBasis[]
  /** 源已失效但复核席仍持有在办接手的依据（必须结清或转办） */
  openHandoffBases: ReviewBasis[]
  status: CaseStatus
  /** 是否满足放行条件（不含已放行） */
  releasable: boolean
  releasedAt?: string
  releasedBy?: string
  blockerCodes: string[]
  events: CaseEvent[]
}

// =====================================================
// 标识与关联
// =====================================================

export function basisIdFor(kind: BasisKind, rowId: number | string): string {
  return `${kind}:${Number(rowId)}`
}

const ANALYSIS_NO_FIELDS = ['分析编号', '登记编号', '方法编号'] as const
const ROOM_REF_FIELDS = ['分析编号', '关联分析', '影响分析', '分析记录', '对应分析'] as const
const ROOM_CODE_FIELDS = ['房间编号', '关联房间', '环境房间'] as const
const BASIS_REF_FIELDS = ['依据ID', '关联依据', '依据编号', '复核依据'] as const

function text(value: unknown): string {
  return value === null || value === undefined ? '' : String(value).trim()
}

/** 一条分析记录上所有可能充当「分析编号」的业务号 */
export function analysisNumbers(row: EntryRow): string[] {
  return [...new Set(ANALYSIS_NO_FIELDS.map((f) => text(row[f])).filter(Boolean))]
}

/** 所有存在复核案例的分析编号（分析业务号 + 结果复核行的分析编号） */
export function caseKeys(): string[] {
  const keys = new Set<string>()
  for (const a of listRows('analysis')) {
    for (const no of analysisNumbers(a)) keys.add(no)
  }
  for (const r of listRows('review')) {
    const no = text(r['分析编号'])
    if (no) keys.add(no)
  }
  return [...keys]
}

function analysisRowsFor(analysisNo: string): EntryRow[] {
  return listRows('analysis').filter(
    (a) =>
      analysisNumbers(a).includes(analysisNo) ||
      text(a['样品编号']) === analysisNo ||
      String(a.id) === analysisNo,
  )
}

function rowMentions(row: EntryRow, needle: string): boolean {
  if (!needle) return false
  return Object.values(row).some((v) => typeof v === 'string' && v.includes(needle))
}

/** 温湿度记录与某份分析的关联方式；null 表示不构成该分析的依据 */
function roomLinkType(room: EntryRow, analysisNo: string, analysisRows: EntryRow[]): 'explicit' | 'broad' | null {
  for (const field of ROOM_REF_FIELDS) {
    const ref = text(room[field])
    if (ref && (ref === analysisNo || ref.includes(analysisNo))) return 'explicit'
  }
  const roomCode = text(room['房间编号'])
  if (roomCode) {
    for (const a of analysisRows) {
      for (const field of ROOM_CODE_FIELDS) {
        if (text(a[field]) === roomCode) return 'explicit'
      }
    }
  }
  if (rowMentions(room, analysisNo)) return 'explicit'

  // 兜底口径与 checkRoomAbnormal 一致：读数超标（含已撤回留痕）的已确认/已撤回
  // 温湿度记录影响全部分析。撤回后读数不变，仍可作为「已失效依据」留痕展示。
  const readingBreached = roomAbnormalReasons(room).length > 0
  const state = text(room.status)
  if (readingBreached && (state === '已确认' || state === '已撤回')) return 'broad'
  return null
}

/** 空白记录与某份分析的关联（沿用 checkBlankExceedance 的指标↔方法模糊匹配） */
function blankLinks(blank: EntryRow, analysisNo: string, analysisRows: EntryRow[]): boolean {
  for (const field of ['分析编号', '关联分析', '影响分析', '分析记录']) {
    const ref = text(blank[field])
    if (ref && (ref === analysisNo || ref.includes(analysisNo))) return true
  }
  if (rowMentions(blank, analysisNo)) return true

  const exceed = blankExceedance(blank)
  if (!exceed) return false
  const state = text(blank.status)
  if (state !== '已确认' && state !== '已撤回') return false

  const indicator = exceed.indicator
  for (const a of analysisRows) {
    const methodNo = text(a['方法编号'])
    if (methodNo && indicator && (methodNo.includes(indicator) || indicator.includes(methodNo) || methodNo === indicator)) {
      return true
    }
  }
  if (indicator && (indicator === analysisNo || indicator.includes(analysisNo) || analysisNo.includes(indicator))) {
    return true
  }
  return false
}

// =====================================================
// 依据构造与受理推导
// =====================================================

function roomValidity(room: EntryRow): { validity: BasisValidity; label: string; reasons: string[] } {
  const reasons = roomAbnormalReasons(room)
  const state = text(room.status)
  if (state === '已撤回') {
    return { validity: 'withdrawn', label: '已撤回 · 该项原因不再适用', reasons }
  }
  if (state !== '已确认') {
    return { validity: 'corrected', label: `状态「${state}」· 不再参与异常判定`, reasons }
  }
  if (reasons.length > 0) {
    return { validity: 'active', label: '仍生效', reasons }
  }
  return { validity: 'corrected', label: '读数已恢复正常 · 依据失效', reasons: [] }
}

function blankValidity(blank: EntryRow): { validity: BasisValidity; label: string; value: number | null } {
  const exceed = blankExceedance(blank)
  const state = text(blank.status)
  if (state === '已撤回') {
    return { validity: 'withdrawn', label: '已撤回 · 该项原因不再适用', value: exceed?.value ?? null }
  }
  if (state !== '已确认') {
    return { validity: 'corrected', label: `状态「${state}」· 不再参与异常判定`, value: exceed?.value ?? null }
  }
  if (exceed) return { validity: 'active', label: '仍生效', value: exceed.value }
  return { validity: 'corrected', label: '空白值已回落 · 依据失效', value: null }
}

/** 一条结果复核行的全部文本（用于判断它指向哪条依据） */
function reviewRowHaystack(row: EntryRow): string {
  return Object.values(row)
    .filter((v): v is string => typeof v === 'string')
    .join(' ')
}

/** 判断结果复核行是否明确指向某条依据（依据 id / 业务编号 / 源记录登记编号） */
function reviewRowReferencesBasis(row: EntryRow, basis: ReviewBasis): boolean {
  const hay = reviewRowHaystack(row)
  const codes = new Set<string>([
    basis.id, // room:220 / blank:2
    basis.sourceCode, // R-A / BL-2
    text(basis.sourceRow['登记编号']), // ROOM-0220 / BL-2
  ])
  for (const code of codes) {
    if (code && hay.includes(code)) return true
  }
  // 结构化的依据引用字段
  return BASIS_REF_FIELDS.some((f) => {
    const v = text(row[f])
    return !!v && (v === basis.id || v === basis.sourceCode || v === text(basis.sourceRow['登记编号']))
  })
}

function claimFromReviewRow(hit: EntryRow): BasisClaim {
  const confirmed = text(hit.status) === '已确认'
  return {
    holder: text(hit['复核人']),
    claimedAt: text(hit['登记时间']) || nowIso(),
    state: confirmed ? 'submitted' : 'claimed',
    conclusion: confirmed ? text(hit['复核结论']) || undefined : undefined,
    signedAt: confirmed ? nowIso() : undefined,
    note: text(hit['附注']) || undefined,
  }
}

/**
 * 联合解析所有依据的受理责任：
 * 1) 台账记录永远优先（UI 办理后的权威状态）；
 * 2) 结果复核行里显式引用了某条依据（依据 id / 编号 / 登记编号）→ 归属该依据，
 *    且一行只归属一次，避免把环境依据的在办行错挂到 BL-2；
 * 3) 完全没有引用信息的播种在办行，按「环境/温湿度/房间」「空白」关键字
 *    归到唯一同类依据；
 * 4) 仍无法区分时不做猜测（案例级在办信息仍可在时间线/复核行中核对）。
 */
function resolveBasisClaims(bases: ReviewBasis[], reviewRows: EntryRow[], ledger: ReviewLedger): void {
  const usedReviewIds = new Set<number>()

  // 1) 台账权威
  for (const b of bases) {
    const lc = ledger.claims[b.id]
    if (lc) b.claim = { ...lc }
  }

  const hasLedger = (b: ReviewBasis) => !!ledger.claims[b.id]

  // 2) 显式引用匹配（按依据顺序贪心占用复核行）
  for (const b of bases) {
    if (hasLedger(b) || b.claim) continue
    const hit = reviewRows.find((r) => !usedReviewIds.has(Number(r.id)) && reviewRowReferencesBasis(r, b))
    if (hit && text(hit['复核人']).trim()) {
      b.claim = claimFromReviewRow(hit)
      usedReviewIds.add(Number(hit.id))
    }
  }

  // 3) 关键字归到唯一同类依据
  for (const b of bases) {
    if (hasLedger(b) || b.claim) continue
    const kindKeywords = b.kind === 'room' ? ['温湿度', '环境', '房间'] : ['空白']
    const sameKindCount = bases.filter((x) => x.kind === b.kind).length
    if (sameKindCount !== 1) continue
    const hit = reviewRows.find(
      (r) =>
        !usedReviewIds.has(Number(r.id)) &&
        text(r['复核人']).trim() !== '' &&
        text(r.status) !== '已确认' &&
        kindKeywords.some((kw) => reviewRowHaystack(r).includes(kw)),
    )
    if (hit) {
      b.claim = claimFromReviewRow(hit)
      usedReviewIds.add(Number(hit.id))
    }
  }
}

function makeRoomBasis(room: EntryRow, analysisNo: string, linkType: 'explicit' | 'broad'): ReviewBasis {
  const v = roomValidity(room)
  const code = text(room['房间编号']) || `ROOM-${room.id}`
  const reasonText = v.reasons.join('、') || '环境读数异常'
  return {
    id: basisIdFor('room', Number(room.id)),
    kind: 'room',
    sourceModule: 'room',
    sourceRowId: Number(room.id),
    sourceCode: code,
    analysisNo,
    title: `温湿度异常 · 房间 ${code}`,
    reason: reasonText,
    sourceStatus: text(room.status),
    observedAt: text(room['记录时间']) || text(room['采样时间']) || text(room['日期']),
    valid: v.validity === 'active',
    validity: v.validity,
    validityLabel: v.label,
    linkType,
    sourceRow: room,
    claim: null,
  }
}

function makeBlankBasis(blank: EntryRow, analysisNo: string): ReviewBasis {
  const v = blankValidity(blank)
  const code = text(blank['空白编号']) || `BLANK-${blank.id}`
  const indicator = text(blank['检测指标'])
  return {
    id: basisIdFor('blank', Number(blank.id)),
    kind: 'blank',
    sourceModule: 'blank',
    sourceRowId: Number(blank.id),
    sourceCode: code,
    analysisNo,
    title: `空白超限 · ${code}${indicator ? `（${indicator}）` : ''}`,
    reason: v.value !== null ? `空白值 ${v.value} 超过限值 0.01` : '空白值异常',
    sourceStatus: text(blank.status),
    observedAt: text(blank['记录时间']) || text(blank['日期']),
    valid: v.validity === 'active',
    validity: v.validity,
    validityLabel: v.label,
    linkType: 'explicit',
    sourceRow: blank,
    claim: null,
  }
}

// =====================================================
// 案例组装
// =====================================================

export function buildReviewCase(analysisNo: string): ReviewCase | null {
  const key = text(analysisNo)
  if (!key) return null
  const ledger = loadLedger()
  const analysisRows = analysisRowsFor(key)
  const reviewRows = listRows('review').filter((r) => text(r['分析编号']) === key)

  const bases: ReviewBasis[] = []

  const rooms = listRows('room')
  for (const room of rooms) {
    const link = roomLinkType(room, key, analysisRows)
    if (!link) continue
    bases.push(makeRoomBasis(room, key, link))
  }

  for (const blank of listRows('blank')) {
    if (!blankLinks(blank, key, analysisRows)) continue
    bases.push(makeBlankBasis(blank, key))
  }

  if (bases.length === 0 && reviewRows.length === 0 && !ledger.released[key] && !ledger.events[key]?.length) {
    return null
  }

  // 受理责任：台账优先，其次从结果复核行联合推导（避免跨依据错挂）
  resolveBasisClaims(bases, reviewRows, ledger)

  const activeBases = bases.filter((b) => b.valid)
  const invalidBases = bases.filter((b) => !b.valid)
  const openActiveBases = activeBases.filter((b) => !b.claim || b.claim.state !== 'submitted')
  const openHandoffBases = bases.filter((b) => b.claim && b.claim.state === 'claimed')
  const released = ledger.released[key]

  let status: CaseStatus
  if (released) {
    status = '已放行'
  } else if (openActiveBases.length === 0 && openHandoffBases.length === 0 && bases.length > 0) {
    status = '待放行'
  } else if (openHandoffBases.length > 0) {
    // 有依据正被某复核席受理（含源已撤回但在办尚未结清/转办的情况）
    status = '复核中'
  } else {
    status = '待核'
  }

  return {
    analysisNo: key,
    analysisRows,
    reviewRows,
    bases,
    activeBases,
    invalidBases,
    openActiveBases,
    openHandoffBases,
    status,
    releasable: !released && openActiveBases.length === 0 && openHandoffBases.length === 0 && bases.length > 0,
    releasedAt: released?.at,
    releasedBy: released?.by,
    blockerCodes: openActiveBases.map((b) => b.sourceCode),
    events: ledger.events[key] ? [...ledger.events[key]].reverse() : [],
  }
}

/** 复核工作台队列：只列真正挂着异常依据（或已有办理记录）的分析 */
export function buildReviewQueue(): ReviewCase[] {
  return caseKeys()
    .map((key) => buildReviewCase(key))
    .filter((c): c is ReviewCase => c !== null && (c.bases.length > 0 || c.events.length > 0 || !!c.releasedAt))
    .sort((a, b) => {
      const rank = (c: ReviewCase) => (c.status === '已放行' ? 3 : c.status === '待放行' ? 2 : c.status === '复核中' ? 1 : 0)
      return rank(b) - rank(a) || a.analysisNo.localeCompare(b.analysisNo)
    })
}

/** 明细页「本次更正」应聚焦的依据：显式 focus > 清单最后一条环境记录（id 最大）> 第一条 */
export function pickFocusBasis(c: ReviewCase, focusId?: string | null): ReviewBasis | null {
  if (focusId) {
    const hit = c.bases.find((b) => b.id === focusId || b.sourceCode === focusId || `room:${focusId}` === b.id || `blank:${focusId}` === b.id)
    if (hit) return hit
  }
  const rooms = c.bases.filter((b) => b.kind === 'room').sort((a, b) => b.sourceRowId - a.sourceRowId)
  if (rooms.length) return rooms[0]
  return c.bases[0] ?? null
}

/** 反查某条源记录属于哪个案例（行内入口用） */
export function caseKeyForSource(moduleKey: 'room' | 'blank', rowId: number): string | null {
  const id = basisIdFor(moduleKey, rowId)
  for (const c of buildReviewQueue()) {
    if (c.bases.some((b) => b.id === id)) return c.analysisNo
  }
  return null
}

// =====================================================
// 标记对账：撤回 / 更正后清掉分析上的残留异常
// =====================================================

export interface ReconcileReport {
  cases: number
  analysisRowsChanged: number
  cleared: string[]
  kept: string[]
}

/**
 * 按当前仍生效的依据重算所有分析行的 abnormal 标记。
 * 没有任何生效依据的分析会清掉历史「被标记」残留；
 * 仍挂着独立生效依据（如 BL-2）的分析保持异常。
 */
export function reconcileAnalysisMarks(): ReconcileReport {
  const cases = buildReviewQueue()
  const activeByAnalysisId = new Map<number, boolean>()
  const cleared: string[] = []
  const kept: string[] = []

  for (const c of cases) {
    const hasActive = c.activeBases.length > 0
    for (const a of c.analysisRows) {
      const id = Number(a.id)
      activeByAnalysisId.set(id, (activeByAnalysisId.get(id) ?? false) || hasActive)
      if (hasActive) kept.push(c.analysisNo)
      else cleared.push(c.analysisNo)
    }
  }

  const rows = listRows('analysis')
  let changed = 0
  const next = rows.map((row) => {
    const id = Number(row.id)
    if (!activeByAnalysisId.has(id)) return row
    const desired = activeByAnalysisId.get(id) === true
    if (Boolean(row.abnormal) === desired) return row
    changed += 1
    return { ...row, abnormal: desired }
  })
  if (changed > 0) saveRows('analysis', next)

  return { cases: cases.length, analysisRowsChanged: changed, cleared: [...new Set(cleared)], kept: [...new Set(kept)] }
}

// =====================================================
// 台账事件与结果复核行留痕
// =====================================================

function ledger(): ReviewLedger {
  return loadLedger()
}

function addEvent(analysisNo: string, event: Omit<CaseEvent, 'id' | 'at'>): CaseEvent {
  const l = ledger()
  const full: CaseEvent = { ...event, id: nextEventId(), at: nowIso() }
  const list = l.events[analysisNo] ?? []
  list.push(full)
  l.events[analysisNo] = list
  saveLedger(l)
  return full
}

/** 把办理动作同步成一条「结果复核」记录，使复核页面与台账一致、原已办可复核 */
function appendReviewRecord(
  analysisNo: string,
  basis: ReviewBasis | null,
  actor: string,
  conclusion: string,
  status: string,
  extra: Record<string, string> = {},
): void {
  const rows = listRows('review')
  const id = Math.max(0, ...rows.map((r) => Number(r.id) || 0)) + 1
  const row: EntryRow = {
    id,
    status,
    pending: status !== '已确认',
    abnormal: status !== '已确认',
    分析编号: analysisNo,
    复核结论: conclusion,
    复核人: actor,
    登记编号: `REV-${analysisNo}-${id}`,
    负责人: actor,
    生效版本: 'v1',
    附注: basis ? `依据 ${basis.id}（${basis.sourceCode}）` : '复核依据台',
    依据ID: basis?.id ?? '',
    依据编号: basis?.sourceCode ?? '',
    ...extra,
  }
  saveRows('review', [...rows, row])
}

function fail(message: string): ActionResult {
  return { ok: false, message }
}

function findBasis(c: ReviewCase, basisId: string): ReviewBasis | undefined {
  return c.bases.find((b) => b.id === basisId)
}

/** 把从结果复核行推导出来的受理关系固化进台账，后续流转以台账为准 */
function promoteDerivedClaim(l: ReviewLedger, b: ReviewBasis): BasisClaim | null {
  if (l.claims[b.id]) return l.claims[b.id]
  if (!b.claim) return null
  l.claims[b.id] = { ...b.claim }
  return l.claims[b.id]
}

// =====================================================
// 复核席身份
// =====================================================

export function setCurrentReviewer(name: string): void {
  const l = ledger()
  l.currentReviewer = name.trim()
  saveLedger(l)
}

export function getCurrentReviewer(): string {
  return ledger().currentReviewer
}

// =====================================================
// 动作：领取 / 签收 / 结清 / 在办接手 / 放行
// =====================================================

/** 领取一条生效依据；同一依据已有受理人时拒绝（互斥） */
export function claimBasis(analysisNo: string, basisId: string, reviewer?: string): ActionResult {
  const c = buildReviewCase(analysisNo)
  if (!c) return fail(`没有找到分析 ${analysisNo} 的复核案例`)
  const b = findBasis(c, basisId)
  if (!b) return fail('没有找到对应的复核依据')
  const actor = (reviewer ?? getCurrentReviewer()).trim()
  if (!actor) return fail('请先填写当前复核席（复核人）再领取')
  if (!b.valid) return fail(`该依据已${b.validityLabel}，无需领取`)
  if (b.claim && (b.claim.state === 'claimed' || b.claim.state === 'submitted')) {
    return fail(`「${b.sourceCode}」已由 ${b.claim.holder} 受理，不能重复受理`)
  }

  const l = ledger()
  l.claims[b.id] = { holder: actor, claimedAt: nowIso(), state: 'claimed' }
  saveLedger(l)
  addEvent(analysisNo, { actor, type: 'claim', basisId: b.id, message: `${actor} 领取了${b.title}` })
  appendReviewRecord(analysisNo, b, actor, `复核受理中：${b.title}`, '待确认')
  reconcileAnalysisMarks()
  return { ok: true, message: `${actor} 已领取「${b.sourceCode}」复核依据` }
}

/** 签收某条依据的复核结果；只有真实受理人可以提交 */
export function submitBasisReview(
  analysisNo: string,
  basisId: string,
  conclusion: string,
  reviewer?: string,
): ActionResult {
  const c = buildReviewCase(analysisNo)
  if (!c) return fail(`没有找到分析 ${analysisNo} 的复核案例`)
  const b = findBasis(c, basisId)
  if (!b) return fail('没有找到对应的复核依据')
  const actor = (reviewer ?? getCurrentReviewer()).trim()
  if (!actor) return fail('请先填写当前复核席（复核人）')
  const text2 = conclusion.trim()
  if (!text2) return fail('请填写复核结论后再签收')
  if (!b.claim) return fail(`「${b.sourceCode}」尚未被领取，请先领取`)
  if (b.claim.holder !== actor) {
    return fail(`「${b.sourceCode}」由 ${b.claim.holder} 受理，只有受理复核席可以提交`)
  }
  if (b.claim.state === 'submitted') return fail(`「${b.sourceCode}」的复核结果已签收`)

  const l = ledger()
  const claim = promoteDerivedClaim(l, b) ?? b.claim
  claim.state = 'submitted'
  claim.conclusion = text2
  claim.signedAt = nowIso()
  l.claims[b.id] = claim
  saveLedger(l)
  addEvent(analysisNo, { actor, type: 'submit', basisId: b.id, message: `${actor} 签收「${b.sourceCode}」复核结果：${text2}` })
  appendReviewRecord(analysisNo, b, actor, text2, '已确认')
  reconcileAnalysisMarks()
  return { ok: true, message: `「${b.sourceCode}」复核结果已由 ${actor} 签收` }
}

/**
 * 结清一条因源记录撤回 / 更正而失效、但复核席仍在办理的依据。
 * 结清后该事项不再作为放行依据，责任记录保留可复核。
 */
export function settleBasis(analysisNo: string, basisId: string, note?: string, reviewer?: string): ActionResult {
  const c = buildReviewCase(analysisNo)
  if (!c) return fail(`没有找到分析 ${analysisNo} 的复核案例`)
  const b = findBasis(c, basisId)
  if (!b) return fail('没有找到对应的复核依据')
  const actor = (reviewer ?? getCurrentReviewer()).trim()
  if (!actor) return fail('请先填写当前复核席（复核人）')
  if (b.valid) return fail(`「${b.sourceCode}」仍生效，请正常提交复核结论，不能结清`)
  if (!b.claim || b.claim.state === 'submitted') {
    return fail(`「${b.sourceCode}」没有在办受理事项需要结清`)
  }
  if (b.claim.holder !== actor) {
    return fail(`「${b.sourceCode}」在办事项由 ${b.claim.holder} 持有，只能由原受理席结清`)
  }

  const l = ledger()
  const claim = promoteDerivedClaim(l, b) ?? b.claim
  claim.state = 'closed'
  claim.settledAt = nowIso()
  claim.note = note?.trim() || `源记录${b.sourceStatus === '已撤回' ? '已撤回' : '已更正'}，该原因不再适用，环境事项结清`
  l.claims[b.id] = claim
  saveLedger(l)
  addEvent(analysisNo, { actor, type: 'settle', basisId: b.id, message: `${actor} 结清「${b.sourceCode}」：${claim.note}` })
  appendReviewRecord(analysisNo, b, actor, `事项结清：${claim.note}`, '已确认')
  reconcileAnalysisMarks()
  return { ok: true, message: `「${b.sourceCode}」事项已由 ${actor} 结清` }
}

/**
 * 把原在办接手继续用于另一条仍生效的独立依据（典型：环境依据撤回后，
 * 原复核席把同一份在办接手转到尚无人领的 BL-2）。
 *
 * - 原依据的受理关系结清留痕；
 * - 目标依据的受理人记为同一复核席，并带 continuationOf 血缘；
 * - 目标依据若已被他人受理则拒绝（不能双方同时受理同一条依据）。
 * 若同时给出 conclusion，则转办后直接以该身份签收目标依据。
 */
export function continueHandoff(
  analysisNo: string,
  fromBasisId: string,
  toBasisId: string,
  options: { conclusion?: string; reviewer?: string } = {},
): ActionResult {
  const c = buildReviewCase(analysisNo)
  if (!c) return fail(`没有找到分析 ${analysisNo} 的复核案例`)
  const from = findBasis(c, fromBasisId)
  const to = findBasis(c, toBasisId)
  if (!from || !to) return fail('转办依据不存在')
  if (from.id === to.id) return fail('不能把接手转到同一条依据')
  const actor = (options.reviewer ?? getCurrentReviewer()).trim()
  if (!actor) return fail('请先填写当前复核席（复核人）')
  if (!from.claim || from.claim.state !== 'claimed') {
    return fail(`「${from.sourceCode}」没有可继续的在办接手`)
  }
  if (from.claim.holder !== actor) {
    return fail(`「${from.sourceCode}」的在办接手由 ${from.claim.holder} 持有，只有原受理席可以继续`)
  }
  if (!to.valid) return fail(`目标依据「${to.sourceCode}」已不生效，不能接手`)
  if (to.claim && (to.claim.state === 'claimed' || to.claim.state === 'submitted')) {
    return fail(`「${to.sourceCode}」已由 ${to.claim.holder} 受理，不能双方同时受理`)
  }

  const l = ledger()
  const fromClaim = promoteDerivedClaim(l, from) ?? from.claim!
  fromClaim.state = 'closed'
  fromClaim.settledAt = nowIso()
  fromClaim.note = `在办接手继续用于 ${to.sourceCode}`
  l.claims[from.id] = fromClaim

  l.claims[to.id] = {
    holder: actor,
    claimedAt: nowIso(),
    state: 'claimed',
    continuationOf: from.id,
  }
  saveLedger(l)

  addEvent(analysisNo, {
    actor,
    type: 'continue',
    basisId: to.id,
    message: `${actor} 将「${from.sourceCode}」的同一份在办接手继续用于「${to.sourceCode}」`,
  })
  appendReviewRecord(analysisNo, to, actor, `在办接手自「${from.sourceCode}」转入，复核受理中`, '待确认', {
    依据ID: to.id,
    依据编号: to.sourceCode,
  })
  reconcileAnalysisMarks()

  if (options.conclusion && options.conclusion.trim()) {
    return submitBasisReview(analysisNo, to.id, options.conclusion, actor)
  }
  return { ok: true, message: `在办接手已由 ${actor} 继续用于「${to.sourceCode}」` }
}

/** 放行整份分析：所有仍生效依据均已签收、所有失效依据的在办事项均已结清 */
export function releaseCase(analysisNo: string, reviewer?: string): ActionResult {
  const c = buildReviewCase(analysisNo)
  if (!c) return fail(`没有找到分析 ${analysisNo} 的复核案例`)
  const actor = (reviewer ?? getCurrentReviewer()).trim() || '复核席'
  if (c.status === '已放行') return { ok: true, message: `分析 ${analysisNo} 已放行，无需重复操作` }
  if (!c.releasable) {
    const parts: string[] = []
    if (c.blockerCodes.length) parts.push(`仍有生效依据未签收：${c.blockerCodes.join('、')}`)
    const openHandoffs = c.openHandoffBases.map((b) => b.sourceCode)
    if (openHandoffs.length) parts.push(`失效依据的在办事项未结清：${openHandoffs.join('、')}`)
    return fail(`分析 ${analysisNo} 暂不可放行：${parts.join('；')}`)
  }

  const l = ledger()
  l.released[analysisNo] = { at: nowIso(), by: actor }
  saveLedger(l)
  addEvent(analysisNo, { actor, type: 'release', message: `${actor} 放行分析 ${analysisNo}` })
  appendReviewRecord(analysisNo, null, actor, `复核通过，分析 ${analysisNo} 准予放行`, '已确认')
  reconcileAnalysisMarks()
  return { ok: true, message: `分析 ${analysisNo} 已由 ${actor} 放行` }
}

/** 源记录动作（撤回等）后的留痕与对账入口，由 local-service 统一调用 */
export function noteSourceAction(moduleKey: 'room' | 'blank', rowId: number, action: string): void {
  const id = basisIdFor(moduleKey, rowId)
  const verb = action.includes('撤回') ? 'withdraw' : 'reconcile'
  for (const c of buildReviewQueue()) {
    const basis = c.bases.find((b) => b.id === id)
    if (!basis) continue
    addEvent(c.analysisNo, {
      actor: '实验员',
      type: verb,
      basisId: basis.id,
      message:
        verb === 'withdraw'
          ? `实验员撤回了源记录「${basis.sourceCode}」，该环境/空白原因不再适用`
          : `源记录「${basis.sourceCode}」执行了「${action}」，依据状态已重新核对`,
    })
  }
  reconcileAnalysisMarks()
}

/** 测试 / 重置：清空台账并把分析标记按当前数据重算 */
export function resetReviewWorkflow(): void {
  resetLedger()
  reconcileAnalysisMarks()
}
