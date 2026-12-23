import { expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { executeUpdateBlock } from '../src/utils/blocks/update.js'
import { exactIncrement, updateMutationError } from '../src/utils/blocks/update-contract.js'
import { compileExecution } from '../src/utils/orchestration-compiler.js'
import { blockDefinitions } from '../src/utils/blocks/index.js'
import { createExecutionContext } from '../src/utils/execution-context.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const condition = { group: false, fieldName: 'tenant_id', conditionType: 'EQ', fieldValue: '7' }
it.each(['postgres','mysql'] as const)('binds exact increments and conditions in one %s UPDATE without pre-reading counters',async databaseType=>{
 const executeSql=vi.fn(async query=>{
  const compiled=(databaseType==='mysql'?new MySqlDialect():new PgDialect()).sqlToQuery(query)
  expect(compiled.sql).toMatch(/SET .*row_version.* = .*row_version.* \+ CAST\(/)
  expect(compiled.sql).toContain(databaseType==='mysql'?' AS SIGNED)':' AS BIGINT)')
  expect(compiled.sql).not.toContain('9007199254740993');expect(compiled.params).toEqual(['9007199254740993','-1','7'])
  return{databaseType,rows:databaseType==='postgres'?[{affected_marker:1},{affected_marker:1}]:[],affectedRows:2}
 })
 expect(await executeUpdateBlock({databaseType,executeSql,inputs:{table:'items',increments:{row_version:'9007199254740993',remaining:-1},conditions:[condition]}}as unknown as BlockExecutorInput)).toEqual({affected:2})
 expect(executeSql).toHaveBeenCalledTimes(1)
})
it.each([{increments:{}},{increments:null},{increments:{version:1.5}},{increments:{version:9007199254740992}},
 {increments:{version:'9223372036854775808'}},{increments:{version:'-9223372036854775809'}},{increments:{version:'1e3'}},{increments:{version:'-0'}},
 {increments:{'version; DROP TABLE items':'1'}},{increments:{'items.version':'1'}},{increments:{constructor:'1'}},
 {increments:{version:'1'},fields:{version:2}},{increments:{version:'1'},fields:[]}])('rejects invalid or conflicting increments before SQL: %j',async patch=>{
 const executeSql=vi.fn();await expect(executeUpdateBlock({databaseType:'mysql',executeSql,inputs:{table:'items',conditions:[condition],...patch}}as unknown as BlockExecutorInput)).rejects.toMatchObject({data:{code:'BLOCK_INVALID_FIELDS'}});expect(executeSql).not.toHaveBeenCalled()
})
it('keeps both signed boundaries exact and retains legacy literal field behavior',async()=>{
 expect(exactIncrement('9223372036854775807')).toBe('9223372036854775807');expect(exactIncrement('-9223372036854775808')).toBe('-9223372036854775808');expect(updateMutationError({fields:{name:'x'}})).toBeUndefined()
 const executeSql=vi.fn(async query=>{const compiled=new PgDialect().sqlToQuery(query);expect(compiled.sql).not.toContain('CAST(');expect(compiled.params).toEqual(['Old semantics','7']);return{databaseType:'postgres',rows:[{}]}})
 expect(await executeUpdateBlock({databaseType:'postgres',executeSql,inputs:{table:'items',fields:{name:'Old semantics'},conditions:[condition]}}as unknown as BlockExecutorInput)).toEqual({affected:1})
})
it('requires a nonignored WHERE for increment-only updates',async()=>{
 const executeSql=vi.fn();await expect(executeUpdateBlock({databaseType:'postgres',executeSql,inputs:{table:'items',increments:{version:'1'},conditions:[]}}as unknown as BlockExecutorInput)).rejects.toThrow();expect(executeSql).not.toHaveBeenCalled()
})
it('preflights literal increment conflicts while retaining typed runtime templates',async()=>{
 const root={schemaVersion:2,module:'test',uuid:'increments',fragment:true,params:['delta'],transaction:{datasource:'Test'},blocks:[{uuid:'starter',nextBlock:'write'},{uuid:'write',functionName:'update',inputs:{datasource:'Test',table:'items',increments:{version:{template:'{{params.delta}}'}},conditions:[condition]},outputs:['affected'],nextBlock:null}],response:{affected:{template:'{{blocks.write.outputs.affected}}'}}}
 const options={resolveCapabilities:()=>({blocks:['update'],modules:['test'],datasources:{Test:{read:[],write:['items']}}})}
 await expect(compileExecution(root as never,async()=>root,blockDefinitions,new Set(),options,createExecutionContext())).resolves.toBeTruthy()
 const invalid=structuredClone(root);(invalid.blocks[1]!.inputs as any).fields={version:1}
 await expect(compileExecution(invalid as never,async()=>invalid,blockDefinitions,new Set(),options,createExecutionContext())).rejects.toThrow('同时')
})
