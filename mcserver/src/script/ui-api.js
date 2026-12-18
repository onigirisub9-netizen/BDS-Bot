'use strict'
// @minecraft/server-ui(フォームの画面)
const NL = String.fromCharCode(10)
module.exports = function uiApi(host) {
  const text = t => (t == null ? '' : typeof t === 'string' ? t : host.mc.rawText(t))
  class ActionFormData {
    constructor() { this._title = ''; this._body = ''; this._buttons = []; this._elements = [] }
    title(t) { this._title = text(t); return this }
    body(t) { this._body = text(t); return this }
    button(t, icon) { this._buttons.push({ text: text(t), ...(icon ? { image: { type: /^https?:/.test(icon) ? 'url' : 'path', data: icon } } : {}) }); this._elements.push({ type: 'button' }); return this }
    divider() { this._elements.push({ type: 'divider' }); return this }
    header(t) { this._elements.push({ type: 'header', text: text(t) }); return this }
    label(t) { this._elements.push({ type: 'label', text: text(t) }); return this }
    async show(player) {
      const r = await host.showForm(player, { type: 'form', title: this._title, content: this._body, buttons: this._buttons })
      if (r.cancel || r.data === null || r.data === undefined) return { canceled: true, cancelationReason: r.cancel === 'busy' ? 'UserBusy' : 'UserClosed', selection: undefined }
      return { canceled: false, selection: r.data }
    }
  }
  class MessageFormData {
    constructor() { this._title = ''; this._body = ''; this._b1 = ''; this._b2 = '' }
    title(t) { this._title = text(t); return this }
    body(t) { this._body = text(t); return this }
    button1(t) { this._b1 = text(t); return this }
    button2(t) { this._b2 = text(t); return this }
    async show(player) {
      const r = await host.showForm(player, { type: 'modal', title: this._title, content: this._body, button1: this._b1, button2: this._b2 })
      if (r.cancel || r.data === null || r.data === undefined) return { canceled: true, cancelationReason: r.cancel === 'busy' ? 'UserBusy' : 'UserClosed', selection: undefined }
      // (Minecraft は button1 を true で返す。Script API では button1 = 0、button2 = 1)
      return { canceled: false, selection: r.data === true ? 0 : 1 }
    }
  }
  class ModalFormData {
    constructor() { this._title = ''; this._content = []; this._submit = undefined }
    title(t) { this._title = text(t); return this }
    textField(label, placeholder, opts) { const def = typeof opts === 'object' && opts ? opts.defaultValue : opts; this._content.push({ type: 'input', text: text(label), placeholder: text(placeholder), default: def ?? '' }); return this }
    dropdown(label, options, opts) { const def = typeof opts === 'object' && opts ? opts.defaultValueIndex : opts; this._content.push({ type: 'dropdown', text: text(label), options: (options || []).map(text), default: def ?? 0 }); return this }
    slider(label, min, max, opts, def0) { const o = typeof opts === 'object' && opts ? opts : { valueStep: opts, defaultValue: def0 }; this._content.push({ type: 'slider', text: text(label), min, max, step: o.valueStep ?? 1, default: o.defaultValue ?? min }); return this }
    toggle(label, opts) { const def = typeof opts === 'object' && opts ? opts.defaultValue : opts; this._content.push({ type: 'toggle', text: text(label), default: !!def }); return this }
    divider() { this._content.push({ type: 'label', text: '' }); return this }
    header(t) { this._content.push({ type: 'label', text: text(t) }); return this }
    label(t) { this._content.push({ type: 'label', text: text(t) }); return this }
    submitButton(t) { this._submit = text(t); return this }
    async show(player) {
      const r = await host.showForm(player, { type: 'custom_form', title: this._title, content: this._content, ...(this._submit ? { submit: this._submit } : {}) })
      if (r.cancel || !Array.isArray(r.data)) return { canceled: true, cancelationReason: r.cancel === 'busy' ? 'UserBusy' : 'UserClosed', formValues: undefined }
      return { canceled: false, formValues: r.data }
    }
  }
  // ---- 新しい形のフォーム(CustomForm・Observable)。今までの形のフォームで同じ動きをする ----
  class Observable {
    constructor(v, opts = {}) { this._v = v; this._subs = new Set(); this.clientWritable = !!opts.clientWritable }
    getData() { return this._v }
    setData(v) { this._v = v; for (const f of [...this._subs]) { try { f(v) } catch (e) { host.error(e, 'Observable') } } }
    subscribe(f) { this._subs.add(f); return f }
    unsubscribe(f) { this._subs.delete(f) }
  }
  class ObservableNumber extends Observable {}
  class ObservableString extends Observable {}
  class ObservableBoolean extends Observable {}
  const val = x => (x instanceof Observable ? x.getData() : x)
  class CustomForm {
    constructor(player, title) { this._p = player; this._title = text(val(title)); this._items = []; this._closed = false; this._close = false }
    _add(x) { this._items.push(x); return this }
    title(t) { this._title = text(val(t)); return this }
    label(t) { return this._add({ k: 'label', t }) }
    header(t) { return this._add({ k: 'label', t, header: true }) }
    divider() { return this._add({ k: 'label', t: '──────────' }) }
    spacer() { return this._add({ k: 'label', t: '' }) }
    body(t) { return this.label(t) }
    button(t, cb, opts) { return this._add({ k: 'button', t, cb, opts }) }
    textField(t, obs, opts = {}) { return this._add({ k: 'input', t, obs, opts }) }
    toggle(t, obs, opts = {}) { return this._add({ k: 'toggle', t, obs, opts }) }
    slider(t, obs, min, max, opts = {}) { return this._add({ k: 'slider', t, obs, min, max, opts }) }
    dropdown(t, obs, items, opts = {}) { return this._add({ k: 'dropdown', t, obs, items, opts }) }
    closeButton() { this._close = true; return this }
    close() { this._closed = true; host.dropForms(this._p?._p) }
    isShowing() { return !this._closed }
    async show() {
      this._closed = false
      const inputs = this._items.filter(x => x.k !== 'label' && x.k !== 'button')
      const buttons = this._items.filter(x => x.k === 'button')
      const labels = this._items.filter(x => x.k === 'label').map(x => text(val(x.t))).filter(s => s !== undefined)
      if (!inputs.length) {
        // ボタンだけ: ボタンのフォーム(文はまとめて本文に)
        const json = { type: 'form', title: this._title, content: labels.join(NL), buttons: buttons.map(b => ({ text: text(val(b.t)) })) }
        const r = await host.showForm(this._p, json)
        if (r.cancel || r.data === null || r.data === undefined) { this._closed = true; return { canceled: true } }
        const b = buttons[r.data]
        this._closed = true
        if (b?.cb) { try { await b.cb() } catch (e) { host.error(e, 'CustomForm のボタン') } }
        return { canceled: false, selection: r.data }
      }
      // 入力欄あり: 入力のフォーム。ボタンは最後に「操作を選ぶ」欄にまとめる
      const content = []
      const map = []
      for (const x of this._items) {
        if (x.k === 'label') { content.push({ type: 'label', text: text(val(x.t)) }); map.push(null) }
        else if (x.k === 'input') { content.push({ type: 'input', text: text(val(x.t)) + (x.opts.description ? NL + '§7' + text(x.opts.description) : ''), placeholder: '', default: String(val(x.obs) ?? '') }); map.push(x) }
        else if (x.k === 'toggle') { content.push({ type: 'toggle', text: text(val(x.t)), default: !!val(x.obs) }); map.push(x) }
        else if (x.k === 'slider') { content.push({ type: 'slider', text: text(val(x.t)), min: x.min, max: x.max, step: x.opts.step || 1, default: Number(val(x.obs)) || x.min }); map.push(x) }
        else if (x.k === 'dropdown') { content.push({ type: 'dropdown', text: text(val(x.t)), options: (x.items || []).map(o => text(typeof o === 'object' && o && 'label' in o ? o.label : o)), default: Number(val(x.obs)) || 0 }); map.push(x) }
      }
      if (buttons.length) { content.push({ type: 'dropdown', text: '操作', options: ['(そのまま閉じる)', ...buttons.map(b => text(val(b.t)))], default: buttons.length === 1 ? 1 : 0 }); map.push('buttons') }
      const r = await host.showForm(this._p, { type: 'custom_form', title: this._title, content })
      this._closed = true
      if (r.cancel || !Array.isArray(r.data)) return { canceled: true }
      let choice = 0
      r.data.forEach((v, i) => {
        const m = map[i]
        if (m === 'buttons') { choice = v | 0; return }
        if (!m || !(m.obs instanceof Observable)) return
        if (m.k === 'dropdown') { const it = m.items?.[v]; m.obs.setData(it && typeof it === 'object' && 'value' in it ? it.value : v) }
        else if (m.k === 'slider') m.obs.setData(Number(v))
        else m.obs.setData(v)
      })
      if (choice > 0 && buttons[choice - 1]?.cb) { try { await buttons[choice - 1].cb() } catch (e) { host.error(e, 'CustomForm のボタン') } }
      return { canceled: false, formValues: r.data }
    }
  }
  class MessageBox {
    constructor(player) { this._p = player; this._title = ''; this._body = ''; this._b1 = null; this._b2 = null }
    title(t) { this._title = text(val(t)); return this }
    body(t) { this._body = text(val(t)); return this }
    button1(t, cb) { this._b1 = { t, cb }; return this }
    button2(t, cb) { this._b2 = { t, cb }; return this }
    close() { host.dropForms(this._p?._p) }
    async show() {
      const r = await host.showForm(this._p, { type: 'modal', title: this._title, content: this._body, button1: text(val(this._b1?.t ?? 'OK')), button2: text(val(this._b2?.t ?? '')) })
      if (r.cancel || r.data === null || r.data === undefined) return { canceled: true }
      const b = r.data === true ? this._b1 : this._b2
      if (b?.cb) { try { await b.cb() } catch (e) { host.error(e, 'MessageBox のボタン') } }
      return { canceled: false, selection: r.data === true ? 0 : 1 }
    }
  }
  const FormCancelationReason = { UserBusy: 'UserBusy', UserClosed: 'UserClosed' }
  const FormRejectReason = { MalformedResponse: 'MalformedResponse', PlayerQuit: 'PlayerQuit', ServerShutdown: 'ServerShutdown' }
  const uiManager = { closeAllForms(player) { host.dropForms(player?._p) } }
  return { CustomForm, MessageBox, Observable, ObservableNumber, ObservableString, ObservableBoolean, ActionFormData, MessageFormData, ModalFormData, FormCancelationReason, FormRejectReason, uiManager, FormResponse: class {}, ActionFormResponse: class {}, ModalFormResponse: class {}, MessageFormResponse: class {} }
}
