import test from 'node:test'
import assert from 'node:assert/strict'
import { createScrolling } from '../src/ui/scrolling.mjs'

const makePane = (hasMore = false) => {
  let loadCalls = 0
  return {
    scroll: 0,
    state: { hasMore },
    get loadCalls() { return loadCalls },
    async loadOlder() { loadCalls += 1 },
  }
}

test('scrollBy returns early without redraw when focused pane is missing', () => {
  let redraws = 0
  const { scrollBy } = createScrolling({
    panes: [],
    screen: { paneMetrics: [{ total: 50, bodyRows: 10 }] },
    getFocus: () => 2,
    isSplit: () => false,
    redraw: () => { redraws += 1 },
  })
  scrollBy(5)
  assert.equal(redraws, 0)
})

test('single-pane mode reads screen.paneMetrics[0] even when focus > 0', () => {
  const panes = [makePane(), makePane()]
  let redraws = 0
  const { scrollBy } = createScrolling({
    panes,
    screen: {
      paneMetrics: [{ total: 40, bodyRows: 10 }, { total: 5, bodyRows: 5 }],
      lastTotal: 5,
      lastBody: 5,
    },
    getFocus: () => 1,
    isSplit: () => false,
    redraw: () => { redraws += 1 },
  })
  scrollBy(15)
  assert.equal(panes[1].scroll, 15)
  assert.equal(redraws, 1)
  scrollBy(100)
  assert.equal(panes[1].scroll, 30)
})

test('split-pane mode reads independent paneMetrics[focus].total and bodyRows per pane', () => {
  const panes = [makePane(), makePane()]
  let focus = 0
  const screen = {
    paneMetrics: [{ total: 100, bodyRows: 10 }, { total: 15, bodyRows: 8 }],
    lastTotal: 15,
    lastBody: 8,
  }
  const { scrollBy } = createScrolling({
    panes,
    screen,
    getFocus: () => focus,
    isSplit: () => true,
    redraw: () => {},
  })

  scrollBy(999)
  assert.equal(panes[0].scroll, 90, 'pane 0 uses bodyRows=10, not lastBody=8')
  focus = 1
  scrollBy(999)
  assert.equal(panes[1].scroll, 7, 'pane 1 uses total=15, bodyRows=8')
})

test('falls back to paneTotals/lastTotal and lastBody when paneMetrics is absent', () => {
  const panes = [makePane(), makePane()]
  const { scrollBy } = createScrolling({
    panes,
    screen: { paneTotals: [30, 50], lastTotal: 10, lastBody: 10 },
    getFocus: () => 1,
    isSplit: () => true,
    redraw: () => {},
  })
  scrollBy(100)
  assert.equal(panes[1].scroll, 40)

  const panes2 = [makePane()]
  const s2 = createScrolling({
    panes: panes2,
    screen: { lastTotal: 12, lastBody: 4 },
    getFocus: () => 0,
    isSplit: () => false,
    redraw: () => {},
  })
  s2.scrollBy(100)
  assert.equal(panes2[0].scroll, 8)
})

test('clamps negative overflow and short content to zero', () => {
  const panes = [makePane()]
  const { scrollBy } = createScrolling({
    panes,
    screen: { paneMetrics: [{ total: 5, bodyRows: 10 }] },
    getFocus: () => 0,
    isSplit: () => false,
    redraw: () => {},
  })
  scrollBy(10)
  assert.equal(panes[0].scroll, 0)
  scrollBy(-50)
  assert.equal(panes[0].scroll, 0)
})

test('triggers loadOlder only when lines > 0 and scroll reaches max with hasMore=true', () => {
  const pane = makePane(true)
  const { scrollBy } = createScrolling({
    panes: [pane],
    screen: { paneMetrics: [{ total: 20, bodyRows: 10 }] },
    getFocus: () => 0,
    isSplit: () => false,
    redraw: () => {},
  })

  scrollBy(5) // scroll=5 < max=10
  assert.equal(pane.loadCalls, 0)

  scrollBy(5) // scroll=10 === max, lines > 0
  assert.equal(pane.loadCalls, 1)

  scrollBy(-2) // scrolling down does not trigger loadOlder
  assert.equal(pane.loadCalls, 1)

  // When max === 0 and lines < 0, loadOlder must NOT trigger
  const shortPane = makePane(true)
  const shortScroll = createScrolling({
    panes: [shortPane],
    screen: { paneMetrics: [{ total: 5, bodyRows: 10 }] },
    getFocus: () => 0,
    isSplit: () => false,
    redraw: () => {},
  })
  shortScroll.scrollBy(-3)
  assert.equal(shortPane.loadCalls, 0)

  // When hasMore is false, loadOlder must NOT trigger
  const noMorePane = makePane(false)
  const noMoreScroll = createScrolling({
    panes: [noMorePane],
    screen: { paneMetrics: [{ total: 20, bodyRows: 10 }] },
    getFocus: () => 0,
    isSplit: () => false,
    redraw: () => {},
  })
  noMoreScroll.scrollBy(20)
  assert.equal(noMorePane.loadCalls, 0)
})

test('scrollBy delegates non-prompt Panes directly to pane.scrollBy without screen metric clamping', () => {
  const calls = []
  let redraws = 0
  const toolPane = {
    kind: 'git',
    acceptsPrompt: false,
    scroll: 0,
    scrollBy(delta) {
      calls.push(delta)
      this.scroll = Math.max(0, this.scroll - delta)
      return this.scroll
    },
  }
  const { scrollBy } = createScrolling({
    panes: [{ scroll: 0, state: { hasMore: false } }, toolPane],
    screen: { paneMetrics: [{ total: 10, bodyRows: 10 }, { total: 10, bodyRows: 10 }] },
    getFocus: () => 1,
    isSplit: () => true,
    redraw: () => { redraws += 1 },
  })
  scrollBy(-3)
  assert.deepEqual(calls, [-3])
  assert.equal(toolPane.scroll, 3)
  assert.equal(redraws, 1)
})
