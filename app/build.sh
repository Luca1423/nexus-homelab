#!/bin/sh
# Builds the signed Android app → dist/homelab.apk  (everything runs in Docker, no SDK on the host)
#   ./build.sh            version from package.json
set -e
cd "$(dirname "$0")"

docker image inspect homelab-app-builder >/dev/null 2>&1 || docker build -t homelab-app-builder -f Dockerfile.build .

VERSION=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' package.json | head -1)
# 1.2.3 → 10203
CODE=$(echo "$VERSION" | awk -F. '{ printf "%d", $1*10000 + $2*100 + $3 }')

mkdir -p dist .cache
docker run --rm -u "$(id -u):$(id -g)" \
  -e HOME=/work/.cache/home -e GRADLE_USER_HOME=/work/.cache/gradle -e npm_config_cache=/work/.cache/npm \
  -v "$PWD":/work -w /work homelab-app-builder sh -ec "
    [ -d node_modules ] || npm ci --no-audit --no-fund
    if [ ! -f keystore/keystore.properties ]; then
      mkdir -p keystore
      PASS=\$(head -c 24 /dev/urandom | base64 | tr -dc A-Za-z0-9)
      keytool -genkeypair -keystore keystore/release.jks -alias homelab -keyalg RSA -keysize 4096 -validity 36500 \
        -storepass \"\$PASS\" -keypass \"\$PASS\" -dname 'CN=Nexus' >/dev/null 2>&1
      printf 'storeFile=release.jks\nalias=homelab\npassword=%s\n' \"\$PASS\" > keystore/keystore.properties
      echo 'Neuer Signierschluessel in keystore/ erzeugt - sichern!'
    fi
    # sync, not copy: a fresh clone also needs the generated capacitor-cordova-android-plugins folder
    npx cap sync android
    cd android && ./gradlew --no-daemon -q assembleRelease -PappVersionName=$VERSION -PappVersionCode=$CODE
  "
cp android/app/build/outputs/apk/release/app-release.apk dist/homelab.apk
echo "Fertig: $(pwd)/dist/homelab.apk ($VERSION)"

# publish in the portal as homelab-<version>.apk; the app looks for that name to offer updates.
# data/shared is the folder "Gemeinsam" everybody sees, data/files belongs to the first account: apps before 1.12.0 only look there
for FILES in ../data/shared ../data/files; do
  [ -d "$FILES" ] || continue
  find "$FILES" -maxdepth 1 -type f \( -name 'homelab.apk' -o -name 'homelab-*.*.*.apk' \) ! -name "homelab-$VERSION.apk" -delete
  cp dist/homelab.apk "$FILES/homelab-$VERSION.apk"
  echo "Im Portal abgelegt: $FILES/homelab-$VERSION.apk"
done
