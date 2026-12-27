package app.pickleclone.ui

import androidx.compose.runtime.Composable
import app.pickleclone.protocol.ArchiveEngine

/** 보관함·md 시트의 실제 동작: 열기·저장·공유·링크. */
@Composable
expect fun rememberArchiveActions(archive: ArchiveEngine): ArchiveActions
