plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.android.lint) apply false
    alias(libs.plugins.android.kotlin.multiplatform.library) apply false
    alias(libs.plugins.kotlin.multiplatform) apply false
    alias(libs.plugins.compose.multiplatform) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.google.services) apply false
}

// 모든 모듈에서 후보 중 있는 태스크 하나씩. 고를 태스크가 없는 모듈이 생기면 조용히 건너뛰지 않고 실패한다.
fun eachModule(vararg candidateSets: List<String>) = provider {
    subprojects.flatMap { module ->
        candidateSets.map { candidates ->
            val name = candidates.firstOrNull { it in module.tasks.names }
                ?: throw GradleException("${module.path}: $candidates 중 있는 태스크가 없다")
            "${module.path}:$name"
        }
    }
}

// lint 는 내보내는 코드만 본다. debug 변형의 lint 는 그대로 두면 단위 시험·androidTest 소스까지 분석한다.
subprojects {
    listOf("com.android.application", "com.android.library").forEach { id ->
        pluginManager.withPlugin(id) {
            extensions.configure<com.android.build.api.dsl.CommonExtension>("android") {
                lint.ignoreTestSources = true
            }
        }
    }
    // KMP 라이브러리 모듈의 lint.
    pluginManager.withPlugin("com.android.lint") {
        extensions.configure<com.android.build.api.dsl.Lint>("lint") { ignoreTestSources = true }
    }
}

// pr-check 가 도는 검사: lint 와 단위 시험. 둘 다 debug 로 돌아 Kotlin 을 한 번만 컴파일한다(Compose 시험용 manifest 가 debugImplementation).
tasks.register("prCheck") {
    dependsOn(eachModule(listOf("lintProdDebug", "lintDebug", "lintAndroidMain"), listOf("testProdDebugUnitTest", "testDebugUnitTest", "testAndroidHostTest")))
}

// release.yml 이 APK 를 낼 때 도는 검사: 내보내는 release 의 lint.
tasks.register("releaseLint") {
    dependsOn(eachModule(listOf("lintProdRelease", "lintRelease", "lintAndroidMain")))
}

// app-cache.yml 이 main 의 Gradle 캐시를 채울 때 쓴다: 시험 결과를 캐시에 남기지 않아 PR 검사가 시험을 건너뛰지 않는다.
val noTestCache = providers.gradleProperty("pickle.noTestCache").isPresent
subprojects {
    tasks.withType<Test>().configureEach {
        outputs.doNotCacheIf("-Ppickle.noTestCache") { noTestCache }
    }
}
