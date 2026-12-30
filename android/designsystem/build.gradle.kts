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
        namespace = "app.pickleclone.designsystem"
        compileSdk = 36
        minSdk = 26
        androidResources { enable = true }
        withHostTest { isIncludeAndroidResources = true }
    }

    listOf(iosSimulatorArm64(), iosArm64()).forEach { target ->
        // 글자 속성(글자 종류·글 방향)은 시스템의 ICU 에서 읽는다.
        target.compilations.getByName("main").cinterops.create("icu")
    }
    applyDefaultHierarchyTemplate()

    sourceSets {
        matching { it.name.startsWith("ios") }.configureEach { languageSettings.optIn("kotlinx.cinterop.ExperimentalForeignApi") }
        commonMain.dependencies {
            api(libs.compose.ui)
            api(libs.compose.foundation)
            api(libs.compose.material3)
            api(libs.compose.resources)
            api(project(":protocol"))
        }
        iosMain.dependencies {
            // 아이폰의 가장자리 쓸기. ui 1.11.1 이 쓰는 navigationevent 와 같은 판이다.
            implementation(libs.compose.navigationevent)
        }
        iosTest.dependencies {
            implementation(libs.compose.ui.test)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
        getByName("androidHostTest").dependencies {
            implementation(libs.junit)
        }
    }
}

compose.resources {
    publicResClass = true
    packageOfResClass = "app.pickleclone.designsystem.resources"
    generateResClass = always
}

// 토큰 검사 테스트가 다른 모듈의 소스를 읽는다.
tasks.withType<Test>().configureEach {
    val androidDir = rootProject.layout.projectDirectory.asFile
    systemProperty("pickle.androidDir", androidDir.absolutePath)
    inputs.files(fileTree(androidDir) { include("*/src/*Main/**/*.kt", "*/src/main/**/*.kt", "*/src/debug/**/*.kt") ; exclude("designsystem/**", "**/build/**") })
}
