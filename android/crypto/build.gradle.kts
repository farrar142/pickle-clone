plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.kotlin.serialization)
}

// build-libcrypto.sh 의 출력. CI 가 이 경로를 캐시한다(.github/actions/ios-cache).
val openssl = layout.buildDirectory.dir("openssl").get().asFile
val buildLibcrypto = tasks.register<Exec>("buildLibcrypto") {
    commandLine("bash", file("build-libcrypto.sh").absolutePath, openssl.absolutePath)
}

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.crypto"
        compileSdk = 36
        minSdk = 26
        withHostTest {}
    }

    listOf(iosSimulatorArm64() to "iossimulator-arm64", iosArm64() to "ios-arm64").forEach { (target, dir) ->
        val cinterop = target.compilations.getByName("main").cinterops.create("libcrypto") {
            includeDirs("$openssl/$dir/include")
            extraOpts("-staticLibrary", "libcrypto.a", "-libraryPath", "$openssl/$dir/lib")
        }
        tasks.named(cinterop.interopProcessingTaskName) { dependsOn(buildLibcrypto) }
    }
    applyDefaultHierarchyTemplate()

    sourceSets {
        matching { it.name.startsWith("ios") }.configureEach { languageSettings.optIn("kotlinx.cinterop.ExperimentalForeignApi") }
        androidMain.dependencies {
            implementation(libs.bouncycastle)
            // 서명 확인만 쓴다. 키 저장 형식용 의존(gson 등)을 끌어오면 앱의 의존 판이 바뀐다.
            implementation(libs.tink.get().toString()) { isTransitive = false }
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
            implementation(libs.kotlinx.serialization.json)
        }
    }
}

val fixtures = rootProject.layout.projectDirectory.dir("../schema/fixtures")
extra["vectorFiles"] = mapOf("PC_JSON" to fixtures.file("pc/vectors.json").asFile, "VERIFY_JSON" to fixtures.file("vault/verify.json").asFile)
extra["vectorPackage"] = "app.pickleclone.crypto"
apply(from = rootProject.file("gradle/vectors.gradle.kts"))
kotlin.sourceSets.commonTest { kotlin.srcDir(tasks.named("generateVectors")) }
