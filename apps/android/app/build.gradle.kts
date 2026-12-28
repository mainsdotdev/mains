plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.plugin.compose")
}

android {
  namespace = "dev.mains.android"
  compileSdk = 37
  buildToolsVersion = "37.0.0"

  defaultConfig {
    applicationId = "dev.mains.android"
    minSdk = 29
    targetSdk = 37
    versionCode = 1
    versionName = "0.1.0"
  }
  buildTypes {
    debug {
      applicationIdSuffix = ".dev"
      versionNameSuffix = "-dev"
    }
  }
  // Reuse the pinned KaTeX bundle, including its matching fonts and MIT license.
  sourceSets["main"].assets.directories.add("../../ios/Resources/Math")
  sourceSets["main"].assets.directories.add("../../ios/Sources/MainsCore/Resources/DemoMedia")
  buildFeatures {
    compose = true
    buildConfig = true
  }
  compileOptions {
    sourceCompatibility = JavaVersion.VERSION_17
    targetCompatibility = JavaVersion.VERSION_17
  }
}

dependencies {
  implementation(platform("androidx.compose:compose-bom:2026.02.01"))
  implementation("androidx.compose.material3:material3")
  implementation("androidx.compose.ui:ui")
  implementation("androidx.compose.ui:ui-tooling-preview")
  debugImplementation("androidx.compose.ui:ui-tooling")
  implementation("androidx.activity:activity-compose:1.12.4")
  implementation("androidx.lifecycle:lifecycle-runtime-compose:2.10.0")
  implementation("androidx.lifecycle:lifecycle-viewmodel-compose:2.10.0")
  implementation("com.squareup.okhttp3:okhttp:5.3.2")
  implementation("com.google.android.gms:play-services-code-scanner:16.1.0")
  implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.9.0")
  implementation("com.google.re2j:re2j:1.8")
  implementation("org.commonmark:commonmark:0.26.0")
  implementation("org.commonmark:commonmark-ext-gfm-tables:0.26.0")
  implementation("org.commonmark:commonmark-ext-gfm-strikethrough:0.26.0")
  implementation("org.commonmark:commonmark-ext-task-list-items:0.26.0")
  testImplementation("junit:junit:4.13.2")
}
