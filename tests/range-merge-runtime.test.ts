import {createExecutionContext} from '../src/utils/execution-context.js'
import {expect,it} from 'vitest'
import {executeFragmentCommand} from '../src/utils/orchestration.js'
import {mergeRanges} from '../src/utils/processors/range-merge.js'
it('runtime passes trusted budgets and allows only prefix facts to resolve from templates',async()=>{
 const api={uuid:'range_facts',schemaVersion:2,module:'calc',fragment:true,params:['ranges','start','through'],blocks:[{uuid:'starter',nextBlock:null}],response:{merged:{template:'{{params.ranges}}',processors:[{processor:'range_merge',param:{maxRanges:5000,prefix:{start:{template:'{{params.start}}'},through:{template:'{{params.through}}'}}}}]}}}
 const options={context:createExecutionContext({entrypoint:'internal'}),loadApiJson:async()=>api,limits:{maxItems:5000},resolveCapabilities:()=>({blocks:[],modules:['calc'],datasources:{}})}
 const ranges=[{start:'9007199254740993',end:'9007199254740995'},{start:'9007199254740997',end:'9007199254740999'}]
 expect((await executeFragmentCommand({fragmentUuid:api.uuid,params:{ranges,start:'9007199254740993',through:'9007199254740992'}},options)).data).toEqual({merged:mergeRanges(ranges,{prefix:{start:'9007199254740993',through:'9007199254740992'}})})
 await expect(executeFragmentCommand({fragmentUuid:api.uuid,params:{ranges,start:'1',through:'0'}},{...options,limits:{maxItems:1000}})).rejects.toMatchObject({data:{code:'PROCESSOR_INVALID_CONFIG'}})
})
