package app.pickleclone.ui

import app.pickleclone.storage.FileStore
import platform.UIKit.UIUserInterfaceStyle
import platform.UIKit.UIWindow
import platform.UIKit.overrideUserInterfaceStyle

/** 화면 설정 파일. 로그인 저장과 다른 파일이라 로그아웃해도 남는다. */
internal class FileDisplayStore(private val file: FileStore) : DisplayStore {
    override fun get(key: String): String? = file.get(key)

    override fun put(key: String, value: String) = file.edit(mapOf(key to value))
}

/** 상태 표시줄·키보드 같은 시스템 화면도 고른 밝기를 따르게 한다. */
internal fun UIWindow.apply(theme: ThemeChoice) {
    overrideUserInterfaceStyle = when (theme) {
        ThemeChoice.System -> UIUserInterfaceStyle.UIUserInterfaceStyleUnspecified
        ThemeChoice.Light -> UIUserInterfaceStyle.UIUserInterfaceStyleLight
        ThemeChoice.Dark -> UIUserInterfaceStyle.UIUserInterfaceStyleDark
    }
}
