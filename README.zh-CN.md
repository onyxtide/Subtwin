<div align="center">

<img src="icons/icon128.png" width="110" alt="Subtwin 图标：一个带两行字幕的对话气泡">

# Subtwin

**用双语字幕学语言：你在学的语言和你的母语，同时显示在画面上。**

YouTube · Netflix · Crunchyroll · Prime Video · Disney+ · Vimeo · 哔哩哔哩 · 识别画面字幕 · 拼音 · 生词卡 · 朗读 · 自选 AI 服务

[English](README.md)

</div>

> [!NOTE]
> Subtwin 已上架 [Chrome 网上应用店](https://chromewebstore.google.com/detail/subtwin-dual-subtitles-fo/pbgldknkmfeajmkpiciobbjaokcieamd)。它最初 fork 自 Gythiro 的 [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs)（MIT 许可证），现在是一个独立项目。本仓库为 1.8.0 版。与该扩展以及 YouTube、Netflix、Crunchyroll、Amazon（Prime Video）、Disney+、Vimeo、哔哩哔哩、Google 均无关联。

## 🆕 1.8 版新功能

- 🖼️ **画面里的字幕**：很多视频（包括哔哩哔哩的大部分视频）的字幕是压在画面上的，没有字幕轨。Subtwin 现在可以从视频画面中识别这些字幕（OCR），并像其他字幕一样显示拼音和你的翻译。它只读取视频里字幕所在的那一条区域，从不读取页面的其他部分；这条区域可以在播放器菜单里拖动调整。内置识别在你的电脑上运行，每种语言的模型只下载一次（约 2 MB）；背景复杂时，也可以改用你自己的 AI 模型来识别。
- 📺 **新增四个网站**：**哔哩哔哩** 和 **Vimeo**（使用它们的字幕轨，没有字幕轨时识别画面），**Prime Video** 和 **Disney+**（以文本形式读取它们自己的字幕）。每个网站都有播放器按钮、快捷菜单和生词卡。
- 💬 **先询问，不打扰**：视频没有字幕轨时，Subtwin 会先问一次要不要识别画面。识别画面默认只在哔哩哔哩开启；YouTube、Vimeo 或 Crunchyroll 可以在设置的「画面中的字幕」中开启。

更新时，Chrome 会请求读取这四个新网站的权限。Netflix、Prime Video 和 Disney+ 的画面受保护，Subtwin 不会在这些网站识别画面。

<details>
<summary>1.7 版新功能</summary>

- 📜 **字幕全文**：视频的每一句和它的翻译都列在画面旁的面板里。当前句高亮，点任意一句就跳过去，还能搜索任何词。从播放器菜单打开。
- 🧩 **短语查询**：在一个词上按下、在另一个词上松开，生词卡就会显示整个短语，成语和固定搭配也有自己的意思。
- 🗣️ **跟读**：「每句后暂停」会在每句结束时暂停，方便你跟着说。可选的学习按键：**A** 上一句，**R** 重听本句，**D** 下一句。
- ⏸️ **看卡时暂停**：打开生词卡时视频可以暂停，关上后继续播放（悬停取词页）。
- ✂️ **例句收集**：加星或标为已掌握的词会保存它所在的句子、句子的翻译，以及回到视频那一秒的链接，在词库、CSV 和 Anki 背面都能看到。
- 🙈 **主动回忆**：你的语言那一行先模糊，指向它才显示。
- 💾 **备份与恢复**：设置、生词列表和保存的生词卡存成一个文件（不含 API 密钥）。恢复时会把文件里的词加进你现有的列表。
- 🎨 **外观**：你选的主题现在也会用在播放器菜单和生词卡上。生词卡半透明、轻柔出现、滚动条更细；弹出窗口有快速样式（影院、高对比、暖色）和读音开关；拼音可按声调着色；生词卡显示 HSK 等级。
- 🔧 **修复**：阿拉伯语以 -an 结尾的词读音正确（marḥaban），你好啊 保持为一句问候，粤语卡片不再显示普通话拼音；打开 AI 模型时，日语、粤语、阿拉伯语、波斯语、乌尔都语和希伯来语的读音会参考整句。设置里的密钥「测试」按钮和语音列表恢复正常。

</details>

<details>
<summary>1.6 版新功能</summary>


- 🗂️ **词库里的生词卡**：每个标为已掌握或加星的词都会保存完整的生词卡：读音、释义、每个字及其部件、词源和例句。在词库里点一下词就能展开，释义用你的语言显示。
- 🌱 **各种语言的词源**：词源来自维基词典（希腊语词会显示古希腊语词根，俄语显示古东斯拉夫语来源等），日语汉字的音读、训读和含义来自 KANJIDIC2，真实例句来自 Tatoeba。日语卡片还会标出词里的平假名、片假名和汉字。中文卡片还会给出每个字的字源（甲骨文、《说文》字形、构字方式和繁体字）以及词的 HSK 3.0 等级。
- 🃏 **Anki 背面是整张卡**：每条 Anki 笔记的背面是完整的生词卡，不只是意思。导出跟随你选的列表和语言，按语言筛选时会成为单独的 Anki 子牌组。
- 🛟 **删除更安全**：点 × 先确认，词会变灰保留 5 秒，可用撤销箭头恢复。打开右侧的「选择」开关可以多选，或一次删除某种语言的全部词；红色的「清空此列表」同样先确认，并给 5 秒撤销。
- 🌍 **语言来自你的语言对**：词库的语言列表显示你保存的语言对里的语言，即使还没有词，并显示每种语言的词数。
- ⚠️ **如实提醒**：字幕是第三种语言时（例如你读希腊语、看中文剧却只有西班牙语字幕），会提示每行要翻译两次，并可一键改为直接显示原字幕。还在加载的行会轻轻闪动；翻译持续变慢时，也会说明原因。
- ⚡ **第三语言更快**：你的语言那一行现在每次一个请求取十几行，两行字幕一起出现，不再一行落后。
- 🧭 **设置更有条理**：侧边栏按设置顺序排列：入门、翻译语言、翻译服务、朗读字幕、悬停取词、词库、字幕字体、关于。

**🔧 可靠性修复（1.6 外部审查之后）**

- 🀄 **中文分词更准**：拼音按真实词边界标注（你 好 恶毒，而不是 你好 恶 毒），生僻字不再让整行读音错位，只有在学中文时中文视频才显示拼音。
- 🔤 **其他文字的读音更准**：韩语、日语、希腊语、印地语等印度系文字、阿拉伯语、希伯来语、阿姆哈拉语和亚美尼亚语的罗马字更准确，日语动词保留词尾（食べ，而不是 食 + べ）。
- 💬 **字幕文字更干净**：振假名等注音不再混进句子（東京，而不是 東京とうきょう），两人同时说话保持两句，泰语、高棉语、老挝语和缅甸语不再出现多余空格，WebVTT 注释、HTML 实体和“x < 5”这类文字按原样显示。
- 📺 **切换剧集**：Netflix 和 Crunchyroll 不再在当前剧集上显示上一集（或提前加载的下一集）的字幕。只有招牌文字的字幕会自动换成完整字幕。
- 🗂️ **生词列表不丢改动**：快速标记多个词，或同时在播放器和词库里修改，都不会丢失。
- 🔊 **音量和语音**：朗读后视频音量总会恢复，浏览器语音暂停后不再失声，希伯来语和挪威语的语音能正常列出，推理模型的思考内容不会出现在字幕里。

**🪛 第二轮：细节修补**

- 🌐 **86 种语言全部配齐**：1.1 版加入的 36 种语言（格鲁吉亚语、亚美尼亚语、阿姆哈拉语、高棉语、缅甸语、藏语、哈萨克语、粤语等）现在都有自己的字体检测、字体预览、试音句子和 Tatoeba 代码，Google 和 Azure 也多了一批语音（古吉拉特语、卡纳达语、马拉雅拉姆语、旁遮普语、粤语、格鲁吉亚语、高棉语、老挝语等）。
- 🔡 **导入的字体**：播放器里不再露出导入字体的内部名称，加载失败的字体不会每一行都重新请求。
- 🎨 **皮肤和设置**：每种皮肤下开关都清楚可见，词库导出的提醒看起来就是提醒，设置页的标签可以用键盘和读屏软件操作。
- ▶️ **YouTube**：嵌入式播放器、Shorts 标题、换视频后的字幕，以及换视频前刚开始的下载，都跟着你正在看的视频走。
- 🗣️ **朗读字幕**：悬停读词会等朗读的那句说完，回复慢的单词不会盖过下一个，音量保持跟随播放速度，通义千问国际站（或 Azure 中国）按它自己的地址申请权限。
- 🃏 **单词卡**：任何中文语言代码都能用，CC-CEDICT 里没有的词保留释义，长卡片分批翻译而不是整张留在英文，中文的双破折号变成一个逗号。
- 🔌 **自带 Key 的服务**：超时的请求不会再发一次（也不会再扣一次费），DeepL 能处理超过 50 行的句子，`http://[::1]` 上的本地服务器算作本地。

</details>

<details>
<summary>1.5 版新功能</summary>

- 🖱️ **“悬停取词”独立标签页**：词上的读音、生词卡和单词朗读，都集中在设置里的一个页面。
- 🔇 **单词朗读可开可关**：不想每个词都听发音，就关掉，生词卡照样显示读音和释义。
- 🗣️ **单词专用声音**：可以用浏览器自带的声音、与“朗读字幕”相同的声音，或任选一家服务商的单独声音。“朗读字幕”页也有对应开关：“单词悬停也用这个声音”。
- 📚 **词库朗读同一个声音**：Word Thesaurus 里的词用你选的单词声音来读。
- 🎙️ **更多语音服务**：新增 Speechify、Fish Audio、Soniox，以及通过 Azure 语音使用的微软 MAI-Voice 2.1。
- 🔤 **更易读**：界面内置 Inter 字体，字号整体加大。

<p align="center">
  <img src="docs/screenshot-word-hovering.png" width="720" alt="“悬停取词”设置页">
</p>

</details>

## ✨ 功能

**两行字幕，一个图层。** 上面是你在学的语言，下面是你的语言。网站自带的字幕会被隐藏，互不重叠；字幕按整句切换，而不是逐词跳动。

**为学习者设计**
- **学习语言 + 我的语言。** 选好你在学的语言和你读得懂的语言。如果某部剧只有第三种语言的字幕（比如你在学中文，但只有英文字幕），Subtwin 会把这一行同时翻译成两种语言，上面依旧是中文，下面是你的语言。
- **只给生词标拼音。** 中文字幕只在你还不认识的词上方显示拼音。在词卡上点「认识」即可标为“已掌握”，拼音随之消失（直接点字幕里的词不会有任何变化，看剧时误点也没关系）。
- **词库（Word Thesaurus）。** “已掌握”和“待学习”两个列表，每个词都带保存的生词卡（读音、释义、字和部件、词源、例句），可编辑、朗读，并导出为 CSV 或背面是整张卡的 Anki。
- **悬停生词卡。** 鼠标悬停在中文词上，可看到它在这句话里的读音、译成你的语言的意思、带量词的词典释义，以及每个字的部件和记忆提示。
- **朗读，跟随视频速度。** 可朗读学习语言或你的语言，语速跟随播放器（0.25x 到 4x），放慢练习时也能保持同步。

**自带 AI 服务**
- **翻译**：默认免费（网站自带的字幕翻译或 Google 翻译），也可以填入自己的 Key，使用 DeepSeek、OpenAI、Gemini、Claude、Grok、Kimi、智谱 GLM、通义千问、豆包、硅基流动、OpenRouter 或 DeepL；也支持通过 Ollama 或任何 OpenAI 兼容接口使用本地模型。
- **语音**：浏览器自带语音（无需 Key），或 OpenAI、Google Cloud、Qwen-TTS、ElevenLabs、Azure 语音、自定义接口。
- 随时切换服务商。Key 只保存在你的电脑上（见[隐私](#-隐私)）。

**在你看视频的地方都能用**
- **YouTube、Netflix、Crunchyroll、Prime Video、Disney+、Vimeo 和哔哩哔哩**，播放器里都有开关按钮和快捷菜单。
- **压在画面上的字幕**（哔哩哔哩和很多上传视频）可以从视频画面中识别，只读取字幕所在的区域，然后像其他字幕一样翻译。
- **加载自己的字幕文件**（SRT、WebVTT、ASS/SSA），适用于没有字幕的剧集或配音版，每次点击可前后微调 0.5 秒。
- **拖动和缩放**字幕框，拖动边缘即可调整大小，全屏下同样可用。
- **逐行设置样式**：字体、字号、颜色、描边、行距和上下顺序，带实时预览。
- **44 种界面语言**和多套配色主题。

## 🚀 安装

**[从 Chrome 网上应用店添加 Subtwin](https://chromewebstore.google.com/detail/subtwin-dual-subtitles-fo/pbgldknkmfeajmkpiciobbjaokcieamd)**。完全免费，Chrome 会自动更新。在 Microsoft Edge 中，请先允许来自其他应用商店的扩展。

### 从源码安装（开发者模式）

如果想直接运行本仓库的代码：

1. 下载本仓库（绿色 **Code** 按钮 → **Download ZIP**）并解压，或者直接 `git clone`。
1. 打开 `chrome://extensions`，开启右上角的**开发者模式**。
1. 点击**加载已解压的扩展程序**，选择能直接看到 `manifest.json` 的那一层文件夹。
1. 在 YouTube、Netflix、Crunchyroll、Prime Video、Disney+、Vimeo 或哔哩哔哩打开一个视频并开启字幕。

支持 Chrome、Edge 及其他 Chromium 浏览器，版本 111 及以上。

## 🔒 隐私

没有统计分析，没有追踪，没有账号，也没有我们自己的服务器。字幕文本只会发送给你选择的服务：翻译服务，以及你开启后的语音服务和你要求生成摘要时使用的服务商。识别画面字幕在你的电脑上进行；只有当你选择自己的 AI 模型来识别时，字幕那一条区域才会以图片形式发送给它。设置保存在 `chrome.storage.sync`；API Key 和已掌握词表保存在你电脑上的 `chrome.storage.local`，不会同步。完整政策见 [PRIVACY.md](PRIVACY.md)（英文）。

## 🙏 致谢

- Gythiro 的 [Dual Subtitles for YouTube](https://github.com/Gythiro/yt-dual-subs)（MIT），Subtwin 由此发展而来。
- zh-lx 的 [pinyin-pro](https://github.com/zh-lx/pinyin-pro)（MIT），用于拼音。
- MDBG 及贡献者的 [CC-CEDICT](https://cc-cedict.org/wiki/)（CC BY-SA 4.0），用于词义。
- Shaunak Kishore 的 [Make Me a Hanzi](https://github.com/skishore/makemeahanzi)（LGPL 3.0+，含 Unicode Unihan 数据），用于部件和字源。
- [维基词典](https://en.wiktionary.org/)贡献者（CC BY-SA 4.0），用于词源，在保存生词卡时获取。
- 电子词典研究与开发组的 [KANJIDIC2](https://www.edrdg.org/wiki/index.php/KANJIDIC_Project)（CC BY-SA 4.0），通过 [kanjiapi.dev](https://kanjiapi.dev/) 获取，用于日语汉字的读音和含义。
- [Tatoeba](https://tatoeba.org/) 贡献者（CC BY 2.0 FR），用于例句。
- [Tesseract.js](https://github.com/naptha/tesseract.js) 和 [Tesseract](https://github.com/tesseract-ocr/tesseract)（Apache 2.0），用于识别画面字幕，内置于 `vendor/tesseract/`；语言模型来自 [tessdata](https://github.com/tesseract-ocr/tessdata_best)，首次使用时下载。
- Yanis Zafirópulos 的 [Complete HSK Vocabulary](https://github.com/drkameleon/complete-hsk-vocabulary)（MIT），用于 HSK 3.0 词汇等级，内置于 `vendor/hsk/`。

## 📜 许可证

代码采用 [MIT 许可证](LICENSE)，其中保留了 Gythiro 原项目的版权声明。`vendor/zhdict/` 中的词典数据沿用各自的许可证（CC BY-SA 4.0 和 LGPL 3.0+），详见 [vendor/zhdict/README.md](vendor/zhdict/README.md)。`vendor/tesseract/` 中的 Tesseract.js 采用 Apache License 2.0。

问题反馈和建议：[提交 issue](https://github.com/onyxtide/Subtwin/issues)。

---

<sub>YouTube 是 Google LLC 的商标，Netflix 是 Netflix, Inc. 的商标，Crunchyroll 是 Crunchyroll, LLC 的商标，Prime Video 是 Amazon.com, Inc. 的商标，Disney+ 是 Disney Enterprises, Inc. 的商标，Vimeo 是 Vimeo.com, Inc. 的商标，哔哩哔哩是上海宽娱数码科技有限公司的商标。这些名称仅用于说明 Subtwin 支持哪些网站。Subtwin 与它们均无关联，也未获得其认可或赞助。</sub>
