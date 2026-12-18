// !cmd attack on [半径] / players / mobs / all / off: 半径(既定6・2〜32)の中のプレイヤー(持ち主・仲間の bot を除く)と
// 敵 mob に自分から攻撃する(アナーキーサーバーで身を守る)。クリーパーは殴ると爆発に巻き込まれるので、いつもどおり離れる
const PLAYERS = /^(players?|プレイヤー|人|玩家|플레이어)$/i
const MOBS = /^(mobs?|モブ|敵|生物|怪物|몹|몬스터)$/i
const ALL = /^(all|全部|全て|すべて|전부)$/i

module.exports = function attack(ctx) {
  const settings = ctx.settings.section('attack', { on: false, radius: 6, players: true, mobs: true, animals: false })
  const status = () => {
    const c = settings.get()
    const kinds = [c.players && ctx.L('scan.kind.player'), c.mobs && ctx.L('scan.kind.mob'), c.animals && ctx.L('attackAnimals')].filter(Boolean).join('・')
    return c.on ? ctx.L('attackOn', { radius: c.radius, kinds }) : ctx.L('attackOff')
  }
  const inReach = distance => settings.get().on && distance <= settings.get().radius

  return {
    commands: [{
      pattern: /^!cmd\s+attack(?:\s+(.+))?$/i,
      run(m) {
        const args = (m[1] || '').trim().split(/\s+/).filter(Boolean)
        if (args.some(a => /^(off|オフ|やめる|stop)$/i.test(a))) settings.update({ on: false })
        else if (args.length) {
          const c = { ...settings.get(), on: true }
          for (const a of args) {
            if (/^\d+$/.test(a)) c.radius = Math.min(32, Math.max(2, Number(a)))
            else if (PLAYERS.test(a)) Object.assign(c, { players: true, mobs: false, animals: false })
            else if (MOBS.test(a)) Object.assign(c, { players: false, mobs: true, animals: false })
            else if (ALL.test(a)) Object.assign(c, { players: true, mobs: true, animals: true })
            else if (/^(on|オン)$/i.test(a)) Object.assign(c, { players: true, mobs: true, animals: false })
          }
          settings.set(c)
        }
        ctx.info(status())
      }
    }],
    clear: () => settings.update({ on: false }),
    // 狙うか(true / false)。決めないときは undefined(bot のいつもの決め方にまかせる)
    wantsTarget(entity, category, distance) {
      if (!inReach(distance)) return undefined
      const c = settings.get()
      if (category === 'player') return c.players && !ctx.isOwner(entity.name) && !ctx.team.includes(entity.name)
      if (category === 'hostile' && entity.name !== 'creeper') return c.mobs
      if (category === 'animal' && c.animals) return true
      return undefined
    },
    // 武器が弱くても、この距離の敵には向かっていく
    inReach
  }
}
