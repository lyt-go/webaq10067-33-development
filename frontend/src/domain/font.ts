import type { EntryRow } from '@/data/types'
import { listRows } from '@/data/local-store'

export const MODULE = 'font'
export const ENTITY = '字体加载'
export const NAME = '字体加载'
export const OPERATION_TERM = "确认目标就绪"
export const FIELDS = ["字体名称", "文件格式", "加载耗时", "回退可读时刻", "目标可用时刻", "登记编号", "负责人", "生效版本", "附注"]
export const REQUIRED_FIELDS = ["字体名称", "文件格式", "加载耗时", "回退可读时刻"]
export const FALLBACK_STATUS = '回退可读已验收'
export const READY_STATUS = '已确认'
export const STATUS_ORDER = ["草稿", FALLBACK_STATUS, READY_STATUS, "已撤回"]
export const ACTION_RULES: Record<string, string> = {
  "提交回退可读": FALLBACK_STATUS,
  "确认目标就绪": READY_STATUS,
  "撤回记录": "已撤回",
}

const VALID_FORMATS = ['woff2', 'woff', 'ttf', 'otf', 'eot', 'svg']
// 时刻格式：YYYY-MM-DD HH:mm:ss，与其它模块的记录时刻保持一致
const MOMENT_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

export function parseMoment(value: string): number {
  if (!MOMENT_PATTERN.test(value)) return NaN
  return new Date(value.replace(' ', 'T')).getTime()
}

export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const warnings: string[] = []
  const format = (values['文件格式'] || '').trim().toLowerCase()
  if (format && !VALID_FORMATS.includes(format)) {
    warnings.push(`文件格式应为${VALID_FORMATS.join(',')}之一`)
  }
  const cost = parseInt((values['加载耗时'] || '').trim(), 10)
  if (isNaN(cost) || cost < 0) warnings.push('加载耗时必须为非负整数')
  if (!isNaN(cost) && cost > 5000) warnings.push('字体加载耗时超过5秒，可能影响渲染')

  const fallbackMoment = (values['回退可读时刻'] || '').trim()
  if (fallbackMoment && isNaN(parseMoment(fallbackMoment))) {
    warnings.push('回退可读时刻格式应为YYYY-MM-DD HH:mm:ss')
  }
  const targetMoment = (values['目标可用时刻'] || '').trim()
  if (targetMoment && isNaN(parseMoment(targetMoment))) {
    warnings.push('目标可用时刻格式应为YYYY-MM-DD HH:mm:ss')
  }
  if (fallbackMoment && targetMoment && !isNaN(parseMoment(fallbackMoment)) && !isNaN(parseMoment(targetMoment))) {
    if (parseMoment(targetMoment) <= parseMoment(fallbackMoment)) {
      warnings.push('目标可用时刻必须晚于回退可读时刻，不能把回退字形的可读时间记成目标字体到达时间')
    }
  } else if (targetMoment && !fallbackMoment) {
    warnings.push('登记目标可用时刻前必须先登记回退可读时刻')
  }

  const registeredId = (values['登记编号'] || '').trim()
  if (registeredId && !/^FONT-\d{4}$/.test(registeredId)) {
    warnings.push('登记编号格式应为FONT-XXXX')
  }
  const rows = listRows(MODULE)
  if (registeredId && rows.some(row => row['登记编号'] === registeredId)) {
    warnings.push(`登记编号 ${registeredId} 已被使用`)
  }
  return missing.length ? missing : warnings
}

export function validateCrossModule(values: Record<string, string>): string[] {
  const issues: string[] = []
  const fontName = (values['字体名称'] || '').trim()
  if (fontName) {
    const caches = listRows('cache')
    if (caches.length && !caches.some(row => String(row['资源路径'] || '').includes(fontName))) {
      issues.push(`字体"${fontName}"在缓存策略模块中未找到`)
    }
  }
  return issues
}

/** 动作前置守卫：两阶段并发时各自只接受自己阶段的真实记录 */
export function guardAction(action: string, row: EntryRow): string | null {
  const fallbackMoment = String(row['回退可读时刻'] || '').trim()
  const targetMoment = String(row['目标可用时刻'] || '').trim()
  if (action === '提交回退可读') {
    if (row.status === FALLBACK_STATUS) {
      return '该字体申请已按回退字形完成首屏验收，不能重复提交回退可读'
    }
    if (row.status === READY_STATUS) {
      return '该字体申请已完成目标字体就绪验收，回退可读阶段已确证，无需再提交'
    }
    if (row.status === '已撤回') {
      return '已撤回的字体申请不能再提交回退可读'
    }
    if (!fallbackMoment || isNaN(parseMoment(fallbackMoment))) {
      return '缺少有效的回退可读时刻，不能按回退状态完成首屏验收'
    }
    return null
  }
  if (action === '确认目标就绪') {
    if (row.status === READY_STATUS) {
      return '目标字体就绪已确证，不能重复确认'
    }
    if (row.status === '已撤回') {
      return '已撤回的字体申请不能再确认目标就绪'
    }
    if (row.status !== FALLBACK_STATUS) {
      return '必须先按回退字形提交首屏可读验收，才能确认目标字体可用'
    }
    if (!targetMoment || isNaN(parseMoment(targetMoment))) {
      return '缺少有效的目标可用时刻，目标字体仍在下载，不能确认就绪'
    }
    if (!fallbackMoment || isNaN(parseMoment(fallbackMoment))) {
      return '缺少回退可读时刻记录，无法核对两个可读时刻的先后'
    }
    if (parseMoment(targetMoment) <= parseMoment(fallbackMoment)) {
      return '目标可用时刻必须晚于回退可读时刻，回退可读时间不能写成目标字体到达时间'
    }
    return null
  }
  return null
}

export function aggregations(rows: EntryRow[]) {
  let totalCost = 0
  const formatDist: Record<string, number> = {}
  for (const row of rows) {
    const cost = parseInt(String(row['加载耗时'] || '0'), 10)
    totalCost += isNaN(cost) ? 0 : cost
    const fmt = String(row['文件格式'] || 'unknown')
    formatDist[fmt] = (formatDist[fmt] || 0) + 1
  }
  const fallbackAccepted = rows.filter(row => row.status === FALLBACK_STATUS || row.status === READY_STATUS).length
  const targetReady = rows.filter(row => row.status === READY_STATUS).length
  const inFlight = rows.filter(row => row.status === FALLBACK_STATUS).length
  const slowFonts = rows.filter(row => {
    const cost = parseInt(String(row['加载耗时'] || '0'), 10)
    return !isNaN(cost) && cost > 3000
  }).length
  return {
    totalLoadMs: totalCost,
    avgLoadMs: rows.length ? Math.round(totalCost / rows.length) : 0,
    fallbackAcceptedFonts: fallbackAccepted,
    targetReadyFonts: targetReady,
    fallbackOnlyInFlight: inFlight,
    slowFonts,
    formatDistribution: formatDist,
    uniqueFonts: new Set(rows.map(row => String(row['字体名称'] || ''))).size,
    fontLoadScore: calcFontLoadScore(rows),
  }
}

function calcFontLoadScore(rows: EntryRow[]): number {
  if (!rows.length) return 0
  let totalCost = 0
  for (const row of rows) {
    const cost = parseInt(String(row['加载耗时'] || '0'), 10)
    totalCost += isNaN(cost) ? 0 : cost
  }
  const avgCost = totalCost / rows.length
  return Math.round(Math.max(0, 100 - avgCost / 10))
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
    const cost = parseInt(String(row['加载耗时'] || '0'), 10)
    if (!isNaN(cost) && cost > 10000) {
      anomalies.push({ rowId: Number(row.id), message: `字体${row['字体名称']}加载耗时超过10秒` })
    }
    const format = String(row['文件格式'] || '').toLowerCase()
    if (format === 'ttf') {
      anomalies.push({ rowId: Number(row.id), message: `字体${row['字体名称']}使用TTF格式，建议升级为WOFF2` })
    }
    if (row.status === FALLBACK_STATUS) {
      anomalies.push({
        rowId: Number(row.id),
        message: `字体${row['字体名称']}已按回退字形完成首屏验收，目标字体仍在下载，字形切换位移待目标就绪后复查`,
      })
    }
    const fallbackMoment = String(row['回退可读时刻'] || '').trim()
    const targetMoment = String(row['目标可用时刻'] || '').trim()
    if (fallbackMoment && targetMoment && !isNaN(parseMoment(fallbackMoment)) && !isNaN(parseMoment(targetMoment))
      && parseMoment(targetMoment) <= parseMoment(fallbackMoment)) {
      anomalies.push({ rowId: Number(row.id), message: `字体${row['字体名称']}目标可用时刻不晚于回退可读时刻，两个可读时刻记录异常` })
    }
  }
  return anomalies
}
