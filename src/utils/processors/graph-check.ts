export type GraphCheckResult = { acyclic: boolean; order: string[]; maxDepth: number | null }

/** Bounded directed graph analysis. No mutation, recursion, coercion or I/O. */
export function checkDirectedGraph(value: unknown): GraphCheckResult {
  const invalid = () => { throw new Error('需要合法的有向图：最多1024个节点、4096条边及1MiB。') }
  let bytes = 12 // {"edges":[]}
  function charge(size: number) {
    bytes += size
    if (bytes > 1024 * 1024) return invalid()
  }
  function object(input: unknown, allowed: string[]): Record<string, unknown> {
    if (!input || typeof input !== 'object' || Array.isArray(input)
        || ![Object.prototype, null].includes(Object.getPrototypeOf(input))) return invalid()
    const descriptors = Object.getOwnPropertyDescriptors(input)
    if (Reflect.ownKeys(descriptors).some(key => typeof key !== 'string' || !allowed.includes(key)
        || !('value' in descriptors[key]!))) return invalid()
    return Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]))
  }
  function array(input: unknown, maximum: number): unknown[] {
    if (!Array.isArray(input) || input.length > maximum) return invalid()
    const values: unknown[] = []
    for (let i = 0; i < input.length; i++) {
      const descriptor = Object.getOwnPropertyDescriptor(input, String(i))
      if (!descriptor || !('value' in descriptor)) return invalid()
      values.push(descriptor.value)
    }
    return values
  }
  function id(input: unknown): string {
    if (typeof input !== 'string' || !input.length || input.length > 256) return invalid()
    charge(new TextEncoder().encode(JSON.stringify(input)).length)
    return input
  }
  const graph = object(value, ['nodes', 'edges']), edges = array(graph.edges, 4096)
  const adjacent = new Map<string, string[]>(), incoming = new Map<string, number>(), depth = new Map<string, number>()
  function add(vertex: string) {
    if (adjacent.has(vertex)) return
    if (adjacent.size >= 1024) return invalid()
    adjacent.set(vertex, []); incoming.set(vertex, 0); depth.set(vertex, 0)
  }
  const explicit = Object.prototype.hasOwnProperty.call(graph, 'nodes')
  if (explicit) charge(11) // ,"nodes":[]
  if (explicit) for (const item of array(graph.nodes, 1024)) {
    if (adjacent.size) charge(1)
    const vertex = id(item)
    if (adjacent.has(vertex)) return invalid()
    add(vertex)
  }
  const seen = new Set<string>()
  for (const item of edges) {
    charge(15 + (seen.size ? 1 : 0)) // {"from":...,"to":...},
    const edge = object(item, ['from', 'to']), from = id(edge.from), to = id(edge.to)
    if (explicit && (!adjacent.has(from) || !adjacent.has(to))) return invalid()
    add(from); add(to)
    const key = JSON.stringify([from, to])
    if (seen.has(key)) return invalid()
    seen.add(key); adjacent.get(from)!.push(to); incoming.set(to, incoming.get(to)! + 1)
  }
  // Input insertion order breaks ties deterministically. Only complete orders
  // are returned; a cycle cannot leave a plausible partial scheduling result.
  const order = [...adjacent.keys()].filter(vertex => incoming.get(vertex) === 0)
  let maxDepth = 0
  for (let i = 0; i < order.length; i++) {
    const vertex = order[i]!
    for (const next of adjacent.get(vertex)!) {
      const nextDepth = Math.max(depth.get(next)!, depth.get(vertex)! + 1)
      depth.set(next, nextDepth); maxDepth = Math.max(maxDepth, nextDepth)
      incoming.set(next, incoming.get(next)! - 1)
      if (incoming.get(next) === 0) order.push(next)
    }
  }
  return order.length === adjacent.size ? { acyclic: true, order, maxDepth } : { acyclic: false, order: [], maxDepth: null }
}
