plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.compose.multiplatform)
    alias(libs.plugins.kotlin.compose)
}

// 붙여 넣기 가짜(명세 13)는 Xcode 의 Debug 구성에서만 프레임워크에 넣는다.
val pasteFake = providers.environmentVariable("CONFIGURATION").orNull == "Debug"

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.ui"
        compileSdk = 36
        minSdk = 26
        androidResources { enable = true }
        withHostTest { isIncludeAndroidResources = true }
    }

    // iosApp 이 쓰는 프레임워크.
    listOf(iosSimulatorArm64(), iosArm64()).forEach { target ->
        target.binaries.framework {
            baseName = "PickleShared"
            isStatic = true
            export(project(":interpreter"))
        }
    }
    applyDefaultHierarchyTemplate()

    sourceSets {
        commonMain.dependencies {
            api(project(":vault"))
            api(libs.kotlinx.datetime)
            implementation(libs.compose.lifecycle)
            api(project(":designsystem"))
            api(project(":protocol"))
            implementation(project(":crypto"))
            implementation(project(":interpreter"))
        }
        iosMain {
            if (pasteFake) {
                kotlin.srcDir("src/paste/kotlin")
                kotlin.srcDir("src/iosDebug/kotlin")
            } else {
                kotlin.srcDir("src/iosRelease/kotlin")
            }
        }
        iosTest.dependencies {
            implementation(kotlin("test"))
        }
        iosMain.dependencies {
            api(project(":interpreter"))
            implementation(project(":storage"))
        }
        androidMain.dependencies {
            implementation(libs.androidx.activity.compose)
            implementation(libs.zxing.core)
            implementation(libs.play.services.auth.api.phone)
            implementation(libs.play.services.location)
            implementation(libs.androidx.browser)
            implementation(libs.androidx.camera.camera2)
            implementation(libs.androidx.camera.lifecycle)
            implementation(libs.androidx.camera.view)
            implementation(libs.androidx.media3.transformer)
            implementation(libs.androidx.media3.effect)
            implementation(libs.okhttp)
        }
    }
}

compose.resources {
    publicResClass = true
    packageOfResClass = "app.pickleclone.ui.resources"
    generateResClass = always
}

// 테스트 소스가 없으면 Compose 까지 묶는 iOS 테스트 바이너리를 링크하지 않는다.
val iosTestSources = fileTree("src") { include("commonTest/**/*.kt", "nativeTest/**/*.kt", "appleTest/**/*.kt", "ios*Test/**/*.kt") }

tasks.matching { Regex("linkDebugTestIos.*|ios.*Test").matches(it.name) }.configureEach {
    val sources = iosTestSources
    onlyIf("ui 에 테스트 소스가 있다") { !sources.isEmpty }
}
