import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest

plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.vault"
        compileSdk = 36
        minSdk = 26
        withHostTest { isIncludeAndroidResources = true }
        optimization {
            consumerKeepRules.publish = true
            consumerKeepRules.files.add(file("consumer-rules.pro"))
        }
    }

    iosSimulatorArm64()
    iosArm64()
    applyDefaultHierarchyTemplate()

    sourceSets {
        matching { it.name.startsWith("ios") }.configureEach { languageSettings.optIn("kotlinx.cinterop.ExperimentalForeignApi") }
        commonMain.dependencies {
            api(project(":crypto"))
            api(libs.kotlinx.serialization.json)
            api(libs.kotlinx.coroutines.core)
            api(libs.kotlinx.datetime)
        }
        androidMain.dependencies {
            implementation(libs.bouncycastle)
            implementation(libs.play.services.auth.blockstore)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.kotlinx.coroutines.test)
        }
        getByName("androidHostTest").dependencies {
            implementation(libs.junit)
            implementation(libs.robolectric)
        }
    }
}

// 업스트림 벡터는 저장소에 두지 않고 vault-node 와 같은 고정 커밋에서 받는다. UPSTREAM_VECTORS 로 받아 둔 파일을 줄 수 있다.
val upstreamCommit = rootProject.file("../deploy/vault-node/upstream-commit").readText().trim()
val upstreamVectors = layout.buildDirectory.file("upstream/$upstreamCommit/vectors.json")
// upstream-commit 을 바꾸면 그 커밋 파일의 값으로 함께 바꾼다.
val upstreamVectorsSha256 = "4d53a39f80334095794da3e10052e25925852e2547f478bb69b097748d43ac5e"
val givenVectors = providers.environmentVariable("UPSTREAM_VECTORS").orNull

fun fetchUpstream(name: String, path: String, target: Provider<RegularFile>, sha256: String, given: Boolean) = tasks.register(name) {
    val url = "https://raw.githubusercontent.com/pickle-com/credential-enclave/$upstreamCommit/$path"
    inputs.property("url", url)
    inputs.property("sha256", sha256)
    outputs.file(target)
    // 고정 커밋의 파일이라 빌드 캐시에서 받는다. 받을 곳이 5xx 를 내도 캐시가 있으면 검사가 떨어지지 않는다.
    outputs.cacheIf { true }
    onlyIf { !given && !target.get().asFile.exists() }
    doLast {
        val file = target.get().asFile
        val partial = file.resolveSibling("${file.name}.part")
        partial.parentFile.mkdirs()
        var attempt = 1
        while (true) {
            val connection = URI(url).toURL().openConnection() as HttpURLConnection
            connection.connectTimeout = 20_000
            connection.readTimeout = 20_000
            val status = connection.responseCode
            if (status >= 500 && attempt < 4) {
                logger.warn("업스트림 파일 받기 HTTP $status, 다시 시도 $attempt/3")
                Thread.sleep(attempt++ * 2_000L)
                continue
            }
            connection.inputStream.use { input -> partial.outputStream().use { input.copyTo(it) } }
            break
        }
        val actual = MessageDigest.getInstance("SHA-256").digest(partial.readBytes()).joinToString("") { "%02x".format(it) }
        check(actual == sha256) { "업스트림 파일의 sha256 이 다르다: $actual" }
        check(partial.renameTo(file)) { "업스트림 파일을 옮기지 못했다: $file" }
    }
}

val fetchUpstreamVectors = fetchUpstream("fetchUpstreamVectors", "protocol/vectors.json", upstreamVectors, upstreamVectorsSha256, givenVectors != null)

// 봉인 실행 환경 확인의 사례 묶음(스텁 인증서). 벡터와 같은 고정 커밋에서 받는다.
val upstreamCases = layout.buildDirectory.file("upstream/$upstreamCommit/verification-cases.json")
val upstreamCasesSha256 = "26283f39425d8d4aa78ee5ac93d83e490b2a2e9b53dd1e79a8ee8d469e59c86a"
val givenCases = providers.environmentVariable("UPSTREAM_CASES").orNull
val fetchUpstreamCases = fetchUpstream(
    "fetchUpstreamCases",
    "protocol/tests/fixtures/verification-cases.json",
    upstreamCases,
    upstreamCasesSha256,
    givenCases != null,
)

val schemaFixtures = rootProject.layout.projectDirectory.dir("../schema/fixtures/vault")
extra["vectorFiles"] = mapOf(
    "UPSTREAM_JSON" to (givenVectors?.let(::file) ?: upstreamVectors.get().asFile),
    "BIND_JSON" to schemaFixtures.file("bind.json").asFile,
    "TRANSFER_JSON" to schemaFixtures.file("transfer.json").asFile,
    "CASES_JSON" to (givenCases?.let(::file) ?: upstreamCases.get().asFile),
)
extra["vectorPackage"] = "app.pickleclone.vault"
apply(from = rootProject.file("gradle/vectors.gradle.kts"))
tasks.named("generateVectors") { dependsOn(fetchUpstreamVectors, fetchUpstreamCases) }
kotlin.sourceSets.commonTest { kotlin.srcDir(tasks.named("generateVectors")) }
