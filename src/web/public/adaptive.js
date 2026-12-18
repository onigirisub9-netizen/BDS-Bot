// 画面の大きさと端末に合わせて、管理画面の並べ方を自動で変える(iPhone・iPad・Mac・折りたたみ・Android・PC)
//   html の data-layout: compact(せまい・スマホ) / medium(中くらい・iPad の分割・開いた折りたたみ) / wide(広い・iPad・Mac・PC)
//   html の data-device: iphone / ipad / mac / fold / android / desktop(アプリからは window.BDS_NATIVE で教えてもらう)
//   html の data-input: touch / pointer(マウス・トラックパッド)
//   画面の向きを変えた・分割した・折りたたみを開いた・Mac でウインドウの大きさを変えた、のたびに並べ直す
(function () {
  const html = document.documentElement
  const N = window.BDS_NATIVE || {}
  function guessDevice() {
    if (N.device) return N.device
    const ua = navigator.userAgent
    if (/iPhone|iPod/.test(ua)) return 'iphone'
    if (/iPad/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ipad'
    if (/Android/.test(ua)) return 'android'
    if (/Macintosh/.test(ua)) return 'mac'
    return 'desktop'
  }
  function apply() {
    // (innerWidth は、はみ出した物があると広くなるので、見えている幅を使う)
    const w = document.documentElement.clientWidth || window.innerWidth
    const layout = w < 640 ? 'compact' : w < 1024 ? 'medium' : 'wide'
    let device = guessDevice()
    // 折りたたみの iPhone・Android: 開くと横幅が広がる(閉じると compact に戻る)
    if ((device === 'iphone' || device === 'android') && layout !== 'compact' && Math.min(screen.width, screen.height) >= 600) device = 'fold'
    const input = matchMedia('(hover: hover) and (pointer: fine)').matches ? 'pointer' : 'touch'
    const changed = html.dataset.layout !== layout
    Object.assign(html.dataset, { layout, device, input })
    if (changed) window.dispatchEvent(new CustomEvent('layoutchange', { detail: { layout, device, input } }))
  }
  apply()
  let t
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(apply, 60) })
  window.addEventListener('orientationchange', apply)
  window.BDS_applyLayout = apply

  // 切り欠き・ホームバーに隠れないように(viewport-fit=cover)
  const vp = document.querySelector('meta[name=viewport]')
  if (vp && !/viewport-fit/.test(vp.content)) vp.content += ', viewport-fit=cover'

  const css = `
  body { padding-left: env(safe-area-inset-left); padding-right: env(safe-area-inset-right); }
  main { padding-top: max(16px, env(safe-area-inset-top)); }
  header { padding-top: max(8px, env(safe-area-inset-top)) !important; }
  footer { padding-bottom: max(8px, env(safe-area-inset-bottom)) !important; }
  /* ページの切りかえ(せまい画面は下、広い画面は左) */
  #bdsNav { position: fixed; z-index: 50; display: flex; gap: 4px; background: var(--card); border-color: var(--line); }
  #bdsNav a { flex: 1; display: flex; align-items: center; justify-content: center; gap: 6px; padding: 8px 10px; border-radius: 10px; color: var(--muted); text-decoration: none; font-size: 13px; font-weight: 600; }
  #bdsNav a.on { color: var(--accent); background: color-mix(in srgb, var(--accent) 12%, transparent); }
  #bdsNav a span.i { font-size: 20px; line-height: 1; }
  html[data-layout=compact] #bdsNav { left: 0; right: 0; bottom: 0; border-top: 1px solid var(--line); padding: 4px 8px max(4px, env(safe-area-inset-bottom)); }
  html[data-layout=compact] #bdsNav a { flex-direction: column; gap: 0; font-size: 11px; }
  html[data-layout=compact] #bdsNav .brand { display: none; }
  main select { max-width: 100%; }
  html[data-layout=compact] body.has-nav { padding-bottom: calc(64px + env(safe-area-inset-bottom)); }
  html:not([data-layout=compact]) #bdsNav { top: 0; bottom: 0; left: 0; width: 200px; flex-direction: column; border-right: 1px solid var(--line); padding: max(16px, env(safe-area-inset-top)) 10px 16px max(10px, env(safe-area-inset-left)); }
  html:not([data-layout=compact]) #bdsNav a { flex: none; justify-content: flex-start; font-size: 14px; }
  html:not([data-layout=compact]) #bdsNav .brand { font-weight: 800; font-size: 16px; padding: 4px 10px 12px; color: var(--text); }
  html[data-layout=medium] #bdsNav { width: 72px; }
  html[data-layout=medium] #bdsNav a { flex-direction: column; justify-content: center; font-size: 10px; gap: 2px; padding: 8px 2px; }
  html[data-layout=medium] #bdsNav .brand { display: none; }
  html[data-layout=medium] body.has-nav { padding-left: calc(72px + env(safe-area-inset-left)); }
  html[data-layout=wide] body.has-nav { padding-left: calc(200px + env(safe-area-inset-left)); }
  /* 中くらい: 2列 */
  html[data-layout=medium] main.bds-cols { max-width: 1000px; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px; align-items: start; }
  html[data-layout=medium] main.bds-cols > * { margin: 0; grid-column: auto; }
  html[data-layout=medium] main.bds-cols > :not(section), html[data-layout=medium] main.bds-cols > section:first-of-type { grid-column: 1 / -1; }
  /* 広い: 左に大きな列(bot の一覧・状態)、右に残り */
  html[data-layout=wide] main.bds-cols { max-width: 1440px; display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(340px, 1fr); grid-auto-flow: row dense; gap: 16px; align-items: start; }
  html[data-layout=wide] main.bds-cols > * { margin: 0; grid-column: 2; }
  html[data-layout=wide] main.bds-cols > :not(section) { grid-column: 1 / -1; }
  html[data-layout=wide] main.bds-cols > section:first-of-type { grid-column: 1; grid-row: 2 / span 40; }
  html[data-layout=wide] pre.chat { max-height: 420px; }
  html[data-layout=wide] pre { max-height: 300px; }
  /* チャットの画面: 広いときは真ん中に寄せる */
  html:not([data-layout=compact]) body.chat-page #feed, html:not([data-layout=compact]) body.chat-page footer > * { max-width: 980px; margin-left: auto; margin-right: auto; width: 100%; }
  /* マウス・トラックパッド(Mac・PC): 小さめのボタンと、上に乗せたときの色 */
  html[data-input=pointer] button, html[data-input=pointer] select { min-height: 32px; }
  html[data-input=pointer] button:not(:disabled):hover { filter: brightness(1.08); border-color: var(--accent); }
  html[data-input=pointer] #bdsNav a:hover { color: var(--text); }
  `
  const style = document.createElement('style')
  style.textContent = css
  document.head.appendChild(style)

  function nav() {
    const main = document.querySelector('main')
    if (!main) { document.body.classList.add('chat-page'); return }
    main.classList.add('bds-cols')
    const here = location.pathname
    const ja = /^ja/.test(document.documentElement.lang || navigator.language || 'ja')
    const items = [['/', '🤖', 'bot'], ['/server', '🖥️', ja ? 'サーバー' : 'Server']]
    const el = document.createElement('nav')
    el.id = 'bdsNav'
    el.innerHTML = '<div class="brand">BDS Bot</div>' + items.map(([href, icon, label]) =>
      '<a href="' + href + '"' + (here === href ? ' class="on" aria-current="page"' : '') + '><span class="i">' + icon + '</span><span>' + label + '</span></a>').join('')
    document.body.appendChild(el)
    document.body.classList.add('has-nav')
    // ⌘1 / Ctrl+1 で bot、⌘2 / Ctrl+2 でサーバー(Mac・キーボードつきの iPad)
    document.addEventListener('keydown', e => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return
      const i = ['1', '2'].indexOf(e.key)
      if (i >= 0 && items[i][0] !== here) { e.preventDefault(); location.href = items[i][0] }
    })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', nav)
  else nav()
})()
