package kr.co.sandcorp.pickle.debug

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import kr.co.sandcorp.pickle.designsystem.PickleTheme
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kr.co.sandcorp.pickle.interpreter.Bundle as UiBundle
import kr.co.sandcorp.pickle.interpreter.BundleAction
import kr.co.sandcorp.pickle.interpreter.BundleView
import kr.co.sandcorp.pickle.interpreter.parseBundle
import kr.co.sandcorp.pickle.interpreter.toValue

/** debug 빌드 전용 진입점. assets 의 fixtures 작업 카드를 상태별로 늘어놓는다. */
class BundlePreviewActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { PickleTheme { Preview() } }
    }
}

private class Sample(val title: String, val bundle: UiBundle, val state: kr.co.sandcorp.pickle.interpreter.Value, val now: String)

@Composable
private fun Preview() {
    val context = LocalContext.current
    val samples = remember {
        val read = { path: String -> context.assets.open(path).bufferedReader().use { it.readText() } }
        val bundle = parseBundle(read("bundles/task-card.bundle.json"))!!
        Json.parseToJsonElement(read("bundles/task-card.cases.json")).jsonObject.getValue("cases").jsonArray.map {
            val c = it.jsonObject
            Sample(c.getValue("name").jsonPrimitive.content, bundle, c.getValue("state").toValue(), c.getValue("now").jsonPrimitive.content)
        }
    }
    var last by remember { mutableStateOf("") }
    LazyColumn(
        Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).padding(PickleTheme.spacing.screenHorizontal),
        verticalArrangement = Arrangement.spacedBy(PickleTheme.spacing.md),
    ) {
        item { Text("작업 카드 · fixtures", style = MaterialTheme.typography.titleLarge) }
        items(samples) { s ->
            Text(s.title, style = MaterialTheme.typography.labelMedium)
            BundleView(s.bundle, s.state, s.now, onAction = { a: BundleAction -> last = a.toString() })
        }
        item { Text(last) }
    }
}
