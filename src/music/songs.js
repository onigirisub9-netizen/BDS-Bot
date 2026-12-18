// ============================================================
// 音ブロックの曲を保存する(ROOT/songs/<id>.json)
// 管理画面のサーバーが作って保存し、bot は id で読む(同じフォルダを見ている)
//   { id, name, source: 'audio' | 'midi', createdAt, length: 長さ(tick), options, notes: [[tick, 高さ, 大きさ 0〜100], …] }
// ============================================================

const fs = require('fs')
const path = require('path')
const paths = require('../paths')

const dir = () => paths.root('songs')
const ID_RE = /^[a-z0-9]{6,24}$/

function save({ name, source, options, notes }) {
  fs.mkdirSync(dir(), { recursive: true })
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  notes = [...notes].sort((a, b) => a.t - b.t || a.p - b.p)
  const song = {
    id,
    name: String(name || '曲').replace(/[\r\n]/g, ' ').slice(0, 80),
    source,
    createdAt: Date.now(),
    length: notes.length ? notes[notes.length - 1].t + 1 : 0,
    options: options || {},
    notes: notes.map(n => [n.t, n.p, Math.round((n.v ?? 1) * 100)])
  }
  fs.writeFileSync(path.join(dir(), id + '.json'), JSON.stringify(song))
  return song
}

function load(id) {
  if (!ID_RE.test(String(id))) return null
  try {
    const song = JSON.parse(fs.readFileSync(path.join(dir(), id + '.json'), 'utf8'))
    song.notes = song.notes.map(([t, p, v]) => ({ t, p, v: v / 100 }))
    return song
  } catch (_) {
    return null
  }
}

// 名前でさがす(チャットの !曲 名前 から)。同じ名前なら新しい方
function find(query) {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return null
  const all = list()
  const hit = all.find(s => s.id === q) || all.find(s => s.name.toLowerCase() === q) || all.find(s => s.name.toLowerCase().includes(q))
  return hit ? load(hit.id) : null
}

// 一覧(新しい順。音の中身は入れない)
function list() {
  let files = []
  try { files = fs.readdirSync(dir()).filter(f => f.endsWith('.json')) } catch (_) {}
  const out = []
  for (const f of files) {
    try {
      const s = JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8'))
      out.push({ id: s.id, name: s.name, source: s.source, createdAt: s.createdAt, length: s.length, count: s.notes.length })
    } catch (_) {}
  }
  return out.sort((a, b) => b.createdAt - a.createdAt)
}

function remove(id) {
  if (!ID_RE.test(String(id))) return false
  try { fs.unlinkSync(path.join(dir(), id + '.json')); return true } catch (_) { return false }
}

module.exports = { save, load, find, list, remove }
