package app.pickleclone.ui.proactive

import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.testTag
import app.pickleclone.designsystem.InitialAvatar
import app.pickleclone.designsystem.PickleTheme
import app.pickleclone.protocol.ConnectCatalogService

/**
 * 서비스의 아이콘(명세 25 §4). [service] 의 그림은 이 부품이 보일 때 받는다.
 * 짝인 줄이 없거나 그림이 없거나, 받는 중이거나 못 받았으면 [name] 의 글자 원이다. 크기는 [modifier] 로 줄인다.
 */
@Composable
fun CatalogIcon(hub: ConnectHub, service: ConnectCatalogService?, name: String, modifier: Modifier = Modifier) {
    val id = service?.id
    val hash = service?.icon
    // 같은 칸이 다른 서비스로 바뀌면 앞 서비스의 그림을 버린다.
    key(hub, id, hash) {
        val image by produceState(if (id != null && hash != null) hub.cachedIcon(id, hash) else null) {
            if (id != null && hash != null) value = hub.icon(id, hash)
        }
        val bitmap = image
        if (bitmap != null) {
            Image(bitmap, null, modifier.size(PickleTheme.sizes.avatar).clearAndSetSemantics { testTag = "catalog-image:$id" })
        } else {
            InitialAvatar(name, modifier.clearAndSetSemantics { testTag = "catalog-letter:$name" }, photo = false)
        }
    }
}
