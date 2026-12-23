import { expect, it } from 'vitest'
import { appendUrlQuery } from '../src/utils/processors/url-query.js'
import { urlQueryProcessor } from '../src/utils/processors/url_query.js'
it('encodes exact Unicode and reserved state bytes without changing the approved origin or fixed query',()=>{
 const state='中文 😀 &=#?/%+\r\n',text=appendUrlQuery('https://app.example.test/callback?fixed=1',{state,code:'one-time-code'}),url=new URL(text)
 expect(url.origin).toBe('https://app.example.test');expect(url.pathname).toBe('/callback');expect(url.searchParams.get('state')).toBe(state);expect(url.searchParams.getAll('code')).toEqual(['one-time-code']);expect(url.searchParams.get('fixed')).toBe('1');expect(url.hash).toBe('')
 expect(appendUrlQuery('https://app.example.test/',{z:'2',a:'1'})).toBe(appendUrlQuery('https://app.example.test/',{a:'1',z:'2'}))
})
it('rejects URL ambiguity, existing-key replacement, non-strings and resource overflow',()=>{
 for(const base of ['http://app.example.test/','https://u:p@app.example.test/','https://app.example.test/#code=bad','https://app.example.test/?code=old','https://app.example.test/?c%6fde=old','https://app.example.test/?x=1&x=2','https://app.example.test/\n'])expect(()=>appendUrlQuery(base,{code:'new'})).toThrow()
 for(const query of [{state:'\ud800'},{state:'\udc00'},{state:1},{state:{nested:true}},Array(2),Object.fromEntries(Array.from({length:33},(_,i)=>['key'+i,'x'])),{state:'中'.repeat(4000)}])expect(()=>appendUrlQuery('https://app.example.test/',query)).toThrow()
})
it('registered processor rejects extra configuration rather than ignoring it',()=>{
 expect(()=>urlQueryProcessor({value:'https://app.example.test',params:[{query:{code:'x'},redirect:true}],label:'URL'})).toThrow()
 expect(urlQueryProcessor({value:'https://app.example.test',params:[{query:{code:'x'}}],label:'URL'})).toBe('https://app.example.test/?code=x')
})
