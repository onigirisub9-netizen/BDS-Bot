'use strict'
// world.scoreboard(スコアボード)。値はサーバーのデータに保存する
module.exports = function (host, wrapEntity) {
  const s = host.store
  s.objectives = s.objectives || {}
  s.scores = s.scores || {}
  s.display = s.display || {}
  const keyOf = who => (typeof who === 'string' ? who : who?.name || who?.displayName || (who?._p ? (who._p.name || String(who._p.id)) : String(who?.id ?? who)))
  const identity = k => ({ id: k, displayName: k, type: 'FakePlayer', getEntity: () => undefined, isValid: () => true })
  const objective = id => {
    if (!s.objectives[id]) return undefined
    const sc = () => (s.scores[id] = s.scores[id] || {})
    return {
      id, get displayName() { return s.objectives[id].displayName || id }, isValid: () => !!s.objectives[id],
      getScore: who => sc()[keyOf(who)],
      setScore: (who, v) => { sc()[keyOf(who)] = v | 0; host.dirty = true },
      addScore: (who, v) => { const k = keyOf(who); sc()[k] = (sc()[k] || 0) + (v | 0); host.dirty = true; return sc()[k] },
      removeParticipant: who => { delete sc()[keyOf(who)]; host.dirty = true; return true },
      hasParticipant: who => keyOf(who) in sc(),
      getParticipants: () => Object.keys(sc()).map(identity),
      getScores: () => Object.entries(sc()).map(([k, v]) => ({ participant: identity(k), score: v }))
    }
  }
  return {
    addObjective(id, displayName) { if (s.objectives[id]) throw new Error('目標 ' + id + ' はもうあります'); s.objectives[id] = { displayName: displayName || id }; host.dirty = true; return objective(id) },
    removeObjective(o) { const id = typeof o === 'string' ? o : o.id; delete s.objectives[id]; delete s.scores[id]; host.dirty = true; return true },
    getObjective: id => objective(id),
    getObjectives: () => Object.keys(s.objectives).map(objective),
    getParticipants: () => [...new Set(Object.values(s.scores).flatMap(Object.keys))].map(identity),
    setObjectiveAtDisplaySlot(slot, opts) { s.display[slot] = opts?.objective?.id; host.dirty = true; return undefined },
    getObjectiveAtDisplaySlot: slot => (s.display[slot] ? { objective: objective(s.display[slot]) } : undefined),
    clearObjectiveAtDisplaySlot(slot) { delete s.display[slot]; return undefined }
  }
}
