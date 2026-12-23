'use strict'
// サーバーの種類と、使えるバージョンの一覧(どれも公式の配布元から取る。アカウントは要らない)
// (PocketCube Server の Catalog と同じ動き。MIT・しろのAIあそびば)
const http = require('./http')

const TYPES = {
  vanilla: { id: 'vanilla', label: 'バニラ', desc: 'MODなし。公式のサーバーそのまま', addonDir: null, addonWord: 'MOD' },
  forge: { id: 'forge', label: 'Forge', desc: '対応しているMODが多い', addonDir: 'mods', addonWord: 'MOD' },
  neoforge: { id: 'neoforge', label: 'NeoForge', desc: 'Forgeから分かれたローダー。主に1.20.2以降', addonDir: 'mods', addonWord: 'MOD' },
  fabric: { id: 'fabric', label: 'Fabric', desc: '軽い。新しいバージョンへの対応が早い', addonDir: 'mods', addonWord: 'MOD' },
  quilt: { id: 'quilt', label: 'Quilt', desc: 'Fabric向けのMODもだいたい動く', addonDir: 'mods', addonWord: 'MOD' },
  paper: { id: 'paper', label: 'Paper', desc: 'MODではなくプラグインを入れる', addonDir: 'plugins', addonWord: 'プラグイン' }
}

const MOJANG_MANIFEST = 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json'
const FORGE_MAVEN = 'https://maven.minecraftforge.net/net/minecraftforge/forge'
const FORGE_PROMOS = 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json'
const NEO_MAVEN = 'https://maven.neoforged.net/releases/net/neoforged/neoforge'
const FABRIC_META = 'https://meta.fabricmc.net/v2'
const QUILT_META = 'https://meta.quiltmc.org/v3'
const QUILT_INSTALLER = 'https://quiltmc.org/api/v1/download-latest-installer/java-universal'
const PAPER_FILL = 'https://fill.papermc.io/v3/projects/paper'

// "1.20.1" → [1,20,1]、"26.1.2" → [26,1,2]。プレリリースなどは数字の部分だけ見る
function key(v) { const out = []; for (const s of String(v).split(/[.\-_+]/)) { if (!/^\d+$/.test(s)) break; out.push(Number(s)) } return out }
function compare(a, b) { const ka = key(a), kb = key(b); for (let i = 0; i < Math.max(ka.length, kb.length); i++) { const d = (ka[i] || 0) - (kb[i] || 0); if (d) return d } return 0 }
const isRelease = v => /^\d+(\.\d+){1,2}$/.test(v)
// 扱うのは 1.18 以降(Java 17 以上で動くもの)
const isSupported = mc => compare(mc, '1.18') >= 0 && isRelease(mc)
// そのバージョンに要る Java
const javaFor = mc => compare(mc, '26') >= 0 ? 25 : compare(mc, '1.20.5') >= 0 ? 21 : 17
const desc = (a, b) => compare(b, a)

// NeoForge の版 → Minecraft の版(21.1.77 → 1.21.1、20.4.200 → 1.20.4、21.0.10 → 1.21、26.1.2.76 → 26.1.2、26.1.0.10-beta → 26.1)
function neoToMc(neo) {
  const k = key(neo)
  if (k.length < 3) return null
  if (k[0] >= 26) return k.length < 4 ? null : k[2] === 0 ? k[0] + '.' + k[1] : k[0] + '.' + k[1] + '.' + k[2]
  return k[1] === 0 ? '1.' + k[0] : '1.' + k[0] + '.' + k[1]
}
// スナップショット向けなどの試作版。beta は正式版の前の普通の版なので残す
const isNeoPreview = v => /alpha|snapshot|pre|rc/i.test(v)

const mavenVersions = async url => [...(await http.getText(url)).matchAll(/<version>([^<]+)<\/version>/g)].map(m => m[1].trim())
const stableVersions = arr => arr.filter(o => o.stable !== false).map(o => o.version)

async function gameVersions(type) {
  let list
  switch (type) {
    case 'vanilla': list = (await http.getJson(MOJANG_MANIFEST)).versions.filter(v => v.type === 'release').map(v => v.id); break
    case 'paper': list = Object.values((await http.getJson(PAPER_FILL)).versions).flat(); break
    case 'fabric': list = stableVersions(await http.getJson(FABRIC_META + '/versions/game')); break
    case 'quilt': list = stableVersions(await http.getJson(QUILT_META + '/versions/game')); break
    case 'forge': list = (await mavenVersions(FORGE_MAVEN + '/maven-metadata.xml')).map(v => v.split('-')[0]); break
    case 'neoforge': list = (await mavenVersions(NEO_MAVEN + '/maven-metadata.xml')).filter(v => !isNeoPreview(v)).map(neoToMc).filter(Boolean); break
    default: throw new Error('知らない種類です: ' + type)
  }
  return [...new Set(list.filter(isSupported))].sort(desc)
}

// ローダー(Forge 本体など)の版の一覧と、おすすめ
async function loaderVersions(type, mc) {
  switch (type) {
    case 'vanilla': return { versions: [], recommended: null }
    case 'forge': {
      const vs = (await mavenVersions(FORGE_MAVEN + '/maven-metadata.xml')).filter(v => v.startsWith(mc + '-')).map(v => v.slice(mc.length + 1)).filter(v => !v.includes('-')).sort(desc)
      let rec = null
      try { const p = (await http.getJson(FORGE_PROMOS)).promos; rec = p[mc + '-recommended'] || p[mc + '-latest'] || null } catch (_) {}
      return { versions: vs, recommended: rec || vs[0] || null }
    }
    case 'neoforge': {
      const vs = (await mavenVersions(NEO_MAVEN + '/maven-metadata.xml')).filter(v => !isNeoPreview(v) && neoToMc(v) === mc).sort((a, b) => compare(b, a) || a.length - b.length)
      return { versions: vs, recommended: vs.find(v => !v.includes('beta')) || vs[0] || null }
    }
    case 'fabric': {
      const items = (await http.getJson(FABRIC_META + '/versions/loader/' + encodeURIComponent(mc))).map(o => o.loader)
      return { versions: items.map(l => l.version), recommended: (items.find(l => l.stable) || items[0] || {}).version || null }
    }
    case 'quilt': {
      const vs = (await http.getJson(QUILT_META + '/versions/loader/' + encodeURIComponent(mc))).map(o => o.loader.version)
      return { versions: vs, recommended: vs.find(v => !/beta|rc|pre/.test(v)) || vs[0] || null }
    }
    case 'paper': {
      const builds = await http.getJson(PAPER_FILL + '/versions/' + encodeURIComponent(mc) + '/builds')
      const ids = builds.map(b => String(b.id)).sort((a, b) => (Number(b) || 0) - (Number(a) || 0))
      const stable = builds.filter(b => ['STABLE', 'RECOMMENDED'].includes(String(b.channel || '').toUpperCase())).sort((a, b) => b.id - a.id)[0]
      return { versions: ids, recommended: stable ? String(stable.id) : ids[0] || null }
    }
  }
  throw new Error('知らない種類です: ' + type)
}

const forgeInstallerUrl = (mc, v) => FORGE_MAVEN + '/' + mc + '-' + v + '/forge-' + mc + '-' + v + '-installer.jar'
const neoInstallerUrl = v => NEO_MAVEN + '/' + v + '/neoforge-' + v + '-installer.jar'
async function fabricLauncherUrl(mc, loader) {
  let inst = '1.1.0'
  try { const items = await http.getJson(FABRIC_META + '/versions/installer'); inst = (items.find(o => o.stable) || items[0]).version } catch (_) {}
  return FABRIC_META + '/versions/loader/' + mc + '/' + loader + '/' + inst + '/server/jar'
}
async function paperDownload(mc, build) {
  const b = (await http.getJson(PAPER_FILL + '/versions/' + encodeURIComponent(mc) + '/builds')).find(x => String(x.id) === String(build))
  if (!b) throw new Error('Paper ' + mc + ' のビルド ' + build + ' が見つかりません')
  const d = b.downloads['server:default']
  return { url: d.url, sha256: (d.checksums && d.checksums.sha256) || null }
}
async function vanillaDownload(mc) {
  const e = (await http.getJson(MOJANG_MANIFEST)).versions.find(v => v.id === mc)
  if (!e) throw new Error('Mojang の一覧に ' + mc + ' がありません')
  const s = (await http.getJson(e.url)).downloads.server
  return { url: s.url, sha1: s.sha1 || null }
}

module.exports = { TYPES, key, compare, isRelease, isSupported, javaFor, neoToMc, gameVersions, loaderVersions, forgeInstallerUrl, neoInstallerUrl, fabricLauncherUrl, paperDownload, vanillaDownload, QUILT_INSTALLER }
