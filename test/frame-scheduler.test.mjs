import test from 'node:test'
import assert from 'node:assert/strict'
import { createFrameScheduler } from '../src/ui/frame-scheduler.mjs'

const createFakeClock = (startMs = 100) => {
  let timeMs = startMs
  let nextId = 0
  const immediates = new Map()
  const timers = new Map()
  const counts = {
    setImmediate: 0,
    clearImmediate: 0,
    setTimer: 0,
    clearTimer: 0,
    unref: 0,
  }

  const schedulerDeps = {
    now: () => timeMs,
    setImmediateFn: fn => {
      const id = nextId++
      counts.setImmediate += 1
      immediates.set(id, fn)
      return id
    },
    clearImmediateFn: id => {
      counts.clearImmediate += 1
      immediates.delete(id)
    },
    setTimer: (fn, delayMs) => {
      const id = nextId++
      counts.setTimer += 1
      const handle = {
        id,
        unref() { counts.unref += 1 },
      }
      timers.set(handle, { fn, delayMs, runAt: timeMs + delayMs })
      return handle
    },
    clearTimer: handle => {
      counts.clearTimer += 1
      timers.delete(handle)
    },
  }

  const tickImmediates = (advanceMs = 0) => {
    timeMs += advanceMs
    const pending = [...immediates.entries()]
    immediates.clear()
    for (const [, fn] of pending) fn()
  }

  const advanceBy = deltaMs => {
    const target = timeMs + deltaMs
    while (true) {
      let nextEntry = null
      for (const [handle, entry] of timers.entries()) {
        if (entry.runAt <= target && (!nextEntry || entry.runAt < nextEntry.entry.runAt)) {
          nextEntry = { handle, entry }
        }
      }
      if (!nextEntry) break
      timeMs = nextEntry.entry.runAt
      timers.delete(nextEntry.handle)
      nextEntry.entry.fn()
      tickImmediates(0)
    }
    timeMs = target
  }

  return {
    deps: schedulerDeps,
    counts,
    immediates,
    timers,
    get now() { return timeMs },
    set now(v) { timeMs = v },
    tickImmediates,
    advanceBy,
  }
}

test('same-tick bursts coalesce to 1 draw regardless of urgency mix', () => {
  const clock = createFakeClock(100)
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16, ...clock.deps })

  scheduler.request()
  scheduler.request({ urgent: false })
  scheduler.request({ urgent: true })
  scheduler.request()
  scheduler.request({ urgent: true })

  assert.equal(clock.counts.setImmediate, 1)
  assert.equal(clock.counts.setTimer, 0)
  assert.equal(draws, 0)

  clock.tickImmediates(1)
  assert.equal(draws, 1)
  assert.equal(clock.immediates.size, 0)
  assert.equal(clock.timers.size, 0)
})

test('10 rapid non-urgent requests inside <16ms yield at most 1 immediate + 1 trailing draw', () => {
  const clock = createFakeClock(0)
  const drawTimes = []
  const scheduler = createFrameScheduler(() => { drawTimes.push(clock.now) }, { budgetMs: 16, ...clock.deps })

  // 5 requests in tick 0 before first immediate fires -> 1 leading immediate draw
  for (let i = 0; i < 5; i += 1) scheduler.request({ urgent: false })
  assert.equal(clock.counts.setImmediate, 1)
  clock.tickImmediates(1)
  assert.deepEqual(drawTimes, [1])

  // 5 more requests at t=2..10ms (all <16ms from last draw at t=1ms) -> 1 trailing timer
  for (let i = 0; i < 5; i += 1) {
    clock.now += 2
    scheduler.request({ urgent: false })
  }
  assert.equal(clock.counts.setImmediate, 1)
  assert.equal(clock.counts.setTimer, 1)
  assert.equal(clock.counts.unref, 1)
  assert.equal(clock.timers.size, 1)

  const [{ delayMs }] = [...clock.timers.values()]
  assert.equal(delayMs, 14)

  // Before trailing deadline (t=16ms < 17ms), still only 1 draw
  clock.advanceBy(5)
  assert.equal(drawTimes.length, 1)

  // At deadline (t=17ms), trailing draw fires once -> total 2 draws (never 10)
  clock.advanceBy(5)
  assert.equal(drawTimes.length, 2)
  assert.equal(drawTimes[1], 17)
})

test('non-urgent request >= budgetMs after last draw schedules immediate draw', () => {
  const clock = createFakeClock(50)
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16, ...clock.deps })

  scheduler.request()
  clock.tickImmediates(0)
  assert.equal(draws, 1)

  clock.now += 16
  scheduler.request({ urgent: false })
  assert.equal(clock.counts.setImmediate, 2)
  assert.equal(clock.counts.setTimer, 0)
  clock.tickImmediates(0)
  assert.equal(draws, 2)
})

test('sub-millisecond remaining budget rounds up to at least 1ms delay', () => {
  const clock = createFakeClock(10)
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16, ...clock.deps })

  scheduler.markDrawn()
  clock.now = 25.6 // 15.6ms elapsed -> 0.4ms remaining
  scheduler.request({ urgent: false })
  assert.equal(clock.timers.size, 1)
  const [{ delayMs }] = [...clock.timers.values()]
  assert.equal(delayMs, 1)

  clock.advanceBy(1)
  assert.equal(draws, 1)
})

test('urgent: true preempts trailing timer and draws on next tick', () => {
  const clock = createFakeClock(0)
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16, ...clock.deps })

  scheduler.request()
  clock.tickImmediates(0)
  assert.equal(draws, 1)

  // Non-urgent delta at t=2ms schedules trailing timer
  clock.now = 2
  scheduler.request({ urgent: false })
  assert.equal(clock.timers.size, 1)
  assert.equal(clock.counts.clearTimer, 0)

  // Urgent keystroke at t=4ms cancels trailing timer and queues immediate
  clock.now = 4
  scheduler.request({ urgent: true })
  assert.equal(clock.timers.size, 0)
  assert.equal(clock.counts.clearTimer, 1)
  assert.equal(clock.immediates.size, 1)

  clock.tickImmediates(0)
  assert.equal(draws, 2)

  // Advancing past original 16ms window triggers no phantom draw
  clock.advanceBy(30)
  assert.equal(draws, 2)
})

test('markDrawn updates frame budget baseline for subsequent non-urgent requests', () => {
  const clock = createFakeClock(100)
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16, ...clock.deps })

  // Direct redraw() happened at t=100
  scheduler.markDrawn()

  // Non-urgent request at t=105 defers to trailing timer (11ms) instead of immediate
  clock.now = 105
  scheduler.request({ urgent: false })
  assert.equal(clock.immediates.size, 0)
  assert.equal(clock.timers.size, 1)
  const [{ delayMs }] = [...clock.timers.values()]
  assert.equal(delayMs, 11)

  clock.advanceBy(11)
  assert.equal(draws, 1)
})

test('flush runs synchronously only when pending and cancels scheduled handles', () => {
  const clock = createFakeClock(0)
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16, ...clock.deps })

  // No pending work -> no-op
  scheduler.flush()
  assert.equal(draws, 0)

  // Pending immediate -> cancelled and drawn synchronously
  scheduler.request({ urgent: true })
  assert.equal(clock.immediates.size, 1)
  scheduler.flush()
  assert.equal(draws, 1)
  assert.equal(clock.immediates.size, 0)
  assert.equal(clock.counts.clearImmediate, 1)
  clock.tickImmediates(1)
  assert.equal(draws, 1)

  // Pending trailing timer -> cancelled and drawn synchronously
  clock.now = 4
  scheduler.request({ urgent: false })
  assert.equal(clock.timers.size, 1)
  scheduler.flush()
  assert.equal(draws, 2)
  assert.equal(clock.timers.size, 0)
  assert.equal(clock.counts.clearTimer, 1)
  clock.advanceBy(30)
  assert.equal(draws, 2)
})

test('dispose cleans up all injected handles including zero handles and blocks future calls', () => {
  const clock = createFakeClock(0)
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16, ...clock.deps })

  // First handle ID is 0 (falsy): ensure dispose still clears it
  scheduler.request({ urgent: true })
  assert.equal(clock.immediates.size, 1)
  scheduler.dispose()
  assert.equal(clock.immediates.size, 0)
  assert.equal(clock.counts.clearImmediate, 1)

  // Idempotent second dispose does not double-clear
  scheduler.dispose()
  assert.equal(clock.counts.clearImmediate, 1)

  // Further requests & flushes are no-ops
  scheduler.request()
  scheduler.request({ urgent: true })
  scheduler.flush()
  assert.equal(clock.immediates.size, 0)
  assert.equal(clock.timers.size, 0)
  assert.equal(draws, 0)

  // Also test dispose while a trailing timer (including id=0 numeric timer) is pending
  let clearedTimerHandle = null
  let strayTimerFn = null
  const scheduler2 = createFrameScheduler(() => { draws += 1 }, {
    budgetMs: 16,
    now: () => 10,
    setTimer: fn => { strayTimerFn = fn; return 0 },
    clearTimer: id => { clearedTimerHandle = id },
    setImmediateFn: fn => 0,
    clearImmediateFn: () => {},
  })
  scheduler2.markDrawn()
  scheduler2.request({ urgent: false })
  scheduler2.dispose()
  assert.equal(clearedTimerHandle, 0)
  // Even if an already-queued timer callback fires after dispose, it does not draw
  strayTimerFn?.()
  assert.equal(draws, 0)
})

test('real Node timers: rapid non-urgent burst coalesces without unhandled timers', async () => {
  let draws = 0
  const scheduler = createFrameScheduler(() => { draws += 1 }, { budgetMs: 16 })

  for (let i = 0; i < 10; i += 1) scheduler.request({ urgent: false })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(draws, 1)

  for (let i = 0; i < 10; i += 1) scheduler.request({ urgent: false })
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.equal(draws, 2)

  scheduler.dispose()
})
