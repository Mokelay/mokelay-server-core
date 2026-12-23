import { expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { sql } from 'drizzle-orm'
import { buildWhereSql, getConditions, startsWithSql } from '../src/utils/blocks/shared.js'
import { executePageBlock } from '../src/utils/blocks/page.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const prefix = "auth.a_%!\\' OR 1=1"
const condition = { group: false, fieldName: 'action', conditionType: 'STARTSWITH', fieldValue: prefix }
it.each(['postgres', 'mysql'] as const)('literal prefix escapes SQL wildcard and escape characters in %s bound parameters', dialect => {
 const compiler = dialect === 'postgres' ? new PgDialect() : new MySqlDialect()
 const query = compiler.sqlToQuery(buildWhereSql(getConditions([condition]))!)
 expect(query.sql).toMatch(/LOWER\(.*action.*\) LIKE LOWER\(.*\) ESCAPE '!'/)
 expect(query.sql).not.toContain('OR 1=1');expect(query.params).toEqual(["auth.a!_!%!!\\' OR 1=1%"])
})
it.each(['postgres', 'mysql'] as const)('joined page rows and counts use the same literal prefix in %s', async databaseType => {
 const dialect = databaseType === 'postgres' ? new PgDialect() : new MySqlDialect(), queries:ReturnType<typeof dialect.sqlToQuery>[]=[]
 const executeSql=vi.fn(async query=>{const q=dialect.sqlToQuery(query);queries.push(q);return {databaseType,rows:q.sql.includes('COUNT(')?[{total:0}]:[]}})
 const result=await executePageBlock({databaseType,executeSql,inputs:{datasource:'Test',table:'events',fields:['id'],page:1,pageSize:10,conditions:[condition],relations:[{type:'left',table:'members',alias:'actor',localField:'member_id',foreignField:'id',fields:[{field:'name',as:'actor_name'}]}]}} as unknown as BlockExecutorInput)
 expect(result).toMatchObject({datas:[],total:0});expect(queries).toHaveLength(2)
 for(const query of queries){expect(query.sql).toContain("ESCAPE '!'");expect(query.params).toContain("auth.a!_!%!!\\' OR 1=1%");expect(query.sql).not.toContain('OR 1=1')}
})
it('validates static prefixes before execution and omits only explicitly optional empty values',()=>{
 for(const value of ['',null,undefined,0,false,{},[]])expect(()=>getConditions([{...condition,fieldValue:value}])).toThrow()
 expect(buildWhereSql(getConditions([{...condition,fieldValue:null,optional:true}]))).toBeUndefined()
 expect(buildWhereSql(getConditions([{...condition,fieldValue:'',optional:true}]))).toBeUndefined()
 for(const value of ['',null,0])expect(()=>startsWithSql(sql.identifier('action'),value)).toThrow()
 expect(getConditions([{...condition,fieldValue:{template:'{{params.prefix}}'}}])).toHaveLength(1)
})
