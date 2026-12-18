// ============================================================
// Xbox のフレンド(Microsoft アカウントで入る bot だけ)
//
//  - 自動フレンド申請: FRIEND_ADD に書いたゲーマータグ(カンマ区切り)にフレンドリクエストを送る
//  - 自動承認: 届いたフレンドリクエストを1分ごとに見て承認し、フォローしてきた人もフォローし返す
//    (FRIEND_AUTO_ACCEPT=0 で止める)
//  (2024年からの Xbox: フレンド = リクエストを承認した双方向の関係、フォロー = 片方だけ。
//   フレンドのワールド(「フレンドのフレンド」まで)に入るには、フレンドである必要がある)
//  ※ リクエストの送信・承認の宛先は公開されていない(2026-10 に xbox.com と同じ宛先で動くことを確かめた)
//
// ログインの情報は bot と同じ auth/名前/ を使う(同じ設定でないと、また Microsoft ログインが要る)
// ============================================================

const path = require('path')
const { Authflow, Titles } = require('prismarine-auth')
const { XboxClient } = require('prismarine-xbox-services')
const { title } = require('bedrock-protocol/src/client/xboxSession')

const FOLLOWERS = 'https://peoplehub.xboxlive.com/users/me/people/followers'
const RECEIVED = 'https://peoplehub.xboxlive.com/users/me/people/friendrequests(received)'
const detail = xuid => `https://peoplehub.xboxlive.com/users/me/people/xuids(${xuid})/decoration/detail`
const follow = xuid => `https://social.xboxlive.com/users/me/people/xuid(${xuid})`
// フレンドリクエストを送る。相手から届いていれば、承認になる
const befriend = xuid => `https://social.xboxlive.com/users/me/people/friends/v2/xuid(${xuid})`

function xboxFor(username) {
  // bedrock-protocol が bot のログインに使うのと同じ設定(保存してあるトークンを使い回す)
  const authflow = new Authflow(username, require('../paths').root('auth', username), {
    authTitle: Titles.MinecraftNintendoSwitch, deviceType: 'Nintendo', flow: 'live'
  }, code => console.log(`🔑 ${username}: ${code.verification_uri} でコード ${code.user_code} を入力してください(フレンド機能)`))
  return new XboxClient(authflow, title)
}

class Friends {
  constructor(username, { add = [], autoAccept = true, interval = 60000 } = {}) {
    this.username = username
    this.add = add.filter(Boolean)
    this.autoAccept = autoAccept
    this.interval = interval
    this.xbox = xboxFor(username)
    this.followed = new Set() // フォローした xuid(同じ人に何度も送らない)
    this.failed = new Map() // ゲーマータグ → 次に試す時刻(見つからない相手を何度も探さない)
  }

  start() {
    if (this.timer) return
    const run = () => this.tick().catch(err => console.log(`⚠️ フレンド: ${err.message?.slice(0, 120)}`))
    setTimeout(run, 5000)
    this.timer = setInterval(run, this.interval)
  }

  stop() {
    clearInterval(this.timer)
    this.timer = null
  }

  async tick() {
    // 1. 申請: 決めた相手にフレンドリクエストを送る(もうフレンド・送信済みなら送らない)
    for (const gamertag of this.add) {
      if ((this.failed.get(gamertag) || 0) > Date.now()) continue
      let profile
      try {
        profile = await this.xbox.getProfile({ gamertag })
      } catch (err) {
        console.log(`⚠️ フレンド申請: ${gamertag} が見つからない(${err.message?.slice(0, 60)})`)
        this.failed.set(gamertag, Date.now() + 30 * 60000)
        continue
      }
      if (this.followed.has(profile.xuid)) continue
      const rel = (await this.xbox.request('GET', detail(profile.xuid), { contractVersion: '7' }).catch(() => null))?.people?.[0]
      if (rel?.isFriend || rel?.isFriendRequestSent) { this.followed.add(profile.xuid); continue }
      await this.befriendUser(profile.xuid, profile.gamertag, rel?.isFriendRequestReceived ? '承認' : '申請')
    }

    if (!this.autoAccept) return

    // 2. 承認: 届いたフレンドリクエストを全部承認する
    const received = await this.xbox.request('GET', RECEIVED, { contractVersion: '7' })
    for (const person of received.people || []) {
      if (person.isFriend || this.followed.has(person.xuid)) continue
      await this.befriendUser(person.xuid, person.displayName || person.gamertag || person.xuid, '承認')
    }

    // 3. フォロー返し: フォローしてきた人をフォローし返す
    const res = await this.xbox.request('GET', FOLLOWERS, { contractVersion: '5' })
    for (const person of res.people || []) {
      if (person.isFollowedByCaller || this.followed.has(person.xuid)) continue
      await this.followUser(person.xuid, person.gamertag, 'フォロー返し')
    }
  }

  async befriendUser(xuid, gamertag, why) {
    try {
      await this.xbox.request('PUT', befriend(xuid), { contractVersion: '7' })
      this.followed.add(xuid)
      console.log(`🤝 フレンド(${why}): ${gamertag} ${why === '承認' ? 'のフレンドリクエストを承認した' : 'にフレンドリクエストを送った'}`)
    } catch (err) {
      console.log(`⚠️ フレンド(${why}): ${gamertag} にできない(${err.message?.slice(0, 80)})`)
      this.followed.add(xuid)
    }
  }

  async followUser(xuid, gamertag, why) {
    try {
      await this.xbox.request('PUT', follow(xuid), { contractVersion: '2' })
      this.followed.add(xuid)
      console.log(`🤝 フレンド(${why}): ${gamertag} をフォローした`)
    } catch (err) {
      console.log(`⚠️ フレンド(${why}): ${gamertag} をフォローできない(${err.message?.slice(0, 80)})`)
      this.followed.add(xuid) // 失敗した相手には、このプロセスの間はもう送らない
    }
  }
}

// 相手との関係(isFriend・gamertag など)。分からなければ null
async function relationTo(username, xuid) {
  return (await xboxFor(username).request('GET', detail(xuid), { contractVersion: '7' }).catch(() => null))?.people?.[0] || null
}

module.exports = { Friends, xboxFor, relationTo }
