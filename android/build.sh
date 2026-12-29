#!/usr/bin/env bash
# 把 H5 观战页打进 Android WebView APK（不依赖 Gradle：aapt2 + javac + d8 + zipalign + apksigner）
#
# 用法：  bash android/build.sh        （或仓库根目录 npm run apk）
# 产物：  android/build/arena-rnn-debug.apk（debug 签名，*.apk 与 build/ 不入库）
# 版本：  versionName = 1.0.<构建时间YYMMDDHHMM>-<models 指纹 sha1 前 6 位>
#         versionCode = 当前分钟数（单调递增）
#         版本号写在临时 manifest 里（aapt2 link 的 --version-code 会被 manifest 覆盖）
# 依赖：  ANDROID_HOME（默认 /workspace/android-sdk）下的
#           build-tools/36.1.0（aapt2 / d8 / zipalign / apksigner）、platforms/android-36/android.jar、debug.keystore
#           JDK（JAVAC 可覆盖，默认 /usr/lib/jvm/java-17-openjdk-arm64/bin/javac，不存在则用 PATH 里的 javac）
#         图标已随仓库提交（android/res/mipmap-*/ic_launcher.png）；只有删掉时才需要 PIL 重新生成（tools/make_icon.py）
set -euo pipefail
SDK="${ANDROID_HOME:-/workspace/android-sdk}"
BT="$SDK/build-tools/36.1.0"
ANDROID_JAR="$SDK/platforms/android-36/android.jar"
JDK_JAVAC="${JAVAC:-/usr/lib/jvm/java-17-openjdk-arm64/bin/javac}"
[ -x "$JDK_JAVAC" ] || JDK_JAVAC="javac"
ROOT="$(cd "$(dirname "$0")" && pwd)"
APP="$(cd "$ROOT/.." && pwd)"
OUT="$ROOT/build"
APK="$OUT/arena-rnn-debug.apk"

rm -rf "$OUT"
mkdir -p "$OUT/classes" "$OUT/dex" "$OUT/assets/www/src" "$OUT/assets/www/models"

echo "[1/7] 同步 H5 资源 → assets/www"
cp "$APP/index.html" "$APP/styles.css" "$OUT/assets/www/"
cp "$APP"/src/*.js "$OUT/assets/www/src/"
cp "$APP/models/red.json" "$APP/models/blue.json" "$OUT/assets/www/models/"

echo "[2/7] 图标"
if [ ! -f "$ROOT/res/mipmap-xxxhdpi/ic_launcher.png" ]; then
  echo "      仓库里没有图标，尝试用 tools/make_icon.py 生成（需要 Pillow）"
  PY="/workspace/venv/bin/python"; [ -x "$PY" ] || PY="python3"
  "$PY" "$ROOT/tools/make_icon.py" "$ROOT/res"
fi

echo "[3/7] aapt2 compile res"
"$BT/aapt2" compile --dir "$ROOT/res" -o "$OUT/res.zip"

echo "[4/7] aapt2 link"
# 版本号自动跟权重走：versionName = 1.0.<构建时间>-<模型指纹>，versionCode = 当前时间（分钟，单调递增）
MODEL_HASH="$(cat "$APP/models/red.json" "$APP/models/blue.json" | sha1sum | cut -c1-6)"
BUILD_STAMP="$(date +%y%m%d%H%M)"
VNAME="1.0.${BUILD_STAMP}-${MODEL_HASH}"
VCODE=$(( $(date +%s) / 60 ))
# 注意：aapt2 link 的 --version-code/--version-name 会被 manifest 里的属性覆盖，所以直接把版本写进一份临时 manifest
sed -e "s/@VERSION_CODE@/${VCODE}/" -e "s/@VERSION_NAME@/${VNAME}/" "$ROOT/AndroidManifest.xml" > "$OUT/AndroidManifest.xml"
"$BT/aapt2" link -o "$OUT/base.apk" -I "$ANDROID_JAR" \
  --manifest "$OUT/AndroidManifest.xml" -A "$OUT/assets" \
  --min-sdk-version 26 --target-sdk-version 36 "$OUT/res.zip"

echo "[5/7] javac + d8"
"$JDK_JAVAC" -source 8 -target 8 -Xlint:-options -bootclasspath "$ANDROID_JAR" \
  -d "$OUT/classes" $(find "$ROOT/src" -name '*.java')
"$BT/d8" --release --lib "$ANDROID_JAR" --min-api 26 --output "$OUT/dex" \
  $(find "$OUT/classes" -name '*.class')
(cd "$OUT/dex" && zip -q -u "$OUT/base.apk" classes.dex)

echo "[6/7] zipalign + apksigner"
"$BT/zipalign" -f -p 4 "$OUT/base.apk" "$OUT/aligned.apk"
"$BT/apksigner" sign --ks "$SDK/debug.keystore" --ks-key-alias androiddebugkey \
  --ks-pass pass:android --key-pass pass:android --out "$APK" "$OUT/aligned.apk"

echo "[7/7] 校验"
"$BT/apksigner" verify "$APK" && echo "签名 OK"
"$BT/aapt2" dump badging "$APK" | grep -E "^(package|application-label|launchable-activity|sdkVersion|targetSdkVersion)" || true
echo "APK 版本: $VNAME  (versionCode $VCODE, 模型指纹 $MODEL_HASH)"
ls -la "$APK"
