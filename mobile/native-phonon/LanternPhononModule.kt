/**
 * Android React Native NativeModule bridging Gradium Phonon (`ai.gradium.phonon.PhononTTS`)
 * into Lantern's `GradiumPhononTtsAdapter` (`NativeModules.LanternPhonon`).
 *
 * Setup when building the native Android APK (`npx expo prebuild --platform android`):
 * 1. Add Gradium Phonon (`gradium-ai/xn-ptts`) Android library + JNI libs to `android/app/`.
 * 2. In `android/app/build.gradle`:
 *      android { packaging { jniLibs { useLegacyPackaging = true } } }
 * 3. Place the downloaded Phonon 31M model bundle in `context.filesDir/phonon-model`.
 * 4. Register this module in your ReactPackage inside `MainApplication.kt`.
 */
package com.polarity.lantern.phonon

import ai.gradium.phonon.PhononTTS
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.system.Os
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class LanternPhononModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "LanternPhonon"

    private val executor = Executors.newSingleThreadExecutor()
    private val cancelled = AtomicBoolean(false)

    @Volatile
    private var tts: PhononTTS? = null

    @Volatile
    private var activeTrack: AudioTrack? = null

    private fun ensureLoaded(lang: String): PhononTTS {
        tts?.let { return it }
        try {
            Os.setenv("RAYON_NUM_THREADS", "2", true)
        } catch (_: Exception) {
        }
        val modelDir = File(reactContext.filesDir, "phonon-model")
        val loaded = PhononTTS(modelDir.path, lang)
        loaded.voices.firstOrNull()?.let { loaded.setVoice(it) }
        tts = loaded
        return loaded
    }

    @ReactMethod
    fun isModelLoaded(promise: Promise) {
        val modelDir = File(reactContext.filesDir, "phonon-model")
        promise.resolve(modelDir.exists() && modelDir.isDirectory)
    }

    @ReactMethod
    fun speak(text: String, lang: String?, promise: Promise) {
        stopInternal()
        cancelled.set(false)

        executor.execute {
            try {
                val engine = ensureLoaded(lang ?: "en")
                val sampleRate = engine.sampleRate // 24000 Hz mono float PCM
                val minBuf = AudioTrack.getMinBufferSize(
                    sampleRate,
                    AudioFormat.CHANNEL_OUT_MONO,
                    AudioFormat.ENCODING_PCM_FLOAT
                )
                val track = AudioTrack.Builder()
                    .setAudioAttributes(
                        AudioAttributes.Builder()
                            .setUsage(AudioAttributes.USAGE_ASSISTANCE_ACCESSIBILITY)
                            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                            .build()
                    )
                    .setAudioFormat(
                        AudioFormat.Builder()
                            .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
                            .setSampleRate(sampleRate)
                            .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                            .build()
                    )
                    .setBufferSizeInBytes(maxOf(minBuf, sampleRate / 4 * 4))
                    .setTransferMode(AudioTrack.MODE_STREAM)
                    .build()

                activeTrack = track
                track.play()

                engine.speak(text) { pcmChunk ->
                    if (cancelled.get()) {
                        false
                    } else {
                        track.write(pcmChunk, 0, pcmChunk.size, AudioTrack.WRITE_BLOCKING)
                        true
                    }
                }

                try {
                    track.stop()
                    track.release()
                } catch (_: Exception) {
                }
                if (activeTrack === track) {
                    activeTrack = null
                }
                promise.resolve(null)
            } catch (e: Exception) {
                promise.reject("PHONON_TTS_ERROR", e.message, e)
            }
        }
    }

    @ReactMethod
    fun stop() {
        stopInternal()
    }

    private fun stopInternal() {
        cancelled.set(true)
        try {
            tts?.stop()
        } catch (_: Exception) {
        }
        try {
            activeTrack?.pause()
            activeTrack?.flush()
            activeTrack?.stop()
            activeTrack?.release()
        } catch (_: Exception) {
        }
        activeTrack = null
    }

    override fun invalidate() {
        stopInternal()
        try {
            tts?.close()
        } catch (_: Exception) {
        }
        tts = null
        executor.shutdownNow()
        super.invalidate()
    }
}
