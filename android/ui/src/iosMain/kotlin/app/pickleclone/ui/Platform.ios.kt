package app.pickleclone.ui

import androidx.compose.ui.Modifier
import platform.Foundation.ISOCountryCodes
import platform.Foundation.NSLocale
import platform.Foundation.NSString
import platform.Foundation.localizedStandardCompare
import platform.Foundation.countryCode
import platform.Foundation.currentLocale
import platform.Foundation.localizedStringForCountryCode
import platform.UIKit.UIDevice
import platform.posix.CLOCK_MONOTONIC_RAW
import platform.posix.clock_gettime_nsec_np

internal actual fun elapsedMillis(): Long = (clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW.toUInt()) / 1_000_000u).toLong()

internal actual fun osName(): String = UIDevice.currentDevice.let { "${it.systemName} ${it.systemVersion}" }

internal actual fun Modifier.excludeSideGestures(edge: Float): Modifier = this

internal actual fun deviceRegion(): String? = NSLocale.currentLocale.countryCode?.takeIf { it.length == 2 }

internal actual fun regionCodes(): List<String> = NSLocale.ISOCountryCodes.filterIsInstance<String>()

internal actual fun regionName(code: String): String = NSLocale(localeIdentifier = uiLanguage).localizedStringForCountryCode(code) ?: code

@Suppress("CAST_NEVER_SUCCEEDS")
internal actual fun nameOrder(): Comparator<String> = Comparator { a, b -> (a as NSString).localizedStandardCompare(b).toInt() }
