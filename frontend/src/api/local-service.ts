import { MODULE_BY_KEY } from '@/data/modules'
import { allRows, listRows, resetRows, saveRows } from '@/data/local-store'
import type { ActionResult, EntryRow, ModuleMeta, OverviewResult, PageResult } from '@/data/types'
import { domainFor } from '@/domain'

const NEGATIVE_ACTIONS = ['撤回', '撤销', '作废', '拒绝', '驳回', '停用', '忽略', '下线', '回滚']

export function moduleMeta(key: string): ModuleMeta {
  const meta = MODULE_BY_KEY.get(key)
  if (!meta) throw new Error(`没有登记名为 ${key} 的业务模块`)
  return meta
}

export function filterRows(rows: EntryRow[], filters: Record<string, string>): EntryRow[] {
  const pairs = Object.entries(filters).filter(([, value]) => value.trim() !== '')
  if (!pairs.length) return rows
  return rows.filter((row) =>
    pairs.every(([field, value]) => String(row[field] ?? '').includes(value.trim())),
  )
}

export function listEntries(key: string, filters: Record<string, string> = {}): PageResult {
  const matched = filterRows(listRows(key), filters)
  const items = key === 'layout' ? matched.map(enrichLayoutRow) : matched
  return { items, total: matched.length, page: 1, size: matched.length }
}

/**
 * 偏移复查清单的字体就绪判定：读时从字体加载模块的真实记录派生，不回写字体表。
 * 回退可读与目标可用分别引用各自的时刻，两个阶段并发时不会互相顶替。
 */
export function fontReadinessVerdict(linkedFont: string): string {
  const ref = linkedFont.trim()
  if (!ref) return '未关联字体申请'
  const fontRow = listRows('font').find((row) => String(row['登记编号'] || '') === ref)
  if (!fontRow) return `关联字体 ${ref} 不存在`
  const fallbackMoment = String(fontRow['回退可读时刻'] || '').trim()
  const targetMoment = String(fontRow['目标可用时刻'] || '').trim()
  const fontName = String(fontRow['字体名称'] || ref)
  switch (String(fontRow.status)) {
    case '草稿':
      return `${ref} ${fontName} 尚未提交任何可读验收`
    case '回退可读已验收':
      return `${ref} ${fontName} 仅回退字形可读已验收（${fallbackMoment || '时刻缺失'}），目标字体仍在下载，暂缓位移登记`
    case '已确认':
      return `${ref} ${fontName} 目标字体就绪已确证（回退可读 ${fallbackMoment || '时刻缺失'} / 目标可用 ${targetMoment || '时刻缺失'}），可复查字形切换位移`
    case '已撤回':
      return `${ref} ${fontName} 字体申请已撤回，验收结论失效`
    default:
      return `${ref} ${fontName} 字体状态未知（${String(fontRow.status)}）`
  }
}

function enrichLayoutRow(row: EntryRow): EntryRow {
  return { ...row, 字体就绪判定: fontReadinessVerdict(String(row['关联字体'] || '')) }
}

export function createEntry(key: string, values: Record<string, string>): ActionResult {
  const meta = moduleMeta(key)
  const domain = domainFor(key)
  const missing = domain.validate(values)
  if (missing.length) {
    return { ok: false, message: `校验失败：${missing.join('、')}` }
  }
  const crossIssues = domain.validateCrossModule ? domain.validateCrossModule(values) : []
  if (crossIssues.length) {
    const warnings = crossIssues.join('; ')
    if (!warnings.includes('未找到')) {
      return { ok: false, message: `跨模块校验警告：${warnings}` }
    }
  }
  const rows = listRows(key)
  const id = Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
  const entry: EntryRow = {
    id,
    ...Object.fromEntries(meta.fields.map((field) => [field, values[field]?.trim() ?? ''])),
    status: meta.statuses[0],
    pending: true,
    abnormal: false,
  }
  saveRows(key, [...rows, entry])
  const extraMsg = crossIssues.length ? ` (跨模块提示：${crossIssues.join(', ')})` : ''
  return { ok: true, message: `${meta.entity}已登记${extraMsg}` }
}

export function runAction(key: string, id: number, action: string, inputs: Record<string, string> = {}): ActionResult {
  const meta = moduleMeta(key)
  const domain = domainFor(key)
  const target = domain.actionTarget(action)
  if (!target) return { ok: false, message: `${meta.entity}没有登记「${action}」这个动作` }
  const rows = listRows(key)
  const index = rows.findIndex((row) => Number(row.id) === id)
  if (index < 0) return { ok: false, message: `没有找到编号为 ${id} 的${meta.entity}` }

  // 动作补录字段（如目标可用时刻）只允许写入本模块已声明的字段
  const trimmedInputs: Record<string, string> = {}
  for (const [field, value] of Object.entries(inputs)) {
    if (meta.fields.includes(field)) trimmedInputs[field] = value.trim()
  }
  const workingRow: EntryRow = { ...rows[index], ...trimmedInputs }

  // 模块自己的动作前置守卫（字体两阶段验收的并发顺序与时刻条件在这里把关）
  const guard = (domain as { guardAction?: (action: string, row: EntryRow) => string | null }).guardAction
  if (guard) {
    const blocked = guard(action, workingRow)
    if (blocked) return { ok: false, message: blocked }
  }
  const hold = meta.hold
  if (hold && action === hold.action) {
    const link = workingRow[hold.match_field]
    // 未声明关联字体的记录不走字体就绪拦截；一旦声明，就必须通过真实记录复核
    if (link) {
      const sourceField = hold.source_match_field ?? hold.match_field
      const linkedRows = listRows(hold.source).filter((row) => String(row[sourceField] ?? '') === String(link ?? ''))
      const blockedStatuses = hold.block_statuses ?? (hold.source_status ? [hold.source_status] : [])
      // 源记录不存在、源记录仍处于拦截状态，都不允许继续
      if (!linkedRows.length || linkedRows.some((row) => blockedStatuses.includes(String(row.status)))) {
        return { ok: false, message: hold.message }
      }
    }
  }
  const lastStatus = meta.statuses[meta.statuses.length - 1]
  const updated: EntryRow = {
    ...workingRow,
    status: target,
    pending: target !== lastStatus && target !== '已确认',
    abnormal: NEGATIVE_ACTIONS.some((verb) => action.startsWith(verb)),
  }
  const next = [...rows]
  next[index] = updated
  saveRows(key, next)

  // 跨模块联动: 确认剖面后同步更新基线
  if (key === 'profile' && action === '确认剖面') {
    syncBaselineOnProfileConfirm(updated)
  }
  if (key === 'bundle' && action === '确认捆包') {
    syncChunksOnBundleConfirm(updated)
  }

  return { ok: true, message: `${meta.entity}已${action}，当前状态「${target}」` }
}

function syncBaselineOnProfileConfirm(profile: EntryRow): void {
  const version = String(profile['生效版本'] || '').trim()
  if (!version) return
  const baselines = listRows('baseline')
  const hasBaseline = baselines.some(row => String(row['基线版本'] || '') === version)
  if (!hasBaseline) {
    const newId = Math.max(0, ...baselines.map(r => Number(r.id) || 0)) + 1
    const baselineEntry: EntryRow = {
      id: newId,
      基线版本: version,
      测量指标: 'profile_confirm_auto',
      基线数值: '0',
      登记编号: `BASE-${String(newId).padStart(4, '0')}`,
      负责人: String(profile['负责人'] || 'system'),
      生效版本: version,
      附注: `由${profile['剖面名称']}确认时自动生成`,
      status: '草稿',
      pending: true,
      abnormal: false,
    }
    saveRows('baseline', [...baselines, baselineEntry])
  }
}

function syncChunksOnBundleConfirm(bundle: EntryRow): void {
  const bundleName = String(bundle['捆包名称'] || '').trim()
  if (!bundleName) return
  const chunks = listRows('chunk')
  const affectedChunks = chunks.filter(row => String(row['所属捆包'] || '').includes(bundleName))
  if (!affectedChunks.length) return
  const updatedChunks = chunks.map(row => {
    if (String(row['所属捆包'] || '').includes(bundleName) && row.status === '草稿') {
      return { ...row, status: '待确认', pending: true }
    }
    return row
  })
  saveRows('chunk', updatedChunks)
}

export function batchCreate(key: string, entries: Record<string, string>[]): { results: ActionResult[]; successCount: number } {
  const results: ActionResult[] = []
  let successCount = 0
  for (const entry of entries) {
    const result = createEntry(key, entry)
    results.push(result)
    if (result.ok) successCount++
  }
  return { results, successCount }
}

export function batchAction(key: string, action: string): { results: ActionResult[]; successCount: number } {
  const rows = listRows(key)
  const results: ActionResult[] = []
  let successCount = 0
  for (const row of rows) {
    if (row.status === '草稿') {
      const result = runAction(key, Number(row.id), action)
      results.push(result)
      if (result.ok) successCount++
    }
  }
  return { results, successCount }
}

export function resetModule(key: string): PageResult {
  resetRows(key)
  return listEntries(key)
}

function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (/^[=+@-]/.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

export function exportEntries(key: string, filters: Record<string, string> = {}): { filename: string; content: string } {
  const meta = moduleMeta(key)
  const extra = meta.extraColumns ?? []
  const header = ['id', ...meta.fields, ...extra, 'status']
  const lines = [header.map(csvCell).join(',')]
  const rows = filterRows(listRows(key), filters)
  const enriched = key === 'layout' ? rows.map(enrichLayoutRow) : rows
  for (const row of enriched) {
    lines.push([row.id, ...meta.fields.map((field) => String(row[field] ?? '')), ...extra.map((field) => String(row[field] ?? '')), row.status].map(csvCell).join(','))
  }
  return { filename: `${meta.key}.csv`, content: `\uFEFF${lines.join('\n')}` }
}

export function downloadEntries(key: string, filters: Record<string, string> = {}): void {
  const { filename, content } = exportEntries(key, filters)
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  URL.revokeObjectURL(url)
}

export function exportAllModules(): { filename: string; content: string } {
  const allModuleRows = allRows()
  const lines: string[] = ['module,id,status,']
  for (const [key, rows] of Object.entries(allModuleRows)) {
    const meta = moduleMeta(key)
    if (!lines.length) lines.push(`module,id,${meta.fields.join(',')},status`)
    for (const row of rows) {
      lines.push([key, row.id, ...meta.fields.map(f => String(row[f] ?? '')), row.status].map(csvCell).join(','))
    }
  }
  return { filename: 'all-modules-export.csv', content: `\uFEFF${lines.join('\n')}` }
}

export function exportJSON(key: string, filters: Record<string, string> = {}): string {
  const rows = filterRows(listRows(key), filters)
  return JSON.stringify({ module: key, exportedAt: new Date().toISOString(), count: rows.length, rows }, null, 2)
}

export function loadOverview(): OverviewResult {
  const rows = allRows()
  const modules = [...MODULE_BY_KEY.values()].map((meta) => {
    const entries = rows[meta.key] ?? []
    return {
      name: meta.name,
      created: entries.length,
      pending: entries.filter((row) => row.pending).length,
      abnormal: entries.filter((row) => row.abnormal).length,
    }
  })
  const cards = [
    { label: '业务模块', value: modules.length },
    { label: '登记总量', value: modules.reduce((sum, item) => sum + item.created, 0) },
    { label: '待处理', value: modules.reduce((sum, item) => sum + item.pending, 0) },
    { label: '异常量', value: modules.reduce((sum, item) => sum + item.abnormal, 0) },
  ]
  return { cards, modules }
}

export function crossModuleAnalysis(): { key: string; name: string; crossCheckCount: number }[] {
  const modules = [...MODULE_BY_KEY.values()]
  return modules.map(meta => {
    const rows = listRows(meta.key)
    let crossCheckCount = 0
    const domain = domainFor(meta.key)
    if (domain.validateCrossModule) {
      for (const row of rows) {
        const values: Record<string, string> = {}
        for (const field of meta.fields) {
          values[field] = String(row[field] ?? '')
        }
        const issues = domain.validateCrossModule(values)
        crossCheckCount += issues.length
      }
    }
    return { key: meta.key, name: meta.name, crossCheckCount }
  })
}

export function detectAnomalies(key: string): { rowId: number; message: string }[] {
  const domain = domainFor(key)
  if (domain.detectAnomalies) {
    return domain.detectAnomalies(listRows(key))
  }
  return []
}

export function getAggregations(key: string): Record<string, unknown> | null {
  const domain = domainFor(key)
  if (domain.aggregations) {
    return domain.aggregations(listRows(key))
  }
  return null
}