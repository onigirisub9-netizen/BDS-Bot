// ============================================================
// ワールド: チャンクの生成・保存・読み込み、ブロックの読み書き、時刻
//   保存の場所: <データのフォルダ>/worlds/<名前>/
//     level.json            シード・地形の種類・出現地点・時刻
//     chunks/<x>.<z>.bin.gz 変えたチャンクだけ(変えていないチャンクはシードから作り直せる)
//     players/<名前>.json   プレイヤーの場所・持ち物・ゲームモード
// ============================================================

const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { Chunk, MIN_Y } = require('./chunk')
const { Generator } = require('./generator')

class World {
  constructor(registry, dir, options = {}) {
    this.r = registry
    this.dir = dir
    fs.mkdirSync(path.join(dir, 'chunks'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'players'), { recursive: true })
    const levelFile = path.join(dir, 'level.json')
    const saved = fs.existsSync(levelFile) ? JSON.parse(fs.readFileSync(levelFile, 'utf8')) : null
    this.level = saved || {
      seed: options.seed ?? Math.floor(Math.random() * 2 ** 31),
      type: options.type || 'normal',
      time: 1000,
      spawn: null,
      created: new Date().toISOString()
    }
    this.gen = new Generator(registry, this.level.seed, this.level.type)
    this.saveFailed = false
    this.chunks = new Map()
    if (!this.level.spawn) this.level.spawn = this.findSpawn()
    this.saveLevel()
  }

  get seed() { return this.level.seed }
  get time() { return this.level.time }
  set time(v) { this.level.time = v }
  get spawn() { return this.level.spawn }

  // 陸の上の出現地点を探す(原点から外へ)
  findSpawn() {
    for (let r = 0; r < 4000; r += 16) {
      for (const [x, z] of [[r, 0], [0, r], [-r, 0], [0, -r], [r, r], [-r, -r]]) {
        const h = this.gen.height(x, z)
        if (h > 63 && h < 100) return { x, y: h + 1, z }
      }
    }
    return { x: 0, y: this.gen.height(0, 0) + 1, z: 0 }
  }

  key(cx, cz) { return cx + ',' + cz }
  chunkFile(cx, cz) { return path.join(this.dir, 'chunks', cx + '.' + cz + '.bin.gz') }

  chunk(cx, cz) {
    const k = this.key(cx, cz)
    let c = this.chunks.get(k)
    if (c) { c.lastUsed = Date.now(); return c }
    const file = this.chunkFile(cx, cz)
    if (fs.existsSync(file)) {
      try {
        c = Chunk.deserialize(cx, cz, this.r.AIR, zlib.gunzipSync(fs.readFileSync(file)))
      } catch (e) {
        console.log('⚠️ チャンク ' + k + ' が読めないので作り直す: ' + e.message)
      }
    }
    if (!c) c = this.gen.generate(cx, cz)
    c.lastUsed = Date.now()
    this.chunks.set(k, c)
    return c
  }

  getBlock(x, y, z) {
    if (y < MIN_Y || y > 319) return this.r.AIR
    return this.chunk(x >> 4, z >> 4).get(x & 15, y, z & 15)
  }

  setBlock(x, y, z, hash) {
    if (y < MIN_Y || y > 319) return false
    const c = this.chunk(x >> 4, z >> 4)
    if (!c.set(x & 15, y, z & 15, hash)) return false
    c.dirty = true
    return true
  }

  blockEntity(x, y, z) { return this.chunk(x >> 4, z >> 4).blockEntities.get(x + ',' + y + ',' + z) }
  setBlockEntity(x, y, z, data) {
    const c = this.chunk(x >> 4, z >> 4)
    const k = x + ',' + y + ',' + z
    if (data) c.blockEntities.set(k, data)
    else c.blockEntities.delete(k)
    c.dirty = true
  }

  // 一番上の空気でないブロックの y
  topY(x, z) { return this.chunk(x >> 4, z >> 4).top(x & 15, z & 15) ?? MIN_Y }

  saveLevel() {
    writeAtomic(path.join(this.dir, 'level.json'), JSON.stringify(this.level, null, 2))
  }

  // 変えたチャンクを書き出す。keep にないチャンクで、しばらく使っていないものはメモリから外す
  save(keep = new Set()) {
    let saved = 0
    const now = Date.now()
    for (const [k, c] of this.chunks) {
      if (c.dirty) {
        writeAtomic(this.chunkFile(c.x, c.z), zlib.gzipSync(c.serialize(), { level: 6 }))
        c.dirty = false
        saved++
      }
      if (!keep.has(k) && now - c.lastUsed > 60000) this.chunks.delete(k)
    }
    this.saveLevel()
    return saved
  }

  // (名前の記号を _ にすると「a b」と「a!b」が同じファイルになる。16進にして、フォルダの外も指せないようにする)
  playerFile(key) {
    const hex = Buffer.from(String(key)).toString('hex')
    // (長すぎる名前は、全体のハッシュにする。途中で切ると、先頭が同じ別の名前とぶつかる)
    return path.join(this.dir, 'players', (hex.length <= 200 ? hex : 'h' + require('crypto').createHash('sha256').update(hex).digest('hex')) + '.json')
  }
  loadPlayer(name) {
    try { return JSON.parse(fs.readFileSync(this.playerFile(name), 'utf8')) } catch { return null }
  }
  savePlayer(name, data) { writeAtomic(this.playerFile(name), JSON.stringify(data)) }
}

// 書いている途中で止まっても壊れないように、別の名前に書いてから置き換える
function writeAtomic(file, data) {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, data)
  fs.renameSync(tmp, file)
}

module.exports = { World }
