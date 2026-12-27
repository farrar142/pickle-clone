plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.android.library) apply false
    alias(libs.plugins.kotlin.compose) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.google.services) apply false
}

// pr-check 가 도는 검사: 모든 모듈에서 lint 와 단위 시험을 한 변형씩. 앱은 배포하는 prodRelease 를 lint 한다.
// 고를 태스크가 없는 모듈이 생기면 조용히 건너뛰지 않고 실패한다.
tasks.register("prCheck") {
    dependsOn(
        provider {
            subprojects.flatMap { module ->
                listOf(
                    listOf("lintProdRelease", "lintRelease"),
                    // 시험은 debug 로 돈다(Compose 시험용 manifest 가 debugImplementation).
                    listOf("testProdDebugUnitTest", "testDebugUnitTest"),
                ).map { candidates ->
                    val name = candidates.firstOrNull { it in module.tasks.names }
                        ?: throw GradleException("${module.path}: $candidates 중 있는 태스크가 없다")
                    "${module.path}:$name"
                }
            }
        },
    )
}

// release.yml 이 main 의 Gradle 캐시를 채울 때 쓴다: 시험 결과를 캐시에 남기지 않아 PR 검사가 시험을 건너뛰지 않는다.
val noTestCache = providers.gradleProperty("pickle.noTestCache").isPresent
subprojects {
    tasks.withType<Test>().configureEach {
        outputs.doNotCacheIf("-Ppickle.noTestCache") { noTestCache }
    }
}
