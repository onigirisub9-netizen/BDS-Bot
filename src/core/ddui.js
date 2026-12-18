// 新しい形式の画面(データ駆動 UI。Script API の @minecraft/server-ui の CustomForm など)を読む
//
// サーバーは画面の中身を clientbound_data_store で「入れ子の表」として送り、clientbound_data_driven_ui_show_screen で開く。
// minecraft-data(1.26.60)のこのパケットの形は実物と合っていない(変更の種類が 4 バイトでなく varint・値の種類 3 がない)ので、
// 生のバイト列から自分で読む(BDS 1.26.66 で確かめた形)
//   値の種類: 0 なし / 1 真偽 / 2 整数(8 バイト)/ 3 小数(8 バイト)/ 4 文字 / 5 配列(数 + 値…)/ 6 表(数 + [キー, 値]…)

function reader(buf, pos = 0) {
  const need = n => { if (pos + n > buf.length) throw new Error('data store: short packet') }
  const r = {
    get pos() { return pos },
    varint() {
      let v = 0, shift = 0, b
      do { need(1); b = buf[pos++]; v += (b & 0x7f) * 2 ** shift; shift += 7 } while (b & 0x80 && shift < 64)
      if (b & 0x80 || !Number.isSafeInteger(v)) throw new Error('data store: bad varint') // (終わりのない・大きすぎる数)
      return v
    },
    u32() { need(4); const v = buf.readUInt32LE(pos); pos += 4; return v },
    i32() { need(4); const v = buf.readInt32LE(pos); pos += 4; return v },
    f64() { need(8); const v = buf.readDoubleLE(pos); pos += 8; return v },
    i64() { need(8); const v = buf.readBigInt64LE(pos); pos += 8; return Number(v) },
    bool() { need(1); return buf[pos++] !== 0 },
    str() { const n = r.varint(); need(n); const s = buf.toString('utf8', pos, pos + n); pos += n; return s }
  }
  return r
}

const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function readValue(r, depth = 0) {
  if (depth > 32) throw new Error('too deep')
  const type = r.i32()
  switch (type) {
    case 0: return null
    case 1: return r.bool()
    case 2: return r.i64()
    case 3: return r.f64()
    case 4: return r.str()
    case 5: { // 配列(rawtext の中身など)
      const n = r.varint()
      const out = []
      for (let i = 0; i < n; i++) out.push(readValue(r, depth + 1))
      return out
    }
    case 6: {
      const n = r.varint()
      const out = Object.create(null) // (__proto__ などのキーで、ほかの物を書き換えられないように)
      for (let i = 0; i < n; i++) { const k = r.str(); const v = readValue(r, depth + 1); if (!BAD_KEYS.has(k)) out[k] = v }
      return out
    }
    default: throw new Error('unknown data store value type ' + type)
  }
}

// packet の生のバイト列(先頭の packet id を含む)から、変更の一覧を読む
function parseDataStore(full) {
  const r = reader(full)
  r.varint() // packet id
  const n = r.varint()
  const updates = []
  for (let i = 0; i < n; i++) {
    const kind = r.varint()
    if (kind === 1) { // change: 表の 1 項目をまるごと置き換える
      updates.push({ kind: 'change', name: r.str(), property: r.str(), updateCount: r.u32(), value: readValue(r) })
    } else if (kind === 0) { // update: 表の中の 1 か所(path)だけ変える
      const name = r.str(), property = r.str(), path = r.str()
      const t = r.u32()
      if (t > 2) throw new Error('unknown data store update type ' + t)
      const value = t === 0 ? r.f64() : t === 1 ? r.bool() : r.str()
      updates.push({ kind: 'update', name, property, path, value, updateCount: r.u32(), pathUpdateCount: r.u32() })
    } else if (kind === 2) {
      updates.push({ kind: 'removal', name: r.str() })
    } else throw new Error('unknown data store change ' + kind)
  }
  return updates
}

// clientbound_data_driven_ui_show_screen: 画面の名前・番号・中身の表の番号
function parseShowScreen(full) {
  const r = reader(full)
  r.varint()
  const screenId = r.str()
  const formId = r.u32()
  const instanceId = r.bool() ? r.u32() : null
  return { screenId, formId, instanceId }
}
// clientbound_data_driven_ui_close_screen: 番号がなければ全部閉じる
function parseCloseScreen(full) {
  const r = reader(full)
  r.varint()
  return { formId: r.bool() ? r.u32() : null }
}

function varint(n) {
  const b = []
  let v = BigInt.asUintN(64, BigInt(n)) // (負の数は符号なしの 64 ビットとして書く。そのままだと終わらない)
  do { let x = Number(v & 0x7fn); v >>= 7n; if (v) x |= 0x80; b.push(x) } while (v)
  return Buffer.from(b)
}
const str = s => { const v = Buffer.from(String(s), 'utf8'); return Buffer.concat([varint(v.length), v]) }
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b }
const f64 = n => { const b = Buffer.alloc(8); b.writeDoubleLE(n); return b }

// 画面の中の 1 か所に書き込む(ボタンを押す = onClick を 1 増やす)。BDS 1.26.66(プロトコル 2225)の形:
// 名前・表の名前・場所(layout[5].onClick)・値の種類(varint: 0 小数 / 1 真偽 / 2 文字)・値・表の回数・場所の回数
function encodeWrite(property, path, value, propertyCount, pathCount) {
  const v = typeof value === 'boolean' ? Buffer.concat([varint(1), Buffer.from([value ? 1 : 0])])
    : typeof value === 'number' ? Buffer.concat([varint(0), f64(value)])
      : Buffer.concat([varint(2), str(value)])
  return Buffer.concat([varint(332), str('minecraft'), str(property), str(path), v, u32(propertyCount), u32(pathCount)])
}
// 画面を閉じた(理由は小文字: clientcanceled など)
function encodeClosed(formId, reason = 'clientcanceled') {
  return Buffer.concat([varint(343), u32(formId), str(reason)])
}
// NPC の会話のボタン(request: 1 = ボタンを押す / 2 = 閉じる)
function encodeNpcRequest(entityId, request, action, scene) {
  return Buffer.concat([varint(98), varint(entityId), Buffer.from([request & 0xff]), str(''), Buffer.from([action & 0xff]), str(scene || '')])
}

// 場所(layout[5].onClick)の値を読む・書く
function pathKeys(path) {
  const keys = String(path).replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)
  if (!keys.length || keys.some(k => BAD_KEYS.has(k))) return null
  return keys
}
function getPath(obj, path) {
  const keys = pathKeys(path)
  if (!keys) return undefined
  let o = obj
  for (const k of keys) { if (o == null || typeof o !== 'object' || !Object.prototype.hasOwnProperty.call(o, k)) return undefined; o = o[k] }
  return o
}
function setPath(obj, path, value) {
  const keys = pathKeys(path)
  if (!keys) return
  let o = obj
  // (配列は、今ある番号の所だけ書ける。length などを書くと配列が壊れる)
  const okKey = (o, k) => !Array.isArray(o) || (/^\d+$/.test(k) && Number(k) < o.length)
  for (const k of keys.slice(0, -1)) {
    if (!okKey(o, k)) return
    if (!Object.prototype.hasOwnProperty.call(o, k) || o[k] == null || typeof o[k] !== 'object') o[k] = Object.create(null)
    o = o[k]
  }
  if (!okKey(o, keys[keys.length - 1])) return
  o[keys[keys.length - 1]] = value
}

// サーバーから届いた画面の中身を覚えておく(表ごとに、中身・回数・場所ごとの回数)
class DduiState {
  constructor() { this.props = new Map() }
  apply(updates) {
    for (const u of updates) {
      if (u.name !== undefined && u.name !== 'minecraft') continue // (画面に使うのは minecraft の表だけ)
      if (u.kind === 'change') this.props.set(u.property, { value: u.value, count: u.updateCount, paths: new Map() })
      else if (u.kind === 'update') {
        const p = this.props.get(u.property)
        if (!p) continue
        if (p.value && typeof p.value === 'object') setPath(p.value, u.path, u.value)
        p.count = u.updateCount
        p.paths.set(u.path, u.pathUpdateCount)
      } else if (u.kind === 'removal') {
        // (名前ごと消える。minecraft の表なら全部)
        if (u.name === 'minecraft') this.props.clear()
      }
    }
  }
  // 画面の番号から、その中身の表を探す(custom_form_data_<番号>・message_box_data_<番号>)
  propertyOf(screen) {
    if (screen.instanceId == null) return null
    const kind = /message_box/.test(screen.screenId || '') ? 'message_box_data_' : 'custom_form_data_'
    if (this.props.has(kind + screen.instanceId)) return kind + screen.instanceId
    for (const k of this.props.keys()) if (k.endsWith('_' + screen.instanceId)) return k
    return null
  }
  // 押したときに送るもの。場所の回数は、前の回数 + 1
  write(property, path, value) {
    const p = this.props.get(property)
    if (!p) return null
    const next = ((p.paths.get(path) || 0) + 1) >>> 0
    p.paths.set(path, next)
    if (p.value && typeof p.value === 'object') setPath(p.value, path, value)
    return encodeWrite(property, path, value, p.count, next)
  }
  value(property, path) { const p = this.props.get(property); return p ? getPath(p.value, path) : undefined }
}

// 画面の中身を、ふだんのメニュー(フォーム)と同じ形 { type: 'form', title, content, buttons: [{ text }] } にする。
// paths[i] が i 番目のボタンを押したときに書く場所。閉じるボタンがあれば closePath
function toForm(screen, data) {
  if (!data || typeof data !== 'object') return null
  const visible = e => e && typeof e === 'object' && e.visible !== false
  const buttons = [], paths = [], texts = []
  if (/message_box/.test(screen.screenId)) {
    for (const key of ['button1', 'button2']) if (visible(data[key])) { buttons.push({ text: data[key].label ?? '' }); paths.push(key + '.onClick') }
    if (data.body != null) texts.push(data.body)
  } else {
    const layout = data.layout && typeof data.layout === 'object' ? data.layout : {}
    const keys = Object.keys(layout).filter(k => /^\d+$/.test(k)).sort((a, b) => a - b)
    for (const k of keys) {
      const e = layout[k]
      if (!visible(e)) continue
      if (e.button_visible && 'onClick' in e) { buttons.push({ text: e.label ?? '' }); paths.push(`layout[${k}].onClick`) } else if ((e.label_visible || e.header_visible) && e.text != null) texts.push(e.text)
    }
  }
  const closePath = visible(data.closeButton) && 'onClick' in data.closeButton ? 'closeButton.onClick' : null
  return { form: { type: 'form', title: data.title ?? '', content: { rawtext: texts.map(t => (typeof t === 'object' ? t : { text: String(t) })).flatMap((t, i) => (i ? [{ text: ' ' }, t] : [t])) }, buttons }, paths, closePath }
}

module.exports = { parseDataStore, readValue, reader, parseShowScreen, parseCloseScreen, encodeWrite, encodeClosed, encodeNpcRequest, DduiState, toForm, getPath, setPath }
