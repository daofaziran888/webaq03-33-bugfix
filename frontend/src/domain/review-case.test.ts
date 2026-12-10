// @ts-nocheck
/**
 * 复核依据台账：撤回后续处理、双独立依据、领取互斥与在办接手链路断言。
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { saveRows, listRows } from '@/data/local-store'
import { resetLedger } from '@/data/review-ledger-store'
import { runAction } from '@/api/local-service'
import {
  buildReviewCase,
  buildReviewQueue,
  reconcileAnalysisMarks,
  claimBasis,
  submitBasisReview,
  settleBasis,
  continueHandoff,
  releaseCase,
  setCurrentReviewer,
} from './review-case'

function row(over: Record<string, unknown>): any {
  return { id: 1, status: '已确认', pending: false, abnormal: false, ...over }
}

function roomRows(mode: 'single' | 'pair') {
  const rows = [
    row({ id: 1, '房间编号': 'R-OTHER', '温度读数': '24', '湿度读数': '50', '登记编号': 'ROOM-0001' }),
  ]
  if (mode === 'pair') {
    rows.push(
      row({ id: 219, '房间编号': 'R-A', '温度读数': '35.2', '湿度读数': '60', '登记编号': 'ROOM-0219', '记录时间': '2026-12-09 09:00' }),
      row({ id: 220, '房间编号': 'R-A', '温度读数': '27', '湿度读数': '86', '登记编号': 'ROOM-0220', '记录时间': '2026-12-09 09:05' }),
    )
  } else {
    rows.push(
      row({ id: 219, '房间编号': 'R-FILL', '温度读数': '25', '湿度读数': '55', '登记编号': 'ROOM-0219' }),
      row({ id: 220, '房间编号': 'R-A', '温度读数': '28', '湿度读数': '86', '登记编号': 'ROOM-0220', '记录时间': '2026-12-09 09:05' }),
    )
  }
  return rows
}

const anaRow = (abnormal = true) =>
  row({
    id: 100,
    status: '已确认',
    abnormal,
    '样品编号': 'S-ANA',
    '检测值': '12.8',
    '方法编号': 'ANA-1',
    '登记编号': 'ANA-1',
  })

const bl2 = () =>
  row({
    id: 2,
    '空白编号': 'BL-2',
    '检测指标': 'ANA-1',
    '空白值': '0.05',
    '登记编号': 'BL-2',
    abnormal: true,
  })

function seed(opts: { mode?: 'single' | 'pair'; blank?: boolean; review?: any[] } = {}) {
  resetLedger()
  saveRows('room', roomRows(opts.mode ?? 'single'))
  saveRows('analysis', [anaRow(true)])
  saveRows('blank', opts.blank ? [bl2()] : [])
  saveRows('review', opts.review ?? [])
}

function analysisAbnormal() {
  return listRows('analysis').find((a) => a['登记编号'] === 'ANA-1').abnormal
}

beforeEach(() => seed())

describe('撤回后的后续对账', () => {
  it('撤回唯一环境依据后，原分析的残留 abnormal 被清除，依据标注不再适用', () => {
    const before = buildReviewCase('ANA-1')
    expect(before.activeBases.map((b) => b.id)).toContain('room:220')
    expect(analysisAbnormal()).toBe(true)

    const res = runAction('room', 220, '撤回记录')
    expect(res.ok).toBe(true)

    const c = buildReviewCase('ANA-1')
    const env = c.bases.find((b) => b.id === 'room:220')
    expect(env.valid).toBe(false)
    expect(env.validity).toBe('withdrawn')
    expect(env.validityLabel).toContain('不再适用')
    expect(c.activeBases).toHaveLength(0)
    expect(c.status).toBe('待放行')
    expect(c.releasable).toBe(true)
    expect(analysisAbnormal()).toBe(false)
  })

  it('重新执行对账幂等，不会把已清除的标记写回', () => {
    runAction('room', 220, '撤回记录')
    reconcileAnalysisMarks()
    reconcileAnalysisMarks()
    expect(analysisAbnormal()).toBe(false)
  })

  it('BL-2 独立空白仍生效时，撤回环境不会把分析改成可放行，abnormal 保持', () => {
    seed({ blank: true })
    runAction('room', 220, '撤回记录')

    const c = buildReviewCase('ANA-1')
    expect(c.invalidBases.some((b) => b.id === 'room:220')).toBe(true)
    expect(c.activeBases.map((b) => b.sourceCode)).toEqual(['BL-2'])
    expect(c.status).toBe('待核')
    expect(c.releasable).toBe(false)
    expect(c.blockerCodes).toEqual(['BL-2'])
    expect(analysisAbnormal()).toBe(true)

    const release = releaseCase('ANA-1', '复核员甲')
    expect(release.ok).toBe(false)
    expect(release.message).toContain('BL-2')
    expect(buildReviewCase('ANA-1').status).toBe('待核')
  })

  it('同一房间时间相邻的两条环境异常可分别撤回且互不覆盖', () => {
    seed({ mode: 'pair' })
    let c = buildReviewCase('ANA-1')
    expect(c.bases.filter((b) => b.kind === 'room')).toHaveLength(2)

    runAction('room', 220, '撤回记录')
    c = buildReviewCase('ANA-1')
    expect(c.bases.find((b) => b.id === 'room:220').validity).toBe('withdrawn')
    expect(c.bases.find((b) => b.id === 'room:219').validity).toBe('active')
    expect(c.status).toBe('待核')

    runAction('room', 219, '撤回记录')
    c = buildReviewCase('ANA-1')
    expect(c.activeBases).toHaveLength(0)
    expect(c.status).toBe('待放行')
    expect(analysisAbnormal()).toBe(false)
  })

  it('检查队列与案例口径一致，且只收录挂依据的分析', () => {
    seed({ blank: true })
    const queue = buildReviewQueue()
    const ana = queue.find((c) => c.analysisNo === 'ANA-1')
    expect(ana).toBeTruthy()
    expect(ana.bases.length).toBe(2)
  })
})

describe('领取责任互斥与签收', () => {
  beforeEach(() => seed({ blank: true }))

  it('同一依据同一时刻只能由一个复核席受理', () => {
    setCurrentReviewer('复核员甲')
    const c1 = claimBasis('ANA-1', 'room:220')
    expect(c1.ok).toBe(true)
    const c2 = claimBasis('ANA-1', 'room:220', '复核员乙')
    expect(c2.ok).toBe(false)
    expect(c2.message).toContain('复核员甲')
  })

  it('只有真实受理人可以签收，结论与责任人留痕到结果复核', () => {
    claimBasis('ANA-1', 'blank:2', '复核员甲')
    const wrong = submitBasisReview('ANA-1', 'blank:2', '结论', '复核员乙')
    expect(wrong.ok).toBe(false)
    expect(wrong.message).toContain('复核员甲')

    const empty = submitBasisReview('ANA-1', 'blank:2', '   ', '复核员甲')
    expect(empty.ok).toBe(false)

    const ok = submitBasisReview('ANA-1', 'blank:2', '空白复测合格', '复核员甲')
    expect(ok.ok).toBe(true)
    const b = buildReviewCase('ANA-1').bases.find((x) => x.id === 'blank:2')
    expect(b.claim.state).toBe('submitted')
    expect(b.claim.holder).toBe('复核员甲')
    expect(b.claim.conclusion).toBe('空白复测合格')

    const reviewRows = listRows('review').filter((r) => r['分析编号'] === 'ANA-1' && r['复核人'] === '复核员甲')
    expect(reviewRows.length).toBeGreaterThan(0)
  })

  it('全部生效依据签收后才允许放行', () => {
    claimBasis('ANA-1', 'room:220', '甲')
    submitBasisReview('ANA-1', 'room:220', '环境异常已核实', '甲')
    // BL-2 仍未办
    expect(releaseCase('ANA-1', '甲').ok).toBe(false)
    claimBasis('ANA-1', 'blank:2', '乙')
    submitBasisReview('ANA-1', 'blank:2', '空白合格', '乙')
    const r = releaseCase('ANA-1', '乙')
    expect(r.ok).toBe(true)
    expect(buildReviewCase('ANA-1').status).toBe('已放行')
  })
})

describe('撤回时在办接手的两条路径', () => {
  beforeEach(() => seed({ blank: true }))

  it('路径一：原席把同一份在办接手继续用于 BL-2，再由原席签收放行', () => {
    expect(claimBasis('ANA-1', 'room:220', '复核员甲').ok).toBe(true)
    runAction('room', 220, '撤回记录')

    // 环境依据失效但甲仍持有在办
    let c = buildReviewCase('ANA-1')
    const env = c.bases.find((b) => b.id === 'room:220')
    expect(env.valid).toBe(false)
    expect(env.claim.state).toBe('claimed')
    expect(c.openHandoffBases.map((b) => b.id)).toContain('room:220')

    const cont = continueHandoff('ANA-1', 'room:220', 'blank:2', { reviewer: '复核员甲' })
    expect(cont.ok).toBe(true)

    c = buildReviewCase('ANA-1')
    expect(c.bases.find((b) => b.id === 'room:220').claim.state).toBe('closed')
    const bl = c.bases.find((b) => b.id === 'blank:2')
    expect(bl.claim.holder).toBe('复核员甲')
    expect(bl.claim.continuationOf).toBe('room:220')

    // 乙不能同时受理 BL-2
    expect(claimBasis('ANA-1', 'blank:2', '复核员乙').ok).toBe(false)
    // 乙不能替甲提交
    expect(submitBasisReview('ANA-1', 'blank:2', 'x', '复核员乙').ok).toBe(false)

    expect(submitBasisReview('ANA-1', 'blank:2', '接手后复测合格', '复核员甲').ok).toBe(true)
    expect(releaseCase('ANA-1', '复核员甲').ok).toBe(true)
  })

  it('路径二：原席结清环境事项，下一席领取并办结 BL-2', () => {
    expect(claimBasis('ANA-1', 'room:220', '复核员甲').ok).toBe(true)
    runAction('room', 220, '撤回记录')

    // 非受理人不能结清
    expect(settleBasis('ANA-1', 'room:220', undefined, '复核员乙').ok).toBe(false)
    const settled = settleBasis('ANA-1', 'room:220', '环境记录撤回', '复核员甲')
    expect(settled.ok).toBe(true)

    const c1 = buildReviewCase('ANA-1')
    expect(c1.bases.find((b) => b.id === 'room:220').claim.state).toBe('closed')
    expect(c1.bases.find((b) => b.id === 'blank:2').claim).toBeNull()
    // BL-2 仍是实际待办
    expect(c1.status).toBe('待核')

    expect(claimBasis('ANA-1', 'blank:2', '复核员乙').ok).toBe(true)
    expect(submitBasisReview('ANA-1', 'blank:2', '空白已处置', '复核员乙').ok).toBe(true)
    expect(releaseCase('ANA-1', '复核员乙').ok).toBe(true)
  })

  it('目标依据已被他人受理时拒绝转办，保证不同时受理', () => {
    claimBasis('ANA-1', 'room:220', '甲')
    claimBasis('ANA-1', 'blank:2', '乙')
    runAction('room', 220, '撤回记录')
    const r = continueHandoff('ANA-1', 'room:220', 'blank:2', { reviewer: '甲' })
    expect(r.ok).toBe(false)
    expect(r.message).toContain('乙')
    // BL-2 责任仍是乙
    expect(buildReviewCase('ANA-1').bases.find((b) => b.id === 'blank:2').claim.holder).toBe('乙')
  })

  it('播种的结果复核在办行（带依据引用）能被重新识别并继续', () => {
    seed({
      blank: true,
      review: [
        row({
          id: 50,
          status: '待确认',
          '分析编号': 'ANA-1',
          '复核结论': '环境异常复核办理中',
          '复核人': '复核员甲',
          '附注': '依据 room:220（ROOM-0220）',
        }),
      ],
    })
    const c = buildReviewCase('ANA-1')
    const env = c.bases.find((b) => b.id === 'room:220')
    expect(env.claim.holder).toBe('复核员甲')
    expect(env.claim.state).toBe('claimed')
    // BL-2 不应被错挂给甲
    expect(c.bases.find((b) => b.id === 'blank:2').claim).toBeNull()

    runAction('room', 220, '撤回记录')
    const cont = continueHandoff('ANA-1', 'room:220', 'blank:2', { reviewer: '复核员甲' })
    expect(cont.ok).toBe(true)
  })
})
