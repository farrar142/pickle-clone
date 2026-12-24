plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "kr.co.sandcorp.pickle.protocol"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    api(libs.kotlinx.serialization.json)
    api(libs.kotlinx.coroutines.core)
    api(libs.okhttp)

    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.okhttp.tls)
    testImplementation(libs.kotlinx.coroutines.test)
}

// 서버와 같이 읽는 공용 시험 데이터.
val fixturesDir = rootProject.layout.projectDirectory.dir("../schema/fixtures")

tasks.withType<Test>().configureEach {
    systemProperty("pickle.fixtures", fixturesDir.asFile.absolutePath)
    inputs.dir(fixturesDir)
}
