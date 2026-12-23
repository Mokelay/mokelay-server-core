import { expect, it, vi } from 'vitest'
import { PgDialect } from 'drizzle-orm/pg-core'
import { MySqlDialect } from 'drizzle-orm/mysql-core'
import { executeListBlock } from '../src/utils/blocks/list.js'
import type { BlockExecutorInput } from '../src/utils/orchestration-schema.js'

it.each(['postgres','mysql'] as const)('pushes an ordered parameterized bound to %s without counting rows', async databaseType => {
  const dialect = databaseType === 'postgres' ? new PgDialect() : new MySqlDialect()
  const executeSql=vi.fn(async query=>{const sql=dialect.sqlToQuery(query);expect(sql.sql).toMatch(/ORDER BY .* LIMIT (\$\d|\?)/);expect(sql.sql).not.toMatch(/COUNT/);expect(sql.params).toEqual([7]);return {databaseType,rows:[{id:'1'}]}})
  expect(await executeListBlock({databaseType,executeSql,inputs:{table:'items',fields:['id'],orderBy:[{fieldName:'id',direction:'ASC'}],limit:7}} as unknown as BlockExecutorInput)).toEqual({datas:[{id:'1'}]})
  expect(executeSql).toHaveBeenCalledTimes(1)
})
it.each([0,-1,10001,1.5,NaN,Infinity,'2','1; DELETE FROM items',null])('rejects invalid row bound %s before SQL', async limit=>{
  const executeSql=vi.fn()
  await expect(executeListBlock({databaseType:'postgres',executeSql,inputs:{table:'items',fields:['id'],limit}} as unknown as BlockExecutorInput)).rejects.toMatchObject({data:{code:'BLOCK_INVALID_FIELDS'}})
  expect(executeSql).not.toHaveBeenCalled()
})
it('retains the existing unbounded SQL when the field is absent',async()=>{
  const executeSql=vi.fn(async query=>{expect(new PgDialect().sqlToQuery(query).sql).not.toMatch(/LIMIT/);return {databaseType:'postgres',rows:[]}})
  await executeListBlock({databaseType:'postgres',executeSql,inputs:{table:'items',fields:['id']}} as unknown as BlockExecutorInput)
})
