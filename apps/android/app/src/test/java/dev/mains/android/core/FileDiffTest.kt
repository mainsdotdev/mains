package dev.mains.android.core

import java.io.IOException
import kotlinx.coroutines.*
import org.junit.Assert.*
import org.junit.Test

class FileDiffTest {
  private val file = ChangedFile("src/sample.kt", "modified", 1, 1)
  private val header = "diff --git a/src/sample.kt b/src/sample.kt\n"

  private suspend fun page(
    patch: String, selected: ChangedFile = file, after: DiffCursor? = null, size: Int = 31,
  ): DiffPage {
    val total = patch.codePointCount(0, patch.length)
    return readDiff(selected, after) { offset ->
      val end = minOf(total, offset + size)
      Slice(patch.substring(patch.offsetByCodePoints(0, offset), patch.offsetByCodePoints(0, end)),
        total, end.takeIf { it < total })
    }
  }

  @Test fun readsQuotedGitPathsUnicodeAndCrLfWithoutCrossingIntoAnotherFile() = runBlocking {
    val selected = file.copy(path = "src/café file.kt")
    val patch = """
      diff --git a/src/café file.kt b/src/café file.kt
      @@ -1 +1 @@
      -wrong
      +file
      diff --git "a/src/caf\303\251 file.kt" "b/src/caf\303\251 file.kt"
      --- a/src/other.kt
      +++ b/src/other.kt
      @@ -3,2 +3,3 @@ fun example()
       unchanged 👩🏽‍💻
      -old
      +new café
      +extra
      @@ -20 +21 @@
      -before
      \ No newline at end of file
      +after
      diff --git a/end b/end
      @@ -1 +1 @@
      -no
      +leak
    """.trimIndent().replace("\n", "\r\n")
    for (size in listOf(1, 3, 7, 8192)) {
      val result = page(patch, selected, size = size)
      assertTrue(result.found && !result.binary && result.next == null)
      assertEquals(listOf("unchanged 👩🏽‍💻", "old", "new café", "extra", "before", "after"), result.lines.map { it.text })
      assertEquals(listOf(3L, 4L, null, null, 20L, null), result.lines.map { it.oldNumber })
      assertEquals(listOf(3L, null, 4L, 5L, null, 21L), result.lines.map { it.newNumber })
      assertEquals(listOf(0, 4), result.lines.indices.filter { result.lines[it].hunkStart })
    }
  }

  @Test fun comparesBothPathsOfRenamesAndHandlesEscapedQuotesAndMetadataOnlyChanges() = runBlocking {
    val patch = """
      diff --git a/old name "b/new\"name"
      similarity index 100%
      rename from old name
      rename to new"name
      diff --git "a/tab\tbefore" b/after
      @@ -0,0 +1 @@
      +new
    """.trimIndent()
    val rename = file.copy(path = "new\"name", oldPath = "old name")
    val result = page(patch, rename)
    assertTrue(result.found && result.lines.isEmpty())
    assertFalse(page(patch, rename.copy(oldPath = "old")).found)
    assertFalse(page(patch, rename.copy(path = "new")).found)
    assertEquals("new", page(patch, file.copy(oldPath = "tab\tbefore", path = "after")).lines.single().text)
  }

  @Test fun deletedLinesLeadingCombiningMarksAndPrefixesAreNotHeaders() = runBlocking {
    val removed = page(header + "@@ -15,2 +0,0 @@\n---x\n-old")
    assertEquals(listOf("--x", "old"), removed.lines.map { it.text })
    assertTrue(removed.lines.all { it.removed && it.newNumber == null })
    val added = page(header + "@@ -0,0 +1,2 @@\n+\u0301hi\n+++x")
    assertEquals(listOf("\u0301hi", "++x"), added.lines.map { it.text })
    assertTrue(added.lines.all { it.added })
  }

  @Test fun skipsOversizedBinaryLinesAndLimitsMemoryForHugeUnicodeRows() = runBlocking {
    val huge = "👋".repeat(90_000)
    val patch = "diff --git a/skip.bin b/skip.bin\nGIT binary patch\n$huge\n" +
      header + "@@ -0,0 +1,3 @@\n+$huge\n+$huge\n+end\n"
    val first = page(patch, size = 8192)
    assertTrue(first.shortened)
    assertEquals(2, first.lines.size)
    for (line in first.lines) {
      assertEquals(16384, line.text.codePointCount(0, line.text.length))
      assertTrue(line.text.endsWith("👋…"))
    }
    val cursor = requireNotNull(first.next)
    assertEquals(patch.codePointCount(0, patch.indexOf("+end")), cursor.offset)
    val last = page(patch, after = cursor, size = 8192)
    assertEquals("end", last.lines.single().text)
    assertEquals(3L, last.lines.single().newNumber)
    assertFalse(last.shortened)
    assertNull(last.next)
  }

  @Test fun nextPageResumesMidHunkOrExactlyAtItsFirstLine() = runBlocking {
    for (count in listOf(160, 161)) {
      val patch = header + "@@ -0,0 +1,$count @@\n" + "+🍏\n".repeat(count) + "@@ -21 +200 @@\n-a\n+b"
      val first = page(patch)
      assertEquals(160, first.lines.size)
      val cursor = requireNotNull(first.next)
      val second = page(patch, after = cursor, size = 4)
      assertEquals(count == 160, second.lines.first().hunkStart)
      assertEquals(200L, second.lines.last().newNumber)
      assertEquals(21L, second.lines[second.lines.lastIndex - 1].oldNumber)
      assertEquals(cursor.offset, second.lines.first().offset)
      assertEquals(first, page(patch, size = 23))
      assertNull(second.next)
    }
    val full = header + "@@ -0,0 +1,160 @@\n" + "+x\n".repeat(160) + "diff --git a/end b/end\n"
    assertNull(page(full).next)
  }

  @Test fun binaryAndUnavailableDiffStatesAreDistinct() = runBlocking {
    assertTrue(readDiff(file.copy(binary = true)) { error("binary should not download") }.binary)
    assertTrue(page(header + "GIT binary patch\n...").binary)
    assertTrue(page(header + "Binary files a/src/sample.kt and b/src/sample.kt differ").binary)
    assertFalse(page("").found)
    assertFalse(page(header, file.copy(path = "sample.kt")).found)
  }

  @Test fun emphasizesOnlyCommonWordPairsWithinOneHunk() = runBlocking {
    val result = page(header + "@@ -1,2 +1,2 @@\n-val limit = 45\n-old\n+val limit = 80\n+new\n" +
      "@@ -6 +6,0 @@\n-old value\n@@ -9,0 +10 @@\n+new value")
    fun parts(row: DiffLine) = row.emphasis.map { row.text.substring(it) }
    assertEquals(listOf("45"), parts(result.lines.first()))
    assertEquals(listOf("80"), parts(result.lines[2]))
    for (i in listOf(1, 3, 4, 5)) assertTrue(parts(result.lines[i]).isEmpty())
    val expensive = page(header + "@@ -1 +1 @@\n-" + "x ".repeat(150) + "\n+" + "y ".repeat(150))
    assertTrue(expensive.lines.all { it.emphasis.isEmpty() })
  }

  @Test fun malformedChunksWrongHunkCountsAndCancellationDoNotAdvance() {
    for (slice in listOf(Slice("", 4, 0), Slice("foo", 2, null), Slice("x", 3, 2),
        Slice("y", 3, null), Slice("z".repeat(32769), 32769, null))) {
      assertThrows(IOException::class.java) { runBlocking { readDiff(file) { slice } } }
    }
    assertThrows(IOException::class.java) {
      runBlocking { readDiff(file) { offset -> if (offset == 0) Slice("a", 3, 1) else Slice("b", 2, null) } }
    }
    assertThrows(IOException::class.java) { runBlocking { page(header + "@@ -1 +1 @@\n-old\n-extra") } }
    assertThrows(IOException::class.java) { runBlocking { page(header + "@@ -1 +99999999999999999999 @@\n") } }
    runBlocking {
      val started = CompletableDeferred<Unit>()
      val task = async { readDiff(file) { started.complete(Unit); awaitCancellation() } }
      started.await()
      task.cancelAndJoin()
      assertTrue(task.isCancelled)
    }
  }

  @Test fun preparedDemoTotalsAndPagesAgreeWithEveryFile() = runBlocking {
    val changes = DemoDiff.summary
    assertEquals(changes.files.sumOf { it.additions }, changes.additions)
    assertEquals(changes.files.sumOf { it.deletions }, changes.deletions)
    for (file in changes.files) {
      val first = readDiff(file, fetch = DemoDiff::read)
      assertTrue(first.found)
      assertEquals(file.binary, first.binary)
      val all = first.lines + first.next?.let { readDiff(file, it, DemoDiff::read).lines }.orEmpty()
      assertEquals(file.additions, all.count { it.added })
      assertEquals(file.deletions, all.count { it.removed })
    }
  }
}
