plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "app.subtwin.probe"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.subtwin.probe"
        minSdk = 26
        targetSdk = 35
        versionCode = 2
        versionName = "0.2.0-probe"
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
    // On-device text recognition (bundled model, works offline). Chinese model
    // also covers Latin script.
    implementation("com.google.mlkit:text-recognition-chinese:16.0.1")
}
