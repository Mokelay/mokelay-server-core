import { expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { sql } from 'drizzle-orm'
import { buildWhereSql, getConditions, containsSql } from '../src/utils/blocks/shared.js'
import { executePageBlock } from '../src/utils/blocks/page.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'
const value = "support_%!\\' OR 1=1"
const condition = { group: false, fieldName: 'name', conditionType: 'CONTAINS', fieldValue: value }
it.each(['postgres','mysql'] as const)('contains binds a literal substring and explicit escape in %s', databaseType => {
 const dialect = databaseType === 'postgres' ? new PgDialect() : new MySqlDialect()
 const query = dialect.sqlToQuery(buildWhereSql(getConditions([condition]))!)
 expect(query.sql).toContain("ESCAPE '!'")
 expect(query.sql).not.toContain('OR 1=1')
 expect(query.params).toEqual(["%support!_!%!!\\' OR 1=1%"])
})
it.each(['postgres','mysql'] as const)('joined page data and counts share the literal substring in %s', async databaseType => {
 const dialect = databaseType === 'postgres' ? new PgDialect() : new MySqlDialect(), queries:ReturnType<typeof dialect.sqlToQuery>[]=[]
 const executeSql=vi.fn(async query=>{const q=dialect.sqlToQuery(query);queries.push(q);return {databaseType,rows:q.sql.includes('COUNT(')?[{total:0}]:[]}})
 const result=await executePageBlock({databaseType,executeSql,inputs:{datasource:'Test',table:'helpdesk',fields:['id'],page:1,pageSize:10,conditions:[condition],relations:[{type:'left',table:'members',alias:'owner',localField:'owner_id',foreignField:'id',fields:[{field:'name',as:'owner_name'}]}]}} as unknown as BlockExecutorInput)
 expect(result).toMatchObject({datas:[],total:0});expect(queries).toHaveLength(2)
 for(const query of queries){expect(query.sql).toContain("ESCAPE '!'");expect(query.params).toContain("%support!_!%!!\\' OR 1=1%");expect(query.sql).not.toContain('OR 1=1')}
})
it('literal containment rejects nontext/required empties before execution and omits only optional empties',()=>{
 for(const fieldValue of ['',null,undefined,0,false,{},[]])expect(()=>getConditions([{...condition,fieldValue}])).toThrow()
 for(const fieldValue of ['',null,undefined])expect(buildWhereSql(getConditions([{...condition,fieldValue,optional:true}]))).toBeUndefined()
 for(const invalid of ['',null,0])expect(()=>containsSql(sql.identifier('name'),invalid)).toThrow()
 expect(getConditions([{...condition,fieldValue:{template:'{{params.q}}'}}])).toHaveLength(1)
})
