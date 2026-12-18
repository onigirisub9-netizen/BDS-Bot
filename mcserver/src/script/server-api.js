'use strict'
// @minecraft/server の中身(このサーバーの物を、Script API の形で見せる)
const { V, short, full } = require('./host')

module.exports = function serverApi(host) {
  const g = host.game
  const r = () => g.registry
  const warn = (k, m) => host.warnOnce(k, m)
  // まだ作っていない物を触っても止まらないようにする(1回だけ知らせる)
  const soft = (obj, label) => new Proxy(obj, {
    get(t, k, recv) {
      if (k in t || typeof k === 'symbol' || k === 'then' || k === 'toJSON') return Reflect.get(t, k, recv)
      warn(label + '.' + String(k), label + '.' + String(k) + ' は、まだ動きません')
      return function () { return undefined }
    }
  })
  const enumOf = label => new Proxy({}, { get: (_, k) => (typeof k === 'symbol' ? undefined : String(k)) })

  // ---------------- 数・位置 ----------------
  const blockAt = (x, y, z) => g.world.getBlock(Math.floor(x), Math.floor(y), Math.floor(z))
  const passable = (x, y, z) => /^(air|cave_air|void_air|water|flowing_water|lava|flowing_lava|short_grass|tall_grass|fern|large_fern|snow_layer|vine|torch|.*_flower|dandelion|poppy|.*_sapling)$/.test(r().blockName(blockAt(x, y, z)))

  // ---------------- ItemStack ----------------
  class ItemStack {
    constructor(itemType, amount = 1) {
      const id = typeof itemType === 'string' ? itemType : itemType?.id
      if (!id) throw new TypeError('ItemStack: アイテムの名前がありません')
      this._name = short(id).includes(':') ? id : short(id)
      if (!r().items.has(this._name)) throw new Error('アイテム ' + id + ' はありません')
      this.amount = Math.max(1, Math.min(255, amount | 0))
      this.nameTag = undefined
      this._lore = []
      this._props = {}
      this.keepOnDeath = false
      this.lockMode = 'none'
    }
    get typeId() { return full(this._name) }
    get type() { return { id: this.typeId } }
    get maxAmount() { return r().maxStack(this._name) }
    get isStackable() { return this.maxAmount > 1 }
    getLore() { return [...this._lore] }
    getRawLore() { return this._lore.map(t => ({ text: t })) }
    setLore(lore) { this._lore = (lore || []).map(l => (typeof l === 'string' ? l : rawText(l))) }
    clone() { const c = new ItemStack(this._name, this.amount); c.nameTag = this.nameTag; c._lore = [...this._lore]; c._props = { ...this._props }; c.keepOnDeath = this.keepOnDeath; return c }
    isStackableWith(o) { return o && o.typeId === this.typeId && o.nameTag === this.nameTag && JSON.stringify(o._lore) === JSON.stringify(this._lore) }
    matches(id) { return full(id) === this.typeId }
    getComponent(name) { return itemComponent(this, short(name)) }
    hasComponent(name) { return !!itemComponent(this, short(name)) }
    getComponents() { return [] }
    getTags() { return [] }
    hasTag(t) { return false }
    getDynamicProperty(k) { return this._props[k] }
    setDynamicProperty(k, v) { if (v === undefined) delete this._props[k]; else this._props[k] = v }
    getDynamicPropertyIds() { return Object.keys(this._props) }
    clearDynamicProperties() { this._props = {} }
    getCanDestroy() { return [] }
    getCanPlaceOn() { return [] }
    setCanDestroy() {}
    setCanPlaceOn() {}
  }
  function itemComponent(st, name) {
    if (name === 'durability') return soft({ get damage() { return st._props.__damage || 0 }, set damage(v) { st._props.__damage = v }, get maxDurability() { return 250 }, getDamageChance() { return 100 }, getDamageChanceRange() { return { min: 100, max: 100 } }, typeId: 'minecraft:durability' }, 'ItemDurabilityComponent')
    if (name === 'enchantable') return soft({ typeId: 'minecraft:enchantable', slots: [], getEnchantments: () => st._props.__ench || [], getEnchantment: t => (st._props.__ench || []).find(e => e.type?.id === (t?.id || t)), hasEnchantment: t => !!(st._props.__ench || []).find(e => e.type?.id === (t?.id || t)), addEnchantment: e => { (st._props.__ench = st._props.__ench || []).push(e) }, addEnchantments: es => { for (const e of es) (st._props.__ench = st._props.__ench || []).push(e) }, removeEnchantment: t => { st._props.__ench = (st._props.__ench || []).filter(e => e.type?.id !== (t?.id || t)) }, removeAllEnchantments: () => { st._props.__ench = [] }, canAddEnchantment: () => true }, 'ItemEnchantableComponent')
    if (name === 'cooldown') return soft({ typeId: 'minecraft:cooldown', cooldownCategory: '', cooldownTicks: 0, startCooldown() {}, getCooldownTicksRemaining: () => 0, isCooldownCategory: () => false }, 'ItemCooldownComponent')
    if (name === 'food') return soft({ typeId: 'minecraft:food', nutrition: 4, saturationModifier: 0.6, canAlwaysEat: false, usingConvertsTo: undefined }, 'ItemFoodComponent')
    return undefined
  }
  // 自前のアイテム <-> ItemStack
  const { makeItem } = require('../inventory')
  function toStack(item) {
    if (!item || !item.count) return undefined
    let st
    try { st = new ItemStack(item.name, item.count) } catch (_) { return undefined }
    st.amount = item.count
    st.nameTag = item.customName
    st._lore = item.lore ? [...item.lore] : []
    st._props = item.scriptProps ? { ...item.scriptProps } : {}
    st.keepOnDeath = !!item.keepOnDeath
    return st
  }
  function fromStack(st) {
    if (!st) return null
    const item = makeItem(r(), st._name, st.amount)
    if (!item) return null
    if (st.nameTag) item.customName = st.nameTag
    if (st._lore.length) item.lore = [...st._lore]
    if (Object.keys(st._props).length) item.scriptProps = { ...st._props }
    if (st.keepOnDeath) item.keepOnDeath = true
    return item
  }

  // ---------------- 持ち物(Container) ----------------
  function container(p) {
    const inv = p.inventory
    const c = {
      get size() { return inv.inv.length },
      get emptySlotsCount() { return inv.inv.filter(x => !x).length },
      isValid: true,
      getItem(i) { return toStack(inv.inv[i]) },
      setItem(i, st) { inv.inv[i] = st ? fromStack(st) : null; p.sendSlots?.([i]) },
      addItem(st) {
        const item = fromStack(st)
        if (!item) return undefined
        const changed = []
        const left = inv.add(item, changed)
        p.sendSlots?.(changed)
        if (!left) return undefined
        const rest = st.clone(); rest.amount = left; return rest
      },
      clearAll() { inv.inv.fill(null); p.sendInventory?.() },
      getSlot(i) { return slotOf(p, i) },
      swapItems(a, b, other) { const o = other ? other : c; const x = c.getItem(a); c.setItem(a, o.getItem(b)); o.setItem(b, x) },
      transferItem(i, other) { const x = c.getItem(i); if (!x) return undefined; const left = other.addItem(x); c.setItem(i, left || undefined); return left },
      moveItem(a, b, other) { const x = c.getItem(a); (other || c).setItem(b, x); c.setItem(a, undefined) },
      contains(st) { return inv.inv.some(x => x && full(x.name) === st.typeId && x.count >= st.amount) },
      find(st) { const i = inv.inv.findIndex(x => x && full(x.name) === st.typeId); return i < 0 ? undefined : i }
    }
    return soft(c, 'Container')
  }
  function slotOf(p, i) {
    const c = container(p)
    return soft({
      get typeId() { return c.getItem(i)?.typeId },
      get amount() { return c.getItem(i)?.amount ?? 0 },
      set amount(v) { const s = c.getItem(i); if (s) { s.amount = v; c.setItem(i, s) } },
      get nameTag() { return c.getItem(i)?.nameTag },
      set nameTag(v) { const s = c.getItem(i); if (s) { s.nameTag = v; c.setItem(i, s) } },
      hasItem() { return !!c.getItem(i) },
      getItem() { return c.getItem(i) },
      setItem(st) { c.setItem(i, st) },
      getLore() { return c.getItem(i)?.getLore() || [] },
      setLore(l) { const s = c.getItem(i); if (s) { s.setLore(l); c.setItem(i, s) } },
      getDynamicProperty(k) { return c.getItem(i)?.getDynamicProperty(k) },
      setDynamicProperty(k, v) { const s = c.getItem(i); if (s) { s.setDynamicProperty(k, v); c.setItem(i, s) } },
      isValid: true
    }, 'ContainerSlot')
  }

  // ---------------- ブロック ----------------
  class BlockPermutation {
    constructor(name, states) { this._name = name; this._states = states || {} }
    static resolve(id, states = {}) {
      const name = short(id).includes(':') ? id : short(id)
      if (r().block(name) === undefined) throw new Error('ブロック ' + id + ' はありません')
      return new BlockPermutation(name, { ...r().blockStates(r().block(name)), ...states })
    }
    get type() { return { id: full(this._name) } }
    getState(k) { return this._states[k] }
    getAllStates() { return { ...this._states } }
    withState(k, v) { return new BlockPermutation(this._name, { ...this._states, [k]: v }) }
    matches(id, states) { return full(id) === full(this._name) && Object.entries(states || {}).every(([k, v]) => this._states[k] === v) }
    getItemStack(n = 1) { try { return new ItemStack(this._name, n) } catch (_) { return undefined } }
    getTags() { return [] }
    hasTag() { return false }
    _hash() { return r().block(this._name, this._states) }
  }
  function permAt(x, y, z) { const h = blockAt(x, y, z); return new BlockPermutation(r().blockName(h), r().blockStates(h)) }
  function wrapBlock(x, y, z) {
    x = Math.floor(x); y = Math.floor(y); z = Math.floor(z)
    const b = {
      x, y, z, location: V(x, y, z), get dimension() { return overworld }, isValid: true,
      get typeId() { return full(r().blockName(blockAt(x, y, z))) },
      get type() { return { id: b.typeId } },
      get permutation() { return permAt(x, y, z) },
      get isAir() { return /air$/.test(r().blockName(blockAt(x, y, z))) },
      get isLiquid() { return /water|lava/.test(r().blockName(blockAt(x, y, z))) },
      get isSolid() { return !passable(x, y, z) },
      setType(t) { const name = short(t?.id || t).includes(':') ? (t?.id || t) : short(t?.id || t); const h = r().block(name); if (h === undefined) throw new Error('ブロック ' + t + ' はありません'); g.setBlock(x, y, z, h) },
      setPermutation(p) { const h = p._hash(); if (h !== undefined) g.setBlock(x, y, z, h) },
      matches(id, states) { return permAt(x, y, z).matches(id, states) },
      above: (n = 1) => wrapBlock(x, y + n, z), below: (n = 1) => wrapBlock(x, y - n, z),
      north: (n = 1) => wrapBlock(x, y, z - n), south: (n = 1) => wrapBlock(x, y, z + n),
      east: (n = 1) => wrapBlock(x + n, y, z), west: (n = 1) => wrapBlock(x - n, y, z),
      offset: o => wrapBlock(x + o.x, y + o.y, z + o.z),
      center: () => V(x + 0.5, y + 0.5, z + 0.5), bottomCenter: () => V(x + 0.5, y, z + 0.5),
      getComponent(n) {
        if (/inventory/.test(n)) { const be = g.world.blockEntity(x, y, z); if (!be?.items) return undefined; return blockContainer(be) }
        return undefined
      },
      getTags: () => [], hasTag: () => false, getItemStack: (n = 1) => permAt(x, y, z).getItemStack(n),
      getRedstonePower: () => 0, canPlace: () => true, isWaterlogged: false
    }
    return soft(b, 'Block')
  }
  function blockContainer(be) {
    return soft({
      get size() { return be.items.length },
      getItem: i => toStack(be.items[i] && { ...be.items[i], name: be.items[i].name }),
      setItem: (i, st) => { be.items[i] = st ? fromStack(st) : null },
      addItem: st => { const i = be.items.findIndex(x => !x); if (i < 0) return st; be.items[i] = fromStack(st); return undefined },
      clearAll: () => be.items.fill(null), isValid: true
    }, 'Container')
  }

  // ---------------- エンティティ・プレイヤー ----------------
  function wrapEntity(obj) {
    if (!obj) return undefined
    const had = host.wrappers.get(obj)
    if (had) return had
    const isPlayer = !!obj.isPlayerObject
    const mob = !isPlayer
    const tagsKey = isPlayer ? 'p:' + (obj.xuid || obj.name) : null
    const e = {
      _p: obj,
      get id() { return String(obj.id) },
      get typeId() { return isPlayer ? 'minecraft:player' : full(obj.def?.id || obj.type) },
      get location() { return V(obj.pos.x, obj.pos.y, obj.pos.z) },
      get dimension() { return overworld },
      get isValid() { return isPlayer ? !obj.closed && g.players.has(obj.id) : obj.alive && !obj.deadAt && g.mobs.mobs.has(obj.id) },
      get nameTag() { return isPlayer ? obj.name : obj.nameTag || '' },
      set nameTag(v) { if (!isPlayer) obj.nameTag = String(v) },
      get isSneaking() { return !!obj.sneaking }, set isSneaking(v) {}, get isJumping() { return false }, get isEmoting() { return false }, get isFlying() { return false },
      get isOnGround() { return obj.onGround !== false },
      get isFalling() { return false }, get isSwimming() { return false }, get isSleeping() { return false }, get isClimbing() { return false }, get isGliding() { return false }, get isInWater() { return false }, get isSprinting() { return !!obj.sprinting },
      get scoreboardIdentity() { return { id: e.id, displayName: e.nameTag, type: isPlayer ? 'Player' : 'Entity', getEntity: () => e, isValid: () => true } },
      get target() { return mob && obj.chasing ? wrapEntity(obj.chasing) : undefined },
      getHeadLocation() { return V(obj.pos.x, obj.pos.y + (isPlayer ? 1.62 : (obj.def?.height || 1.8) * 0.85), obj.pos.z) },
      getViewDirection() { const yaw = (obj.yaw || 0) * Math.PI / 180, pitch = (obj.pitch || 0) * Math.PI / 180; return V(-Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)) },
      getRotation() { return { x: obj.pitch || 0, y: obj.yaw || 0 } },
      setRotation(rot) { obj.yaw = rot.y; obj.pitch = rot.x },
      getVelocity() { return V(0, 0, 0) },
      teleport(loc, opts = {}) {
        if (isPlayer) { obj.teleport({ x: loc.x, y: loc.y, z: loc.z }); if (opts.rotation) { obj.yaw = opts.rotation.y; obj.pitch = opts.rotation.x } }
        else { obj.pos = { x: loc.x, y: loc.y, z: loc.z }; if (opts.rotation) obj.yaw = opts.rotation.y }
      },
      tryTeleport(loc, opts) { e.teleport(loc, opts); return true },
      applyDamage(n, opts = {}) {
        const by = opts.damagingEntity?._p
        if (isPlayer) obj.damage(Number(n) || 0, 'は倒された', by ? { name: by.name } : null)
        else g.mobs.hurt(obj, Number(n) || 0, by || null)
        return true
      },
      applyImpulse(v) { if (isPlayer) obj.send('set_entity_motion', { runtime_entity_id: obj.id, velocity: { x: v.x, y: v.y, z: v.z }, tick: 0n }); else obj.knock = { x: (obj.knock?.x || 0) + v.x, z: (obj.knock?.z || 0) + v.z } },
      applyKnockback(a, b, c, d) {
        // (2.x: applyKnockback({x,z}, vertical) / 1.x: (dirX, dirZ, horizontal, vertical))
        const h = typeof a === 'object' ? a : { x: a * (c ?? 1), z: b * (c ?? 1) }
        const vy = typeof a === 'object' ? b : d
        e.applyImpulse({ x: h.x, y: vy || 0, z: h.z })
      },
      clearVelocity() {},
      kill() { if (isPlayer) { const m = obj.gamemode; obj.gamemode = 'survival'; obj.damage(1000, 'は倒された'); obj.gamemode = m } else g.mobs.hurt(obj, 100000, null, true); return true },
      remove() { if (isPlayer) obj.kick?.('スクリプトに外されました'); else g.mobs.remove(obj) },
      addTag(t) { const s = tagsOf(); if (s.includes(t)) return false; s.push(t); host.dirty = true; return true },
      removeTag(t) { const s = tagsOf(); const i = s.indexOf(t); if (i < 0) return false; s.splice(i, 1); host.dirty = true; return true },
      hasTag(t) { return tagsOf().includes(t) },
      getTags() { return [...tagsOf()] },
      getDynamicProperty(k) { return dpOf()[k] },
      setDynamicProperty(k, v) { const d = dpOf(); if (v === undefined) delete d[k]; else d[k] = vecSafe(v); if (isPlayer) host.dirty = true },
      getDynamicPropertyIds() { return Object.keys(dpOf()) },
      getDynamicPropertyTotalByteCount() { return JSON.stringify(dpOf()).length },
      clearDynamicProperties() { if (isPlayer) host.store.players[tagsKey] = {}; else obj.scriptProps = {}; host.dirty = true },
      getComponent(name) { return entityComponent(e, obj, short(name)) },
      hasComponent(name) { return !!entityComponent(e, obj, short(name)) },
      getComponents() { return [] },
      addEffect(type, duration, opts = {}) { const id = effectId(type); if (isPlayer && id) obj.send('mob_effect', { runtime_entity_id: obj.id, event_id: 'add', effect_id: id, amplifier: opts.amplifier || 0, particles: opts.showParticles !== false, duration: duration | 0, tick: 0n, ambient: false }); (obj.effects = obj.effects || {})[short(type?.id || type)] = { duration, amplifier: opts.amplifier || 0 }; return true },
      removeEffect(type) { const id = effectId(type); if (isPlayer && id) obj.send('mob_effect', { runtime_entity_id: obj.id, event_id: 'remove', effect_id: id, amplifier: 0, particles: false, duration: 0, tick: 0n, ambient: false }); if (obj.effects) delete obj.effects[short(type?.id || type)]; return true },
      getEffect(type) { const ef = obj.effects?.[short(type?.id || type)]; return ef ? { typeId: short(type?.id || type), duration: ef.duration, amplifier: ef.amplifier, displayName: short(type?.id || type), isValid: true } : undefined },
      getEffects() { return Object.entries(obj.effects || {}).map(([k, ef]) => ({ typeId: k, duration: ef.duration, amplifier: ef.amplifier, displayName: k })) },
      runCommand(cmd) { return host.mc.runCommandAs(obj, cmd) },
      runCommandAsync(cmd) { return Promise.resolve(host.mc.runCommandAs(obj, cmd)) },
      setOnFire(sec) { return true }, extinguishFire() { return true },
      triggerEvent() {}, matches(opts) { return host.mc.matchEntity(obj, opts || {}) },
      getBlockFromViewDirection(opts = {}) { return raycastBlock(e.getHeadLocation(), e.getViewDirection(), opts.maxDistance || 64) },
      getEntitiesFromViewDirection(opts = {}) { return raycastEntities(obj, e.getHeadLocation(), e.getViewDirection(), opts.maxDistance || 64) },
      lookAt() {}, playAnimation() {}, resetProperty() {}, setProperty() {}, getProperty() { return undefined },
      isOp: () => isPlayer && g.opOf(obj),
      getGameMode: () => cap(obj.gamemode), setGameMode: m => obj.setGamemode?.(String(m).toLowerCase()),
      get name() { return obj.name }
    }
    if (isPlayer) Object.assign(e, playerExtras(e, obj))
    function tagsOf() { if (isPlayer) return (host.store.tags[tagsKey] = host.store.tags[tagsKey] || []); return (obj.tags = obj.tags || []) }
    function dpOf() { if (isPlayer) return (host.store.players[tagsKey] = host.store.players[tagsKey] || {}); return (obj.scriptProps = obj.scriptProps || {}) }
    const wrapped = soft(e, isPlayer ? 'Player' : 'Entity')
    host.wrappers.set(obj, wrapped)
    return wrapped
  }
  const cap = s => s ? s[0].toUpperCase() + s.slice(1) : s
  const vecSafe = v => (v && typeof v === 'object' ? { x: v.x, y: v.y, z: v.z } : v)

  function playerExtras(e, p) {
    return {
      get selectedSlotIndex() { return p.inventory.selected }, set selectedSlotIndex(i) { p.inventory.selected = i | 0 },
      get level() { return p.xpLevel || 0 }, get totalXpNeededForNextLevel() { return 100 }, get xpEarnedAtCurrentLevel() { return 0 },
      addLevels(n) { p.xpLevel = (p.xpLevel || 0) + n; return p.xpLevel }, addExperience(n) { return 0 }, resetLevel() { p.xpLevel = 0 }, getTotalXp() { return 0 },
      sendMessage(m) { p.tell(rawText(m)) },
      playSound(id, opts = {}) { const l = opts.location || p.pos; p.send('play_sound', { name: String(id), coordinates: { x: Math.floor(l.x * 8), y: Math.floor(l.y * 8), z: Math.floor(l.z * 8) }, volume: opts.volume ?? 1, pitch: opts.pitch ?? 1, loop_count: 0, bypass_listener_range_check: false, handle: undefined, playback_position_seconds: undefined }) },
      playMusic() {}, queueMusic() {}, stopMusic() {},
      onScreenDisplay: soft({
        setActionBar(m) { title(p, 'action_bar_message', rawText(m)) },
        setTitle(m, o = {}) { if (o.fadeInDuration !== undefined) title(p, 'set_durations', '', o); if (o.subtitle) title(p, 'set_subtitle', rawText(o.subtitle)); title(p, 'set_title', rawText(m)) },
        updateSubtitle(m) { title(p, 'set_subtitle', rawText(m)) },
        clearTitle() { title(p, 'clear', '') }, resetHudElements() {}, setHudVisibility() {}, hideAllExcept() {}, isValid: true
      }, 'ScreenDisplay'),
      camera: soft({ clear() {}, fade() {}, setCamera() {}, isValid: true }, 'Camera'),
      inputPermissions: soft({ isPermissionCategoryEnabled: () => true, setPermissionCategory() {}, movementEnabled: true, cameraEnabled: true }, 'PlayerInputPermissions'),
      inputInfo: soft({ lastInputModeUsed: 'Touch', touchOnlyAffectsHotbar: false, getButtonState: () => 'Released', getMovementVector: () => ({ x: 0, y: 0 }) }, 'InputInfo'),
      clientSystemInfo: { platformType: 'Mobile', maxRenderDistance: 12, memoryTier: 2 },
      graphicsMode: 'Simple',
      getSpawnPoint() { const s = g.world.spawn; return { x: s.x, y: s.y, z: s.z, dimension: overworld } },
      setSpawnPoint() {},
      get playerPermissionLevel() { return g.opOf(p) ? 2 : 1 }, get commandPermissionLevel() { return g.opOf(p) ? 2 : 0 },
      getItemCooldown() { return 0 }, startItemCooldown() {},
      eatItem() {}, isOp: () => g.opOf(p), setOp() {}, spawnParticle() {},
      postClientMessage() {}
    }
  }
  function title(p, type, text, o = {}) {
    p.send('set_title', { type, text: String(text), fade_in_time: o.fadeInDuration ?? 10, stay_time: o.stayDuration ?? 70, fade_out_time: o.fadeOutDuration ?? 20, xuid: '', platform_online_id: '', filtered_message: '' })
  }
  function entityComponent(e, obj, name) {
    const isPlayer = !!obj.isPlayerObject
    if (name === 'inventory') return isPlayer ? soft({ container: container(obj), inventorySize: 36, typeId: 'minecraft:inventory', isValid: true, additionalSlotsPerStrength: 0, canBeSiphonedFrom: false, containerType: 'inventory', private: false, restrictToOwner: false }, 'EntityInventoryComponent') : undefined
    if (name === 'health') {
      const max = isPlayer ? 20 : obj.def.health
      return soft({ typeId: 'minecraft:health', get currentValue() { return obj.health }, effectiveMax: max, defaultValue: max, effectiveMin: 0,
        setCurrentValue(v) { obj.health = Math.max(0, Math.min(max, v)); if (isPlayer) obj.sendHealth?.(); return true },
        resetToMaxValue() { obj.health = max; if (isPlayer) obj.sendHealth?.() }, resetToDefaultValue() { obj.health = max; if (isPlayer) obj.sendHealth?.() }, resetToMinValue() { obj.health = 0 }, isValid: true }, 'EntityHealthComponent')
    }
    if (name === 'equippable' && isPlayer) {
      const inv = obj.inventory
      const slots = { Mainhand: () => [inv.inv, inv.selected], Offhand: () => [inv.offhand, 0], Head: () => [inv.armor, 0], Chest: () => [inv.armor, 1], Legs: () => [inv.armor, 2], Feet: () => [inv.armor, 3] }
      return soft({ typeId: 'minecraft:equippable', totalArmor: 0, totalToughness: 0,
        getEquipment(s) { const f = slots[s]; if (!f) return undefined; const [box, i] = f(); return toStack(box[i]) },
        setEquipment(s, st) { const f = slots[s]; if (!f) return false; const [box, i] = f(); box[i] = st ? fromStack(st) : null; obj.sendInventory?.(); return true },
        getEquipmentSlot(s) { const c = this; return soft({ getItem: () => c.getEquipment(s), setItem: st => c.setEquipment(s, st), get typeId() { return c.getEquipment(s)?.typeId }, get amount() { return c.getEquipment(s)?.amount ?? 0 }, hasItem: () => !!c.getEquipment(s), isValid: true }, 'ContainerSlot') },
        isValid: true }, 'EntityEquippableComponent')
    }
    if (name === 'player.hunger' || name === 'player.saturation' || name === 'player.exhaustion') return soft({ typeId: 'minecraft:' + name, currentValue: name === 'player.exhaustion' ? 0 : 20, effectiveMax: 20, effectiveMin: 0, defaultValue: 20, setCurrentValue() { return true }, resetToMaxValue() {}, resetToDefaultValue() {}, isValid: true }, 'EntityAttributeComponent')
    if (name === 'movement') return soft({ typeId: 'minecraft:movement', currentValue: obj.def?.speed ?? 0.1, defaultValue: 0.1, effectiveMax: 1, effectiveMin: 0, setCurrentValue(v) { if (obj.def) obj.speedOverride = v; return true }, resetToDefaultValue() {}, isValid: true }, 'EntityMovementComponent')
    if (name === 'item' && !isPlayer) return undefined
    if (name === 'riding' || name === 'rideable' || name === 'projectile' || name === 'tameable' || name === 'onfire' || name === 'is_baby' || name === 'collision_box' || name === 'physics') return undefined
    return undefined
  }
  const EFFECTS = ['', 'speed', 'slowness', 'haste', 'mining_fatigue', 'strength', 'instant_health', 'instant_damage', 'jump_boost', 'nausea', 'regeneration', 'resistance', 'fire_resistance', 'water_breathing', 'invisibility', 'blindness', 'night_vision', 'hunger', 'weakness', 'poison', 'wither', 'health_boost', 'absorption', 'saturation', 'levitation', 'fatal_poison', 'conduit_power', 'slow_falling', 'bad_omen', 'village_hero', 'darkness']
  const effectId = t => EFFECTS.indexOf(short(t?.id || t))

  function raycastBlock(from, dir, max) {
    for (let d = 0; d < max; d += 0.2) {
      const x = from.x + dir.x * d, y = from.y + dir.y * d, z = from.z + dir.z * d
      if (!passable(x, y, z)) return { block: wrapBlock(x, y, z), face: 'Up', faceLocation: V(x % 1, y % 1, z % 1) }
    }
    return undefined
  }
  function raycastEntities(self, from, dir, max) {
    const hits = []
    for (const o of [...g.players.values(), ...g.mobs.mobs.values()]) {
      if (o === self) continue
      const c = { x: o.pos.x, y: o.pos.y + 0.9, z: o.pos.z }
      const t = (c.x - from.x) * dir.x + (c.y - from.y) * dir.y + (c.z - from.z) * dir.z
      if (t < 0 || t > max) continue
      const px = from.x + dir.x * t, py = from.y + dir.y * t, pz = from.z + dir.z * t
      if (Math.hypot(px - c.x, py - c.y, pz - c.z) < 1.2) hits.push({ entity: wrapEntity(o), distance: t })
    }
    return hits.sort((a, b) => a.distance - b.distance)
  }

  // ---------------- 文字(rawtext) ----------------
  function rawText(m) {
    if (m == null) return ''
    if (typeof m === 'string') return m
    if (Array.isArray(m)) return m.map(rawText).join('')
    if (m.rawtext) return m.rawtext.map(rawText).join('')
    if (m.text !== undefined) return String(m.text)
    if (m.translate) {
      const t = g.addons?.text(m.translate, m.translate) || m.translate
      const withs = Array.isArray(m.with) ? m.with : m.with?.rawtext ? m.with.rawtext.map(rawText) : []
      let i = 0
      return String(t).replace(/%(\d+\$)?s|%%/g, (x, n) => (x === '%%' ? '%' : n ? String(withs[parseInt(n) - 1] ?? '') : String(withs[i++] ?? '')))
    }
    if (m.score) return String(host.store.scores[m.score.objective]?.[m.score.name] ?? 0)
    return ''
  }

  // ---------------- 選ぶ(@a・@e など) ----------------
  function allEntities() { return [...g.players.values(), ...[...g.mobs.mobs.values()].filter(m => m.alive && !m.deadAt)] }
  function matchEntity(o, q) {
    const isPlayer = !!o.isPlayerObject
    const typeId = isPlayer ? 'minecraft:player' : full(o.def?.id || o.type)
    if (q.type && full(q.type) !== typeId) return false
    if (q.excludeTypes && q.excludeTypes.map(full).includes(typeId)) return false
    if (q.families && !q.families.every(f => (isPlayer ? ['player'] : [o.type]).includes(f))) return false
    const name = isPlayer ? o.name : o.nameTag || ''
    if (q.name && q.name !== name) return false
    if (q.excludeNames && q.excludeNames.includes(name)) return false
    const tags = isPlayer ? host.store.tags['p:' + (o.xuid || o.name)] || [] : o.tags || []
    if (q.tags && !q.tags.every(t => tags.includes(t))) return false
    if (q.excludeTags && q.excludeTags.some(t => tags.includes(t))) return false
    if (q.location && (q.maxDistance !== undefined || q.minDistance !== undefined)) {
      const d = Math.hypot(o.pos.x - q.location.x, o.pos.y - q.location.y, o.pos.z - q.location.z)
      if (q.maxDistance !== undefined && d > q.maxDistance) return false
      if (q.minDistance !== undefined && d < q.minDistance) return false
    }
    if (q.gameMode && isPlayer && String(q.gameMode).toLowerCase() !== o.gamemode) return false
    if (q.excludeGameModes && isPlayer && q.excludeGameModes.map(x => String(x).toLowerCase()).includes(o.gamemode)) return false
    if (q.scoreOptions) for (const so of q.scoreOptions) { const v = host.store.scores[so.objective]?.[isPlayer ? o.name : String(o.id)] ?? null; if (v === null || (so.minScore !== undefined && v < so.minScore) || (so.maxScore !== undefined && v > so.maxScore)) return false }
    return true
  }
  function query(q = {}, playersOnly = false) {
    let list = (playersOnly ? [...g.players.values()] : allEntities()).filter(o => matchEntity(o, q))
    if (q.location && (q.closest || q.farthest)) {
      const d = o => Math.hypot(o.pos.x - q.location.x, o.pos.y - q.location.y, o.pos.z - q.location.z)
      list.sort((a, b) => d(a) - d(b))
      if (q.farthest) list.reverse()
      list = list.slice(0, q.closest || q.farthest)
    }
    if (q.maxCount) list = list.slice(0, q.maxCount)
    return list.map(wrapEntity)
  }
  // コマンドの選び方(@a[tag=x,r=5] など)
  function select(p, sel) {
    sel = String(sel || '').trim()
    const base = p && p.pos ? p.pos : g.world.spawn
    if (!sel.startsWith('@')) { const t = [...g.players.values()].find(x => x.name.toLowerCase() === sel.replace(/^"|"$/g, '').toLowerCase()); return t ? [wrapEntity(t)] : [] }
    const kind = sel[1]
    const q = {}
    const args = (sel.match(/\[(.*)\]$/) || [])[1]
    let rmax, rmin, count, type, names = [], tags = [], ntags = []
    if (args) for (const part of splitArgs(args)) {
      const [k, v0] = part.split('=')
      const v = (v0 || '').trim(), not = v.startsWith('!'), val = not ? v.slice(1) : v
      if (k === 'r') rmax = Number(val); else if (k === 'rm') rmin = Number(val)
      else if (k === 'c') count = Number(val); else if (k === 'type') type = not ? null : val
      else if (k === 'name') { if (not) (q.excludeNames = q.excludeNames || []).push(val.replace(/^"|"$/g, '')); else names.push(val.replace(/^"|"$/g, '')) }
      else if (k === 'tag') { if (not) ntags.push(val); else if (val) tags.push(val) }
      else if (k === 'm') q.gameMode = { 0: 'survival', 1: 'creative', 2: 'adventure', s: 'survival', c: 'creative', a: 'adventure' }[val] || val
    }
    if (tags.length) q.tags = tags
    if (ntags.length) q.excludeTags = ntags
    if (names.length) q.name = names[0]
    if (type) q.type = type
    if (rmax !== undefined || rmin !== undefined) { q.location = base; q.maxDistance = rmax; q.minDistance = rmin }
    if (kind === 's') return p && !p.console ? (matchEntity(p, q) ? [wrapEntity(p)] : []) : []
    if (kind === 'a') return query(q, true)
    if (kind === 'p') { q.location = base; q.closest = count || 1; return query(q, true) }
    if (kind === 'r') { const l = query(q, true); return l.length ? [l[Math.floor(Math.random() * l.length)]] : [] }
    if (kind === 'e') { const l = query(q, false); return count ? l.slice(0, count) : l }
    return []
  }
  function splitArgs(s) { const out = []; let depth = 0, cur = ''; for (const c of s) { if (c === '{' || c === '[') depth++; if (c === '}' || c === ']') depth--; if (c === ',' && !depth) { out.push(cur); cur = '' } else cur += c } if (cur) out.push(cur); return out }

  // ---------------- コマンド ----------------
  const runCommandAs = (who, cmd) => require('./commands').run(host, who, String(cmd).replace(/^\//, ''))

  // ---------------- ディメンション ----------------
  const dimension = (id) => soft({
    id: 'minecraft:' + id,
    heightRange: { min: -64, max: 320 },
    localizationKey: 'dimension.' + id,
    getBlock(loc) { if (!loc || ![loc.x, loc.y, loc.z].every(Number.isFinite) || loc.y < -64 || loc.y > 319) return undefined; return wrapBlock(loc.x, loc.y, loc.z) },
    getBlockAbove(loc) { for (let y = Math.floor(loc.y) + 1; y < 320; y++) if (!passable(loc.x, y, loc.z)) return wrapBlock(loc.x, y, loc.z); return undefined },
    getBlockBelow(loc) { for (let y = Math.floor(loc.y) - 1; y > -64; y--) if (!passable(loc.x, y, loc.z)) return wrapBlock(loc.x, y, loc.z); return undefined },
    getTopmostBlock(loc) { for (let y = 319; y > -64; y--) if (!/air$/.test(r().blockName(blockAt(loc.x, y, loc.z)))) return wrapBlock(loc.x, y, loc.z); return undefined },
    getBlockFromRay(from, dir, opts = {}) { return raycastBlock(from, dir, opts.maxDistance || 64) },
    getEntitiesFromRay(from, dir, opts = {}) { return raycastEntities(null, from, dir, opts.maxDistance || 64) },
    getEntities: (q = {}) => query(q, false),
    getPlayers: (q = {}) => query(q, true),
    getEntitiesAtBlockLocation: loc => allEntities().filter(o => Math.floor(o.pos.x) === Math.floor(loc.x) && Math.floor(o.pos.y) === Math.floor(loc.y) && Math.floor(o.pos.z) === Math.floor(loc.z)).map(wrapEntity),
    spawnEntity(type, loc) { const m = g.mobs.spawn(String(type?.id || type).replace(/<.*>$/, ''), { x: loc.x, y: loc.y, z: loc.z }); return m ? wrapEntity(m) : undefined },
    spawnItem(st, loc) { const it = fromStack(st); if (it) g.dropItem(it, { x: loc.x, y: loc.y, z: loc.z }); return soft({ id: 'item', typeId: 'minecraft:item', location: loc, isValid: true, remove() {}, getComponent: () => ({ itemStack: st }) }, 'Entity') },
    spawnParticle() {},
    playSound(id, loc, opts = {}) { for (const p of g.players.values()) wrapEntity(p).playSound?.(id, { ...opts, location: loc }) },
    runCommand: cmd => runCommandAs(null, cmd),
    runCommandAsync: cmd => Promise.resolve(runCommandAs(null, cmd)),
    setBlockType(loc, t) { wrapBlock(loc.x, loc.y, loc.z).setType(t) },
    setBlockPermutation(loc, p) { wrapBlock(loc.x, loc.y, loc.z).setPermutation(p) },
    fillBlocks(vol, block, opts = {}) {
      const from = vol.from || vol.getMin?.() || vol, to = vol.to || vol.getMax?.() || vol
      const h = typeof block === 'string' ? r().block(short(block).includes(':') ? block : short(block)) : block._hash()
      let n = 0
      for (let x = Math.min(from.x, to.x); x <= Math.max(from.x, to.x); x++) for (let y = Math.min(from.y, to.y); y <= Math.max(from.y, to.y); y++) for (let z = Math.min(from.z, to.z); z <= Math.max(from.z, to.z); z++) { g.setBlock(x, y, z, h); n++ }
      return { getCapacity: () => n }
    },
    getWeather: () => 'Clear', setWeather() {}, isChunkLoaded: () => true, createExplosion() { return true }, containsBlock: () => false, getLightLevel: () => 15, getSkyLightLevel: () => 15
  }, 'Dimension')
  const overworld = dimension('overworld')
  const dims = { overworld, nether: dimension('nether'), the_end: dimension('the_end') }

  // ---------------- world ----------------
  const wdp = host.store.world
  const scoreboard = require('./scoreboard')(host, wrapEntity)
  const world = soft({
    afterEvents: host.events.after,
    beforeEvents: host.events.before,
    get scoreboard() { return scoreboard },
    gameRules: new Proxy({}, { get: (_, k) => (typeof k === 'symbol' ? undefined : host.store.gamerules?.[k] ?? defaultRule(k)), set: (_, k, v) => { (host.store.gamerules = host.store.gamerules || {})[k] = v; host.dirty = true; return true } }),
    getAllPlayers: () => [...g.players.values()].map(wrapEntity),
    getPlayers: (q = {}) => query(q, true),
    getEntity: id => { const n = Number(id); const o = g.players.get(BigInt(n)) || g.mobs.get(n); return o ? wrapEntity(o) : undefined },
    getDimension: id => dims[short(id)] || overworld,
    sendMessage: m => g.message(rawText(m)),
    getDynamicProperty: k => wdp[k],
    setDynamicProperty: (k, v) => { if (v === undefined) delete wdp[k]; else wdp[k] = vecSafe(v); host.dirty = true },
    getDynamicPropertyIds: () => Object.keys(wdp),
    getDynamicPropertyTotalByteCount: () => JSON.stringify(wdp).length,
    clearDynamicProperties: () => { for (const k of Object.keys(wdp)) delete wdp[k]; host.dirty = true },
    getAbsoluteTime: () => Math.floor(g.world.time),
    getTimeOfDay: () => Math.floor(g.world.time % 24000),
    setTimeOfDay: t => { g.world.time = Math.floor(g.world.time / 24000) * 24000 + (Number(t) || 0); g.broadcast('set_time', { time: g.world.time | 0 }) },
    getDay: () => Math.floor(g.world.time / 24000),
    getMoonPhase: () => Math.floor(g.world.time / 24000) % 8,
    getDifficulty: () => cap(g.config.difficulty),
    getDefaultSpawnLocation: () => ({ ...g.world.spawn }),
    setDefaultSpawnLocation: l => { g.world.level.spawn = { x: Math.floor(l.x), y: Math.floor(l.y), z: Math.floor(l.z) } },
    playMusic() {}, queueMusic() {}, stopMusic() {},
    playSound: (id, loc, opts) => overworld.playSound(id, loc, opts),
    broadcastClientMessage() {},
    structureManager: soft({ get: () => undefined, getWorldStructureIds: () => [], place() {}, createEmpty() { return undefined }, delete: () => false }, 'StructureManager'),
    getLootTableManager: () => soft({ generateLootFromEntityType: () => [], generateLootFromBlock: () => [], generateLootFromTable: () => [], getLootTable: () => undefined }, 'LootTableManager'),
    get isHardcore() { return false }, seed: String(g.world.seed)
  }, 'World')
  function defaultRule(k) { return { pvp: g.config.pvp !== false, keepInventory: !!g.config.keepInventory, doDayLightCycle: true, showCoordinates: true, doMobSpawning: g.config.mobs !== false, commandBlockOutput: true, sendCommandFeedback: true, naturalRegeneration: true, fallDamage: true, fireDamage: true, drowningDamage: true, doEntityDrops: true, doTileDrops: true, randomTickSpeed: 1, spawnRadius: 5, maxCommandChainLength: 65536 }[k] }

  // ---------------- system ----------------
  const system = soft({
    get currentTick() { return host.tickNo },
    afterEvents: host.events.after,
    beforeEvents: host.events.before,
    run: fn => host.schedule(fn, 0),
    runTimeout: (fn, ticks = 1) => host.schedule(fn, ticks),
    runInterval: (fn, ticks = 1) => host.schedule(fn, ticks, ticks),
    runIntervalImmediate: (fn, ticks = 1) => { const id = host.schedule(fn, 0, ticks); return id },
    runJob: gen => { const id = host.nextRun++; host.runs.set(id, { job: gen, at: 0 }); return id },
    clearRun: id => { host.runs.delete(id) },
    clearJob: id => { host.runs.delete(id) },
    waitTicks: n => new Promise(res => host.schedule(res, n)),
    sendScriptEvent: (id, msg) => host.fire('after', 'scriptEventReceive', { id: String(id), message: String(msg ?? ''), sourceType: 'Server' }),
    serverSystemInfo: { memoryTier: 2 },
    isEditorWorld: false,
    get currentTickPrecise() { return host.tickNo }
  }, 'System')

  // ---------------- 種類の一覧 ----------------
  const types = (list, label) => ({ get: id => (list().includes(short(id)) ? { id: full(id) } : undefined), getAll: () => list().map(n => ({ id: full(n) })) })
  const ItemTypes = types(() => [...r().items.keys()])
  const BlockTypes = types(() => [...r().defaults.keys()])
  const EntityTypes = types(() => Object.keys(g.mobs.types).concat(['player']))
  const EffectTypes = { get: id => (EFFECTS.includes(short(id)) ? { getName: () => short(id), id: full(id) } : undefined), getAll: () => EFFECTS.filter(Boolean).map(n => ({ getName: () => n, id: full(n) })) }
  const EnchantmentTypes = { get: id => ({ id: full(id), maxLevel: 5 }), getAll: () => [] }

  class Vector { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z } }
  class MolangVariableMap { setFloat() {} setVector3() {} setColorRGB() {} setColorRGBA() {} setSpeedAndDirection() {} }
  class BlockVolume { constructor(from, to) { this.from = from; this.to = to } getMin() { return V(Math.min(this.from.x, this.to.x), Math.min(this.from.y, this.to.y), Math.min(this.from.z, this.to.z)) } getMax() { return V(Math.max(this.from.x, this.to.x), Math.max(this.from.y, this.to.y), Math.max(this.from.z, this.to.z)) } getCapacity() { const a = this.getMin(), b = this.getMax(); return (b.x - a.x + 1) * (b.y - a.y + 1) * (b.z - a.z + 1) } isInside(l) { const a = this.getMin(), b = this.getMax(); return l.x >= a.x && l.x <= b.x && l.y >= a.y && l.y <= b.y && l.z >= a.z && l.z <= b.z } }
  class CommandError extends Error {}
  class EnchantmentType { constructor(id) { this.id = full(id); this.maxLevel = 5 } }
  class ItemLockMode {}

  const isKind = test => class { static [Symbol.hasInstance](x) { try { return !!test(x) } catch (_) { return false } } }
  const Player = isKind(x => x?._p?.isPlayerObject)
  const Entity = isKind(x => !!x?._p)
  const Block = isKind(x => x && typeof x === 'object' && 'permutation' in x && 'x' in x && !x._p)
  const Dimension = isKind(x => x && typeof x === 'object' && typeof x.getBlock === 'function' && 'heightRange' in x)
  const Container = isKind(x => x && typeof x === 'object' && typeof x.getItem === 'function' && 'size' in x)
  const api = {
    Player, Entity, Block, Dimension, Container, World: isKind(x => x === world), System: isKind(x => x === system),
    WaypointTexture: enumOf('WaypointTexture'), EntityHealthComponent: isKind(x => x?.typeId === 'minecraft:health'), EntityInventoryComponent: isKind(x => x?.typeId === 'minecraft:inventory'), EntityEquippableComponent: isKind(x => x?.typeId === 'minecraft:equippable'),
    world, system, ItemStack, BlockPermutation, Vector, MolangVariableMap, BlockVolume, CommandError, EnchantmentType,
    ItemTypes, BlockTypes, EntityTypes, EffectTypes, EnchantmentTypes,
    GameMode: enumOf('GameMode'), EquipmentSlot: enumOf('EquipmentSlot'), EntityDamageCause: enumOf('EntityDamageCause'), ItemLockMode: enumOf('ItemLockMode'),
    Direction: enumOf('Direction'), DisplaySlotId: enumOf('DisplaySlotId'), ObjectiveSortOrder: { Ascending: 0, Descending: 1 }, ScoreboardIdentityType: enumOf('ScoreboardIdentityType'),
    CommandPermissionLevel: { Any: 0, GameDirectors: 1, Admin: 2, Host: 3, Owner: 4 }, PlayerPermissionLevel: { Visitor: 0, Member: 1, Operator: 2, Custom: 3 }, CustomCommandParamType: enumOf('CustomCommandParamType'), CustomCommandStatus: { Success: 0, Failure: 1 }, CustomCommandSource: enumOf('CustomCommandSource'),
    TimeOfDay: { Day: 1000, Noon: 6000, Sunset: 12000, Night: 13000, Midnight: 18000, Sunrise: 23000 }, WeatherType: enumOf('WeatherType'), MoonPhase: enumOf('MoonPhase'),
    InputButton: enumOf('InputButton'), ButtonState: enumOf('ButtonState'), InputMode: enumOf('InputMode'), InputPermissionCategory: enumOf('InputPermissionCategory'),
    HudElement: enumOf('HudElement'), HudVisibility: enumOf('HudVisibility'), FluidType: enumOf('FluidType'), EntityComponentTypes: new Proxy({}, { get: (_, k) => (typeof k === 'symbol' ? undefined : 'minecraft:' + String(k).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase()) }),
    ItemComponentTypes: new Proxy({}, { get: (_, k) => (typeof k === 'symbol' ? undefined : 'minecraft:' + String(k).toLowerCase()) }), BlockComponentTypes: new Proxy({}, { get: (_, k) => (typeof k === 'symbol' ? undefined : 'minecraft:' + String(k).toLowerCase()) }),
    EntityInitializationCause: enumOf('EntityInitializationCause'), ScriptEventSource: enumOf('ScriptEventSource'), SignSide: enumOf('SignSide'), StructureSaveMode: enumOf('StructureSaveMode'), StructureRotation: enumOf('StructureRotation'), StructureMirrorAxis: enumOf('StructureMirrorAxis'),
    PaletteColor: enumOf('PaletteColor'), GraphicsMode: enumOf('GraphicsMode'), PlatformType: enumOf('PlatformType'), MemoryTier: enumOf('MemoryTier'), LiquidType: enumOf('LiquidType'), Difficulty: enumOf('Difficulty'),
    TicksPerSecond: 20, TicksPerDay: 24000,
    // (このサーバーの中で使う)
    wrapEntity, select, matchEntity: (o, q) => matchEntity(o, q), runCommandAs, rawText, toStack, fromStack, wrapBlock
  }
  api.DimensionTypes = { get: id => (dims[short(id)] ? { typeId: full(id) } : undefined), getAll: () => Object.keys(dims).map(k => ({ typeId: 'minecraft:' + k })) }
  // 名前から作る代わりの物(〜Types: 一覧 / 〜Error: エラー / 〜Component: 部品の型 / それ以外: 列挙の値・空のクラス)
  const snake = s => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
  function unknownExport(name) {
    if (/Types$/.test(name)) return { get: () => undefined, getAll: () => [] }
    if (/Error$/.test(name)) return class extends Error { constructor(m) { super(m); this.name = name } }
    if (/Component$/.test(name)) { const id = 'minecraft:' + snake(name.replace(/^(Entity|Item|Block|Player)/, '').replace(/Component$/, '')); return isKind(x => x?.typeId === id) }
    const C = class { constructor() {} }
    return new Proxy(C, { get: (t, k) => (k in t || typeof k === 'symbol' ? t[k] : String(k)) })
  }
  const made = {}
  api.__unknown = n => unknownExport(n)
  return new Proxy(api, {
    get(t, k) {
      if (k in t || typeof k === 'symbol' || k === 'then' || k === '__esModule') return t[k]
      if (!(k in made)) { made[k] = unknownExport(String(k)); if (!/Error$|Component$|Types$/.test(String(k))) warn('@minecraft/server.' + String(k), '@minecraft/server の ' + String(k) + ' は、代わりの物で動かしています') }
      return made[k]
    },
    has(t, k) { return true }
  })
}
