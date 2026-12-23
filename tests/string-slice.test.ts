import{expect,it}from'vitest'
import{sliceText}from'../src/utils/processors/text-slice.js'
it('slices opaque identifiers and Unicode code points with bounded integer indexes',()=>{
 expect(sliceText('00000000-0000-4000-8000-000000000123',-4)).toBe('0123')
 expect(sliceText('甲😀乙',1,2)).toBe('😀');expect(sliceText('甲😀乙',-2)).toBe('😀乙')
 for(const[v,start,end]of [[{},0,1],['x',0.1,1],['x','1',2],['a'.repeat(65537),0,1],['x',0,100000]])expect(()=>sliceText(v,start,end)).toThrow()
})
