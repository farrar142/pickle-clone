package app.pickleclone

import android.content.Context
import android.os.Build
import java.io.File

private const val STORE_PACKAGE = "com.android.vending"
private val SU_PATHS = listOf("/system/bin/su", "/system/xbin/su", "/sbin/su", "/system/app/Superuser.apk")

/** 로그인 때 싣는 기기·설치 확인 값(명세 21 §16.27). 업체 확인을 붙이기 전에는 기기에서 본 결과다. */
internal fun installVerdict(context: Context): String = verdictOf(
    tampered = Build.TAGS?.contains("test-keys") == true || SU_PATHS.any { File(it).exists() },
    installer = runCatching {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            context.packageManager.getInstallSourceInfo(context.packageName).installingPackageName
        } else {
            @Suppress("DEPRECATION")
            context.packageManager.getInstallerPackageName(context.packageName)
        }
    }.getOrNull(),
)

internal fun verdictOf(tampered: Boolean, installer: String?): String = when {
    tampered -> "stub:untrusted"
    installer != STORE_PACKAGE -> "stub:not_store"
    else -> "stub:ok"
}
