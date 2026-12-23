import {expect,it,vi} from 'vitest'
import {PgDialect} from 'drizzle-orm/pg-core'
import {MySqlDialect} from 'drizzle-orm/mysql-core'
import {executeAggregateBlock} from '../src/utils/blocks/aggregate.js'
import {aggregateCorrelationOperators,aggregateExistsError,aggregateExistsTables} from '../src/utils/blocks/aggregate-contract.js'
import {assertBlockCapability,assertReadScopeCapability,assertWriteScopeCapability} from '../src/utils/orchestration-compiler.js'
import {createExecutionContext} from '../src/utils/execution-context.js'
import {blockDefinitions} from '../src/utils/blocks/index.js'
import type {BlockExecutorInput} from '../src/utils/orchestration-schema.js'
const filter={table:'app.ranges',localFields:['conversation_id'],foreignFields:['conversation_id'],negate:true,
 correlations:[{localField:'seq',foreignField:'start_seq',operator:'GE'},{localField:'seq',foreignField:'end_seq',operator:'LE'}],
 conditions:[{group:false,fieldName:'actor',conditionType:'EQ',fieldValue:"actor' OR 1=1"}]}
const input={datasource:'Test',table:'app.records',metrics:[{operation:'count',as:'count'}],exists:[filter]}
it.each(['postgres','mysql']as const)('compiles exact %s bounded NOT EXISTS with columns on both sides and all literals parameterized',async databaseType=>{
 const dialect=databaseType==='postgres'?new PgDialect():new MySqlDialect(),captured:{sql:string;params:unknown[]}[]=[]
 const executeSql=vi.fn(async query=>{const compiled=dialect.sqlToQuery(query);captured.push(compiled);return{databaseType,rows:[{count:'3'}]}})
 expect((await executeAggregateBlock({databaseType,executeSql,inputs:input}as unknown as BlockExecutorInput)).datas).toEqual([{count:'3'}])
 expect(captured).toHaveLength(1);const q=captured[0]!,plain=q.sql.replace(/["`]/g,'')
 expect(plain).toContain('NOT EXISTS (SELECT 1 FROM app.ranges AS _mk_aggregate_0')
 expect(plain).toContain('_mk_aggregate_base.conversation_id = _mk_aggregate_0.conversation_id')
 expect(plain).toContain('_mk_aggregate_base.seq >= _mk_aggregate_0.start_seq')
 expect(plain).toContain('_mk_aggregate_base.seq <= _mk_aggregate_0.end_seq')
 expect(plain).not.toContain("actor' OR 1=1");expect(plain).not.toMatch(/\bJOIN\b/);expect(q.params).toEqual(["actor' OR 1=1",1001])
})
it.each(aggregateCorrelationOperators)('uses a fixed SQL token for %s and immediate parent alias for nested correlations',async operator=>{
 const symbols={EQ:'=',NEQ:'<>',LT:'<',LE:'<=',GT:'>',GE:'>='},queries:string[]=[]
 const executeSql=vi.fn(async query=>{queries.push(new PgDialect().sqlToQuery(query).sql.replace(/"/g,''));return{databaseType:'postgres',rows:[{count:'0'}]}})
 await executeAggregateBlock({databaseType:'postgres',executeSql,inputs:{...input,exists:[{...filter,exists:[{table:'app.bounds',localFields:['conversation_id'],foreignFields:['conversation_id'],correlations:[{localField:'end_seq',foreignField:'ceiling',operator}]}]}]}}as unknown as BlockExecutorInput)
 expect(queries[0]).toContain('_mk_aggregate_0.end_seq '+symbols[operator]+' _mk_aggregate_1.ceiling')
 expect(queries[0]).not.toContain('_mk_aggregate_base.end_seq')
})
it.each([
 [{localField:'seq',foreignField:'start_seq',operator:'BETWEEN'}],
 [{localField:'seq',foreignField:'start_seq',operator:'GE OR 1=1'}],
 [{localField:'parent.seq',foreignField:'start_seq',operator:'GE'}],
 [{localField:'seq',foreignField:'start_seq;DROP TABLE ranges',operator:'GE'}],
 [{localField:{template:'{{params.field}}'},foreignField:'start_seq',operator:'GE'}],
 [{localField:'seq',foreignField:'start_seq',operator:{template:'{{params.operator}}'}}],
 [{localField:'seq',foreignField:'start_seq',operator:'GE',sql:'1=1'}],
 [],[filter.correlations[0],filter.correlations[0]],Array.from({length:9},(_,i)=>({localField:'field'+i,foreignField:'start_seq',operator:'GE'})),
].map(correlations=>({correlations})))('rejects malformed/static correlation config before any SQL: $correlations',async({correlations})=>{
 const exists=[{...filter,correlations}],executeSql=vi.fn()
 expect(aggregateExistsError(exists,true)).not.toBeNull()
 await expect(executeAggregateBlock({databaseType:'postgres',executeSql,inputs:{...input,exists}}as unknown as BlockExecutorInput)).rejects.toThrow()
 expect(executeSql).not.toHaveBeenCalled()
})
it('preserves legacy equal-column semantics and requires explicit authorization for every correlated table',()=>{
 expect(aggregateExistsError([{table:'app.ranges',localFields:['conversation_id'],foreignFields:['conversation_id']}])).toBeNull()
 expect(aggregateExistsError([{...filter,localFields:undefined,foreignFields:undefined}])).not.toBeNull()
 expect(aggregateExistsTables(input.exists)).toEqual(['app.ranges'])
 const grant={fragments:[],blocks:['aggregate'],datasources:{Test:{read:['app.records'],write:[]}}}
 expect(()=>assertReadScopeCapability('aggregate',blockDefinitions.aggregate!,input,grant)).toThrow('未获数据表')
 expect(()=>assertWriteScopeCapability('aggregate',blockDefinitions.aggregate!,input,grant)).toThrow('未获数据表')
 expect(()=>assertBlockCapability({schemaVersion:2,module:'example'}as never,'aggregate',blockDefinitions.aggregate!,input,{resolveCapabilities:()=>({...grant,modules:['example']})},createExecutionContext({entrypoint:'internal'}))).toThrow('未获授权')
 grant.datasources.Test.read.push('app.ranges')
 expect(()=>assertReadScopeCapability('aggregate',blockDefinitions.aggregate!,input,grant)).not.toThrow()
})
