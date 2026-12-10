/**
 * 复核依据办理台账（localStorage 持久化）
 *
 * 与各业务模块的 entries 数据分开存放：entries 保存模块原始记录，
 * 本台账只保存「同一份分析」下各异常依据的领取 / 签收 / 结清 / 转办责任，
 * 以及放行记录和处理时间线。依据是否仍然生效始终由 entries 里的源记录
 * 实时计算（见 domain/review-case.ts），台账只负责责任与流转。
 */

export const REVIEW_LEDGER_KEY = 'lab-analysis-desk:review-ledger'

export type ClaimState = 'claimed' | 'submitted' | 'closed'

export interface BasisClaim {
  /** 当前受理复核席 / 复核人（真实责任） */
  holder: string
  /** 领取时间 ISO */
  claimedAt: string
  /** claimed=在办未签收；submitted=已签收结果；closed=已结清/转办 */
  state: ClaimState
  /** 签收的复核结论 */
  conclusion?: string
  /** 签收时间 ISO */
  signedAt?: string
  /** 结清说明 */
  note?: string
  /** 结清时间 ISO */
  settledAt?: string
  /** 若这份在办接手是从另一条依据转来的，记录原依据 id */
  continuationOf?: string
}

export interface CaseEvent {
  id: string
  at: string
  actor: string
  type: 'claim' | 'submit' | 'settle' | 'continue' | 'withdraw' | 'release' | 'reconcile'
  message: string
  basisId?: string
}

export interface ReleasedRecord {
  at: string
  by: string
}

export interface ReviewLedger {
  version: 1
  /** 当前切换到的复核席身份（跨刷新保留） */
  currentReviewer: string
  /** 按依据稳定 id（room:<rowId> / blank:<rowId>）索引的受理责任 */
  claims: Record<string, BasisClaim>
  /** 按分析编号索引的处理时间线 */
  events: Record<string, CaseEvent[]>
  /** 按分析编号索引的放行记录 */
  released: Record<string, ReleasedRecord>
}

const EMPTY_LEDGER: ReviewLedger = {
  version: 1,
  currentReviewer: '',
  claims: {},
  events: {},
  released: {},
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function read(): ReviewLedger {
  if (typeof window === 'undefined' || !window.localStorage) {
    return clone(EMPTY_LEDGER)
  }
  const raw = window.localStorage.getItem(REVIEW_LEDGER_KEY)
  if (!raw) return clone(EMPTY_LEDGER)
  try {
    const parsed = JSON.parse(raw) as Partial<ReviewLedger>
    return {
      ...clone(EMPTY_LEDGER),
      ...parsed,
      version: 1,
      claims: parsed.claims ?? {},
      events: parsed.events ?? {},
      released: parsed.released ?? {},
      currentReviewer: parsed.currentReviewer ?? '',
    }
  } catch {
    return clone(EMPTY_LEDGER)
  }
}

let cache: ReviewLedger | null = null

export function loadLedger(): ReviewLedger {
  if (cache === null) cache = read()
  return cache
}

export function saveLedger(ledger: ReviewLedger): void {
  cache = ledger
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(REVIEW_LEDGER_KEY, JSON.stringify(ledger))
    // 通知同一页面内的复核工作台 / 待办面板刷新
    try {
      window.dispatchEvent(new CustomEvent('review-ledger:changed'))
    } catch {
      // 非浏览器环境（单元测试）没有 CustomEvent 也无妨
    }
  }
}

/** 测试 / 重置用：清空台账 */
export function resetLedger(): ReviewLedger {
  const ledger = clone(EMPTY_LEDGER)
  cache = ledger
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(REVIEW_LEDGER_KEY)
  }
  return ledger
}

export function nowIso(): string {
  return new Date().toISOString()
}

let eventSeq = 0
export function nextEventId(): string {
  eventSeq += 1
  return `evt-${Date.now().toString(36)}-${eventSeq}`
}
