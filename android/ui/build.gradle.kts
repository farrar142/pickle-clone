plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.compose.multiplatform)
    alias(libs.plugins.kotlin.compose)
}

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.ui"
        compileSdk = 36
        minSdk = 26
        androidResources { enable = true }
        withHostTest { isIncludeAndroidResources = true }
    }

    iosSimulatorArm64()
    iosArm64()
    applyDefaultHierarchyTemplate()

    sourceSets {
        commonMain.dependencies {
            api(project(":vault"))
            api(libs.kotlinx.datetime)
            implementation(libs.compose.lifecycle)
            api(project(":designsystem"))
            api(project(":protocol"))
            implementation(project(":crypto"))
            implementation(project(":interpreter"))
        }
        androidMain.dependencies {
            implementation(libs.androidx.activity.compose)
            implementation(libs.zxing.core)
            implementation(libs.androidx.browser)
            implementation(libs.okhttp)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
    }
}

compose.resources {
    publicResClass = true
    packageOfResClass = "app.pickleclone.ui.resources"
    generateResClass = always
}
