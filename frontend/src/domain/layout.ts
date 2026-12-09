import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'layout'
export const ENTITY = '布局偏移'
export const NAME = '布局偏移'
export const OPERATION_TERM = "登记偏移"
export const FIELDS = ["偏移分数", "触发元素", "记录时刻", "关联字体", "登记编号", "负责人", "生效版本", "附注"]
export const EXTRA_COLUMNS = ["字体就绪判定"]
export const REQUIRED_FIELDS = ["偏移分数", "触发元素", "记录时刻"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"登记偏移": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const warnings: string[] = []
  const cls = parseFloat((values['偏移分数'] || '').trim())
  if (isNaN(cls) || cls < 0 || cls > 1) {
    warnings.push('CLS偏移分数应在0到1之间')
  }
  if (!isNaN(cls) && cls > 0.25) {
    warnings.push('偏移分数>0.25，标记为严重布局偏移')
  }
  const linkedFont = (values['关联字体'] || '').trim()
  if (linkedFont && !/^FONT-\d{4}$/.test(linkedFont)) {
    warnings.push('关联字体编号格式应为FONT-XXXX')
  }
  const registeredId = (values['登记编号'] || '').trim()
  if (registeredId && !/^LAYO-\d{4}$/.test(registeredId)) {
    warnings.push('登记编号格式应为LAYO-XXXX')
  }
  const rows = listRows(MODULE)
  if (registeredId && rows.some(row => row['登记编号'] === registeredId)) {
    warnings.push(`登记编号 ${registeredId} 已被使用`)
  }
  return missing.length ? missing : warnings
}

export function validateCrossModule(values: Record<string, string>): string[] {
  const issues: string[] = []
  const element = (values['触发元素'] || '').trim()
  if (element) {
    const domNodes = listRows('dom')
    if (domNodes.length && !domNodes.some(row => String(row['节点标签'] || '').includes(element))) {
      issues.push(`触发元素"${element}"在DOM节点模块中未找到`)
    }
  }
  // 关联字体必须是字体加载模块里真实存在的申请，复查员依据真实记录判定能否继续测位移
  const linkedFont = (values['关联字体'] || '').trim()
  if (linkedFont && /^FONT-\d{4}$/.test(linkedFont)) {
    const fonts = listRows('font')
    if (fonts.length && !fonts.some(row => String(row['登记编号'] || '') === linkedFont)) {
      issues.push(`关联字体 ${linkedFont} 在字体加载模块中未找到`)
    }
  }
  return issues
}

export function aggregations(rows: EntryRow[]) {
  const scores = rows.map(row => parseFloat(String(row['偏移分数'] || '0'))).filter(v => !isNaN(v))
  const confirmed = rows.filter(row => row.status === '已确认').length
  const severeShifts = scores.filter(v => v > 0.25).length
  const avgScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : 0
  return {
    totalShifts: rows.length,
    confirmedShifts: confirmed,
    severeShifts,
    avgCLS: Math.round(avgScore * 10000) / 10000,
    maxCLS: scores.length ? Math.max(...scores) : 0,
    minCLS: scores.length ? Math.min(...scores) : 0,
    stabilityScore: calcLayoutStability(scores),
  }
}

function calcLayoutStability(scores: number[]): number {
  if (!scores.length) return 100
  const avg = scores.reduce((a, b) => a + b, 0) / scores.length
  return Math.round(Math.max(0, 100 - avg * 100))
}

export function domainSnapshot(rows: EntryRow[]) {
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}聚合快照`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
    aggregations: aggregations(rows),
  }
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export function detectAnomalies(rows: EntryRow[]): { rowId: number; message: string }[] {
  const anomalies: { rowId: number; message: string }[] = []
  for (const row of rows) {
    const cls = parseFloat(String(row['偏移分数'] || ''))
    if (!isNaN(cls) && cls > 0.5) {
      anomalies.push({ rowId: Number(row.id), message: `偏移分数${cls}>0.5，严重布局抖动` })
    }
  }
  return anomalies
}