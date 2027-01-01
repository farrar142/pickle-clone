package app.pickleclone.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf

/** 시험이 바꿔 끼운다. null 이면 휴대폰의 「동작 줄이기」를 따른다. */
val LocalReduceMotion = staticCompositionLocalOf<Boolean?> { null }

@Composable
internal fun reducesMotion(): Boolean = LocalReduceMotion.current ?: systemReducesMotion()

@Composable
internal expect fun systemReducesMotion(): Boolean
