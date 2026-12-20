# Android reliability

Local source at 3c364a87, Linux arm64, JDK 17.0.21, Gradle 8.14. The local Gradle configuration referenced a missing JDK. Overriding it selected the installed JDK. The requested tasks then stopped during dependency resolution with “SDK location not found”. No local SDK 36, emulator or physical device was available. No remote machine was used.

From `android/` the attempted command was

```sh
./gradlew -Dorg.gradle.java.home=/usr/lib/jvm/java-17-openjdk-arm64 \
  -Dorg.gradle.jvmargs=-Xmx768m --max-workers=1 --no-daemon \
  :app:compileDebugKotlin testDebugUnitTest lintDebug :app:compileDebugAndroidTestKotlin
```

The [standalone script](jvm.sh) compiled the production LocationFilter, Enums and TrainingLoad sources, the GPS smoothing enum declaration extracted from the settings source and the two corresponding JVM test classes. JUnit 4.13.2 ran LocationFilterTest and TrainingLoadExtendedTest, 22 passed per run in five repeated invocations. These cover calculation and GPS state, without Room, Android Keystore or Android networking.

## Retired-call test

Static trace in `android/app/src` under `com/runflow2/app/data` follows.

- `test/.../workspace/WorkspaceIsolationTest.kt:127` starts two local MockWebServers. A receives a request but never responds. The test waits up to five seconds for A's authorization header before retirement, changes the configured origin, saves B, calls clear on retired A, awaits the failed A call, rejects another A call and restores B from disk. B's header and exactly one request at A are essential assertions.
- `main/.../net/NetworkClient.kt:98–120,208–225` retires the client, advances its generation, cancels dispatchers and validates origin, settings, generation and workspace user before bearer capture. A cancellation is asynchronous. Seeing the first request proves it reached A, and does not by itself prove that the pending call has returned. A second request after reconfiguration can fail at the origin check before reaching the retired-client check.
- `main/.../net/AuthStore.kt:349–400,434–446,471` serializes restoration and retirement with the refresh mutex. Retired stores cannot clear the new session. Transient decryption failure preserves ciphertext and returns initialized but signed out. A permanent failure clears the store. A failed restoration, a delayed first request and a cancellation exception are distinct failure modes.

The earlier red and green runs at the same SHA do not identify which stage failed. No isolated or suite Robolectric repetitions ran locally. The class uses Robolectric SDK 30 and Android application storage. No timing changes, retries or relaxed assertions were introduced. On an SDK-equipped runner, retain the first failure XML and separate receipt at A, cancellation completion, B restoration and B receipt with bounded waits and diagnostics that omit headers and tokens. Repeat both the isolated test and the surrounding suite, including a same-origin account change, before claiming the flake is fixed.

## Web contract comparison

`AiCoachRepository.kt:629` builds SendChatRequest without a web request UUID. The server continues accepting that form and emits the same session, token, widget and terminal events. Diary writes wait for successful stream completion. Native retry after a lost acknowledgment still lacks durable client intent identity. `SyncManager.kt:1152–1201` tracks revisioned workout responses and conflict state. The Studio guard applies to the whole-form PATCH. The revisioned contract and queue are unchanged. The history fields are additive. No Room schema changes were made.

Room migration and outbox recovery, Health Connect consent, background recording, on-device offline recovery and UI persistence remain unverified. No AGY or device session ran. The only Android source metadata adjustment is the development version code for the branch commit count.
