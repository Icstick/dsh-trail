// Assembles the CLI entry points. Each one lives in its own module because they
// are different interfaces: a centred composer, a session picker, plain text.
import { home } from './home.mjs'
import { picker } from './picker.mjs'
import { createPlain } from './plain.mjs'

/** @param deps { rpc, BASE, cookie, followSession, open } */
export function createCli({ rpc, BASE, cookie, followSession, open }) {
  const plain = createPlain({ rpc, BASE, cookie, followSession })
  return {
    home: () => home({ rpc, open }),
    picker: () => picker({ rpc, open, BASE }),
    list: plain.list,
    tail: plain.tail,
  }
}
