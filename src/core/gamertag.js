// ============================================================
// ゲーマータグの変更(Microsoft アカウントで入る bot だけ)
//
// xbox.com の「ゲーマータグの変更」と同じ順番で Xbox に頼む:
//   1. 押さえる(gamertags/reserve): 名前が使えるか・同じ名前の人がいれば後ろに付く番号(#1234)が分かる。
//      押さえるだけでは名前は変わらない(しばらくすると押さえが外れる)
//   2. 下見(preview: true): 無料で変えられるか(hasFree)が分かる。名前は変わらない
//   3. 変える(preview: false): 無料のときだけ。1回目は無料・2回目からは有料(Microsoft の決まり)。
//      有料のときはここでは変えず、xbox.com で買って変えてもらう(管理画面ではお金を払えない)
//  ※ 宛先は公開されていない(2026-11 に xbox.com と同じ宛先で 1・2 が動くのを確かめた)
// ============================================================

const { xboxFor } = require('./xbox-friends')

const RESERVE = 'https://gamertag.xboxlive.com/gamertags/reserve'
const CHANGE = 'https://accounts.xboxlive.com/users/current/profile/gamertag'
const SETTINGS = 'https://profile.xboxlive.com/users/me/profile/settings?settings=Gamertag,UniqueModernGamertag'
// 有料のときに案内する、Microsoft のゲーマータグ変更のページ
const PAID_URL = 'https://social.xbox.com/changegamertag'

class GamertagError extends Error {
  constructor(code, message) { super(message); this.code = code }
}

// 名前の形だけ先に見る(細かい決まりは Xbox が見る)
function checkShape(want) {
  const name = String(want || '').trim()
  if (!name) throw new GamertagError('gtEmpty', '新しいゲーマータグを入れてください')
  if (name.length > 15 || /[\u0000-\u001f#]/.test(name)) throw new GamertagError('gtBadShape', 'ゲーマータグは15文字まで(# や改行は入れられません)')
  return name
}

// 今のゲーマータグ
async function current(username, xbox = xboxFor(username)) {
  const r = await xbox.request('GET', SETTINGS, { contractVersion: '3' })
  const user = r?.profileUsers?.[0]
  const get = id => user?.settings?.find(s => s.id === id)?.value
  return { xuid: String(user?.id || ''), gamertag: get('Gamertag') || '', unique: get('UniqueModernGamertag') || get('Gamertag') || '' }
}

function xboxMessage(err) {
  if (err instanceof GamertagError) return err
  const status = err?.status
  const body = String(err?.body || err?.message || '').slice(0, 200)
  if (status === 409) return new GamertagError('gtTaken', 'そのゲーマータグは使えません(ほかの人が使っている・押さえている)')
  if (status === 400) return new GamertagError('gtRejected', `そのゲーマータグは Xbox に断られました(使えない文字・言葉か、長すぎるかも)${body ? `: ${body}` : ''}`)
  if (status === 401 || status === 403) return new GamertagError('gtDenied', `Xbox がこの bot のログインでは名前の変更を受け付けませんでした。${PAID_URL} で変えてください`)
  return new GamertagError('gtFailed', `Xbox に聞けませんでした(${status || ''} ${body})`.replace(/\(\s+/, '('))
}

// 1・2: 押さえて下見する(名前は変わらない)。{ current, gamertag, suffix, classic, composed, hasFree }
async function preview(username, want, xbox = xboxFor(username)) {
  const name = checkShape(want)
  try {
    const me = await current(username, xbox)
    // xuid が分からないまま進むと、reservationId が空で Xbox に断られ、原因が分からなくなる
    if (!me.xuid) throw new GamertagError('gtFailed', 'Xbox に聞けませんでした(この bot の XUID が分からない)')
    // 今と同じ名前なら押さえに行かない(自分の名前を押さえると、別の番号が付いた名前が返るかもしれない)。
    // クラシック(Player1234)とは比べない: 「Player#1234」の人が新しく「Player1234」を選ぶのは別の名前
    if (name.toLowerCase() === me.unique.toLowerCase()) throw new GamertagError('gtSame', `もう「${me.unique}」です`)
    const r = await xbox.request('POST', RESERVE, { contractVersion: '1', data: { gamertag: name, reservationId: me.xuid, targetGamertagFields: 'gamertag' } })
    if (!r?.gamertag) throw new GamertagError('gtFailed', 'Xbox に聞けませんでした(押さえた名前が返ってこない)')
    const tag = { gamertag: r.gamertag, gamertagSuffix: r.gamertagSuffix || '', classicGamertag: r.classicGamertag }
    const composed = r.composedGamertag || (tag.gamertagSuffix ? `${tag.gamertag}#${tag.gamertagSuffix}` : tag.gamertag)
    // 下見で 402(お金が要る)が返るなら、有料として扱う(エラーにしない)
    const p = await xbox.request('POST', CHANGE, { contractVersion: '6', data: { reservationId: me.xuid, gamertag: tag, preview: true, useLegacyEntitlement: false } })
      .catch(err => { if (err?.status === 402) return { hasFree: false }; throw err })
    return {
      current: me.unique, xuid: me.xuid, tag, composed,
      same: composed.toLowerCase() === me.unique.toLowerCase(),
      hasFree: !!p?.hasFree
    }
  } catch (err) { throw xboxMessage(err) }
}

// 3: 変える。無料でなければ変えずに paid を返す(xbox.com で買ってもらう)
async function change(username, want, xbox = xboxFor(username)) {
  const p = await preview(username, want, xbox)
  if (p.same) throw new GamertagError('gtSame', `もう「${p.current}」です`)
  if (!p.hasFree) return { ok: false, paid: true, url: PAID_URL, current: p.current, composed: p.composed }
  try {
    await xbox.request('POST', CHANGE, { contractVersion: '6', data: { reservationId: p.xuid, gamertag: p.tag, preview: false, useLegacyEntitlement: false } })
  } catch (err) {
    // 下見では無料だったのに断られた(お金が要る): 有料として案内する
    if (err?.status === 402) return { ok: false, paid: true, url: PAID_URL, current: p.current, composed: p.composed }
    throw xboxMessage(err)
  }
  // 変えた直後はプロフィールに古い名前が残っていることがある。そのときは古い名前を新しい名前として返さない
  const after = await current(username, xbox).catch(() => null)
  const fresh = after?.unique && after.unique.toLowerCase() !== p.current.toLowerCase() ? after.unique : null
  return { ok: true, before: p.current, gamertag: fresh || p.composed }
}

module.exports = { preview, change, current, checkShape, GamertagError, PAID_URL }
