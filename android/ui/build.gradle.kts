plugins {
    alias(libs.plugins.kotlin.multiplatform)
    alias(libs.plugins.android.kotlin.multiplatform.library)
    alias(libs.plugins.android.lint)
    alias(libs.plugins.kotlin.serialization)
}

kotlin {
    jvmToolchain(17)

    android {
        namespace = "app.pickleclone.ui"
        compileSdk = 36
        minSdk = 26
        withHostTest { isIncludeAndroidResources = true }
    }

    iosSimulatorArm64()
    iosArm64()
    applyDefaultHierarchyTemplate()

    sourceSets {
        commonMain.dependencies {
            api(project(":vault"))
            api(libs.kotlinx.datetime)
        }
        // protocol 은 아직 JVM 모듈이라 그것을 쓰는 코드는 androidMain 에 있다.
        androidMain.dependencies {
            api(project(":protocol"))
            implementation(project(":crypto"))
        }
        commonTest.dependencies {
            implementation(kotlin("test"))
        }
    }
}
