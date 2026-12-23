import { expect, it } from 'vitest'
import { addInteger, validateIntegerAddArgument } from '../src/utils/processors/integer-sum.js'
import { integerAddProcessor } from '../src/utils/processors/integer_add.js'
const plus = (addend: string) => ({ representation: 'int64', addend })
it('increments event sequences beyond JS precision without truncation or duplicate values', () => {
  expect(addInteger('9007199254740991', plus('1'))).toBe('9007199254740992')
  expect(addInteger('9007199254740992', plus('1'))).toBe('9007199254740993')
  expect(addInteger('9223372036854775806', plus('1'))).toBe('9223372036854775807')
  expect(addInteger('-9223372036854775807', plus('-1'))).toBe('-9223372036854775808')
  expect(addInteger('-1', plus('1'))).toBe('0')
  expect(JSON.stringify({ seq: addInteger('9007199254740992', plus('1')) })).toBe('{"seq":"9007199254740993"}')
})
it('rejects int64 overflow, precision-lost numbers, coercion and oversized input', () => {
  for (const [value, addend] of [['9223372036854775807','1'],['-9223372036854775808','-1']]) expect(()=>addInteger(value,plus(addend!))).toThrow()
  for (const value of [9007199254740992, 1, 1n, null, undefined, false, '', '-0', '+1', '01', '1.0', '1e3', ' 1', '9223372036854775808', '1'.repeat(100000)]) expect(()=>addInteger(value,plus('1'))).toThrow()
})
it('preserves legacy numeric addition and validates mode config before accepting input', () => {
  expect(addInteger(' 7 ',1)).toBe(8);expect(addInteger(-2,1)).toBe(-1)
  expect(()=>addInteger('9007199254740992',1)).toThrow()
  for(const arg of ['1',[],{},plus('01'),{representation:'float',addend:'1'},{...plus('1'),extra:true},{representation:'int64',addend:1}]) expect(()=>validateIntegerAddArgument(arg)).toThrow()
  expect(()=>validateIntegerAddArgument(plus({template:'{{params.delta}}'} as any),true)).not.toThrow()
  expect(()=>integerAddProcessor({value:'1',params:[plus('invalid')],label:'seq'})).toThrow(/配置/)
  expect(()=>integerAddProcessor({value:1,params:[plus('1')],label:'seq'})).toThrow(/校验/)
})
