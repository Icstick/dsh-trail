// What a turn has accumulated so far.
//
// The counters and the answer text used to be eight `let` bindings scattered
// through promptAndWait, reset by hand in one place and read in another. They
// are one small state machine; keeping them together is what makes "reset" and
// "what do we report" a single question.
import { assistantFragmentsOf, appendParagraph } from './turn-events.mjs'

const emptyStats = () => ({ events: 0, toolCalls: 0, steps: 0, deltas: 0 })

export function createTurnRecorder() {
  let text = ''
  let reasoning = ''
  let stats = emptyStats()

  return {
    reset() {
      text = ''
      reasoning = ''
      stats = emptyStats()
    },
    noteEvent() { stats.events += 1 },
    noteStep() { stats.steps += 1 },
    noteToolCall() { stats.toolCalls += 1 },
    noteDelta() { stats.deltas += 1 },
    /** Append an assistant message's prose, keeping the paragraph break. */
    noteAssistant(event) {
      const fragments = assistantFragmentsOf(event)
      if (fragments.text) text = appendParagraph(text, fragments.text)
      if (fragments.reasoning) reasoning = appendParagraph(reasoning, fragments.reasoning)
    },
    /** The committed answer plus a copy of the counters. */
    snapshot() {
      return { text, reasoning, stats: { ...stats } }
    },
  }
}
