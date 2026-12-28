package dev.mains.android.core

import dev.mains.android.R
import kotlinx.coroutines.delay
import kotlinx.serialization.json.*

// A local, repeatable run. The demo never executes either tool.
internal class DemoSubagents(private val text: (Int) -> String) {
  private var stream = "sample"
  private var completed = 2
  private var stopped = false

  fun stop() { stopped = true }

  fun agents() = AgentWindow((1..2).map { index ->
    val security = index == 1
    val done = index <= completed
    val state = when {
      done -> AgentState.DONE
      stopped -> AgentState.STOPPED
      else -> AgentState.WORKING
    }
    val status = if (done) "done" else if (stopped) "canceled" else "running"
    val call = if (security) ToolCall(3, "Read", status, "Session.kt", input = "src/Session.kt",
      output = if (done) "fun signOut() {\n  session = null\n  store.clear()\n}" else "")
    else ToolCall(4, "Bash", status, "SessionTest", input = "./gradlew test --tests SessionTest",
      output = if (done) "SessionTest · 12 passed" else "")
    val rows = buildList {
      if (done) add(AgentRow("stream:$stream-$index", 1, note(index)))
      add(AgentRow("tool:" + call.id, 2, tool = call))
    }
    Subagent(index.toLong(), text(if (security) R.string.agent_demo_security else R.string.agent_demo_tests),
      text(if (security) R.string.agent_demo_review else R.string.agent_demo_check), state, 0, setOf("demo-$index"),
      text(if (security) R.string.agent_demo_task1 else R.string.agent_demo_task2), rows,
      if (done) text(if (security) R.string.agent_demo_result1 else R.string.agent_demo_result2) else null,
      null, if (done) index * 8000L else null)
  })

  private fun note(index: Int) = text(if (index == 1) R.string.agent_demo_note1 else R.string.agent_demo_note2)

  suspend fun replay(id: String, emit: (Push) -> Unit) {
    stream = id
    completed = 0
    stopped = false
    fun refresh() = emit(Push("runs:eventPersisted", buildJsonObject { put("runId", "agents") }))
    refresh()
    for (index in 1..2) {
      val body = note(index)
      for (step in 1..20) {
        delay(400)
        emit(Push("runs:ephemeralEvent", buildJsonObject {
          put("runId", "agents")
          put("ts", 1)
          putJsonObject("event") {
            put("type", "artifact")
            put("kind", "report")
            put("streamId", "$stream-$index")
            put("content", body.take(body.length * step / 20))
            putJsonObject("metadata") {
              put("agentId", "demo-$index")
              put("streaming", step < 20)
            }
          }
        }))
      }
      completed = index
      refresh()
    }
  }
}
