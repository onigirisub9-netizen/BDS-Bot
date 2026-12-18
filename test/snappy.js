// Snappy(圧縮): 縮めた物を戻すと元どおり・本物の Snappy の重ねコピーを読める
//   node test/snappy.js
const assert = require('assert')
const crypto = require('crypto')
const snappy = require('../src/core/snappy')
for (const n of [0, 1, 59, 60, 61, 255, 256, 257, 65536, 65537, 200000]) {
  const b = crypto.randomBytes(n)
  assert.ok(snappy.decompress(snappy.compress(b)).equals(b), `${n} バイトが元に戻らない`)
}
// 'abcd' のあとに「4つ前から4バイト写す」(copy1)・「1つ前から6バイト写す」(重なり)
assert.strictEqual(snappy.decompress(Buffer.from([8, 3 << 2, 0x61, 0x62, 0x63, 0x64, 0b00000001, 4])).toString(), 'abcdabcd')
assert.strictEqual(snappy.decompress(Buffer.from([3, 0, 0x7a, (1 << 2) | 2, 1, 0])).toString(), 'zzz')
assert.throws(() => snappy.decompress(Buffer.from([4, 0b00000001, 9])), /壊れた/)
console.log('✅ Snappy OK')
