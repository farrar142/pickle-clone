import java.net.URI

plugins {
    alias(libs.plugins.android.library)
    alias(libs.plugins.kotlin.serialization)
}

android {
    namespace = "kr.co.sandcorp.pickle.vault"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
        consumerProguardFiles("consumer-rules.pro")
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(17)
}

// 업스트림 벡터는 저장소에 두지 않고 vault-node 와 같은 고정 커밋에서 받는다. UPSTREAM_VECTORS 로 받아 둔 파일을 줄 수 있다.
val upstreamCommit = rootProject.file("../deploy/vault-node/upstream-commit").readText().trim()
val upstreamVectors = layout.buildDirectory.file("upstream/$upstreamCommit/vectors.json")
val givenVectors = providers.environmentVariable("UPSTREAM_VECTORS").orNull

val fetchUpstreamVectors = tasks.register("fetchUpstreamVectors") {
    val url = "https://raw.githubusercontent.com/pickle-com/credential-enclave/$upstreamCommit/protocol/vectors.json"
    val target = upstreamVectors
    outputs.file(target)
    onlyIf { givenVectors == null && !target.get().asFile.exists() }
    doLast {
        val file = target.get().asFile
        val partial = file.resolveSibling("${file.name}.part")
        partial.parentFile.mkdirs()
        val connection = URI(url).toURL().openConnection().apply {
            connectTimeout = 20_000
            readTimeout = 20_000
        }
        connection.getInputStream().use { input -> partial.outputStream().use { input.copyTo(it) } }
        check(partial.renameTo(file)) { "벡터 파일을 옮기지 못했다: $file" }
    }
}

val vectorsPath = givenVectors ?: upstreamVectors.get().asFile.absolutePath
val schemaFixtures = rootProject.layout.projectDirectory.dir("../schema/fixtures/vault")

tasks.withType<Test>().configureEach {
    dependsOn(fetchUpstreamVectors)
    systemProperty("vault.vectors", vectorsPath)
    systemProperty("vault.fixtures", schemaFixtures.asFile.absolutePath)
    inputs.file(vectorsPath)
    inputs.dir(schemaFixtures)
}

dependencies {
    api(libs.kotlinx.serialization.json)
    implementation(libs.bouncycastle)
    implementation(libs.play.services.auth.blockstore)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
}
