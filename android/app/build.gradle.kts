plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.subtwin"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.subtwin"
        // Runs on 8.0+; reading Netflix and Crunchyroll needs Android 11+ (screenshot API).
        minSdk = 26
        targetSdk = 35
        versionCode = 3
        versionName = "0.3.0"
        // Phones in use are 64-bit ARM; keeps the bundled OCR model small.
        ndk { abiFilters += listOf("arm64-v8a") }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Sideload build for personal testing: signed with the debug key.
            signingConfig = signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions {
        jvmTarget = "17"
    }
}

dependencies {
    // On-device text recognition (bundled model, works offline). The Chinese
    // model also covers Latin script.
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
    // On-device language detection for subtitle lines.
    implementation("com.google.mlkit:language-id:17.0.6")
}
