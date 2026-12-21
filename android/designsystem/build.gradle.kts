plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.compose)
}

android {
    namespace = "kr.co.sandcorp.pickle.designsystem"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
    }

    buildFeatures {
        compose = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(17)
}

// 토큰 검사 시험이 다른 모듈의 소스를 읽는다.
tasks.withType<Test>().configureEach {
    val androidDir = rootProject.layout.projectDirectory.asFile
    systemProperty("pickle.androidDir", androidDir.absolutePath)
    inputs.files(fileTree(androidDir) { include("*/src/main/**/*.kt", "*/src/debug/**/*.kt") ; exclude("designsystem/**", "**/build/**") })
}

dependencies {
    api(platform(libs.compose.bom))
    api(libs.compose.ui)
    api(libs.compose.foundation)
    api(libs.compose.material3)

    testImplementation(libs.junit)
}
