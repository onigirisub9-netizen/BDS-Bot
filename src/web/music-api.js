// ============================================================
// 管理画面のサーバーの「🎵 演奏」の受け口(/api/music/…)
//
//   POST   /api/music/convert?name=曲名&sr=16000&sensitivity=0.5&maxPoly=3&minGap=2
//          中身: 1チャンネル・16bit(リトルエンディアン)の PCM か、MIDI ファイル(.mid)そのまま
//          → 音を取り出して ROOT/songs/ に保存し、{ song: { id, name, length, count }, preview } を返す
//          (mp3・mp4・ogg などを PCM にするのはアプリ(Android の MediaCodec)。ここには PCM が届く)
//   GET    /api/music/songs        曲の一覧
//   GET    /api/music/songs/<id>   曲(音の中身も)
//   DELETE /api/music/songs/<id>   消す
// 演奏させるのは bot の受け口(/api/bots/<名前>/musicplay など。server.js から bot の <名前>.sock へ)
// ============================================================

const songs = require('../music/songs')
const { transcribe } = require('../music/transcribe')
const { parseMidi, isMidi } = require('../music/midi')

const LIMIT = 64 * 1024 * 1024 // 64MB(16000Hz の PCM で約 35 分)

function readRaw(req, limit = LIMIT) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > limit) { reject(new Error('tooLarge')); req.destroy(); return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

// 曲の様子を、画面で絵にしやすい形にする(最大 2000 個)
function preview(notes) {
  const step = Math.max(1, Math.ceil(notes.length / 2000))
  return notes.filter((_, i) => i % step === 0).map(n => [n.t, n.p])
}

async function handleMusic(req, res, url, send) {
  if (req.method === 'POST' && url.pathname === '/api/music/convert') {
    let body
    try { body = await readRaw(req) } catch (e) { return send(res, 413, { error: '大きすぎます(64MB まで)', code: 'tooLarge' }) }
    const q = url.searchParams
    const name = (q.get('name') || '曲').slice(0, 80)
    const options = {
      sensitivity: Number(q.get('sensitivity') ?? 0.5),
      maxPoly: Number(q.get('maxPoly') ?? 3),
      minGap: Number(q.get('minGap') ?? 2)
    }
    let notes
    let source
    const started = Date.now()
    try {
      if (isMidi(body)) {
        source = 'midi'
        notes = parseMidi(body)
      } else {
        const sr = Number(q.get('sr'))
        if (!(sr >= 8000 && sr <= 96000)) return send(res, 400, { error: 'sr(1秒のサンプル数)がありません', code: 'badRate' })
        if (body.length < sr) return send(res, 400, { error: '短すぎます(1秒もない)', code: 'tooShort' })
        source = 'audio'
        // (Buffer は大きな入れ物の途中から始まることがあるので、写してから 16bit として読む。この端末はどれもリトルエンディアン)
        const pcm = new Int16Array(new Uint8Array(body).buffer, 0, body.length >> 1)
        notes = transcribe(pcm, sr, options)
      }
    } catch (e) {
      return send(res, 400, { error: e.message, code: 'convertFailed' })
    }
    if (!notes.length) return send(res, 422, { error: '音を取り出せませんでした(静かすぎるか、音楽ではないかも)', code: 'noNotes' })
    const song = songs.save({ name, source, options: source === 'audio' ? options : {}, notes })
    console.log(`🎵 曲を作った: ${song.name}(${source}・${song.notes.length}音・${(song.length / 20).toFixed(1)}秒・${Date.now() - started}ms)`)
    return send(res, 200, { song: { id: song.id, name: song.name, source, length: song.length, count: song.notes.length }, preview: preview(notes) })
  }
  if (req.method === 'GET' && url.pathname === '/api/music/songs') return send(res, 200, { songs: songs.list() })
  const one = /^\/api\/music\/songs\/([a-z0-9]+)$/.exec(url.pathname)
  if (one && req.method === 'GET') {
    const song = songs.load(one[1])
    if (!song) return send(res, 404, { error: 'ない曲です', code: 'noSong' })
    return send(res, 200, { id: song.id, name: song.name, source: song.source, length: song.length, count: song.notes.length, preview: preview(song.notes) })
  }
  if (one && req.method === 'DELETE') return send(res, songs.remove(one[1]) ? 200 : 404, { ok: true })
  return send(res, 404, { error: 'not found' })
}

module.exports = { handleMusic }
