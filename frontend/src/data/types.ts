/** 工作台的记录、分页结果与操作回执。 */

export type EntryRow = {
  id: number
  status: string
  pending: boolean
  abnormal: boolean
  [field: string]: string | number | boolean
}

export type HoldRule = {
  action: string
  source: string
  match_field: string
  /** 源模块记录上用于匹配的字段，缺省时与 match_field 相同 */
  source_match_field?: string
  /** 旧规则：源记录处于该状态时拦截 */
  source_status?: string
  /** 新规则：源记录处于这些状态中的任意一个时拦截 */
  block_statuses?: string[]
  message: string
}

export type ActionInput = {
  field: string
  label: string
  hint?: string
}

export type ModuleMeta = {
  key: string
  name: string
  entity: string
  desc: string
  fields: string[]
  /** 读时派生的只读列，不参与登记表单，也不会落盘保存 */
  extraColumns?: string[]
  statuses: string[]
  actions: string[]
  actionTargets: Record<string, string>
  /** 动作执行前需要补录的字段（如目标可用时刻），键为动作名 */
  actionInputs?: Record<string, ActionInput[]>
  hold?: HoldRule | null
  metrics: string[]
}

export type PageResult = {
  items: EntryRow[]
  total: number
  page: number
  size: number
}

export type ActionResult = {
  ok: boolean
  message: string
}

export type OverviewResult = {
  cards: { label: string; value: number }[]
  modules: { name: string; created: number; pending: number; abnormal: number }[]
}
