// 테스트 벡터를 빌드 때 commonTest 소스(상수)로 만든다. Kotlin/Native 테스트에는 시스템 속성으로 파일을 넘기는 길이 없다.
// 쓰는 모듈은 `extra["vectorFiles"] = mapOf("상수 이름" to 파일)` 과 `extra["vectorPackage"]` 를 두고 적용한다.
@Suppress("UNCHECKED_CAST")
val files = extra["vectorFiles"] as Map<String, File>
val target = extra["vectorPackage"] as String

tasks.register("generateVectors") {
    val out = layout.buildDirectory.dir("generated/vectors")
    val sources = files
    val pkg = target
    inputs.files(sources.values)
    inputs.property("names", sources.keys.joinToString())
    inputs.property("package", pkg)
    outputs.dir(out)
    doLast {
        // 클래스 파일의 문자열 상수 상한(64KB)을 넘지 않게 나눠 붙인다.
        fun literal(text: String) = text.chunked(8_000).joinToString(",\n", "listOf(\n", "\n).joinToString(\"\")") { chunk ->
            buildString {
                append('"')
                for (c in chunk) when {
                    c == '"' || c == '\\' || c == '$' -> append('\\').append(c)
                    c.code < 0x20 || c.code > 0x7e -> append("\\u%04x".format(c.code))
                    else -> append(c)
                }
                append('"')
            }
        }
        val constants = sources.entries.joinToString("\n") { (name, file) -> "internal val $name: String = ${literal(file.readText())}" }
        out.get().asFile.also { it.mkdirs() }.resolve("VectorText.kt").writeText("package $pkg\n\n$constants\n")
    }
}

// lint 가 테스트 소스를 보지 않아도 모델에는 소스 폴더가 들어가 만드는 태스크를 앞에 둔다.
tasks.matching { it.name.contains("lint", ignoreCase = true) && "HostTest" in it.name }.configureEach { dependsOn("generateVectors") }
