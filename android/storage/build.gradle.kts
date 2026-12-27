plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
}

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.storage"
        compileSdk = 36
        minSdk = 26
        withHostTest { isIncludeAndroidResources = true }
    }

    iosSimulatorArm64()
    iosArm64()
    applyDefaultHierarchyTemplate()

    sourceSets {
        matching { it.name.startsWith("ios") }.configureEach { languageSettings.optIn("kotlinx.cinterop.ExperimentalForeignApi") }
        androidMain.dependencies {
            implementation(project(":protocol"))
        }
        iosMain.dependencies {
            implementation(project(":crypto"))
            implementation(libs.kotlinx.serialization.json)
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
        getByName("androidHostTest").dependencies {
            implementation(libs.junit)
            implementation(libs.robolectric)
        }
    }
}
