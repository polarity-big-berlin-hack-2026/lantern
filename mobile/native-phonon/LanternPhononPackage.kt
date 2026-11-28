/**
 * ReactPackage registering `LanternPhononModule` (`NativeModules.LanternPhonon`)
 * for Android native APK builds (`MainApplication.kt`).
 */
package com.polarity.lantern.phonon

import com.facebook.react.ReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.uimanager.ViewManager

class LanternPhononPackage : ReactPackage {
    override fun createNativeModules(reactContext: ReactApplicationContext): List<NativeModule> =
        listOf(LanternPhononModule(reactContext))

    override fun createViewManagers(reactContext: ReactApplicationContext): List<ViewManager<*, *>> =
        emptyList()
}
