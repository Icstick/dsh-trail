// Assembles the CLI entry points. Each one lives in its own module because they
// are different interfaces: a centred composer, a session picker, plain text.
import { home } from './home.mjs'
import { picker } from './picker.mjs'
import { createPlain } from './plain.mjs'

/** @param deps { rpc, BASE, cookie, followSession, open } */
export function createCli({ rpc, BASE, cookie, followSession, open, openStream }) {
  const plain = createPlain({ rpc, BASE, cookie, followSession })
  // Both interactive entries fall back to the plain list when stdout is not a
  // TTY: there is no composer to draw, and calling an undefined `list` there
  // used to crash the whole command.
  const pickerWithList = () => picker({ rpc, open, BASE, list: plain.list, openStream, cookie })
  return {
    home: () => home({ rpc, open, list: plain.list, picker: pickerWithList }),
    picker: pickerWithList,
    list: plain.list,
    tail: plain.tail,
    copy: plain.copy,
  }
}
