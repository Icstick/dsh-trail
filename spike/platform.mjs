import { MODIFIER_LABELS, labelOf } from '../src/ui/keymap.mjs'
console.log('platform:', process.platform)
console.log('ctrl label:', JSON.stringify(MODIFIER_LABELS.ctrl))
for (const spec of ['ctrl+b', 'shift+enter', 'enter', 'ctrl+shift+p']) {
  console.log(spec.padEnd(16), '->', JSON.stringify(labelOf(spec)))
}