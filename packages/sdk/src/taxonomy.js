/**
 * Provider taxonomy shown as badges on the Settings cards.
 *
 * `category` describes what a provider contributes to a session; `risks`
 * describes capabilities the user should know about before enabling it.
 */
import { loc } from './scopes/shared.js'

export const categories = {
  augment: { label: loc('Context sources', '上下文来源') },
  saving: { label: loc('Context saving', '上下文节省') },
  memory: { label: loc('Memory', '记忆') },
  guard: { label: loc('Guardrails', '护栏') },
  workflow: { label: loc('Context workflow', '上下文工作流') },
}

export const risks = {
  'host-exec': { label: loc('Runs host code', '执行本机代码'), level: 'high' },
}

export const categoryIds = Object.keys(categories)
export const riskIds = Object.keys(risks)

/** View object for the settings state (the id plus its localized label). */
export function categoryView(id) {
  const entry = categories[id]
  return entry === undefined ? { id, label: { en: id, zh: id } } : { id, ...entry }
}

export function riskView(id) {
  const entry = risks[id]
  return entry === undefined ? { id, label: { en: id, zh: id }, level: 'high' } : { id, ...entry }
}
