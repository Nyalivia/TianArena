# Android WebView 套壳（APK 打包）

把 H5 观战页原样打进一个 WebView Activity，不依赖 Gradle，只用 Android SDK 命令行工具：

```
aapt2 compile res → aapt2 link（含 assets/www）→ javac → d8 → zip classes.dex → zipalign → apksigner
```

## 目录

```
android/
├── AndroidManifest.xml          清单（版本号是占位符 @VERSION_CODE@ / @VERSION_NAME@，由 build.sh 用 sed 填）
├── build.sh                     一键出包（npm run apk）
├── src/com/nyalivia/arenarnn/
│   └── MainActivity.java        WebView 壳：assets/www 同源虚拟域、横屏沉浸、崩溃诊断、JS 桥
├── res/mipmap-*/ic_launcher.png 图标（已入库，不需要 PIL 也能构建）
└── tools/make_icon.py           图标生成脚本（Pillow，仅当 res/ 被删时要重新生成）
```

**入库 / 不入库**：上面这些源码、脚本、图标入库；`android/build/`（中间产物）、`*.apk`、`*.idsig` 在 `.gitignore` 里，不入库。

## 构建

```bash
bash android/build.sh          # 或仓库根目录：npm run apk
# → android/build/arena-rnn-debug.apk
```

需要：`ANDROID_HOME`（默认 `/workspace/android-sdk`）下的 `build-tools/36.1.0`、`platforms/android-36/android.jar`、`debug.keystore`；
JDK（`JAVAC` 可覆盖，默认 `/usr/lib/jvm/java-17-openjdk-arm64/bin/javac`，找不到就用 PATH 里的 `javac`）。

## 版本号（自动跟权重走）

- `versionName = 1.0.<构建时间 YYMMDDHHMM>-<models 指纹：red.json+blue.json 的 sha1 前 6 位>`
- `versionCode = 当前分钟数`（单调递增）
- 实现：`build.sh` 把 `AndroidManifest.xml` 的 `@VERSION_CODE@ / @VERSION_NAME@` 用 sed 填成一份临时 manifest 再交给 `aapt2 link`
  （`aapt2 link --version-code/--version-name` 会被 manifest 属性覆盖，所以不能只靠命令行参数）。
- 只要 `models/*.json` 变了，重新打包的版本名就一定不同；构建结束会打印版本和指纹，`aapt2 dump badging` 可复核。

## WebView 里怎么加载 H5

- `build.sh` 把 `index.html / styles.css / src/*.js / models/red.json / models/blue.json` 拷到 `assets/www/`。
- `MainActivity` 用 `shouldInterceptRequest` 把 `https://appassets.local/...` 映射到 `assets/www/...`
  （`file://` 下 ES Modules 和 `fetch()` 都会被拦），页面加载 `https://appassets.local/index.html`；外链不跳。
- 设置：JS、DOM storage（localStorage 存设置）、禁缩放、`textZoom=100`、`LOAD_NO_CACHE`；
  横屏 `sensorLandscape`、沉浸全屏、常亮；控制台日志进 logcat（tag `ArenaWeb`）。
- `window.Android.exit()`（JS 桥，`JsBridge` 类）——页面「退出游戏」按钮在套壳里关掉 Activity；非套壳环境仍走 `window.close()` 尝试 + 提示页。

## 崩溃诊断

- `onCreate` 整体 try/catch + 全局 `UncaughtExceptionHandler`：异常时弹「红底错误屏」显示堆栈，并写入
  `/sdcard/Android/data/com.nyalivia.arenarnn/files/crash.txt`（同时写一份应用私有目录 `files/crash.txt`），不再直接闪退。
- `adb logcat -d -s AndroidRuntime:E ArenaWeb:D` 也能看到。

## 验收

```bash
build-tools/36.1.0/apksigner verify android/build/arena-rnn-debug.apk
build-tools/36.1.0/aapt2 dump badging android/build/arena-rnn-debug.apk | head -1
# 不带 adb 设备时，可把 android/build/assets/www 用静态服务器跑一遍（与 APK 内是同一份资源）
```

## 变更时要记得

- 改了 `src/`、`index.html`、`styles.css`、`models/` → 重新 `bash android/build.sh`（版本号会自动变）。
- 改了 `MainActivity.java` / manifest → 同上；`AndroidManifest.xml` 里的 `@VERSION_*@` 占位符不要还原成数字。
- 新增 `src/*.js` 或 `models/` 文件会被 `build.sh` 的 `cp` 自动带上；如果加了别的资源目录，要同步改 `build.sh` 的 `[1/7]` 那几行。
