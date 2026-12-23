/** Bounded JSON tree facts and guarded scalar rewrites; no I/O or business policy. */
type Json = null | boolean | string | number | Json[] | { [key: string]: Json }
type Rule = { textKeys: string[]; urlKeys: string[]; visible: boolean }
type Collection = { types: string[]; fields: Record<string, string>; maxItems: number }
type Plan = { idKey: string; typeKey: string; types: Record<string, Rule>; collections: Record<string, Collection>; maxNodes: number; maxDepth: number; maxBytes: number; maxTextCodepoints: number }
export type TreeInspection = { nodeCount: number; nodeDepth: number; jsonBytes: number; textCodepoints: number; hasVisibleContent: boolean; textParts: string[]; collections: Record<string, Array<Record<string, Json>>> }
const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
function fail(message: string): never { throw new Error(message) }
function record(value: unknown, allowed?: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('需要普通JSON对象。')
  const output: Record<string, unknown> = {}
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || forbidden.has(key) || allowed && !allowed.includes(key)) return fail('对象字段未获允许。')
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!
    if (!descriptor.enumerable || !('value' in descriptor)) return fail('不接受访问器或隐藏属性。')
    output[key] = descriptor.value
  }
  return output
}
function array(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length > maximum
    || Object.getOwnPropertySymbols(value).length || Object.getOwnPropertyNames(value).length !== value.length + 1) return fail('需要预算内的密集数组。')
  return Array.from({ length: value.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
    if (!descriptor?.enumerable || !('value' in descriptor)) return fail('数组不接受空洞或访问器。')
    return descriptor.value
  })
}
function key(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(value) || forbidden.has(value)) return fail('需要静态安全字段名。')
  return value
}
function strings(value: unknown, maximum: number): string[] {
  const output = array(value, maximum).map(key)
  if (new Set(output).size !== output.length) return fail('字段或类型列表不能重复。')
  return output
}
function limit(value: unknown, fallback: number, maximum: number, minimum = 1): number {
  const selected = value === undefined ? fallback : value
  if (typeof selected !== 'number' || !Number.isSafeInteger(selected) || selected < minimum || selected > maximum) return fail('预算需要硬限内的静态安全整数。')
  return selected
}
function hostLimit(hostMaxItems: number): number {
  if (!Number.isSafeInteger(hostMaxItems) || hostMaxItems < 1) return fail('宿主集合预算无效。')
  return Math.min(10000, hostMaxItems)
}
export function prepareTreeInspection(options: unknown, hostMaxItems = 1000): Plan {
  const opts = record(options, ['idKey', 'typeKey', 'types', 'collections', 'maxNodes', 'maxDepth', 'maxBytes', 'maxTextCodepoints'])
  const ceiling = hostLimit(hostMaxItems), idKey = key(opts.idKey), typeKey = key(opts.typeKey)
  if (idKey === typeKey) return fail('节点ID与类型字段必须不同。')
  const types: Record<string, Rule> = {}, rawTypes = record(opts.types)
  if (!Object.keys(rawTypes).length || Object.keys(rawTypes).length > 64) return fail('需要1至64个静态节点类型。')
  for (const [name, raw] of Object.entries(rawTypes)) {
    key(name)
    const rule = record(raw, ['textKeys', 'urlKeys', 'visible'])
    if (rule.visible !== undefined && typeof rule.visible !== 'boolean') return fail('visible必须为静态布尔值。')
    types[name] = { textKeys: strings(rule.textKeys ?? [], 8), urlKeys: strings(rule.urlKeys ?? [], 8), visible: rule.visible === true }
  }
  const maxNodes = limit(opts.maxNodes, Math.min(1000, ceiling), ceiling)
  const collections: Record<string, Collection> = {}, rawCollections = record(opts.collections ?? {})
  if (Object.keys(rawCollections).length > 16) return fail('最多16组采集规则。')
  for (const [name, raw] of Object.entries(rawCollections)) {
    key(name)
    const group = record(raw, ['types', 'fields', 'maxItems']), accepted = strings(group.types, 64), fields = record(group.fields)
    if (!accepted.length || accepted.some(type => !Object.hasOwn(types, type)) || !Object.keys(fields).length || Object.keys(fields).length > 16) return fail('采集规则需要已声明类型和1至16个字段。')
    collections[name] = { types: accepted, fields: Object.fromEntries(Object.entries(fields).map(([alias, source]) => [key(alias), key(source)])), maxItems: limit(group.maxItems, maxNodes, maxNodes) }
  }
  return { idKey, typeKey, types, collections, maxNodes, maxDepth: limit(opts.maxDepth, 8, 64), maxBytes: limit(opts.maxBytes, 131072, 2097152), maxTextCodepoints: limit(opts.maxTextCodepoints, 10000, 1000000, 0) }
}
/** Copy only data properties, counting exact compact UTF-8 JSON bytes first. */
function cloneJson(value: unknown, maxBytes: number): { value: Json; bytes: number } {
  let nodes = 0, bytes = 0
  const encoder = new TextEncoder(), active = new Set<object>()
  const reserve = (size: number) => { bytes += size; if (bytes > maxBytes) fail('JSON超过字节预算。') }
  const scalar = (item: null | boolean | string | number) => {
    if (typeof item === 'string' && item.length > maxBytes) fail('JSON文本超过预算。')
    reserve(encoder.encode(JSON.stringify(item)).length)
  }
  function visit(item: unknown, depth: number): Json {
    if (++nodes > 100000 || depth > 64) return fail('JSON超过100000节点或64层。')
    if (item === null || typeof item === 'boolean' || typeof item === 'string' || typeof item === 'number' && Number.isFinite(item)) { scalar(item); return item }
    if (!item || typeof item !== 'object' || active.has(item)) return fail('需要无循环的有限JSON值。')
    const list = Array.isArray(item), entries = list ? array(item, 100000).map((value, index) => [String(index), value] as const) : Object.entries(record(item))
    active.add(item); reserve(2)
    try {
      const output: Json[] | Record<string, Json> = list ? [] : {}
      for (let i = 0; i < entries.length; i++) {
        const [name, child] = entries[i]!
        if (i) reserve(1)
        if (!list) { scalar(name); reserve(1) }
        const result = visit(child, depth + 1)
        if (Array.isArray(output)) output.push(result); else output[name] = result
      }
      return output
    } finally { active.delete(item) }
  }
  return { value: visit(value, 0), bytes }
}
function safeUrl(value: unknown): void {
  if (typeof value !== 'string' || value.length > 2048 || !/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f-\u009f\\]/u.test(value)) return fail('链接必须为安全的绝对HTTP(S)URL。')
  let parsed: URL
  try { parsed = new URL(value) } catch { return fail('URL无效。') }
  if (!['https:', 'http:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) return fail('URL协议或凭据不允许。')
}
function evaluate(value: unknown, plan: Plan): { tree: Json; result: TreeInspection; nodes: Map<string, { type: string; value: Record<string, Json> }> } {
  const copy = cloneJson(value, plan.maxBytes), nodes = new Map<string, { type: string; value: Record<string, Json> }>()
  const result: TreeInspection = { nodeCount: 0, nodeDepth: 0, jsonBytes: copy.bytes, textCodepoints: 0, hasVisibleContent: false, textParts: [], collections: Object.fromEntries(Object.keys(plan.collections).map(name => [name, []])) }
  function walk(item: Json, depth: number): void {
    if (Array.isArray(item)) { for (const child of item) walk(child, depth); return }
    if (!item || typeof item !== 'object') return
    if (Object.hasOwn(item, plan.idKey)) {
      const id = item[plan.idKey], type = item[plan.typeKey]
      if (typeof id !== 'string' || !id.length || id.length > 256 || typeof type !== 'string' || !Object.hasOwn(plan.types, type)) return fail('节点ID或类型无效。')
      if (nodes.has(id)) return fail('节点ID必须在整棵树唯一。')
      nodes.set(id, { type, value: item }); depth++
      result.nodeCount++; result.nodeDepth = Math.max(result.nodeDepth, depth)
      if (result.nodeCount > plan.maxNodes || depth > plan.maxDepth) return fail('节点数量或嵌套层级超过预算。')
      const rule = plan.types[type]!
      if (rule.visible) result.hasVisibleContent = true
      for (const field of rule.textKeys) {
        if (!Object.hasOwn(item, field)) continue // required fields belong to schema_check
        const text = item[field]
        if (typeof text !== 'string') return fail('文本字段必须为字符串。')
        for (const _point of text) { if (++result.textCodepoints > plan.maxTextCodepoints) return fail('文本超过Unicode码点预算。') }
        result.textParts.push(text); if (text.trim()) result.hasVisibleContent = true
      }
      for (const field of rule.urlKeys) if (Object.hasOwn(item, field)) safeUrl(item[field])
      for (const [name, group] of Object.entries(plan.collections)) if (group.types.includes(type)) {
        const output: Record<string, Json> = {}
        for (const [alias, field] of Object.entries(group.fields)) { if (!Object.hasOwn(item, field)) return fail('采集字段缺失。'); output[alias] = item[field]! }
        const values = result.collections[name]!
        if (values.length >= group.maxItems) return fail('采集数量超过预算。')
        values.push(output)
      }
    }
    // Object key ordering never changes observable facts; array order is layout.
    for (const name of Object.keys(item).sort()) walk(item[name]!, depth)
  }
  walk(copy.value, 0)
  cloneJson(result, 2097152) // repeated projected fields cannot amplify output unboundedly
  return { tree: copy.value, result, nodes }
}
export function inspectTree(value: unknown, options: unknown, hostMaxItems = 1000): TreeInspection {
  return evaluate(value, prepareTreeInspection(options, hostMaxItems)).result
}
export function prepareTreePatch(options: unknown, hostMaxItems = 1000): { inspection: Plan; fields: Record<string, string[]>; maxPatches: number } {
  const opts = record(options, ['inspection', 'fields', 'maxPatches']), inspection = prepareTreeInspection(opts.inspection, hostMaxItems), fields: Record<string, string[]> = {}
  for (const [type, value] of Object.entries(record(opts.fields))) {
    if (!Object.hasOwn(inspection.types, type)) return fail('可改写节点类型未登记。')
    const names = strings(value, 8)
    if (!names.length || names.some(name => name === inspection.idKey || name === inspection.typeKey)) return fail('节点ID或类型禁止改写。')
    fields[type] = names
  }
  if (!Object.keys(fields).length) return fail('需要明确的改写字段白名单。')
  return { inspection, fields, maxPatches: limit(opts.maxPatches, Math.min(1000, hostLimit(hostMaxItems)), hostLimit(hostMaxItems)) }
}
function scalar(value: unknown): value is null | boolean | number | string {
  return value === null || typeof value === 'boolean' || typeof value === 'string' && value.length <= 8192 || typeof value === 'number' && Number.isFinite(value)
}
/** input={tree,patches:[{nodeId,field,before,after}]}; changes only cloned scalar
 * fields with exact expected old values, then rechecks all cross-node budgets. */
export function patchTree(input: unknown, options: unknown, hostMaxItems = 1000): Json {
  const config = prepareTreePatch(options, hostMaxItems), args = record(input, ['tree', 'patches'])
  const evaluated = evaluate(args.tree, config.inspection), patches = array(args.patches, config.maxPatches)
  cloneJson(patches, 131072)
  const seen = new Set<string>()
  for (const value of patches) {
    const patch = record(value, ['nodeId', 'field', 'before', 'after'])
    if (typeof patch.nodeId !== 'string' || typeof patch.field !== 'string' || !scalar(patch.before) || !scalar(patch.after)) return fail('改写需要节点ID、字段及有限标量before/after。')
    const node = evaluated.nodes.get(patch.nodeId), signature = JSON.stringify([patch.nodeId, patch.field])
    if (!node || !config.fields[node.type]?.includes(patch.field) || seen.has(signature)) return fail('改写目标不存在、重复或未在字段白名单。')
    if (!Object.hasOwn(node.value, patch.field) || node.value[patch.field] !== patch.before) return fail('改写前值不匹配。')
    seen.add(signature); node.value[patch.field] = patch.after
  }
  // A failure never exposes the modified candidate; caller input stays untouched.
  return evaluate(evaluated.tree, config.inspection).tree
}

/** Give an independent copy of one tree deterministic, disjoint node IDs
 * before combining several previously unrelated trees. External references,
 * content, ordering and the source object are never rewritten. */
export function reindexTree(input: unknown, options: unknown, hostMaxItems = 1000): Json {
  const plan = prepareTreeInspection(options,hostMaxItems)
  const args = record(input,['tree','index'])
  if (typeof args.index !== 'number' || !Number.isSafeInteger(args.index) || args.index < 0 || args.index >= hostLimit(hostMaxItems)) {
    return fail('树序号必须是宿主集合预算内的非负整数。')
  }
  const copy = evaluate(args.tree,plan)
  let ordinal = 0
  for (const node of copy.nodes.values()) node.value[plan.idKey] = `n_${args.index}_${ordinal++}`
  // Revalidate the whole result, including the new serialized byte size.
  return evaluate(copy.tree,plan).tree
}

