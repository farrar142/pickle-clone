package app.pickleclone.ui

import platform.UIKit.UIDevice

internal actual val platformDeviceName: String? get() = UIDevice.currentDevice.model
