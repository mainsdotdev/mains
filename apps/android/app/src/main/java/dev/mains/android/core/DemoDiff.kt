package dev.mains.android.core

// Prepared data for the Code demo. Paged with the same scalar offsets as the paired backend.
internal object DemoDiff {
  private const val samples = 175
  val summary = TurnChanges(1, "demo-search", listOf(
    ChangedFile("src/search/Search.kt", "modified", 5, 3),
    ChangedFile("tests/search/queries.txt", "added", samples, 0),
    ChangedFile("docs/search.md", "renamed", 0, 0, oldPath = "docs/find.md"),
    ChangedFile("src/search/LegacySearch.kt", "deleted", 0, 3, shared = true),
    ChangedFile("assets/search.png", "modified", 0, 0, binary = true),
  ), samples + 5, 6)

  private val patch by lazy {
    buildString {
      appendLine(
        """diff --git a/src/search/Search.kt b/src/search/Search.kt
--- a/src/search/Search.kt
+++ b/src/search/Search.kt
@@ -12,6 +12,8 @@
 fun search(input: String): List<Chat> {
-    val query = input
+    val query = input.trim()
+    if (query.isEmpty()) return chats
     return chats.filter { chat ->
-        chat.title.contains(query)
+        chat.title.contains(query,
+            ignoreCase = true)
     }
 }
@@ -31,4 +33,4 @@
 fun preview(title: String): String {
-    val limit = 45
+    val limit = 80
     return title.take(limit)
 }
diff --git a/tests/search/queries.txt b/tests/search/queries.txt
new file mode 100644
--- /dev/null
+++ b/tests/search/queries.txt
@@ -0,0 +1,$samples @@"""
      )
      val queries = listOf("İstanbul", "café", "hello 👋", "Merhaba dünya", "Kotlin", "naïve", "検索")
      for (i in 1..samples) appendLine("+case-" + i.toString().padStart(3, '0') + "   " + queries[(i - 1) % queries.size])
      appendLine(
        """diff --git a/docs/find.md b/docs/search.md
similarity index 100%
rename from docs/find.md
rename to docs/search.md
diff --git a/src/search/LegacySearch.kt b/src/search/LegacySearch.kt
deleted file mode 100644
--- a/src/search/LegacySearch.kt
+++ /dev/null
@@ -1,3 +0,0 @@
-fun matches(title: String, q: String): Boolean {
-    return title.startsWith(q)
-}
diff --git a/assets/search.png b/assets/search.png
Binary files a/assets/search.png and b/assets/search.png differ"""
      )
    }
  }

  fun read(offset: Int): Slice {
    val count = patch.codePointCount(0, patch.length)
    require(offset in 0..count)
    val end = minOf(offset + 1024, count)
    return Slice(patch.substring(patch.offsetByCodePoints(0, offset), patch.offsetByCodePoints(0, end)),
      count, end.takeIf { it < count })
  }
}
