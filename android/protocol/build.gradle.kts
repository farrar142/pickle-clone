plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.protocol"
        compileSdk = 36
        minSdk = 26
        withHostTest {}
    }

    iosSimulatorArm64()
    iosArm64()
    applyDefaultHierarchyTemplate()

    compilerOptions {
        freeCompilerArgs.add("-Xexpect-actual-classes")
    }

    sourceSets {
        matching { it.name.startsWith("ios") }.configureEach { languageSettings.optIn("kotlinx.cinterop.ExperimentalForeignApi") }
        commonMain.dependencies {
            api(libs.kotlinx.serialization.json)
            api(libs.kotlinx.coroutines.core)
            api(libs.ktor.client.core)
            implementation(libs.kotlinx.datetime)
            implementation(project(":crypto"))
        }
        androidMain.dependencies {
            implementation(libs.ktor.client.okhttp)
            implementation(libs.ktor.client.websockets)
            implementation(libs.okhttp)
        }
        iosMain.dependencies {
            implementation(libs.ktor.client.darwin)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.kotlinx.coroutines.test)
            implementation(libs.ktor.server.cio)
            implementation(libs.ktor.server.websockets)
        }
        getByName("androidHostTest").dependencies {
            implementation(libs.junit)
            implementation(libs.okhttp.mockwebserver)
            implementation(libs.kotlinx.coroutines.test)
        }
    }
}

// 서버와 같이 읽는 공용 시험 데이터.
val fixturesDir = rootProject.layout.projectDirectory.dir("../schema/fixtures")

tasks.withType<Test>().configureEach {
    systemProperty("pickle.fixtures", fixturesDir.asFile.absolutePath)
    inputs.dir(fixturesDir)
}
