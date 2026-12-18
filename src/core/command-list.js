// サーバーのコマンドの一覧(available_commands)を、読める形にする
// available_commands → [{ name, aliases, description, usages: ['/give <player> <item>', …] }]
// (引数の型の番号は、minecraft-data が名前に変えて渡す。選択肢(enum)の番号も同じ表で名前に変わってしまうので、元の番号に戻す)
let typeNumbers = null

function decodeCommands(p, version = '1.26.60') {
  if (!typeNumbers) {
    typeNumbers = {}
    try {
      const proto = JSON.stringify(require('minecraft-data')(`bedrock_${version}`).protocol)
      const at = proto.indexOf('"name":"value_type"')
      const mappings = JSON.parse(proto.slice(proto.indexOf('"mappings":', at) + 11, proto.indexOf('}', proto.indexOf('"mappings":', at)) + 1))
      for (const [n, name] of Object.entries(mappings)) typeNumbers[name] = Number(n)
    } catch (_) {}
  }
  const enumAt = v => (typeof v === 'number' ? v : typeNumbers[v])
  const values = e => (e?.values || []).map(i => (typeof i === 'number' ? p.enum_values?.[i] : i)).filter(v => v != null)
  const out = []
  for (const c of p.command_data || []) {
    const aliases = values(p.enums?.[c.alias]).filter(a => a !== c.name)
    const usages = (c.overloads || []).map(o => [`/${c.name}`, ...(o.parameters || []).map(x => {
      let label = x.parameter_name
      if (x.enum_type === 'enum') {
        const choices = values(p.enums?.[enumAt(x.value_type)])
        if (choices.length && choices.length <= 8) label = choices.join('|')
      }
      return x.optional ? `[${label}]` : `<${label}>`
    })].join(' '))
    out.push({ name: c.name, aliases, description: String(c.description || '').replace(/§./g, ''), usages: usages.length ? [...new Set(usages)] : [`/${c.name}`] })
  }
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

module.exports = { decodeCommands }
