import { expect, it } from 'vitest'
import { checkDirectedGraph } from '../src/utils/processors/graph-check.js'
import { executeFragmentCommand } from '../src/utils/orchestration.js'

it('computes deterministic complete topology and longest edge distance across disconnected DAG components', () => {
  const graph = { nodes: ['isolated', 'a', 'b', 'c', 'd'], edges: [
    { from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'd' }, { from: 'c', to: 'd' }] }
  const original = structuredClone(graph)
  expect(checkDirectedGraph(graph)).toEqual({ acyclic: true, order: ['isolated', 'a', 'b', 'c', 'd'], maxDepth: 2 })
  expect(graph).toEqual(original)
  expect(checkDirectedGraph({ edges: [] })).toEqual({ acyclic: true, order: [], maxDepth: 0 })
})

it('detects self-loops and a cycle with an acyclic prefix and dependent tail without returning a partial plan', () => {
  for (const edges of [[{ from: 'a', to: 'a' }], [
    { from: 'prefix', to: 'a' }, { from: 'a', to: 'b' }, { from: 'b', to: 'a' }, { from: 'b', to: 'tail' }]]) {
    expect(checkDirectedGraph({ edges })).toEqual({ acyclic: false, order: [], maxDepth: null })
  }
})

it('preserves opaque IDs without prototype lookup, integer coercion or delimiter collisions', () => {
  const ids = ['__proto__', 'constructor', '9007199254740993', 'a:b', 'b:c', 'a', 'c']
  const result = checkDirectedGraph({ nodes: ids, edges: [{ from: '__proto__', to: 'constructor' },
    { from: 'constructor', to: '9007199254740993' }, { from: 'a:b', to: 'c' }, { from: 'a', to: 'b:c' }] })
  expect(result.acyclic).toBe(true); expect(result.maxDepth).toBe(2)
  expect(new Set(result.order)).toEqual(new Set(ids))
})

it('rejects duplicate nodes/edges, missing declarations and invalid JSON without executing accessors', () => {
  let called = false
  const accessor = Object.defineProperty({}, 'from', { enumerable: true, get() { called = true; return 'a' } })
  for (const invalid of [null, {}, { nodes: [], edges: [{ from: 'a', to: 'b' }] },
    { nodes: ['a', 'a'], edges: [] }, { edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }] },
    { edges: [{ from: '', to: 'b' }] }, { edges: [{ from: 1, to: 'b' }] },
    { edges: [accessor] }, { edges: new Array(1) }, { edges: [], extra: true },
    { edges: [{ from: 'a', to: 'b', weight: 1 }] }, { edges: [new Date()] }]) expect(() => checkDirectedGraph(invalid)).toThrow()
  expect(called).toBe(false)
})

it('enforces vertex, edge and UTF-8 byte budgets and handles the longest bounded chain iteratively', () => {
  const nodes = Array.from({ length: 1024 }, (_, i) => String(i))
  expect(checkDirectedGraph({ nodes, edges: nodes.slice(1).map((to, i) => ({ from: String(i), to })) }).maxDepth).toBe(1023)
  expect(() => checkDirectedGraph({ nodes: [...nodes, 'extra'], edges: [] })).toThrow()
  expect(() => checkDirectedGraph({ edges: Array.from({ length: 4097 }, () => ({ from: 'a', to: 'b' })) })).toThrow()
  const huge = Array.from({ length: 1000 }, (_, i) => '界'.repeat(250) + i)
  expect(() => checkDirectedGraph({ nodes: huge, edges: huge.slice(1).map((to, i) => ({ from: huge[i], to })) })).toThrow()
})

it('executes the registered Processor through the shared DSL kernel and returns typed facts', async () => {
  const api: any = { schemaVersion: 2, module: 'organization', uuid: 'graph_facts', fragment: true, params: ['graph'],
    blocks: [{ uuid: 'starter', nextBlock: null }], response: { template: '{{params.graph}}', processors: ['graph_check'] } }
  const result = await executeFragmentCommand({ fragmentUuid: api.uuid, params: { graph: { edges: [{ from: 'a', to: 'b' }] } } }, { loadApiJson: async () => api })
  expect(result.data).toEqual({ acyclic: true, order: ['a', 'b'], maxDepth: 1 })
  await expect(executeFragmentCommand({ fragmentUuid: api.uuid, params: { graph: { edges: [false] } } }, { loadApiJson: async () => api }))
    .rejects.toMatchObject({ data: { code: 'PROCESSOR_VALIDATION_FAILED' } })
})
