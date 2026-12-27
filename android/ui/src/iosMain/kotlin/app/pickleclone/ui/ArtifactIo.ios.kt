package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import app.pickleclone.protocol.ArchiveEngine

/** 저장·공유는 #992 에서 채운다. */
@Composable
actual fun rememberArchiveActions(archive: ArchiveEngine): ArchiveActions {
    val openLink = rememberOpenLink()
    return remember(archive, openLink) {
        ArchiveActions(
            onRefresh = archive::refresh,
            onLoadMore = archive::loadMore,
            onOpen = archive::open,
            onCloseViewer = archive::closeViewer,
            onOpenLink = openLink,
        )
    }
}
