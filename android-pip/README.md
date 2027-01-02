# AgentZ Android PiP shell (prototype)

This is a separate, deliberately inert Android application scaffold for validating the Android picture-in-picture window lifecycle on a physical device.

- Package/application ID: `com.authichain.agentz.pip`
- Minimum Android: API 26 (Android 8.0); intended test device includes Android 11.
- Uses the platform `Activity` and `PictureInPictureParams` APIs only.
- No network requests, browser automation, remote input, credentials, owner keys, heartbeat claims, challenge issuance, or production endpoints.
- The UI always displays `SESSION OWNERSHIP: NOT PROVEN` and `RUNTIME: HOLD`.

## Build

Open this directory in Android Studio with a compatible JDK/Android SDK, or run:

```sh
gradle :app:assembleDebug
```

Install the resulting debug APK on a test device, launch **AgentZ PiP Shell**, and tap **Enter picture-in-picture**. Verify the actual Android window/package in system UI and with `adb shell dumpsys activity` / `dumpsys window` from a trusted host.

## Security boundary

This is not the authenticated owner-signed remote-computer client. It does not consume PR #2877 yet. The verifier's independent cryptographic review, exact-head tests, cross-implementation canonicalization vectors, durable replay state, independent revocation custody, and OS-level package/window attestation remain acceptance gates before any session can be displayed as proven or any remote-control feature can be enabled.

Do not infer Android attestation from this app's package name or its own UI. Package/window evidence must be collected independently from the Android OS and bound to the verifier's challenge and signed claim. This scaffold is only a free, local PiP lifecycle test path; it does not bypass runtime HOLD.
