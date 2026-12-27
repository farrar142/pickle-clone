plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.compose.multiplatform)
    alias(libs.plugins.kotlin.compose)
}

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.interpreter"
        compileSdk = 36
        minSdk = 26
        withHostTest { isIncludeAndroidResources = true }
    }

    // `ui` 모듈이 생기기 전까지 iosApp 이 쓰는 프레임워크를 여기서 만든다.
    listOf(iosSimulatorArm64(), iosArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "PickleShared"
            isStatic = true
        }
    }
    applyDefaultHierarchyTemplate()

    sourceSets {
        commonMain.dependencies {
            implementation(project(":designsystem"))
            implementation(libs.compose.ui)
            implementation(libs.compose.foundation)
            implementation(libs.compose.material3)
            api(libs.kotlinx.serialization.json)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
        getByName("androidHostTest").dependencies {
            implementation(libs.junit)
            implementation(libs.robolectric)
            implementation(libs.compose.ui.test.junit4)
            implementation(libs.compose.ui.test.manifest)
        }
    }
}

// 서버·앱이 같이 읽는 공용 테스트 데이터.
val fixturesDir = rootProject.layout.projectDirectory.dir("../schema/fixtures")

extra["vectorFiles"] = fixturesDir.asFileTree
    .matching { include("*.json", "bundles/*.json") }
    .files
    .sortedBy { it.path }
    .associateBy { it.relativeTo(fixturesDir.asFile).path.uppercase().replace(Regex("[^A-Z0-9]"), "_") }
extra["vectorPackage"] = "app.pickleclone.interpreter"
apply(from = rootProject.file("gradle/vectors.gradle.kts"))
kotlin.sourceSets.commonTest { kotlin.srcDir(tasks.named("generateVectors")) }
