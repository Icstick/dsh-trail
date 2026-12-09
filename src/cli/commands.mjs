// Assembles the CLI entry points. Each one lives in its own module because they
// are different interfaces: multi-level menu workbench, session picker, plain text.
import { home } from './home.mjs'
import { picker } from './picker.mjs'
import { createPlain } from './plain.mjs'

/** @param deps { rpc, BASE, cookie, followSession, followLiveSession, open, openStream, authority, resolveConnection, version, config, actions, daemon, runDoctorInline, whereInfo, initConfig, theme, colorMode, stdin, stdout, env } */
export function createCli({
  rpc,
  BASE,
  cookie,
  followSession,
  followLiveSession,
  open,
  openStream,
  authority,
  resolveConnection,
  version,
  config,
  appearance = null,
  actions,
  daemon,
  runDoctorInline,
  whereInfo,
  initConfig,
  saveConfig,
  theme,
  colorMode,
  stdin,
  stdout,
  env,
}) {
  const conn = () => (typeof resolveConnection === 'function'
    ? resolveConnection()
    : { rpc, BASE, cookie, followSession, followLiveSession, openStream, authority })

  // tail wants history first and keeps the replaying follow; copy/export read
  // once and must see the session as it is now, so they get the live follow when
  // the connection provides one.
  const liveFollow = options => {
    const c = conn()
    return typeof c.followLiveSession === 'function'
      ? c.followLiveSession(options)
      : c.followSession(options)
  }

  const plain = createPlain({
    rpc: (...args) => conn().rpc(...args),
    get BASE() { return conn().BASE },
    get cookie() { return conn().cookie },
    followSession: options => conn().followSession(options),
    followLiveSession: liveFollow,
    openStream: options => conn().openStream(options),
    get authority() { return conn().authority },
    stdout,
    env,
  })

  // Both interactive entries fall back to the plain list when stdout is not a
  // TTY: there is no menu or picker to draw, and calling an undefined `list`
  // there used to crash the whole command.
  const pickerWithList = () => {
    const c = conn()
    return picker({
      rpc: c.rpc,
      open,
      BASE: c.BASE,
      list: plain.list,
      openStream: c.openStream,
      cookie: c.cookie,
      authority: c.authority,
      stdin,
      stdout,
      theme: appearance?.theme ?? config?.theme ?? theme,
      artPack: appearance?.artPack ?? config?.artPack ?? 'default',
      contrast: appearance?.contrast ?? config?.contrast ?? 1.0,
      colorMode: appearance?.colorMode ?? config?.colorMode ?? colorMode,
      outerBorder: appearance ? Boolean(appearance.outerBorder) : Boolean(config?.outerBorder),
      env,
    })
  }

  return {
    home: (extra = {}) => {
      const c = conn()
      return home({
        rpc: c.rpc,
        open,
        list: plain.list,
        picker: pickerWithList,
        stdin,
        stdout,
        theme: config?.theme ?? theme,
        colorMode: config?.colorMode ?? colorMode,
        env,
        version,
        base: c.BASE,
        config,
        appearance,
        actions,
        daemon,
        runDoctorInline,
        whereInfo,
        initConfig,
        saveConfig,
        ...extra,
      })
    },
    picker: pickerWithList,
    list: plain.list,
    tail: plain.tail,
    copy: plain.copy,
    exportSession: plain.exportSession,
    send: plain.send,
  }
}
