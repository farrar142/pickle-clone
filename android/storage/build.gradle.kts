plugins {
    alias(libs.plugins.android.library)
}

android {
    namespace = "kr.co.sandcorp.pickle.storage"
    compileSdk = 36

    defaultConfig {
        minSdk = 26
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

dependencies {
    implementation(project(":protocol"))

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
}
