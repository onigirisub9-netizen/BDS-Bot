// ============================================================
// bot ごとのアプリの設定(!cmd suffix・echo・attack など)を、ファイルに残す
//
// 1つの設定 = 1つのファイル(ROOT/<種類>-<名前>.json。前の版と同じ名前なので、そのまま引き継げる)。
// section(名前, 既定の値, 正しいか調べる関数) で、読む(get)・書く(set)・一部だけ変える(update)を作る。
// ============================================================

const fs = require('fs')
const paths = require('../paths')

// 種類 → ファイル名の頭(前の版で使っていた名前)
const FILES = {
  auto: 'autocmd', every: 'repeatcmd', loop: 'loopchat', echo: 'echo', suffix: 'suffix', mention: 'mention', attack: 'attack', autochat: 'autochat', wsauto: 'wsauto', wsevery: 'wsevery', wsloop: 'wsloop', wsconnect: 'wsconnect'
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch (_) { return fallback }
}

function createSettings(username) {
  return {
    section(kind, defaults, validate = v => v) {
      const file = paths.root(`${FILES[kind] || kind}-${username}.json`)
      let value = validate(readJson(file, defaults))
      return {
        get: () => value,
        set(next) {
          value = next
          fs.writeFileSync(file, JSON.stringify(next, null, 2))
          return value
        },
        update(patch) { return this.set({ ...value, ...patch }) },
        // ほかの手段(手で書きかえるなど)で変わったときのために、毎回ファイルから読み直す
        reload: () => (value = validate(readJson(file, defaults)))
      }
    }
  }
}

module.exports = { createSettings, readJson }
