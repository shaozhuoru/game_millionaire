# 《百万富翁》问答游戏 · 安卓横屏版

https://github.com/user-attachments/assets/ca9acbe6-f37a-4e6c-a8b6-175b7a7672ec

在网页版（`20261224a`）基础上移植的 Android 应用：**强制横屏**、**去掉本地 Python 服务**、
**AI 接口在应用内配置**。前端沿用原有的 HTML/CSS/JS，由 WebView 承载。

游戏内容本身没有改动：两个题库各 150 题、每局分层抽 15 道、安全线、三个锦囊、
AI 实时出题混合模式，全部与网页版一致。

---

## 与网页版的三处差异

| | 网页版 `20261224a` | 本安卓版的处理 |
|---|---|---|
| **运行方式** | `python server.py` 起本地服务，浏览器访问 | 打包成 APK，WebView 直接加载内置资源 |
| **AI 调用** | 前端请求 `/api/chat`，由 `server.py` 转发到 `config.json` 里的地址 | 改由原生 `AiBridge` 代发；地址与密钥在**应用内设置页**填写，存在 SharedPreferences |
| **AI 配置** | 手改 `config.json`，改完即生效 | 应用内「⚙ AI 设置」页面，保存后下一局生效，支持「保存并测试」连通性 |

之所以把 AI 请求放到原生层，而不是让网页直接 `fetch`：

1. 绕开跨域限制 —— 很多本地推理服务（vLLM / Ollama 等）默认不发 CORS 头；
2. 请求在后台线程执行，不会卡住 WebView 的 UI；
3. 超时统一收紧到 10 秒 —— 模型迟迟不出结果就干脆报错，不让游戏干等；
   原生侧仍留着 20 秒 / 300 秒的兜底值。

> 另外把 `window.confirm()` 换成了页面内模态框：WebView 默认不响应 JS 原生对话框，
> 会直接返回 `false`，导致「拿钱走人」的二次确认失效。

---

## 配置文件

原网页版的 `config.json` 在这里被应用内设置页取代，字段一一对应：

| 设置项 | 对应原 `config.json` 字段 | 说明 |
|---|---|---|
| 接口地址 URL | `url` | OpenAI 兼容格式，需填到 `/v1/chat/completions`。首次打开设置页时预填 `http://127.0.0.1:8080/v1/chat/completions` |
| API Key | `api_key` | 留空则不发送 `Authorization` 头 |
| 模型名称 | `model` | 原样传给接口 |
| 开启 thinking | `enable_thinking` | 关闭时会附加 `chat_template_kwargs: {"enable_thinking": false}` |
| 附加参数 extra_body | `extra_body` | 可选，JSON 对象，会合并进请求体，用于服务端不识别上面参数时自行覆盖 |

密钥保存在应用的 SharedPreferences 中（纯文本），与网页版放在 `config.json` 里的安全级别相同。

---

## 电视遥控器支持

应用可以在只有「上下左右 + 确认 + 返回」六个键的遥控器上完整操作，无需触屏。

| 遥控器按键 | 行为 |
|---|---|
| 上下左右 | 在可操作元素间移动光标（按屏幕上的实际位置找同方向最近的一个，不是死板的 DOM 顺序） |
| 确认 / OK | 按下光标所在的元素，等价于点一下 |
| 返回 | 关闭弹层 → 回开始页 → 退出应用；光标停在输入框里时，先收起输入焦点 |

实现方式：原生层在 `dispatchKeyEvent` 里拦下方向键，转成字符串交给 `dpad.js`，
由它维护一个「遥控器光标」并加上 `.dpad-focus` 高亮。选在 `dispatchKeyEvent`
而不是 `onKeyDown`，是因为前者是 Activity 收到按键的第一站，能保证在 WebView
自己那套方向键导航之前先拿到事件。

两个细节：

- **文本框聚焦时不拦截方向键**，否则遥控器就没法在输入框里打字了。网页通过
  `AndroidBridge.setTextInputActive()` 把焦点状态同步给原生层。在电视上填 AI 配置时，
  用遥控器把光标移到输入框、按确认唤起输入法即可。
- **清单里加了 `LEANBACK_LAUNCHER` 与 `android:banner`**，应用会出现在 Android TV /
  电视盒子的桌面应用栏里。手机、平板不受影响。

> 大屏（宽度 ≥ 1280px）会整体放大一档字号与间距 —— 电视是坐在沙发上看，
> 手机横屏那套紧凑尺寸会偏小。这一档同时把奖金阶梯写死成 232px：字号提到
> 17px 后，最宽的「🛡 第 10 题」+「¥32,000 ✓」一行约 170px，加上边框与两层
> 内边距共 46px，至少 216px 才放得下，再窄就折行。

### 老设备（安卓 7.1.2 等）

`minSdk` 是 **25**，所以安卓 7.1.2（API 25）的盒子能装上。代码里没有用任何
26 专属 API，图标也补了一份不带版本限定的 `mipmap-anydpi/ic_launcher.xml` 兜底
（自适应图标只在 `mipmap-anydpi-v26/` 里，API 25 上资源会查找落空）。

但**能不能跑得起来，取决于那台设备的 WebView 内核版本，而不是安卓版本**。
有些盒子出厂后从没更新过 WebView，内核会停在 Chromium 52 左右，
比目前的常见版本落后好几年。为了照顾这类设备，前端做了三件事：

**1. JS 语法降级。** `bridge.js` / `game.js` 原本用了 `async/await`（Chrome 55+）
和对象展开 `{...obj}`（Chrome 60+）。这些在老内核上是**解析期** SyntaxError ——
整个脚本一行都不会执行，页面看着是好的，点什么都没反应。现已全部改写成
Promise 链和 `Object.assign`，行为与原来一致。代码目前用到的最低要求是
**Chrome 51**（`NodeList.prototype.forEach`）。

**2. CSS 兼容。** `display: grid` 要 Chrome 57、flex 的 `gap` 要 Chrome 84，
老内核会把这两条声明整条丢弃 —— 四个选项挤成一列，选项按钮里的字母和文字
粘在一起。`index.html` 末尾的探测脚本会量一下内核的真实能力，给 `<html>`
加上 `no-grid` / `no-gap` 类，`style-android.css` 末尾据此改用 flex 两列布局、
用相邻子元素的外边距把间距补回来。**新内核上一个类都不会挂上，
手机和现代浏览器上的表现完全不变。**

> 探测没有用 `@supports (display: grid)`：`display` 接受任意标识符，
> 老内核有可能谎报支持。直接摆一个两列 grid、量一下子元素在不在同一行更实在。

同一类问题还有一处：`.ladder` 的宽度原本写成 `clamp(124px, 14vw, 215px)`，
而 `clamp()` 要 **Chrome 79**。老内核会整条丢弃、退回前面那条 `width: 150px`，
偏偏电视那一档又把阶梯的字放大到了 17px —— 结果奖金列表被挤得折行。
大屏档位现在直接写死 `232px`，不依赖 `clamp()`，新旧内核表现一致。

**3. 更老的内核直接说明原因。** 比 Chrome 51 还老的（理论上不该再有），
页面底部会弹出「WebView 内核过旧（Chrome xx），需要 Chrome 51 以上」的红条，
而不是留一个点什么都没反应的死页面。看到这条红条就说明是内核问题，
更新 WebView 即可，跟这个 APK 本身无关。

另外 `style.css` 里弹层用的 `inset: 0` 是 Chrome 87 才支持的，老内核上会被整条
丢弃、弹层缩在角落，所以 `style-android.css` 里补了一份 `top/right/bottom/left`。

---

## 目录结构

```
.
├── .github/workflows/build-apk.yml   # GitHub Actions：云端构建 debug APK
├── build.gradle                      # 声明 AGP 版本
├── settings.gradle
├── gradle.properties
├── extras/
│   └── standalone-web-demo.html      # 移植前写的单文件网页 demo，与本项目无关
└── app/
    ├── build.gradle                  # compileSdk 34 / minSdk 25，零第三方依赖
    └── src/main/
        ├── AndroidManifest.xml       # 横屏、联网权限、允许明文流量、电视桌面入口
        ├── java/com/shaozhuoru/millionaire/
        │   ├── MainActivity.java     # WebView 容器 + 资源拦截 + 沉浸式全屏 + 方向键拦截
        │   └── AiBridge.java         # AI 配置读写与请求代发
        ├── res/drawable/ic_banner.xml # 电视桌面横幅（320×180 矢量）
        ├── res/mipmap-anydpi-v26/ic_launcher.xml  # 自适应图标（API 26+）
        ├── res/mipmap-anydpi/ic_launcher.xml      # 普通矢量图标（API 25 兜底）
        └── assets/www/
            ├── index.html            # 页面结构（新增设置页与确认框）
            ├── style.css             # 原样沿用网页版
            ├── style-android.css     # 安卓端新增：设置页样式 + 横屏适配 + 电视适配 + 光标样式
            ├── bridge.js             # AI 桥接层（替代原来的 /api/chat）
            ├── dpad.js               # 遥控器 / 方向键的焦点导航
            ├── game.js               # 游戏逻辑（改动见下）
            ├── audio.js              # 原样沿用，Web Audio 实时合成音效
            ├── questions.js          # 奖金阶梯与安全线
            ├── questions_general.js  # 通用知识题库 150 题
            └── questions_primary.js  # 小学语文题库 150 题
```

`game.js` 相对网页版的改动，都集中在五个地方：

1. `callAI()` 改为调用 `AiBridge.chat()`；
2. 新增 AI 设置页的读写与连通性测试（接口地址未填过时预填默认值）；
3. `walkAway()` 的 `confirm()` 换成页面内确认框；
4. 新增 `window.__androidBack()` 响应安卓返回键（游戏中会先确认，避免误触丢进度）；
5. `renderLadder()` 结束时把当前题号那一行滚进阶梯的可视范围。

---

## 构建 APK

### 方式一：GitHub Actions（推荐，本机无需装任何东西）

推送到 `main` 分支后，GitHub 会自动构建。到仓库的 **Actions** 标签页，
打开最近一次运行记录，页面底部 **Artifacts** 里下载 `millionaire-debug-apk`。

也可以在 **Actions → Build APK → Run workflow** 手动触发。

构建环境由 workflow 现装：JDK 17 + Android SDK（platform 34 / build-tools 34.0.0）+ Gradle 8.10.2。

### 方式二：本地构建

本机需要先自行装好 **JDK 17**、**Android SDK**（platform 34、build-tools 34.0.0）和 **Gradle 8.x**，
然后：

```bash
gradle assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

> 仓库里**没有**提交 `gradle/wrapper/gradle-wrapper.jar`（那是个二进制文件），
> 所以本地构建请用系统 Gradle，或先执行 `gradle wrapper --gradle-version 8.10.2` 生成 wrapper。

### 安装

APK 用 debug 密钥签名，可直接安装。Android 会提示「未知来源应用」，允许即可。

---

## 使用

1. 启动应用，先点右上角 **「⚙ AI 设置」**；
2. 填入接口地址（首次打开已预填 `http://127.0.0.1:8080/v1/chat/completions`，
   改成自己的地址即可，例如推理服务跑在局域网另一台机器上时，
   把它换成那台机器的 IP）、
   API Key、模型名称，点 **「保存并测试」** 确认连通；
3. 返回开始页，选择题库；
4. 需要 AI 出题时勾选 **「AI 实时出题混合」**（未配置接口时该项置灰不可选）；
5. 「问观众」「问亲友」两个锦囊同样依赖 AI，未配置时会提示先去设置。

> 电视上没有触屏时，用遥控器把光标移到输入框、按「确认」唤起输入法打字即可；
> 填完按「返回」收起输入法，再按一次返回才会退出。

**不配置 AI 也完全可以玩** —— 只用固定题库和 50:50 锦囊即可，只是没有 AI 出题、
问观众、问亲友三项功能。

---

## 技术说明

- **零第三方依赖**：只用 Android 框架自带的 `WebView` 和 `org.json`，不引入 AndroidX，
  构建快、体积小。
- **合成 origin**：WebView 通过拦截 `http://millionaire.local/*` 来提供 `assets/www/*`，
  而不是直接用 `file:///android_asset/`。这样页面拥有正常的 http origin，
  `localStorage`（用于 AI 出题的跨局去重历史）才能正常工作。
- **横屏**：`android:screenOrientation="sensorLandscape"`，允许左右两个横屏方向。
- **横屏适配**：手机横屏可视高度通常只有 320~430px，`style-android.css` 里按
  `max-height: 560px` 和 `400px` 两档压缩了留白与字号，否则题目和选项会被挤出屏幕。
- **游戏页布局锁定**：`style.css` 末尾有一条给「桌面浏览器把窗口拖窄」准备的规则
  （`@media (max-width: 860px)`），会把 `.game-layout` 改成上下堆叠、选项塌成一列。
  手机横屏的 CSS 宽度常落在 800~880px，正好命中它，奖金阶梯就会被甩到屏幕底部。
  `style-android.css` 在 `style.css` 之后加载，靠源顺序把这几条改回「阶梯在左、题目在右」。
- **明文流量**：清单里设了 `usesCleartextTraffic="true"`，因为局域网内的推理服务多为 `http`。
  若要收紧，可改用 `network_security_config` 只放行内网网段。
- **题库修改**：编辑 `questions_general.js` / `questions_primary.js`，
  每题格式 `{ q, options: [4 个], answer: 0~3, note: 解析, diff: 1~5 }`。
- **AI 调用超时**：所有 AI 调用（出题、审校、问观众、问亲友、连接测试）
  统一 **10 秒**，改 `game.js` 里的 `AI_TIMEOUT_MS` 这一个数即可。
  模型迟迟不出结果就干脆报错回退，不让游戏干等；
  一道 AI 题最坏情况是「出题 + 审校 + 重试一轮」共 40 秒。
  原生侧的 `CONNECT_TIMEOUT` / `READ_TIMEOUT`（20 秒 / 300 秒）只是兜底，
  请求没带 `timeoutMs` 时才用；`bridge.js` 另有一层「本次超时 + 15 秒」
  的兜底，只防原生没回调的情况，正常应由原生先超时。
