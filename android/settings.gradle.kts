pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}

plugins {
    // 모듈은 JDK 17 로 컴파일한다(jvmToolchain). 컴퓨터에 17 이 없으면(Android Studio 의 jbr 은 21) 받아 온다.
    id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0"
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // LiveKit 의 오디오 기기 전환(audioswitch)만 JitPack 에 있다.
        maven("https://jitpack.io") {
            content { includeModule("com.github.davidliu", "audioswitch") }
        }
    }
}

rootProject.name = "pickle"

include(":app", ":designsystem", ":protocol", ":interpreter", ":storage", ":vault", ":crypto", ":ui")
