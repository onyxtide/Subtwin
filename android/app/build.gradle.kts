import java.util.Properties

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

val ksPropsFile = rootProject.file("keystore.properties")
val ksProps = Properties().apply {
    if (ksPropsFile.isFile) ksPropsFile.inputStream().use { load(it) }
}
val ksPath = System.getenv("SUBTWIN_KEYSTORE") ?: ksProps.getProperty("storeFile")
val ksFile = ksPath?.takeIf { it.isNotBlank() }?.let { rootProject.file(it) }?.takeIf { it.isFile }

android {
    namespace = "app.subtwin"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.subtwin"
        // Runs on 8.0+; reading Netflix and Crunchyroll needs Android 11+ (screenshot API).
        minSdk = 26
        targetSdk = 36
        versionCode = 17
        versionName = "0.11.0"
        // Phones in use are 64-bit ARM; keeps the bundled OCR model small.
        // (-PtestAbi=x86_64 adds the emulator's for a test build.)
        ndk { abiFilters += listOfNotNull("arm64-v8a", findProperty("testAbi") as String?) }
    }

    androidResources {
        // The UI languages (the extension's 44); drop the other locales libraries bring.
        localeFilters += listOf(
            "en", "el", "es", "fr", "de", "it", "pt", "ru", "tr", "ja", "ko", "zh-rCN",
            "bg", "bn", "ca", "cs", "da", "et", "fi", "tl", "hi", "hr", "hu", "in", "lt", "lv", "mr", "ms", "nl", "nb",
            "pl", "pt-rPT", "ro", "sk", "sl", "sr", "sv", "sw", "ta", "te", "th", "uk", "vi", "zh-rTW",
        )
    }

    buildFeatures {
        buildConfig = true
    }

    signingConfigs {
        if (ksFile != null) {
            create("release") {
                storeFile = ksFile
                storePassword = System.getenv("SUBTWIN_STORE_PASS") ?: ksProps.getProperty("storePassword") ?: ""
                keyAlias = System.getenv("SUBTWIN_KEY_ALIAS") ?: ksProps.getProperty("keyAlias") ?: ""
                keyPassword = System.getenv("SUBTWIN_KEY_PASS") ?: ksProps.getProperty("keyPassword") ?: ""
            }
        }
    }

    flavorDimensions += "store"
    productFlavors {
        create("play") {
            dimension = "store"
            buildConfigField("boolean", "SHOW_SUPPORT_LINKS", "false")
        }
        create("sideload") {
            dimension = "store"
            buildConfigField("boolean", "SHOW_SUPPORT_LINKS", "true")
            if (ksFile == null) {
                signingConfig = signingConfigs.getByName("debug")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            ndk { debugSymbolLevel = "SYMBOL_TABLE" }
            if (ksFile != null) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
    testOptions { unitTests.isIncludeAndroidResources = true }
}

dependencies {
    // On-device text recognition (bundled model, works offline). The Chinese
    // model also covers Latin script.
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
    // On-device language detection for subtitle lines.
    implementation("com.google.mlkit:language-id:17.0.6")
    // Japanese, Korean and Devanagari OCR through Google Play services: the models
    // download on first use, so they do not grow the APK.
    implementation("com.google.android.gms:play-services-mlkit-text-recognition-japanese:16.0.2")
    implementation("com.google.android.gms:play-services-mlkit-text-recognition-korean:16.0.2")
    implementation("com.google.android.gms:play-services-mlkit-text-recognition-devanagari:16.0.2")
    // On-device translation: free, offline after a one-time model download per
    // language, and never rate limited. Used as a provider and as the fallback
    // when Google's free endpoint says "too many requests".
    implementation("com.google.mlkit:translate:17.0.3")

    // JVM unit tests (offline readings checked against the extension's translit.js).
    testImplementation("junit:junit:4.13.2")
    // Opens the app's own screens on the PC, without a phone (ScreensTest).
    testImplementation("org.robolectric:robolectric:4.18.1")
}
