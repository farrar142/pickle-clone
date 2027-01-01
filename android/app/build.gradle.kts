import java.net.URI

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
}

// google-services.json 은 커밋하지 않는다(CI 가 Secret 에서 풀어 쓴다). 없으면 FCM 없이 빌드한다.
if (file("google-services.json").exists()) {
    apply(plugin = "com.google.gms.google-services")
}

// 릴리스 서명 키는 환경 변수로만 받는다. 하나라도 없으면 디버그 서명으로 둔다.
val keystoreFile = providers.environmentVariable("PICKLE_KEYSTORE_FILE").orNull
val keystorePassword = providers.environmentVariable("PICKLE_KEYSTORE_PASSWORD").orNull
val envKeyAlias = providers.environmentVariable("PICKLE_KEY_ALIAS").orNull
val envKeyPassword = providers.environmentVariable("PICKLE_KEY_PASSWORD").orNull
val hasReleaseKey = listOf(keystoreFile, keystorePassword, envKeyAlias, envKeyPassword).all { !it.isNullOrBlank() }

// 설치 ID 와 서버 주소는 저장소에 중립 값만 둔다. 배포하는 값은 -Ppickle.applicationId·-Ppickle.serverUrl 또는 환경 변수
// PICKLE_APPLICATION_ID·PICKLE_SERVER_URL 로 넣는다(google-services.json 을 쓰면 그 패키지 이름과 같아야 한다).
// 릴리스 워크플로는 PICKLE_REQUIRE_IDENTITY=true 로 돌려, 값이 비면 중립 기본값의 다른 앱을 내지 않고 실패한다.
val requireIdentity = providers.environmentVariable("PICKLE_REQUIRE_IDENTITY").orNull == "true"
fun identity(property: String, variable: String, fallback: String): String =
    (providers.gradleProperty(property).orNull ?: providers.environmentVariable(variable).orNull)?.trim()?.takeIf { it.isNotEmpty() }
        ?: if (requireIdentity) throw GradleException("$variable 가 비어 있다") else fallback
// 설치된 앱의 기준 ID. 업데이트 전에 만든 홈 화면 아이콘·알림이 가리키는 이름을 여기서 만든다(.staging·.self 접미사는 붙지 않는다).
// 코드 패키지(namespace)와 달라야 런처 alias 이름이 화면 클래스와 겹치지 않는다.
val baseApplicationId = identity("pickle.applicationId", "PICKLE_APPLICATION_ID", "app.pickleclone.android")
val serverUrl = identity("pickle.serverUrl", "PICKLE_SERVER_URL", "https://pickle.example.com").trimEnd('/')
val serverUri = URI(serverUrl)
// 런처·화면에 보이는 앱 이름. 포크에서 자기 이름을 -Ppickle.appName 이나 PICKLE_APP_NAME 으로 넣는다(스테이징은 그대로).
val appName = (providers.gradleProperty("pickle.appName").orNull ?: providers.environmentVariable("PICKLE_APP_NAME").orNull)?.trim()?.takeIf { it.isNotEmpty() }
// resValue 는 안드로이드 문자열 규칙(따옴표·역슬래시·첫 글자 @ ?)을 대신 지켜 주지 않는다.
fun stringResource(value: String): String =
    value.replace("\\", "\\\\").replace("'", "\\'").replace("\"", "\\\"").let { if (it.startsWith("@") || it.startsWith("?")) "\\$it" else it }
// 한국어 밖의 휴대폰에 보일 앱 이름. resValue 는 언어별 값을 만들지 못해 빌드 때 파일로 만든다.
fun translatedNameResDir(flavor: String, name: String): File =
    layout.buildDirectory.dir("generated/${flavor}NameRes").get().asFile.also { dir ->
        for (language in listOf("en", "ja")) {
            File(dir, "values-$language").apply { mkdirs() }.resolve("app_name.xml").writeText(
                """<?xml version="1.0" encoding="utf-8"?>
<resources xmlns:tools="http://schemas.android.com/tools" tools:ignore="ExtraTranslation">
    <string name="app_name">$name</string>
</resources>
""",
            )
        }
    }
val stagingNameResDir = translatedNameResDir("staging", "Pickle Clone Staging")
// 포크가 넣은 이름은 모든 언어에 그대로 쓴다.
val prodNameResDir = if (appName == null) translatedNameResDir("prod", "Pickle Clone") else null
// 스테이징 주소는 저장소에 두지 않는다: 환경 변수 PICKLE_STAGING_URL(CI 는 Secret STAGING_SERVER_URL) 또는 -Ppickle.stagingUrl.
val stagingServerUrl = (providers.gradleProperty("pickle.stagingUrl").orNull ?: providers.environmentVariable("PICKLE_STAGING_URL").orNull ?: "http://staging.example.test:55400").trimEnd('/')
val stagingUri = URI(stagingServerUrl)
// 운영 APK 가 스테이징 링크를 알아보게 넣는 주소. 스테이징 주소를 주지 않은 빌드는 가려내지 않는다.
val knownStagingUrl = stagingServerUrl.takeIf { providers.gradleProperty("pickle.stagingUrl").isPresent || !providers.environmentVariable("PICKLE_STAGING_URL").orNull.isNullOrBlank() }.orEmpty()
// 직접 조작 화면(live)의 주소. 없으면 빈 값이고 앱은 그 화면을 열지 않는다.
val liveUrl = (providers.gradleProperty("pickle.liveUrl").orNull ?: providers.environmentVariable("PICKLE_LIVE_URL").orNull ?: "").trimEnd('/')
val vaultNodeTrust = (providers.gradleProperty("pickle.vaultNodeTrust").orNull ?: providers.environmentVariable("PICKLE_VAULT_NODE_TRUST").orNull ?: "").trim()
val stagingLiveUrl = (providers.gradleProperty("pickle.stagingLiveUrl").orNull ?: providers.environmentVariable("PICKLE_STAGING_LIVE_URL").orNull ?: "").trimEnd('/')
val stagingLiveHost = stagingLiveUrl.takeIf { it.startsWith("http://") }?.let { URI(it).host }
val stagingCleartextHosts = listOfNotNull(stagingUri.host, stagingLiveHost).distinct()
// 평문은 스테이징 서버(와 http 인 live) 호스트만 허용한다. 설정 파일은 그 호스트로 빌드 때 만든다.
val stagingResDir = layout.buildDirectory.dir("generated/stagingRes").get().asFile
File(stagingResDir, "xml").apply { mkdirs() }.resolve("network_security_config.xml").writeText(
    """<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <base-config cleartextTrafficPermitted="false" />
    <domain-config cleartextTrafficPermitted="true">
        ${stagingCleartextHosts.joinToString("") { "<domain includeSubdomains=\"false\">$it</domain>" }}
    </domain-config>
</network-security-config>
""",
)

android {
    namespace = "app.pickleclone"
    compileSdk = 36

    defaultConfig {
        applicationId = baseApplicationId
        minSdk = 26
        targetSdk = 36
        versionCode = providers.environmentVariable("PICKLE_VERSION_CODE").orNull?.toIntOrNull() ?: 1
        versionName = "0.1.${versionCode}"
        resValue("string", "app_name", stringResource(appName ?: "피클 클론"))

        buildConfigField("String", "BASE_APPLICATION_ID", "\"$baseApplicationId\"")
        manifestPlaceholders["basePackage"] = baseApplicationId
        buildConfigField("String", "SERVER_BASE_URL", "\"$serverUrl\"")
        buildConfigField("String", "LIVE_URL", "\"$liveUrl\"")
        // 앱이 받는 금고 노드를 확인하는 값. 비면 local 개발 노드다. 서버 응답으로 바뀌지 않는다(명세 03 §4).
        buildConfigField("String", "VAULT_NODE_TRUST", "\"$vaultNodeTrust\"")
        // App Link 필터와 평문 허용(로컬 http 서버)이 이 값을 따른다.
        manifestPlaceholders["serverScheme"] = serverUri.scheme
        manifestPlaceholders["serverHost"] = serverUri.host
        manifestPlaceholders["cleartext"] = (serverUri.scheme == "http").toString()
        // LiveKit 네이티브 라이브러리가 크다. 폰은 모두 ARM 이라 x86 은 넣지 않는다.
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a") }
    }

    flavorDimensions += "env"
    productFlavors {
        create("prod") {
            dimension = "env"
            buildConfigField("String", "OTHER_SERVER_URL", "\"$knownStagingUrl\"")
        }
        // 스테이징: oracle-tokyo 의 http 서버(Tailscale 안)를 본다. 평문은 그 IP 만 network_security_config 로 허용한다.
        create("staging") {
            dimension = "env"
            applicationIdSuffix = ".staging"
            versionNameSuffix = "-staging"
            resValue("string", "app_name", "피클 스테이징")
            buildConfigField("String", "SERVER_BASE_URL", "\"$stagingServerUrl\"")
            buildConfigField("String", "LIVE_URL", "\"$stagingLiveUrl\"")
            buildConfigField("String", "OTHER_SERVER_URL", "\"$serverUrl\"")
            manifestPlaceholders["serverScheme"] = stagingUri.scheme
            manifestPlaceholders["serverHost"] = stagingUri.host
            manifestPlaceholders["cleartext"] = "false"
        }
    }

    signingConfigs {
        // 공개 저장소에 둔 고정 키(비밀 아님). 릴리스 키가 없을 때 판끼리 업데이트가 되게 한다.
        getByName("debug") {
            storeFile = file("pickle-debug.keystore")
            storePassword = "android"
            keyAlias = "androiddebugkey"
            keyPassword = "android"
        }
        if (hasReleaseKey) {
            create("release") {
                storeFile = file(keystoreFile!!)
                storePassword = keystorePassword
                keyAlias = envKeyAlias
                keyPassword = envKeyPassword
            }
        }
    }

    sourceSets {
        // debug 빌드의 번들 미리보기가 읽는 공용 fixtures
        getByName("staging") {
            res.srcDir(stagingResDir)
            res.srcDir(stagingNameResDir)
        }
        getByName("prod") {
            prodNameResDir?.let { res.srcDir(it) }
        }
        getByName("debug") {
            assets.directories.add("../../schema/fixtures")
            // 아이폰 Debug 구성과 같이 쓰는 붙여 넣기 가짜
            kotlin.directories.add("../ui/src/paste/kotlin")
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (hasReleaseKey) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    // APK 는 GitHub 릴리스에서 직접 받는다. 네이티브 라이브러리를 압축해 받는 크기를 줄인다.
    packaging {
        jniLibs.useLegacyPackaging = true
    }

    buildFeatures {
        compose = true
        buildConfig = true
        resValues = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    testOptions {
        unitTests.isIncludeAndroidResources = true
    }

    lint {
        warningsAsErrors = false
        abortOnError = true
    }
}

kotlin {
    jvmToolchain(17)
}

// 디자인 미리보기 스크린샷은 -Ppickle.screenshotDir=<폴더> 를 줄 때만 찍는다.
val screenshotDir = providers.gradleProperty("pickle.screenshotDir").orNull
tasks.withType<Test>().configureEach {
    if (screenshotDir == null) {
        filter.excludeTestsMatching("*DesignPreviewScreenshotTest")
    } else {
        systemProperty("pickle.screenshotDir", rootProject.file(screenshotDir).absolutePath)
        outputs.upToDateWhen { false }
    }
}

dependencies {
    implementation(project(":designsystem"))
    implementation(project(":protocol"))
    implementation(project(":interpreter"))
    implementation(project(":storage"))
    implementation(project(":vault"))
    implementation(project(":ui"))
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.credentials)
    implementation(libs.androidx.credentials.play)
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.androidx.core)
    implementation(libs.androidx.browser)
    implementation(libs.play.billing)
    implementation(libs.play.services.location)
    // 연락처 QR: 찍기(Play 서비스)와 그리기.
    implementation(libs.play.services.code.scanner)
    implementation(libs.zxing.core)
    // FCM. google-services.json 이 없는 빌드에서는 FirebaseApp 이 안 만들어져 이 경로 전체가 꺼진 채로 돈다.
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.messaging)
    implementation(libs.play.review)
    implementation(libs.kotlinx.coroutines.android)
    // 통화의 실시간 소리(명세 07).
    implementation(libs.livekit.android)
    implementation(libs.androidx.core.telecom)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.okhttp.mockwebserver)
    implementation(libs.okhttp)
    // 가짜 금고 노드가 명령을 풀고 답에 서명한다.
    testImplementation(libs.bouncycastle)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.compose.ui.test.junit4)
    debugImplementation(libs.compose.ui.test.manifest)
}

// 서버·앱이 같이 읽는 공용 시험 데이터.
val fixturesDir = rootProject.layout.projectDirectory.dir("../schema/fixtures")

tasks.withType<Test>().configureEach {
    systemProperty("pickle.fixtures", fixturesDir.asFile.absolutePath)
    inputs.dir(fixturesDir)
}
