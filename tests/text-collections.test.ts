import { describe, expect, it } from 'vitest'
import { matchText, validateTextMatchOptions } from '../src/utils/processors/text-match.js'
import { joinStrings } from '../src/utils/processors/array-join.js'
import { processorExecutors } from '../src/utils/processors/index.js'

describe('literal Unicode and phonetic matching', () => {
  it('matches literal wildcards and regex syntax without evaluating them', () => {
    for (const query of ['%', '_', '.*', '[a-z]', "' OR 1=1 --"]) {
      expect(matchText('prefix ' + query + ' suffix', { query })).toBe(true)
      expect(matchText('ordinary text', { query })).toBe(false)
    }
    expect(matchText('Alice', { query: 'al', mode: 'prefix' })).toBe(true)
    expect(matchText('Alice', { query: 'al', mode: 'exact' })).toBe(false)
    expect(matchText('Alice', { query: 'al', caseSensitive: true })).toBe(false)
  })
  it('normalizes Unicode explicitly, preserving accents and compatibility choices', () => {
    expect(matchText('Café', { query: 'Cafe\u0301', mode: 'exact' })).toBe(true)
    expect(matchText('Café', { query: 'Cafe' })).toBe(false)
    expect(matchText('Ａlice', { query: 'Alice' })).toBe(false)
    expect(matchText('Ａlice', { query: 'Alice', normalization: 'NFKC', mode: 'exact' })).toBe(true)
    expect(matchText('甲😀乙', { query: '😀' })).toBe(true)
    expect(() => matchText('\ud800', { query: '' })).toThrow()
    expect(() => matchText('a', { query: '\udc00' })).toThrow()
  })
  it('provides deterministic full pinyin and surname pronunciations without initials', () => {
    expect(matchText('张三', { query: 'ZHANG S', mode: 'prefix', phonetic: 'pinyin_surname' })).toBe(true)
    expect(matchText('张三', { query: 'zs', mode: 'prefix', phonetic: 'pinyin_surname' })).toBe(false)
    expect(matchText('单田芳', { query: 'shan', mode: 'prefix', phonetic: 'pinyin_surname' })).toBe(true)
    expect(matchText('单田芳', { query: 'dan', mode: 'prefix', phonetic: 'pinyin' })).toBe(true)
    for (const query of ['lv bu', 'lübu']) expect(matchText('吕布', { query, mode: 'exact', phonetic: 'pinyin_surname' })).toBe(true)
    expect(matchText('重庆', { query: 'chongqing', mode: 'exact', phonetic: 'pinyin' })).toBe(true)
    expect(matchText('张Alice', { query: 'zhangal', mode: 'prefix', phonetic: 'pinyin_surname' })).toBe(true)
  })
  it('has explicit empty semantics and never coerces nonstrings', () => {
    expect(matchText('text', { query: '' })).toBe(true)
    expect(matchText('text', { query: '', mode: 'exact' })).toBe(false)
    expect(matchText('', { query: '', mode: 'exact' })).toBe(true)
    let touched = 0
    for (const value of [null, undefined, false, 0, ['a'], { toString() { touched++; return 'a' } }]) expect(() => matchText(value, { query: 'a' })).toThrow()
    expect(touched).toBe(0)
  })
  it('rejects options without invoking accessors or accepting dynamic modes', () => {
    let touched = 0
    const getter = Object.defineProperty({}, 'query', { enumerable: true, get() { touched++; return 'private' } })
    for (const options of [null, {}, [], { query: null }, { query: 'a', regex: true }, { query: 'a', mode: { template: '{{params.mode}}' } }, { query: 'a', phonetic: 'initials' }, { query: 'a', normalization: 'NFD' }, { query: 'a', caseSensitive: 'false' }, getter, Object.assign({ query: 'a' }, { [Symbol('x')]: 1 })]) expect(() => validateTextMatchOptions(options)).toThrow()
    expect(touched).toBe(0)
    expect(() => validateTextMatchOptions({ query: { template: '{{params.query}}' } }, value => !!value && typeof value === 'object' && 'template' in value)).not.toThrow()
  })
  it('bounds full Unicode input and query without truncating candidate matches', () => {
    expect(matchText('😀'.repeat(4096), { query: '😀'.repeat(256) })).toBe(true)
    expect(() => matchText('😀'.repeat(4097), { query: '😀' })).toThrowError(expect.objectContaining({ kind: 'limit' }))
    expect(() => matchText('张'.repeat(513), { query: 'zhang', phonetic: 'pinyin' })).toThrowError(expect.objectContaining({ kind: 'limit' }))
    expect(() => matchText('a', { query: 'a'.repeat(257) })).toThrowError(expect.objectContaining({ kind: 'limit' }))
  })
})

describe('bounded pure string collection joining', () => {
  it('preserves empty strings, Unicode and the exact separator without mutation', () => {
    const items = Object.freeze(['研发', '', '平台'])
    expect(joinStrings(items, { separator: ' / ' })).toBe('研发 /  / 平台')
    expect(joinStrings(['a', 'b'])).toBe('a,b')
    expect(joinStrings(['😀', '乙'], { separator: '' })).toBe('😀乙')
    expect(joinStrings([], { separator: ' / ' })).toBe('')
    expect(items).toEqual(['研发', '', '平台'])
  })
  it('rejects coercion, sparse/extended arrays, symbols and getters without executing them', () => {
    let touched = 0
    const getter = Object.defineProperty(['x'], '0', { enumerable: true, get() { touched++; return 'private' } })
    for (const items of [null, {}, [null], [1], [false], [undefined], [{}], new Array(1), Object.assign(['a'], { extra: 'b' }), Object.assign(['a'], { [Symbol('x')]: true }), getter]) expect(() => joinStrings(items)).toThrow()
    const options = Object.defineProperty({}, 'separator', { enumerable: true, get() { touched++; return '/' } })
    expect(() => joinStrings(['a'], options)).toThrow()
    expect(touched).toBe(0)
  })
  it('bounds item count, code points, separator and UTF8 output bytes exactly', () => {
    expect(joinStrings(Array(1000).fill(''), { separator: '' })).toBe('')
    expect(() => joinStrings(Array(1001).fill(''))).toThrowError(expect.objectContaining({ kind: 'limit' }))
    expect(joinStrings(['😀'.repeat(4096)], { separator: '😀'.repeat(64) })).toHaveLength(8192)
    expect(() => joinStrings(['😀'.repeat(4097)])).toThrowError(expect.objectContaining({ kind: 'limit' }))
    expect(() => joinStrings([], { separator: '😀'.repeat(65) })).toThrowError(expect.objectContaining({ kind: 'limit' }))
    expect(joinStrings(Array(256).fill('a'.repeat(4096)), { separator: '' })).toHaveLength(1048576)
    expect(() => joinStrings(Array(256).fill('a'.repeat(4096)))).toThrowError(expect.objectContaining({ kind: 'limit' }))
    expect(() => joinStrings(Array(100).fill('界'.repeat(4096)))).toThrowError(expect.objectContaining({ kind: 'limit' }))
    for (const options of [null, [], '/', { separator: false }, { separator: '/', template: 'x' }]) expect(() => joinStrings([], options)).toThrow()
  })
  it('permits explicit Unicode item budgets without relaxing array or UTF8 output limits', () => {
    expect(joinStrings(['😀'.repeat(10000)], {separator:'', maxItemCodepoints:10000})).toHaveLength(20000)
    expect(joinStrings(['a'.repeat(10000)], {maxItemCodepoints:10000})).toHaveLength(10000)
    expect(() => joinStrings(['a'.repeat(4097)])).toThrowError(expect.objectContaining({kind:'limit'}))
    expect(() => joinStrings(['😀'.repeat(10001)], {maxItemCodepoints:10000})).toThrowError(expect.objectContaining({kind:'limit'}))
    expect(() => joinStrings(['ab'], {maxItemCodepoints:1})).toThrowError(expect.objectContaining({kind:'limit'}))
    expect(joinStrings(['a'], {maxItemCodepoints:1})).toBe('a')
    expect(() => joinStrings(Array(1001).fill(''), {maxItemCodepoints:10000})).toThrowError(expect.objectContaining({kind:'limit'}))
    expect(() => joinStrings(Array(27).fill('😀'.repeat(10000)), {separator:'',maxItemCodepoints:10000})).toThrowError(expect.objectContaining({kind:'limit'}))
    expect(joinStrings([...Array(104).fill('a'.repeat(10000)), 'a'.repeat(8576)], {separator:'',maxItemCodepoints:10000})).toHaveLength(1048576)
  })
  it('rejects invalid and accessor budgets without coercion or reading them', () => {
    for(const budget of [null,0,-1,10001,1.5,'10000',true,NaN,Infinity,{template:'{{params.limit}}'}]) expect(() => joinStrings([], {maxItemCodepoints:budget})).toThrowError(expect.objectContaining({kind:'config'}))
    let touched=0
    const getter=Object.defineProperty({},'maxItemCodepoints',{enumerable:true,get(){touched++;return 10000}})
    expect(()=>joinStrings([],getter)).toThrowError(expect.objectContaining({kind:'config'})); expect(touched).toBe(0)
    const run=(value:unknown,params:unknown[])=>processorExecutors.array_join!({value,params,label:'input'})
    expect(run(['界'.repeat(10000)],[{maxItemCodepoints:10000}])).toHaveLength(10000)
    expect(()=>run([],[{maxItemCodepoints:10001}])).toThrowError(expect.objectContaining({data:expect.objectContaining({code:'PROCESSOR_INVALID_CONFIG'})}))
    expect(()=>run(['secret'.repeat(2000)],[{maxItemCodepoints:10000}])).toThrowError(expect.objectContaining({data:expect.objectContaining({code:'RUNTIME_LIMIT_EXCEEDED'})}))
  })
  it('registers stable, redacted configuration, value and resource errors', () => {
    const run = (name: string, value: unknown, params: unknown[]) => processorExecutors[name]!({ value, params, label: 'input' })
    expect(run('text_match', '张三', [{ query: 'zhang', phonetic: 'pinyin_surname', mode: 'prefix' }])).toBe(true)
    expect(run('array_join', ['a', 'b'], [])).toBe('a,b')
    for (const name of ['text_match', 'array_join']) expect(() => run(name, 'private', [null])).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'PROCESSOR_INVALID_CONFIG' }) }))
    expect(() => run('array_join', ['private', 1], [])).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'PROCESSOR_VALIDATION_FAILED' }) }))
    expect(() => run('text_match', 'a'.repeat(4097), [{ query: 'a' }])).toThrowError(expect.objectContaining({ data: expect.objectContaining({ code: 'RUNTIME_LIMIT_EXCEEDED' }) }))
  })
})
