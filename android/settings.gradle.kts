pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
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
