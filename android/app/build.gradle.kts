plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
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

android {
    namespace = "kr.co.sandcorp.pickle"
    compileSdk = 36

    defaultConfig {
        applicationId = "kr.co.sandcorp.pickle"
        minSdk = 26
        targetSdk = 36
        versionCode = providers.environmentVariable("PICKLE_VERSION_CODE").orNull?.toIntOrNull() ?: 1
        versionName = "0.1.${versionCode}"
    }

    signingConfigs {
        if (hasReleaseKey) {
            create("release") {
                storeFile = file(keystoreFile!!)
                storePassword = keystorePassword
                keyAlias = envKeyAlias
                keyPassword = envKeyPassword
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = if (hasReleaseKey) signingConfigs.getByName("release") else signingConfigs.getByName("debug")
        }
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        warningsAsErrors = false
        abortOnError = true
    }
}

kotlin {
    jvmToolchain(17)
}

dependencies {
    implementation(project(":protocol"))
    implementation(project(":interpreter"))
    implementation(project(":storage"))
    implementation(platform(libs.compose.bom))
    implementation(libs.androidx.activity.compose)
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)

    testImplementation(libs.junit)
}
