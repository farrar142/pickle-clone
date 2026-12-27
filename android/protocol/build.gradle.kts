plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "app.pickleclone.protocol"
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
    api(libs.ktor.client.core)
    implementation(libs.ktor.client.okhttp)
    implementation(libs.ktor.client.websockets)
    implementation(libs.okhttp)
    implementation(libs.kotlinx.datetime)
    implementation(project(":crypto"))

    testImplementation(libs.junit)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.ktor.server.cio)
    testImplementation(libs.ktor.server.websockets)
    testImplementation(kotlin("test-junit"))
}

// 서버와 같이 읽는 공용 시험 데이터.
val fixturesDir = rootProject.layout.projectDirectory.dir("../schema/fixtures")

tasks.withType<Test>().configureEach {
    systemProperty("pickle.fixtures", fixturesDir.asFile.absolutePath)
    inputs.dir(fixturesDir)
}
