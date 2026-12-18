// ゲーマータグの変更(src/core/gamertag.js): 本物の Xbox には送らず、偽物の Xbox で順番を確かめる
//  - 無料なら: 押さえる → 下見(preview: true)→ 変える(preview: false)
//  - 有料(2回目から)なら: 下見まででやめて、変えない(Microsoft のページを案内する)
//  - 確かめるだけ(preview 関数)では、名前を変える呼び出し(preview: false)を送らない
const assert = require('assert')
const gt = require('../src/core/gamertag')

function fakeXbox({ hasFree = true, name = 'StaticImp1597', reserveStatus = 0, changeStatus = 0, previewStatus = 0, noComposed = false, stale = false, xuid = '2535400000000001', reserveEmpty = false } = {}) {
  const calls = []
  return {
    calls,
    async request(method, url, { data } = {}) {
      calls.push({ method, url, data })
      if (url.includes('profile/settings')) return { profileUsers: [{ id: xuid, settings: [{ id: 'Gamertag', value: name.replace('#', '') }, { id: 'UniqueModernGamertag', value: name }] }] }
      if (url.endsWith('/gamertags/reserve')) {
        if (reserveStatus) throw Object.assign(new Error('x'), { status: reserveStatus, body: 'bad' })
        if (reserveEmpty) return {}
        const suffix = data.gamertag === 'Notch' ? '1518' : ''
        if (noComposed) return { gamertag: data.gamertag, gamertagSuffix: suffix, classicGamertag: data.gamertag + suffix }
        return { gamertag: data.gamertag, gamertagSuffix: suffix, classicGamertag: data.gamertag + suffix, composedGamertag: suffix ? `${data.gamertag}#${suffix}` : data.gamertag }
      }
      if (url.endsWith('/profile/gamertag')) {
        if (data.preview && previewStatus) throw Object.assign(new Error('x'), { status: previewStatus, body: '' })
        if (data.preview) return { hasFree, hasModernGamertag: true }
        if (changeStatus) throw Object.assign(new Error('x'), { status: changeStatus, body: '' })
        if (!stale) name = data.gamertag.gamertagSuffix ? `${data.gamertag.gamertag}#${data.gamertag.gamertagSuffix}` : data.gamertag.gamertag
        return {}
      }
      throw new Error('unknown ' + url)
    }
  }
}
const commits = x => x.calls.filter(c => c.url.endsWith('/profile/gamertag') && c.data.preview === false)

;(async () => {
  // 確かめるだけ: 名前は変えない
  let x = fakeXbox()
  let p = await gt.preview('t', 'NewName', x)
  assert.strictEqual(p.composed, 'NewName'); assert.strictEqual(p.hasFree, true); assert.strictEqual(p.current, 'StaticImp1597')
  assert.strictEqual(commits(x).length, 0, '確かめるだけで変えてしまった')
  // 同じ名前の人がいる: 番号が付く
  p = await gt.preview('t', 'Notch', fakeXbox())
  assert.strictEqual(p.composed, 'Notch#1518')
  console.log('✅ 確かめるだけでは変えない・番号が付く')

  // 無料: 変える
  x = fakeXbox()
  let r = await gt.change('t', 'NewName', x)
  assert.deepStrictEqual([r.ok, r.before, r.gamertag], [true, 'StaticImp1597', 'NewName'])
  assert.strictEqual(commits(x).length, 1)
  assert.deepStrictEqual(commits(x)[0].data.gamertag, { gamertag: 'NewName', gamertagSuffix: '', classicGamertag: 'NewName' })
  assert.strictEqual(commits(x)[0].data.reservationId, '2535400000000001')
  console.log('✅ 1回目(無料)は変える')

  // 有料: 変えずに案内
  x = fakeXbox({ hasFree: false })
  r = await gt.change('t', 'NewName', x)
  assert.deepStrictEqual([r.ok, r.paid, r.url], [false, true, gt.PAID_URL])
  assert.strictEqual(commits(x).length, 0, '有料なのに変えようとした')
  // 下見は無料でも、変えるときに 402(お金が要る)なら有料として案内
  r = await gt.change('t', 'NewName', fakeXbox({ changeStatus: 402 }))
  assert.strictEqual(r.paid, true)
  console.log('✅ 2回目から(有料)は変えずに Microsoft のページを案内する')

  // だめな場合
  const code = async (fn) => { try { await fn(); return 'none' } catch (e) { return e.code } }
  assert.strictEqual(await code(() => gt.change('t', '', fakeXbox())), 'gtEmpty')
  assert.strictEqual(await code(() => gt.change('t', 'a'.repeat(16), fakeXbox())), 'gtBadShape')
  assert.strictEqual(await code(() => gt.change('t', 'a#1', fakeXbox())), 'gtBadShape')
  assert.strictEqual(await code(() => gt.change('t', 'StaticImp1597', fakeXbox())), 'gtSame')
  assert.strictEqual(await code(() => gt.preview('t', 'Taken', fakeXbox({ reserveStatus: 409 }))), 'gtTaken')
  assert.strictEqual(await code(() => gt.preview('t', 'Bad', fakeXbox({ reserveStatus: 400 }))), 'gtRejected')
  assert.strictEqual(await code(() => gt.change('t', 'NewName', fakeXbox({ changeStatus: 403 }))), 'gtDenied')
  console.log('✅ 空・長すぎ・同じ名前・使えない名前・断られたとき')

  // Gemini とのレビュー(2026-11-23)で見つけた場合
  // 今と同じ名前(大文字小文字ちがいも): 押さえに行かずに止める
  x = fakeXbox()
  assert.strictEqual(await code(() => gt.preview('t', 'staticimp1597', x)), 'gtSame')
  assert.strictEqual(x.calls.filter(c => c.url.endsWith('/reserve')).length, 0, '同じ名前なのに押さえに行った')
  // 「Player#1234」(クラシックは Player1234)の人が「Player1234」を選ぶのは別の名前なので断らない
  p = await gt.preview('t', 'Player1234', fakeXbox({ name: 'Player#1234' }))
  assert.strictEqual(p.same, false)
  // 押さえの返事に composedGamertag が無くても、同じ名前は同じと分かる(作った composed で比べる)
  p = await gt.preview('t', 'Notch', fakeXbox({ noComposed: true, name: 'Notch#1518' }))
  assert.deepStrictEqual([p.composed, p.same], ['Notch#1518', true])
  // 有料のアカウントで下見が 402 を返しても、エラーにせず有料として案内する
  x = fakeXbox({ previewStatus: 402 })
  r = await gt.change('t', 'NewName', x)
  assert.deepStrictEqual([r.ok, r.paid], [false, true]); assert.strictEqual(commits(x).length, 0)
  // 変えた直後のプロフィールが古い名前のままでも、古い名前を新しい名前として返さない
  r = await gt.change('t', 'NewName', fakeXbox({ stale: true }))
  assert.deepStrictEqual([r.ok, r.gamertag], [true, 'NewName'])
  // xuid が分からない・押さえた名前が返ってこない: 空のまま送らずに止める
  x = fakeXbox({ xuid: '' })
  assert.strictEqual(await code(() => gt.change('t', 'NewName', x)), 'gtFailed'); assert.strictEqual(x.calls.length, 1)
  x = fakeXbox({ reserveEmpty: true })
  assert.strictEqual(await code(() => gt.change('t', 'NewName', x)), 'gtFailed'); assert.strictEqual(commits(x).length, 0)
  console.log('✅ 同じ名前は押さえない・下見の 402 は有料・古いプロフィール・xuid なし・押さえの返事が空')
})().catch(e => { console.error('❌', e); process.exit(1) })
