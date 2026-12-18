// ============================================================
// 経路探索 (A*)
//
// 「立てる場所」を1ブロック単位でつないで最短ルートを探す。
//  - 平地を8方向に歩く
//  - 1段の段差を登る(ジャンプ)
//  - 3段までなら飛び降りる
//  - 1〜3マスの穴を、走って跳んで越える(パルクール。まっすぐ東西南北だけ。頭の上が空いているとき)
//  - 溶岩・サボテンなどは避ける
// ============================================================

const MAX_DROP = 3
const { CLIMBABLE, WATERY } = require('./physics')

const DIRECTIONS = [
  [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
  [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]
]

// 2分ヒープ(優先度つきキュー)
class Heap {
  constructor() {
    this.items = []
  }

  get size() {
    return this.items.length
  }

  push(node) {
    const items = this.items
    items.push(node)

    let i = items.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (items[parent].f <= node.f) break
      items[i] = items[parent]
      i = parent
    }
    items[i] = node
  }

  pop() {
    const items = this.items
    const top = items[0]
    const last = items.pop()

    if (items.length > 0) {
      let i = 0
      const length = items.length

      while (true) {
        const left = i * 2 + 1
        const right = left + 1
        let smallest = i
        let smallestF = last.f

        if (left < length && items[left].f < smallestF) {
          smallest = left
          smallestF = items[left].f
        }
        if (right < length && items[right].f < smallestF) {
          smallest = right
        }
        if (smallest === i) break

        items[i] = items[smallest]
        i = smallest
      }
      items[i] = last
    }

    return top
  }
}

class Pathfinder {
  constructor(world) {
    this.world = world
  }

  // 当たり判定が1マスより高いブロック(フェンス・塀・フェンスゲート)
  tall(x, y, z) {
    const b = this.world.getBlock(x, y, z)
    return !!b && b.boxes.some(box => box[4] > 1.01)
  }

  // はしご・ツタ(薄い当たり判定があっても、中に入れる)
  climbable(x, y, z) {
    return CLIMBABLE.test(this.world.getBlock(x, y, z)?.name || '')
  }

  // 体が入るか(足元と頭の2ブロックが空いている)
  passable(x, y, z) {
    const world = this.world
    if (world.getBlock(x, y, z) === null) return false
    // (はしご・ツタは中に入れる。フェンスゲートは閉まっていても開けて通る)
    const open = (y) => !world.isSolid(x, y, z) || this.climbable(x, y, z) || !!world.getBlock(x, y, z)?.gate

    return (
      open(y) &&
      open(y + 1) &&
      !world.isDangerous(x, y, z) &&
      !world.isDangerous(x, y + 1, z)
    )
  }

  // 立てる場所か(水面に浮いている所も含む。泳いで進める)
  standable(x, y, z) {
    if (!this.passable(x, y, z)) return false
    if (this.isWater(x, y, z) || this.isWater(x, y - 1, z)) return true
    if (this.climbable(x, y, z)) return true // はしごにつかまっていられる
    if (this.tall(x, y - 1, z)) return false // フェンス・塀・ゲート(高さ 1.5)の上には跳んでも乗れない
    return this.world.isSolid(x, y - 1, z) && !this.world.isDangerous(x, y - 1, z)
  }

  // 隣(足・頭の高さと足元)に溶岩があるか
  nearLava(x, y, z) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      for (const dy of [-1, 0, 1]) {
        if (/lava/.test(this.world.getBlock(x + dx, y + dy, z + dz)?.name || '')) return true
      }
    }
    return /lava/.test(this.world.getBlock(x, y - 1, z)?.name || '')
  }

  isWater(x, y, z) {
    return WATERY.test(this.world.getBlock(x, y, z)?.name || '')
  }

  // (x, y, z) から1歩で行ける場所
  neighbors(x, y, z) {
    const result = []

    // はしご・ツタの中: 真上・真下へ(登るのは遅い)
    if (this.climbable(x, y, z)) {
      if (this.passable(x, y + 1, z) && (this.climbable(x, y + 1, z) || this.standable(x, y + 1, z))) result.push({ x, y: y + 1, z, cost: 1.8, climb: true })
      if (this.passable(x, y - 1, z) && (this.climbable(x, y - 1, z) || this.standable(x, y - 1, z))) result.push({ x, y: y - 1, z, cost: 1.2, climb: true })
    } else if (this.climbable(x, y - 1, z) && this.passable(x, y - 1, z)) {
      // はしごの上の口から降りる
      result.push({ x, y: y - 1, z, cost: 1.2, climb: true })
    }

    for (const [dx, dz, cost] of DIRECTIONS) {
      const nx = x + dx
      const nz = z + dz

      // 斜めは角を削らないよう両隣も空いている必要がある
      if (dx !== 0 && dz !== 0) {
        if (!this.passable(x + dx, y, z) || !this.passable(x, y, z + dz)) continue
      }

      // 同じ高さ(水の中は泳ぐので遅い。溶岩の隣は危ないので遠回りする)
      if (this.standable(nx, y, nz)) {
        let c = this.isWater(nx, y, nz) || this.isWater(nx, y - 1, nz) ? cost * 2.5 : cost
        if (this.nearLava(nx, y, nz)) c += 8
        result.push({ x: nx, y, z: nz, cost: c })
        continue
      }

      // 1段登る(頭上も空いている必要がある)
      if (
        this.standable(nx, y + 1, nz) &&
        !this.world.isSolid(x, y + 2, z)
      ) {
        result.push({ x: nx, y: y + 1, z: nz, cost: cost + 1, jump: true })
        continue
      }

      // 飛び降りる
      if (!this.passable(nx, y, nz)) continue

      for (let drop = 1; drop <= MAX_DROP; drop++) {
        if (this.standable(nx, y - drop, nz)) {
          result.push({ x: nx, y: y - drop, z: nz, cost: cost + drop * 0.5 })
          break
        }
        if (!this.passable(nx, y - drop, nz)) break
      }
    }

    // 穴を跳んで越える(パルクール)。歩いて行ける所・降りて行ける所があれば、そちらを使う
    if (this.parkour !== false && !this.isWater(x, y, z) && !this.isWater(x, y - 1, z) && this.passable(x, y + 2, z)) {
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (const jump of this.parkourJumps(x, y, z, dx, dz)) result.push(jump)
      }
    }

    return result
  }

  // (x, y, z) から (dx, dz) の向きに、穴を跳んで越えて降りられる所
  //  統合版の走りジャンプは、同じ高さなら3マスの穴まで(4マス先に着く)。1段下へなら同じく3マスまで。1段上へは1マスまで
  //  穴のマスは、足・頭・跳んだときの頭(y+2)が空いていて、立てない(立てるなら歩けばいい)。降りて行ける浅い穴も越えない
  parkourJumps(x, y, z, dx, dz) {
    const out = []
    // 2マス以上の穴は助走が要る: 踏み切りの後ろ1マスに立てる所(走り出せる所)があるときだけ
    const runway = this.standable(x - dx, y, z - dz)
    for (let gap = 1; gap <= 3; gap++) {
      const gx = x + dx * gap
      const gz = z + dz * gap
      // 穴のマス: 体が通れて、立てない
      if (!this.passable(gx, y, gz) || !this.passable(gx, y + 1, gz) || !this.passable(gx, y + 2, gz)) break
      if (this.standable(gx, y, gz)) break
      // 1マス目の穴が浅い(1〜2段下に立てる)なら、降りて歩けるので跳ばない
      if (gap === 1 && (this.standable(gx, y - 1, gz) || this.standable(gx, y - 2, gz))) break
      if (this.isWater(gx, y - 1, gz)) break
      if (gap >= 2 && !runway) break
      const lx = x + dx * (gap + 1)
      const lz = z + dz * (gap + 1)
      // 着地点: 同じ高さ・1段下・(1マスの穴だけ)1段上
      for (const dy of gap === 1 ? [0, -1, 1] : [0, -1]) {
        const ly = y + dy
        if (!this.standable(lx, ly, lz) || this.isWater(lx, ly, lz) || !this.passable(lx, ly + 1, lz)) continue
        if (dy === 1 && !this.passable(lx, ly + 2, lz)) continue
        if (this.nearLava(lx, ly, lz)) continue
        out.push({ x: lx, y: ly, z: lz, cost: gap + 1 + 3 + gap, parkour: { gap, from: { x: x + 0.5, y, z: z + 0.5 } } })
        break
      }
    }
    return out
  }

  // 足元の座標から目的地までのルート。届かない場合は一番近づける所まで
  find(from, to, { maxNodes = 3000, range = 1.5 } = {}) {
    const start = this.groundOf(from)
    const goal = {
      x: Math.floor(to.x),
      y: Math.floor(to.y + 0.01),
      z: Math.floor(to.z)
    }

    const key = (x, y, z) => `${x},${y},${z}`
    const h = (x, y, z) => {
      const dx = Math.abs(x - goal.x)
      const dz = Math.abs(z - goal.z)
      return Math.max(dx, dz) + (Math.SQRT2 - 1) * Math.min(dx, dz) + Math.abs(y - goal.y) * 0.5
    }

    const startNode = { ...start, g: 0, f: h(start.x, start.y, start.z), parent: null }
    const open = new Heap()
    const best = new Map([[key(start.x, start.y, start.z), startNode]])
    const closed = new Set()

    open.push(startNode)

    let closest = startNode
    let closestH = startNode.f
    let expanded = 0

    while (open.size > 0 && expanded < maxNodes) {
      const node = open.pop()
      const nodeKey = key(node.x, node.y, node.z)

      if (closed.has(nodeKey)) continue
      closed.add(nodeKey)
      expanded++

      const nodeH = node.f - node.g
      if (nodeH < closestH) {
        closest = node
        closestH = nodeH
      }

      // 着いた: 横は range 以内、高さは1段以内(真上・真下は着いたことにしない)
      if (nodeH <= range && Math.abs(node.y - goal.y) <= 1) {
        return { path: buildPath(node), complete: true }
      }

      for (const next of this.neighbors(node.x, node.y, node.z)) {
        const nextKey = key(next.x, next.y, next.z)
        if (closed.has(nextKey)) continue

        const g = node.g + next.cost
        const known = best.get(nextKey)
        if (known && known.g <= g) continue

        const created = { x: next.x, y: next.y, z: next.z, jump: next.jump, climb: next.climb, parkour: next.parkour, g, f: g + h(next.x, next.y, next.z), parent: node }
        best.set(nextKey, created)
        open.push(created)
      }
    }

    return { path: buildPath(closest), complete: false }
  }

  // 空中にいても、真下の立てる場所から探索を始める
  groundOf(pos) {
    const x = Math.floor(pos.x)
    const z = Math.floor(pos.z)
    let y = Math.floor(pos.y + 0.01)

    for (let i = 0; i < 4; i++) {
      if (this.standable(x, y - i, z)) return { x, y: y - i, z }
    }

    return { x, y, z }
  }

  // 2点の間をまっすぐ歩けるか(障害物も穴もない)
  canWalkStraight(from, to) {
    // 高さが違う目的地(屋根の上と下など)は経路を探す
    if (Math.abs(Math.floor(to.y + 0.01) - Math.floor(from.y + 0.01)) > 1) return false

    const dx = to.x - from.x
    const dz = to.z - from.z
    const distance = Math.hypot(dx, dz)
    const steps = Math.ceil(distance / 0.5)
    const y = Math.floor(from.y + 0.01)

    for (let i = 1; i <= steps; i++) {
      const t = i / steps
      const x = Math.floor(from.x + dx * t)
      const z = Math.floor(from.z + dz * t)

      // 同じ高さか1段上なら歩ける
      if (!this.standable(x, y, z) && !this.standable(x, y + 1, z)) return false
    }

    return true
  }
}

function buildPath(node) {
  const path = []

  while (node) {
    path.push({ x: node.x + 0.5, y: node.y, z: node.z + 0.5, jump: !!node.jump, climb: !!node.climb, ...(node.parkour && { parkour: node.parkour }) })
    node = node.parent
  }

  path.reverse()
  path.shift() // 最初の地点は今いる場所

  return path
}

module.exports = { Pathfinder }
