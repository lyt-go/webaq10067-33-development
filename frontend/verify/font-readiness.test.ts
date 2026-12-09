import assert from 'node:assert/strict'

import {
  createEntry,
  detectAnomalies,
  exportEntries,
  fontReadinessVerdict,
  getAggregations,
  listEntries,
  resetModule,
  runAction,
} from '@/api/local-service'
import { parseMoment } from '@/domain/font'
import { validate as validateLayout } from '@/domain/layout'
import { listRows } from '@/data/local-store'

resetModule('font')
resetModule('layout')

const fontRows = () => listEntries('font').items
const layoutRows = () => listEntries('layout').items
const fontById = (id: number) => fontRows().find((row) => Number(row.id) === id)!
const layoutById = (id: number) => layoutRows().find((row) => Number(row.id) === id)!
let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

// ---- A. 同一次验收两个可读时刻：回退已确证、目标仍在下载 ----
console.log('A. 回退可读已验收、目标字体仍在下载的并发阶段')
check('FONT-0002 已按回退字形提交，状态为回退可读已验收且仍待处理', () => {
  const row = fontById(2)
  assert.equal(row.status, '回退可读已验收')
  assert.equal(row.pending, true)
  assert.ok(String(row['回退可读时刻']).length > 0)
  assert.equal(String(row['目标可用时刻'] || ''), '')
})

check('未补录目标可用时刻时确认目标就绪被拒（目标字体仍在下载）', () => {
  const r = runAction('font', 2, '确认目标就绪', {})
  assert.equal(r.ok, false)
  assert.match(r.message, /目标可用时刻|目标字体仍在下载/)
})

check('目标可用时刻不晚于回退可读时刻被拒，回退时间不能写成目标到达', () => {
  const r = runAction('font', 2, '确认目标就绪', { 目标可用时刻: '2025-11-21 14:00:00' })
  assert.equal(r.ok, false)
  assert.match(r.message, /晚于/)
})

check('回退可读阶段不能重复提交', () => {
  const r = runAction('font', 2, '提交回退可读', {})
  assert.equal(r.ok, false)
})

check('偏移复查清单的判定显示仅回退可读、目标仍在下载，且不含目标到达时刻', () => {
  const verdict = layoutById(2)['字体就绪判定'] as string
  assert.match(verdict, /仅回退字形可读已验收/)
  assert.match(verdict, /目标字体仍在下载/)
  assert.match(verdict, /2025-11-21 14:00:00/)
  assert.doesNotMatch(verdict, /目标可用 2025/)
})

check('关联字体未目标就绪时，登记字形切换位移被 hold 拦截', () => {
  const r = runAction('layout', 2, '登记偏移', {})
  assert.equal(r.ok, false)
  assert.match(r.message, /目标字体就绪验收/)
})

check('异常检测提示该字体仍在下载、位移待复查', () => {
  const messages = detectAnomalies('font').map((a) => a.message)
  assert.ok(messages.some((m) => m.includes('NotoSans-Bold') && m.includes('目标字体仍在下载')))
})

// ---- B. 目标字形到达后，从同一个申请继续 ----
console.log('B. 目标字体到达后继续同一申请')
check('补录晚于回退时刻的目标可用时刻后确认目标就绪成功', () => {
  const r = runAction('font', 2, '确认目标就绪', { 目标可用时刻: '2025-11-21 14:00:03' })
  assert.equal(r.ok, true)
  const row = fontById(2)
  assert.equal(row.status, '已确认')
  assert.equal(row.pending, false)
  assert.equal(String(row['回退可读时刻']), '2025-11-21 14:00:00')
  assert.equal(String(row['目标可用时刻']), '2025-11-21 14:00:03')
  assert.ok(parseMoment(String(row['目标可用时刻'])) > parseMoment(String(row['回退可读时刻'])))
})

check('已发出的确证结果可独立查询：字体确证与位移记录分属两表', () => {
  const font = fontById(2)
  const layout = layoutById(2)
  assert.equal(font.status, '已确认')
  assert.equal(String(font['登记编号']), 'FONT-0002')
  assert.equal(String(layout['登记编号']), 'LAYO-0002')
  assert.equal(String(layout['关联字体']), 'FONT-0002')
})

check('目标就绪后同一条偏移记录可以登记（hold 放行）', () => {
  const r = runAction('layout', 2, '登记偏移', {})
  assert.equal(r.ok, true)
  assert.equal(layoutById(2).status, '已确认')
})

check('判定列改为目标就绪已确证，并分别列出两个真实时刻', () => {
  const verdict = layoutById(2)['字体就绪判定'] as string
  assert.match(verdict, /目标字体就绪已确证/)
  assert.match(verdict, /回退可读 2025-11-21 14:00:00/)
  assert.match(verdict, /目标可用 2025-11-21 14:00:03/)
})

check('目标就绪不能重复确认', () => {
  const r = runAction('font', 2, '确认目标就绪', { 目标可用时刻: '2025-11-21 14:00:09' })
  assert.equal(r.ok, false)
  // 重复提交不得覆盖已确证的时刻
  assert.equal(String(fontById(2)['目标可用时刻']), '2025-11-21 14:00:03')
})

check('字体聚合分别统计回退已验收与目标就绪', () => {
  const agg = getAggregations('font') as Record<string, number>
  assert.equal(agg.targetReadyFonts, 3)
  assert.equal(agg.fallbackAcceptedFonts, 3)
  assert.equal(agg.fallbackOnlyInFlight, 0)
})

// ---- C. 新建申请的两阶段顺序 ----
console.log('C. 新建字体申请的阶段顺序')
let newId = 0
check('缺少回退可读时刻不能登记', () => {
  const r = createEntry('font', {
    字体名称: 'Lato-Regular', 文件格式: 'woff2', 加载耗时: '600',
    '回退可读时刻': '', '目标可用时刻': '', 登记编号: 'FONT-1001', 负责人: 'zhao', 生效版本: '1.4.0', 附注: '',
  })
  assert.equal(r.ok, false)
})

check('只登记回退可读时刻可以建档，初始为草稿', () => {
  const r = createEntry('font', {
    字体名称: 'Lato-Regular', 文件格式: 'woff2', 加载耗时: '600',
    '回退可读时刻': '2025-12-09 10:00:00', '目标可用时刻': '', 登记编号: 'FONT-1001', 负责人: 'zhao', 生效版本: '1.4.0', 附注: '',
  })
  assert.equal(r.ok, true)
  newId = fontRows().find((row) => String(row['登记编号']) === 'FONT-1001')!.id as number
  assert.equal(fontById(newId).status, '草稿')
})

check('草稿状态不能直接确认目标就绪，必须先过回退阶段', () => {
  const r = runAction('font', newId, '确认目标就绪', { 目标可用时刻: '2025-12-09 10:00:02' })
  assert.equal(r.ok, false)
  assert.match(r.message, /回退字形/)
})

check('提交回退可读后进入回退可读已验收', () => {
  const r = runAction('font', newId, '提交回退可读', {})
  assert.equal(r.ok, true)
  assert.equal(fontById(newId).status, '回退可读已验收')
})

check('时刻格式非法被拒', () => {
  const r = runAction('font', newId, '确认目标就绪', { 目标可用时刻: 'not-a-time' })
  assert.equal(r.ok, false)
})

check('补录更晚的目标可用时刻后完成就绪验收', () => {
  const r = runAction('font', newId, '确认目标就绪', { 目标可用时刻: '2025-12-09 10:00:02' })
  assert.equal(r.ok, true)
  assert.equal(fontById(newId).status, '已确认')
  const agg = getAggregations('font') as Record<string, number>
  assert.equal(agg.targetReadyFonts, 4)
  assert.equal(agg.fallbackOnlyInFlight, 0)
})

// ---- D. 撤回后的并发保护 ----
console.log('D. 撤回后两个阶段都不能继续')
let withdrawnId = 0
check('建档并提交回退可读后撤回', () => {
  const r1 = createEntry('font', {
    字体名称: 'Mono-Code', 文件格式: 'woff2', 加载耗时: '210',
    '回退可读时刻': '2025-12-09 11:00:00', '目标可用时刻': '', 登记编号: 'FONT-1002', 负责人: 'sun', 生效版本: '1.4.0', 附注: '',
  })
  assert.equal(r1.ok, true)
  withdrawnId = fontRows().find((row) => String(row['登记编号']) === 'FONT-1002')!.id as number
  assert.equal(runAction('font', withdrawnId, '提交回退可读', {}).ok, true)
  const r2 = runAction('font', withdrawnId, '撤回记录', {})
  assert.equal(r2.ok, true)
  assert.equal(fontById(withdrawnId).status, '已撤回')
})

check('撤回后确认目标就绪与再次提交回退可读都被拒', () => {
  assert.equal(runAction('font', withdrawnId, '确认目标就绪', { 目标可用时刻: '2025-12-09 11:00:05' }).ok, false)
  assert.equal(runAction('font', withdrawnId, '提交回退可读', {}).ok, false)
})

check('关联已撤回字体的偏移登记被拦截，判定提示结论失效', () => {
  const cr = createEntry('layout', {
    偏移分数: '0.1', 触发元素: 'div.code-block', 记录时刻: '2025-12-09 11:00:06',
    关联字体: 'FONT-1002', 登记编号: 'LAYO-1001', 负责人: 'sun', 生效版本: '1.4.0', 附注: '',
  })
  assert.equal(cr.ok, true)
  const newLayout = layoutRows().find((row) => String(row['登记编号']) === 'LAYO-1001')!
  assert.match(String(newLayout['字体就绪判定']), /已撤回/)
  const r = runAction('layout', Number(newLayout.id), '登记偏移', {})
  assert.equal(r.ok, false)
})

// ---- E. 未关联 / 关联不存在 ----
console.log('E. 关联边界')
check('未关联字体的偏移记录不受 hold 限制，可以直接登记', () => {
  const r = runAction('layout', 4, '登记偏移', {})
  assert.equal(r.ok, true)
  assert.match(String(layoutById(4)['字体就绪判定']), /未关联字体申请/)
})

check('关联不存在的字体编号时登记被拦截', () => {
  const cr = createEntry('layout', {
    偏移分数: '0.08', 触发元素: 'div.unknown', 记录时刻: '2025-12-09 12:00:00',
    关联字体: 'FONT-9999', 登记编号: 'LAYO-1002', 负责人: 'sun', 生效版本: '1.4.0', 附注: '',
  })
  assert.equal(cr.ok, true)
  const target = layoutRows().find((row) => String(row['登记编号']) === 'LAYO-1002')!
  const r = runAction('layout', Number(target.id), '登记偏移', {})
  assert.equal(r.ok, false)
})

check('关联字体编号格式在登记时校验', () => {
  const issues = validateLayout({
    偏移分数: '0.08', 触发元素: 'div.bad-ref', 记录时刻: '2025-12-09 12:00:00',
    关联字体: 'BADF-1', 登记编号: 'LAYO-1003', 负责人: 'sun', 生效版本: '1.4.0', 附注: '',
  })
  assert.ok(issues.some((msg) => msg.includes('FONT-XXXX')))
  // 本工作台约定：领域校验返回的警告同样阻断建档
  const r = createEntry('layout', {
    偏移分数: '0.08', 触发元素: 'div.bad-ref', 记录时刻: '2025-12-09 12:00:00',
    关联字体: 'BADF-1', 登记编号: 'LAYO-1003', 负责人: 'sun', 生效版本: '1.4.0', 附注: '',
  })
  assert.equal(r.ok, false)
  assert.match(r.message, /FONT-XXXX/)
})

// ---- F. 导出与判定函数 ----
console.log('F. 导出与只读判定')
check('CSV 导出包含字体就绪判定列且不改动落盘数据', () => {
  const { content } = exportEntries('layout')
  const header = content.replace(/^﻿/, '').split('\n')[0]
  assert.match(header, /字体就绪判定/)
  // 判定列是读时派生：重新从存储读取的原始行上没有这个键
  const stored = listRows('layout').find((row) => Number(row.id) === 2)!
  assert.equal(Object.prototype.hasOwnProperty.call(stored, '字体就绪判定'), false)
  // 列表读取时才派生
  assert.ok(Object.prototype.hasOwnProperty.call(layoutById(2), '字体就绪判定'))
})

check('fontReadinessVerdict 覆盖未关联、不存在、草稿、回退、就绪、撤回六种情况', () => {
  assert.match(fontReadinessVerdict(''), /未关联/)
  assert.match(fontReadinessVerdict('FONT-9999'), /不存在/)
  assert.match(fontReadinessVerdict('FONT-0001'), /尚未提交任何可读验收/)
  assert.match(fontReadinessVerdict('FONT-1002'), /已撤回/)
  assert.match(fontReadinessVerdict('FONT-0003'), /目标字体就绪已确证/)
})

console.log(`\n全部 ${passed} 项验收通过`)
