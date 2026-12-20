#!/usr/bin/env bash
# Run from the repository root with JDK 17 and a cached Gradle 8.14 distribution.
set -euo pipefail
libs=("${GRADLE_USER_HOME:-$HOME/.gradle}"/wrapper/dists/gradle-8.14-bin/*/gradle-8.14/lib)
lib=${libs[0]}
test -f "$lib/kotlin-compiler-embeddable-2.0.21.jar"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
main=android/app/src/main/java/com/runflow2/app
tests=android/app/src/test/java/com/runflow2/app/core
grep -E '^(package |enum class GpsSmoothingMode )' "$main/data/repo/SettingsRepository.kt" >"$temp/Mode.kt"
classpath="$lib/kotlin-stdlib-2.0.21.jar:$lib/junit-4.13.2.jar:$lib/hamcrest-core-1.3.jar"
java -Xmx512m -cp "$lib/*" org.jetbrains.kotlin.cli.jvm.K2JVMCompiler \
    -no-stdlib -no-reflect -classpath "$classpath" -d "$temp/tests.jar" \
    "$temp/Mode.kt" "$main/core/gps/LocationFilter.kt" "$main/core/math/TrainingLoad.kt" \
    "$main/domain/model/Enums.kt" "$tests/gps/LocationFilterTest.kt" "$tests/math/TrainingLoadExtendedTest.kt"
for run in 1 2 3 4 5; do
    echo "Standalone run $run"
    java -cp "$temp/tests.jar:$classpath" org.junit.runner.JUnitCore \
        com.runflow2.app.core.gps.LocationFilterTest com.runflow2.app.core.math.TrainingLoadExtendedTest
done
